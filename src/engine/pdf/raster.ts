// Pixel work the pipelines need, implemented per platform: browser (OffscreenCanvas) in
// src/ui/raster-browser.ts, Node (@napi-rs/canvas) in test/raster-node.ts.

/** pdf.js decodes pictures asynchronously: wait for the object instead of polling it */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function imageObject(page: any, id: string): Promise<unknown> {
  const store = id.startsWith('g_') ? page.commonObjs : page.objs
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), 20000)
    try {
      store.get(id, (o: unknown) => (clearTimeout(timer), resolve(o)))
    } catch {
      clearTimeout(timer)
      resolve(null)
    }
  })
}

export interface Crop {
  l: number
  t: number
  r: number
  b: number
}

export interface Raster {
  /** JPEG of a decoded pdf.js image object, cropped (fractions), scaled so the long side ≤ maxSide, and composited over white at `alpha` when < 1 */
  image(obj: unknown, crop: Crop, maxSide: number, alpha?: number): Promise<Uint8Array | null>
  /** JPEG (or PNG, lossless, so the bytes are stable) of a rendered PDF page, `height` px tall; `rect` (page points, top-down) crops a region */
  page(page: unknown, height: number, rect?: { x0: number; y0: number; x1: number; y1: number }, format?: 'png'): Promise<Uint8Array>
  /** Decode an encoded JPEG/PNG into RGBA pixels (for sampling rendered page opacity against extracted assets) */
  decode?(bytes: Uint8Array): Promise<{ width: number; height: number; data: Uint8ClampedArray } | null>
  /** RGBA pixels of a pdf.js image object held as an ImageBitmap (browser builds), scaled so the long side ≤ maxSide */
  pixels?(obj: unknown, maxSide: number): Promise<{ width: number; height: number; data: Uint8ClampedArray } | null>
}

/** Normalise a pdf.js image object (raw pixel data) to RGBA. ImageBitmap objects are handled by the caller. */
export function toRGBA(o: { width: number; height: number; kind?: number; data?: Uint8Array | Uint8ClampedArray; smask?: { width: number; height: number; data?: Uint8Array | Uint8ClampedArray } }): Uint8ClampedArray | null {
  const { width: w, height: h, kind, data } = o
  if (!data) return null
  const out = new Uint8ClampedArray(w * h * 4)
  if (kind === 3) out.set(data.subarray(0, w * h * 4))
  else if (kind === 2) {
    for (let i = 0, j = 0; i < w * h; i++, j += 3) {
      out[i * 4] = data[j]
      out[i * 4 + 1] = data[j + 1]
      out[i * 4 + 2] = data[j + 2]
      out[i * 4 + 3] = 255
    }
  } else if (kind === 1) {
    // 1 bit per pixel, rows padded to bytes; 1 = white in pdf.js' GRAYSCALE_1BPP
    const rowBytes = (w + 7) >> 3
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const bit = (data[y * rowBytes + (x >> 3)] >> (7 - (x & 7))) & 1
        const v = bit ? 255 : 0
        const i = (y * w + x) * 4
        out[i] = out[i + 1] = out[i + 2] = v
        out[i + 3] = 255
      }
  } else return null
  if (o.smask?.data && o.smask.width === w && o.smask.height === h && o.smask.data.length >= w * h) {
    for (let i = 0; i < w * h; i++) out[i * 4 + 3] = Math.round((out[i * 4 + 3] * o.smask.data[i]) / 255)
  }
  return out
}

/** Mean ink (255 - grey luma) over the top `frac` (0..1) of an RGBA image, ignoring near-white noise (ink < 3). */
export function regionMeanInk(rgba: Uint8ClampedArray, width: number, height: number, frac = 1): number {
  const rows = Math.max(1, Math.min(height, Math.round(height * frac)))
  const total = width * rows
  if (!total) return 0
  let sum = 0
  for (let i = 0; i < total * 4; i += 4) {
    const g = 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2]
    const ink = 255 - g
    if (ink >= 3) sum += ink
  }
  return sum / total
}

/** Effective opacity ratio between a rendered page slice and the top `frac` of the decoded asset (undefined if no significant fade). */
export function sampleInkRatio(
  rendered: { width: number; height: number; data: Uint8ClampedArray },
  asset: { width: number; height: number; data: Uint8ClampedArray },
  frac = 1,
): number | undefined {
  const assetInk = regionMeanInk(asset.data, asset.width, asset.height, frac)
  if (assetInk < 2) return undefined
  const renderedInk = regionMeanInk(rendered.data, rendered.width, rendered.height, 1)
  const ratio = renderedInk / assetInk
  if (ratio >= 0.94 || ratio <= 0.04) return undefined
  return ratio
}
