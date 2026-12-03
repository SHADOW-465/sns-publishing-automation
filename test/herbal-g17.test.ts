// A line that ends in a dash runs into the next line with no space.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { htmlOf } from './herbal-helper.ts'

test('a— + b gives a—b across a line break', async () => {
  const h = await htmlOf((add, f) => {
    const p = add()
    ;['it depends on the experience—', 'depending on the case of the patient.'].forEach((t, i) => p.drawText(t, { x: 60, y: 480 - i * 13, size: 11, font: f.serif }))
  })
  assert.match(h, /experience—depending/)
})
