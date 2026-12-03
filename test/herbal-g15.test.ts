// Index: locator-only turnover lines join the previous entry; chapter opener pages keep their pagebreak anchor; Index heading is centred against the full page.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { htmlOf } from './herbal-helper.ts'

test('chapter opener keeps its page-1 anchor inside h1 and index locator turnover joins previous entry', async () => {
  const h = await htmlOf((add, f) => {
    const p = add()
    p.drawText('Index', { x: 165, y: 540, size: 24, font: f.bold })
    // 2-column index spanning x=60..340 (midpoint 200)
    p.drawText('aconite (Aconitum napellus),', { x: 60, y: 500, size: 10, font: f.serif })
    p.drawText('1, 3', { x: 78, y: 487, size: 10, font: f.serif })
    p.drawText('agrimony, 2', { x: 60, y: 474, size: 10, font: f.serif })
    p.drawText('burdock root (Arctium lappa), 4', { x: 220, y: 500, size: 10, font: f.serif })
    p.drawText('comfrey leaf (Symphytum), 5', { x: 220, y: 487, size: 10, font: f.serif })
  })
  assert.match(h, /<h1[^>]*>[\s\S]*id="page-1"[\s\S]*<\/h1>/)
  assert.match(h, /<h1[^>]*al-center[^>]*>(?:<strong>)?Index/)
  assert.match(h, /<p class="Index1">aconite \(Aconitum napellus\), <a href="chapter01\.xhtml#page-1">1<\/a>, <a href="chapter01\.xhtml#page-3">3<\/a><\/p>/)
})
