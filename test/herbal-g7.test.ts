// A short line in a face of its own with space above is a subhead; a thin rule under a run underlines it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { htmlOf } from './herbal-helper.ts'

test('a rule as wide as a run gives span.ul', async () => {
  const h = await htmlOf((add, f) => {
    const p = add()
    const w = f.serif.widthOfTextAtSize('only this part', 11)
    p.drawText('The word', { x: 60, y: 480, size: 11, font: f.serif })
    const x0 = 60 + f.serif.widthOfTextAtSize('The word ', 11)
    p.drawText('only this part', { x: x0, y: 480, size: 11, font: f.serif })
    p.drawLine({ start: { x: x0, y: 478 }, end: { x: x0 + w, y: 478 }, thickness: 0.5 })
    p.drawText('is underlined in the print and the next words go on.', { x: x0 + w + 4, y: 480, size: 11, font: f.serif })
    for (let i = 1; i < 6; i++) p.drawText('the work of the field and the people who lived there shaped the history', { x: 60, y: 480 - i * 13, size: 11, font: f.serif })
  })
  assert.match(h, /<span class="ul">only this part<\/span>/)
})

test('a row rule under a cell whose text nearly fills it is a table rule, not an underline (Immune Herbal p. 258)', async () => {
  const h = await htmlOf((add, f) => {
    const p = add()
    for (let i = 0; i < 6; i++) p.drawText('the work of the field and the people who lived there shaped the history', { x: 60, y: 600 - i * 13, size: 11, font: f.serif })
    // one line of text with a rule just under it that runs 20 pt past the text on the right, as a table's row rule does
    const t = 'flushing, bone pain, brain fog, cramping'
    const w = f.serif.widthOfTextAtSize(t, 9)
    p.drawText(t, { x: 200, y: 480, size: 9, font: f.serif })
    p.drawLine({ start: { x: 198, y: 477 }, end: { x: 200 + w + 20, y: 477 }, thickness: 0.4 })
    for (let i = 1; i < 6; i++) p.drawText('the work of the field and the people who lived there shaped the history', { x: 60, y: 470 - i * 13, size: 11, font: f.serif })
  })
  assert.match(h, /flushing, bone pain, brain fog, cramping/)
  assert.doesNotMatch(h, /<span class="ul">[^<]*cramping/)
})

test('single short lines in another face, with a gap above, become subheads', async () => {
  const h = await htmlOf((add, f) => {
    for (let pg = 0; pg < 4; pg++) {
      const p = add()
      const n = 5 + pg * 3 // a different place on every page, or it is read as a running head
      for (let i = 0; i < n; i++) p.drawText('the work of the field and the people who lived there shaped the history', { x: 60, y: 480 - i * 13, size: 11, font: f.serif })
      p.drawText('Preparation', { x: 60, y: 480 - n * 13 - 14, size: 10.5, font: f.sans })
      for (let i = 0; i < 12 - pg; i++) p.drawText('the work of the field and the people who lived there shaped the history', { x: 60, y: 480 - n * 13 - 28 - i * 13, size: 11, font: f.serif })
    }
  })
  assert.match(h, /<h[234][^>]*>Preparation<\/h[234]>/)
})
