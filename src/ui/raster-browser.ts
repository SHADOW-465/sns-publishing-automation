// Browser implementation of Raster: OffscreenCanvas (works in the desktop shell too).
import { toRGBA, type Raster } from '../engine/pdf/raster.ts'
import { settings } from '../engine/settings.ts'

const jpeg = async (c: OffscreenCanvas, q: number) => new Uint8Array(await (await c.convertToBlob({ type: 'image/jpeg', quality: q })).arrayBuffer())
const quality = () => Math.min(0.95, Math.max(0.4, settings().imageJpegQuality / 100))

export const browserRaster: Raster = {
  async image(obj, crop, maxSide, alpha) {
    const o = obj as { width: number; height: number; kind?: number; data?: Uint8Array; bitmap?: ImageBitmap }
    let src: CanvasImageSource
    let w = o.width
    let h = o.height
    if (o.bitmap) src = o.bitmap
    else if (typeof ImageBitmap !== 'undefined' && obj instanceof ImageBitmap) (src = obj), (w = obj.width), (h = obj.height)
    else {
      const rgba = toRGBA(o)
      if (!rgba) return null
      const full = new OffscreenCanvas(w, h)
      full.getContext('2d')!.putImageData(new ImageData(rgba as Uint8ClampedArray<ArrayBuffer>, w, h), 0, 0)
      src = full
    }
    const sx = crop.l * w
    const sy = crop.t * h
    const sw = (crop.r - crop.l) * w
    const sh = (crop.b - crop.t) * h
    const k = Math.min(1, maxSide / Math.max(sw, sh))
    const out = new OffscreenCanvas(Math.max(1, Math.round(sw * k)), Math.max(1, Math.round(sh * k)))
    const ctx = out.getContext('2d')!
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, out.width, out.height)
    if (alpha !== undefined && alpha < 0.99) ctx.globalAlpha = Math.max(0, Math.min(1, alpha))
    ctx.drawImage(src, sx, sy, sw, sh, 0, 0, out.width, out.height)
    return jpeg(out, quality())
  },
  async page(page, height, rect, format) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const p = page as any
    const vp1 = p.getViewport({ scale: 1 })
    const box = rect ?? { x0: 0, y0: 0, x1: vp1.width, y1: vp1.height }
    const scale = height / (box.y1 - box.y0)
    const vp = p.getViewport({ scale })
    const canvas = new OffscreenCanvas(Math.round(vp.width), Math.round(vp.height))
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    // 'print' intent: display rendering waits for animation frames, which stall in background windows
    await p.render({ canvasContext: ctx, viewport: vp, canvas, intent: 'print' }).promise
    const out = new OffscreenCanvas(Math.round((box.x1 - box.x0) * scale), Math.round(height))
    out.getContext('2d')!.drawImage(canvas, box.x0 * scale, box.y0 * scale, out.width, out.height, 0, 0, out.width, out.height)
    return format === 'png' ? new Uint8Array(await (await out.convertToBlob({ type: 'image/png' })).arrayBuffer()) : jpeg(out, quality())
  },
  async pixels(obj, maxSide) {
    const o = obj as { width: number; height: number; bitmap?: ImageBitmap }
    if (!o?.bitmap) return null
    const k = Math.min(1, maxSide / Math.max(o.width, o.height))
    const w = Math.max(1, Math.round(o.width * k))
    const h = Math.max(1, Math.round(o.height * k))
    const c = new OffscreenCanvas(w, h)
    const ctx = c.getContext('2d')!
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(o.bitmap, 0, 0, w, h)
    return { width: w, height: h, data: ctx.getImageData(0, 0, w, h).data }
  },
  async decode(bytes) {
    const copy = new Uint8Array(bytes.byteLength)
    copy.set(bytes)
    const bmp = await createImageBitmap(new Blob([copy]))
    try {
      const c = new OffscreenCanvas(bmp.width, bmp.height)
      const ctx = c.getContext('2d')!
      ctx.drawImage(bmp, 0, 0)
      const { data } = ctx.getImageData(0, 0, bmp.width, bmp.height)
      return { width: bmp.width, height: bmp.height, data }
    } finally {
      bmp.close()
    }
  },
}
