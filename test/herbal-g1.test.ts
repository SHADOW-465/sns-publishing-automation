// A small piece drawn below or above the baseline in mid-line goes back into its line as <sub> / <sup>.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { htmlOf } from './herbal-helper.ts'

test('a lowered 7 pt piece becomes <sub>, a raised one <sup>, in place', async () => {
  const h = await htmlOf((add, f) => {
    const p = add()
    const w = (t: string, s = 11) => f.serif.widthOfTextAtSize(t, s)
    let x = 60
    for (const [t, dy, s] of [['the gas CO', 0, 11], ['2', -3.5, 7], [' is made and the unit M', 0, 11], ['pro', 4.5, 7], [' stays in the cell.', 0, 11]] as [string, number, number][]) {
      p.drawText(t, { x, y: 480 + dy, size: s, font: f.serif })
      x += w(t, s)
    }
    p.drawText('and then the next line follows on after that one.', { x: 60, y: 467, size: 11, font: f.serif })
  })
  assert.match(h, /CO<sub>2<\/sub> is made/)
  assert.match(h, /M<sup>pro<\/sup> stays/)
})
