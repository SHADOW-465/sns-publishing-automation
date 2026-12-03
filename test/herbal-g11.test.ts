// Ruled tables without outer verticals and borderless 2-column grids become HTML <table>.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { detectTables } from '../src/engine/pdf/tables.ts'
import type { Line } from '../src/engine/pdf/layout.ts'
import { htmlOf } from './herbal-helper.ts'

const mkLine = (text: string, x0: number, x1: number, y: number, size = 10): Line => ({
  y, base: y + size, x0, x1, size, font: 'Times', text, marker: false,
  runs: [{ text, x0, x1, size, font: 'Times', bold: false, italic: false }],
})

test('a 3-row 2-column borderless grid on a body page is detected as a 3x2 table', () => {
  const lines: Line[] = [
    mkLine('Full-width body paragraph line above the borderless table.', 60, 380, 50, 12),
    mkLine('10 minutes', 100, 160, 80, 10), mkLine('Sweating out toxins.', 200, 310, 80, 10),
    mkLine('15 minutes', 100, 160, 95, 10), mkLine('Increased white blood cells.', 200, 340, 95, 10),
    mkLine('30 minutes', 100, 160, 110, 10), mkLine('Optimal heat shock response.', 200, 350, 110, 10),
    mkLine('Full-width body paragraph line below the borderless table.', 60, 380, 145, 12),
  ]
  const tbls = detectTables({ width: 450, height: 600, lines })
  assert.equal(tbls.length, 1)
  assert.equal(tbls[0].rows.length - 1, 3)
  assert.equal(tbls[0].cols.length - 1, 2)
  assert.equal(tbls[0].cells.length, 6)
})

test('a ruled table with horizontal rules and one internal vertical rule (no outer verticals) becomes <table>', async () => {
  const h = await htmlOf((add, f) => {
    const p = add()
    const ys = [500, 460, 420, 380]
    for (const y of ys) p.drawLine({ start: { x: 60, y }, end: { x: 340, y }, thickness: 0.5 })
    p.drawLine({ start: { x: 160, y: 500 }, end: { x: 160, y: 380 }, thickness: 0.5 })
    const rows = [
      ['Adrenaline', 'Fight-or-flight reactions through nerves.'],
      ['Mineralocorticoid', 'Pro-inflammatory hormone response.'],
      ['Glucocorticoid', 'Anti-inflammatory adaptive hormone.'],
    ]
    rows.forEach(([a, b], i) => {
      p.drawText(a, { x: 68, y: 482 - i * 40, size: 10, font: f.bold })
      p.drawText(b, { x: 168, y: 482 - i * 40, size: 10, font: f.serif })
    })
  })
  assert.match(h, /<table class="tbl"/)
  assert.match(h, /Adrenaline[\s\S]*Fight-or-flight reactions/)
})
