// Beside a picture the lines are shorter: a sentence end there is not a paragraph end.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { htmlOf } from './herbal-helper.ts'

test('narrowed lines do not break at a sentence end when the next line is flush', async () => {
  const h = await htmlOf((add, f) => {
    const p = add()
    // a page of full-width lines, then 8 lines set in 60% of the measure (beside a picture) where two of them end a sentence
    const full = 'the work of the field and the people who lived there shaped the history of the place for'
    for (let i = 0; i < 6; i++) p.drawText(full, { x: 60, y: 520 - i * 13, size: 11, font: f.serif })
    const narrow = ['the people of the valley knew the plants well.', 'Every spring they went out into the hills and', 'gathered what they needed for the year ahead.', 'Nothing was wasted and nothing was sold far away', 'from the valley where it grew in the wet soil.', 'The old women taught the girls how to find them', 'and how to dry them in the sun without loss of', 'strength before the long dark winter set in again']
    narrow.forEach((t, i) => p.drawText(t, { x: 60, y: 400 - i * 13, size: 11, font: f.serif }))
  })
  assert.match(h, /well\. Every spring/)
  assert.match(h, /year ahead\. Nothing was wasted/)
})
