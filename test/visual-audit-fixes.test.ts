import { test } from 'node:test'
import assert from 'node:assert/strict'
import { maskToTransparentRgba } from '../src/engine/pdf/decor.ts'
import { detectTables } from '../src/engine/pdf/tables.ts'
import { frontParas } from '../src/engine/pdfepub/frontpage.ts'
import type { Line } from '../src/engine/pdf/layout.ts'
import type { PLine } from '../src/engine/pdfepub/analyze.ts'

const mkLine = (text: string, x0: number, x1: number, y: number, opts: { size?: number; bold?: boolean } = {}): Line => {
  const size = opts.size ?? 10
  return {
    y,
    base: y + size,
    x0,
    x1,
    size,
    font: opts.bold ? 'Times-Bold' : 'Times',
    text,
    marker: false,
    runs: [{ text, x0, x1, size, font: opts.bold ? 'Times-Bold' : 'Times', bold: !!opts.bold, italic: false }],
  }
}

test('maskToTransparentRgba honors flipX when mirroring horizontally', () => {
  // 2x1 1bpp ImageMask: pixel 0 = painted (0 bit), pixel 1 = transparent (1 bit) -> byte 0b01111111 = 0x7f
  const mask = new Uint8Array([0x7f])
  const plain = maskToTransparentRgba(mask, 2, 1, 10, '#000000', 1)
  assert.ok(plain.rgba[3] > 0 && plain.rgba[7] === 0)
  const flipped = maskToTransparentRgba(mask, 2, 1, 10, '#000000', 1, { flipX: true })
  assert.ok(flipped.rgba[3] === 0 && flipped.rgba[7] > 0)
})

test('frontParas merges consecutive right-aligned attribution lines sharing the right margin', () => {
  const lines: PLine[] = [
    { ...mkLine('“First long praise paragraph line one fills column width.', 60, 400, 80, { size: 10 }), key: 'k', page: 0, col: 0 },
    { ...mkLine('Second long praise paragraph line two fills column width.', 60, 400, 95, { size: 10 }), key: 'k', page: 0, col: 0 },
    { ...mkLine('Final short closing line of praise.”', 60, 210, 110, { size: 10 }), key: 'k', page: 0, col: 0 },
    { ...mkLine('Brigitte Mars, AHG, author of Natural Remedies', 170, 400, 130, { size: 9 }), key: 'k2', page: 0, col: 0 },
    { ...mkLine('and The Sexual Herbal', 290, 400, 143, { size: 9 }), key: 'k2', page: 0, col: 0 },
  ]
  const paras = frontParas(lines)
  assert.equal(paras.length, 2)
  assert.equal(paras[1].align, 'right')
  assert.equal(paras[1].lines.length, 2)
})

test('borderless alternating bold/plain grid marks borderless:true and head:false', () => {
  const lines: Line[] = [
    mkLine('Full-width body paragraph line above the grid.', 60, 400, 50, { size: 11 }),
    mkLine('Innate immune system:', 60, 180, 90, { bold: true }),
    mkLine('Humoral immunity:', 240, 350, 90, { bold: true }),
    mkLine('a one-size-fits-all team', 75, 190, 106),
    mkLine('patrolling the waters', 255, 365, 106),
    mkLine('Cellular-mediated:', 60, 175, 122, { bold: true }),
    mkLine('Adaptive immune system:', 240, 380, 122, { bold: true }),
    mkLine('immune cells', 75, 145, 138),
    mkLine('specific-to-each-invader', 255, 375, 138),
    mkLine('Full-width body paragraph line below the grid.', 60, 400, 175, { size: 11 }),
  ]
  const tbls = detectTables({ width: 450, height: 600, lines })
  assert.equal(tbls.length, 1)
  assert.equal(tbls[0].borderless, true)
  assert.equal(tbls[0].head, false)
})
