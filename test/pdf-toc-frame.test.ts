import { test } from 'node:test'
import assert from 'node:assert/strict'
import { decodeFrameMask, frameSlices, tintMaskRgba } from '../src/engine/pdf/decor.ts'
import type { Raster } from '../src/engine/pdf/raster.ts'

// a 100 x 200 frame: corner art in the top and bottom 30 rows, a 1px side line on both edges in between
function frameRgba(w = 100, h = 200): Uint8Array {
  const px = new Uint8Array(w * h * 4)
  const ink = (x: number, y: number) => (px[(y * w + x) * 4 + 3] = 255)
  for (let y = 0; y < h; y++) {
    ink(0, y)
    ink(w - 1, y)
    if (y < 30 || y >= h - 30) for (let x = 10; x < 30; x++) ink(x, y)
  }
  return px
}

test('frameSlices cuts a page frame into top art, repeatable side lines and bottom art', () => {
  const s = frameSlices(frameRgba(), 100, 200)
  assert.ok(s)
  assert.equal(s.width, 100)
  assert.equal(s.top.height, 30)
  assert.equal(s.bottom.height, 30)
  assert.ok(s.mid.height >= 1 && s.mid.height <= 8)
  for (const b of [s.top, s.mid, s.bottom]) assert.deepEqual([...b.png.subarray(1, 4)], [80, 78, 71]) // PNG
})

test('frameSlices returns null for art that is not a frame (ink across the middle)', () => {
  const w = 100
  const h = 200
  const px = new Uint8Array(w * h * 4)
  for (let y = 0; y < h; y++) px[(y * w + 50) * 4 + 3] = 255
  assert.equal(frameSlices(px, w, h), null)
})

test('decodeFrameMask decodes a browser ImageBitmap mask through raster.pixels and tints it', async () => {
  const src = frameRgba()
  const raster = {
    pixels: async () => ({ width: 100, height: 200, data: new Uint8ClampedArray(src) }),
  } as unknown as Raster
  const dec = await decodeFrameMask({ width: 9383, height: 14187, data: null, bitmap: {} }, { color: '#808080', alpha: 1 }, raster)
  assert.ok(dec, 'a bitmap-only mask (no raw data) still yields the frame')
  assert.ok(dec.slices)
  const t = tintMaskRgba(src, 100, 200, '#808080', 0.5)
  assert.deepEqual([...t.subarray(0, 4)], [128, 128, 128, 128])
})

test('decodeFrameMask still decodes 1-bit mask data (node pdf.js)', async () => {
  // 16 x 16 mask, 0 bits = painted: paint everything
  const dec = await decodeFrameMask({ width: 16, height: 16, data: new Uint8Array(32) }, { color: '#000000', alpha: 1 }, {} as Raster)
  assert.ok(dec?.png.length)
})
