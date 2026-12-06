import { zlibSync } from 'fflate'
import type { Raster } from './raster.ts'

/** A full-page or corner decorative image mask (e.g. a 1-bit leafy border frame painted via paintImageMaskXObject). */
export interface MaskBox {
  id: string
  x0: number
  y0: number
  x1: number
  y1: number
  color: string
  alpha: number
  width?: number
  height?: number
  /** Pre-rendered transparent PNG decoded while the PDF page was open in analyzePdf */
  png?: Uint8Array
  /** The same frame cut into top / repeatable middle / bottom bands, so it fits any page height without stretching */
  slices?: FrameSlices
  /** Paint transform mirrored horizontally (negative CTM a) or vertically (negative CTM d). */
  flipX?: boolean
  flipY?: boolean
}

/** A page frame cut into three bands (PNG each) at the frame's own width; heights in pixels. */
export interface FrameSlices {
  width: number
  top: { png: Uint8Array; height: number }
  mid: { png: Uint8Array; height: number }
  bottom: { png: Uint8Array; height: number }
}

/** A clustered vector-art region detected from PDF path drawings. */
export interface VectorRegion {
  x0: number
  y0: number
  x1: number
  y1: number
  count: number
  kind: 'decoration' | 'meaningful'
}

interface Box {
  x0: number
  y0: number
  x1: number
  y1: number
}

function parseHexRgb(hex: string): [number, number, number] {
  const m = hex.trim().match(/^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i)
  if (!m) return [0, 0, 0]
  return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)]
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    t[n] = c >>> 0
  }
  return t
})()

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length)
  const dv = new DataView(out.buffer)
  dv.setUint32(0, data.length)
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i)
  out.set(data, 8)
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)))
  return out
}

/** Encode an RGBA pixel buffer as a PNG (lossless, transparent background). */
export function encodeRgbaPng(rgba: Uint8Array, width: number, height: number): Uint8Array {
  const stride = width * 4
  const raw = new Uint8Array((stride + 1) * height)
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0 // filter type 0 (None)
    raw.set(rgba.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1)
  }
  const ihdr = new Uint8Array(13)
  const dv = new DataView(ihdr.buffer)
  dv.setUint32(0, width)
  dv.setUint32(4, height)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // RGBA
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
  const c1 = pngChunk('IHDR', ihdr)
  const c2 = pngChunk('IDAT', zlibSync(raw, { level: 6 }))
  const c3 = pngChunk('IEND', new Uint8Array(0))
  const out = new Uint8Array(sig.length + c1.length + c2.length + c3.length)
  let o = 0
  for (const p of [sig, c1, c2, c3]) {
    out.set(p, o)
    o += p.length
  }
  return out
}

/**
 * Downsample a 1-bit PDF ImageMask (0 = painted, 1 = transparent) to a transparent PNG tinted
 * with `hexColor` and `alpha`, without allocating a full-resolution RGBA canvas.
 */
export function maskToTransparentPng(
  maskData: Uint8Array,
  srcW: number,
  srcH: number,
  maxSide: number,
  hexColor: string,
  alpha: number,
): Uint8Array {
  const { rgba, width, height } = maskToTransparentRgba(maskData, srcW, srcH, maxSide, hexColor, alpha)
  return encodeRgbaPng(rgba, width, height)
}

/** maskToTransparentPng without the PNG step: the tinted RGBA pixels. */
export function maskToTransparentRgba(
  maskData: Uint8Array,
  srcW: number,
  srcH: number,
  maxSide: number,
  hexColor: string,
  alpha: number,
  flip?: { flipX?: boolean; flipY?: boolean },
): { rgba: Uint8Array; width: number; height: number } {
  const scale = Math.min(1, maxSide / Math.max(srcW, srcH))
  const dstW = Math.max(1, Math.round(srcW * scale))
  const dstH = Math.max(1, Math.round(srcH * scale))
  const rowBytes = (srcW + 7) >> 3
  const [r, g, b] = parseHexRgb(hexColor)
  const clampedA = Math.max(0, Math.min(1, Number.isFinite(alpha) ? alpha : 1))
  const rgba = new Uint8Array(dstW * dstH * 4)

  for (let dy = 0; dy < dstH; dy++) {
    const sy0 = Math.floor((dy * srcH) / dstH)
    const sy1 = Math.max(sy0 + 1, Math.floor(((dy + 1) * srcH) / dstH))
    // Sample up to 6 rows/cols per output pixel so huge 130MP masks stay fast (<30ms) while preserving crispness
    const yStep = Math.max(1, Math.floor((sy1 - sy0) / 6))
    for (let dx = 0; dx < dstW; dx++) {
      const sx0 = Math.floor((dx * srcW) / dstW)
      const sx1 = Math.max(sx0 + 1, Math.floor(((dx + 1) * srcW) / dstW))
      const xStep = Math.max(1, Math.floor((sx1 - sx0) / 6))
      let painted = 0
      let total = 0
      for (let sy = sy0; sy < sy1; sy += yStep) {
        const rowOff = sy * rowBytes
        for (let sx = sx0; sx < sx1; sx += xStep) {
          const byte = maskData[rowOff + (sx >> 3)]
          // PDF 1bpp ImageMask: 0 bit = painted, 1 bit = transparent
          if (((byte >> (7 - (sx & 7))) & 1) === 0) painted++
          total++
        }
      }
      if (painted > 0 && total > 0) {
        // Boost thin-stroke coverage slightly so delicate line art stays legible when downsampled
        const cov = Math.min(1, (painted / total) * 1.35)
        const a = Math.round(cov * clampedA * 255)
        if (a > 0) {
          const outX = flip?.flipX ? dstW - 1 - dx : dx
          const outY = flip?.flipY ? dstH - 1 - dy : dy
          const i = (outY * dstW + outX) * 4
          rgba[i] = r
          rgba[i + 1] = g
          rgba[i + 2] = b
          rgba[i + 3] = a
        }
      }
    }
  }
  return { rgba, width: dstW, height: dstH }
}

/**
 * Tint mask pixels that a browser pdf.js build hands over as an ImageBitmap (painted = opaque, unpainted = transparent),
 * already scaled down: the source alpha is the coverage, boosted like the 1-bit path so thin strokes stay visible.
 */
export function tintMaskRgba(
  src: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  hexColor: string,
  alpha: number,
  flip?: { flipX?: boolean; flipY?: boolean },
): Uint8Array {
  const [r, g, b] = parseHexRgb(hexColor)
  const k = Math.max(0, Math.min(1, Number.isFinite(alpha) ? alpha : 1))
  const out = new Uint8Array(width * height * 4)
  for (let dy = 0; dy < height; dy++) {
    for (let dx = 0; dx < width; dx++) {
      const i = dy * width + dx
      const cov = Math.min(1, (src[i * 4 + 3] / 255) * 1.35)
      const a = Math.round(cov * k * 255)
      if (a > 0) {
        const outX = flip?.flipX ? width - 1 - dx : dx
        const outY = flip?.flipY ? height - 1 - dy : dy
        const o = (outY * width + outX) * 4
        out[o] = r
        out[o + 1] = g
        out[o + 2] = b
        out[o + 3] = a
      }
    }
  }
  return out
}

/**
 * Cut a page frame (corner art joined by thin edge lines) into a top band, a plain middle band that holds only the
 * side lines (repeatable down the page), and a bottom band. A plain row has ink only within the outer 4% on each side.
 * Returns null when the art has no such plain run (not a frame), so the caller keeps the single image.
 */
export function frameSlices(rgba: Uint8Array, width: number, height: number): FrameSlices | null {
  const edge = Math.max(1, Math.round(width * 0.04))
  const plain: boolean[] = []
  for (let y = 0; y < height; y++) {
    let inner = 0
    let side = 0
    for (let x = 0; x < width; x++) {
      if (rgba[(y * width + x) * 4 + 3] <= 20) continue
      if (x < edge || x >= width - edge) side++
      else inner++
    }
    plain.push(inner === 0 && side > 0)
  }
  // the longest run of plain rows is the space between the top and bottom art
  let best = [0, 0]
  for (let y = 0, start = -1; y <= height; y++) {
    if (y < height && plain[y]) {
      if (start < 0) start = y
    } else if (start >= 0) {
      if (y - start > best[1] - best[0]) best = [start, y]
      start = -1
    }
  }
  const [y0, y1] = best
  if (y1 - y0 < height * 0.25 || y0 < height * 0.03 || height - y1 < height * 0.03) return null
  const midH = Math.min(8, y1 - y0)
  const band = (a: number, b: number) => ({ png: encodeRgbaPng(rgba.subarray(a * width * 4, b * width * 4), width, b - a), height: b - a })
  return { width, top: band(0, y0), mid: band(y0, y0 + midH), bottom: band(y1, height) }
}

/**
 * Decode a frame mask while its page is open: the 1-bit data (node pdf.js) or the ImageBitmap (browser pdf.js, which
 * holds no raw data) becomes a tinted transparent PNG plus its three-band cut. Null when nothing can be decoded.
 */
export async function decodeFrameMask(
  obj: { width?: number; height?: number; data?: Uint8Array | null; bitmap?: unknown } | null,
  m: { color: string; alpha: number; flipX?: boolean; flipY?: boolean },
  raster: Raster,
  maxSide = 900,
): Promise<{ png: Uint8Array; slices: FrameSlices | null } | null> {
  if (!obj?.width || !obj.height) return null
  const flip = m.flipX || m.flipY ? { flipX: m.flipX, flipY: m.flipY } : undefined
  let px: { rgba: Uint8Array; width: number; height: number } | null = null
  if (obj.data) px = maskToTransparentRgba(obj.data, obj.width, obj.height, maxSide, m.color, m.alpha, flip)
  else if (obj.bitmap && raster.pixels) {
    const p = await raster.pixels(obj, maxSide).catch(() => null)
    if (p) px = { rgba: tintMaskRgba(p.data, p.width, p.height, m.color, m.alpha, flip), width: p.width, height: p.height }
  }
  if (!px) return null
  return { png: encodeRgbaPng(px.rgba, px.width, px.height), slices: frameSlices(px.rgba, px.width, px.height) }
}

function overlaps(a: Box, b: Box, pad = 2): boolean {
  return a.x0 < b.x1 + pad && a.x1 > b.x0 - pad && a.y0 < b.y1 + pad && a.y1 > b.y0 - pad
}

/**
 * Cluster PDF vector path drawings into coherent artwork regions (excluding crop marks outside
 * the page view, text overlaps, and raster overlaps), and classify each region as meaningful
 * artwork (e.g. a centred publisher logo on a title page) or decorative (corner/edge art).
 */
export function detectVectorRegions(
  drawings: Box[],
  lines: Box[],
  images: Box[],
  pageWidth: number,
  pageHeight: number,
  opts: { vx0?: number; isTitlePage?: boolean } = {},
): VectorRegion[] {
  const vx0 = opts.vx0 ?? 0
  const vx1 = vx0 + pageWidth
  const usable = drawings.filter(
    (d) =>
      d.x0 >= vx0 + 4 &&
      d.x1 <= vx1 - 4 &&
      d.y0 >= 4 &&
      d.y1 <= pageHeight - 4 &&
      d.x1 - d.x0 < pageWidth * 0.85 &&
      d.y1 - d.y0 < pageHeight * 0.6 &&
      !lines.some((l) => overlaps(d, l, 2)) &&
      !images.some((im) => overlaps(d, im, 2)),
  )
  if (!usable.length) return []

  // Single-linkage clustering within 14pt
  const gap = 14
  const parent = usable.map((_, i) => i)
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])))
  const union = (a: number, b: number) => {
    const ra = find(a)
    const rb = find(b)
    if (ra !== rb) parent[ra] = rb
  }
  for (let i = 0; i < usable.length; i++) {
    for (let j = i + 1; j < usable.length; j++) {
      if (overlaps(usable[i], usable[j], gap)) union(i, j)
    }
  }

  const groups = new Map<number, Box[]>()
  for (let i = 0; i < usable.length; i++) {
    const r = find(i)
    ;(groups.get(r) ?? (groups.set(r, []), groups.get(r)!)).push(usable[i])
  }

  const pageMidX = vx0 + pageWidth / 2
  const out: VectorRegion[] = []
  for (const g of groups.values()) {
    const x0 = Math.min(...g.map((b) => b.x0))
    const y0 = Math.min(...g.map((b) => b.y0))
    const x1 = Math.max(...g.map((b) => b.x1))
    const y1 = Math.max(...g.map((b) => b.y1))
    const w = x1 - x0
    const h = y1 - y0
    if (w < 15 || h < 15 || w > pageWidth * 0.85 || h > pageHeight * 0.5) continue
    if (g.length < 3 && (w < 20 || h < 15)) continue
    const midX = (x0 + x1) / 2
    const nearCenter = Math.abs(midX - pageMidX) <= pageWidth * 0.25
    const inCorner = (x0 - vx0 < pageWidth * 0.18 || vx1 - x1 < pageWidth * 0.18) && (y0 < pageHeight * 0.2 || y1 > pageHeight * 0.8)
    const kind: 'decoration' | 'meaningful' = opts.isTitlePage && nearCenter && !inCorner ? 'meaningful' : 'decoration'
    out.push({ x0, y0, x1, y1, count: g.length, kind })
  }
  return out.sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0)
}
