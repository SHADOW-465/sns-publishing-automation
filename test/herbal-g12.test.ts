// Symbol footnotes (*, †, ‡, §) at the foot of a page link to their same-size call in the body and keep the paragraph unbroken.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { htmlOf } from './herbal-helper.ts'

test('body MCs* plus foot *Note under a short rule gives a note link and footnote div, and keeps body paragraph intact', async () => {
  const h = await htmlOf((add, f) => {
    const p1 = add()
    p1.drawText('The abbreviation MCs* can refer to two different things in biology', { x: 60, y: 500, size: 11, font: f.serif })
    p1.drawText('and this sentence continues across to the next page without', { x: 60, y: 487, size: 11, font: f.serif })
    // short rule + 9pt asterisk footnote in bottom 30%
    p1.drawLine({ start: { x: 60, y: 110 }, end: { x: 140, y: 110 }, thickness: 0.5 })
    p1.drawText('*Unfortunately, MCs can refer to both mineralocorticoids and mast cells.', { x: 60, y: 95, size: 9, font: f.serif })
    const p2 = add()
    p2.drawText('breaking the paragraph when the footnote is extracted.', { x: 60, y: 500, size: 11, font: f.serif })
  })
  assert.match(h, /MCs<sup><a[^>]*epub:type="noteref"[^>]*>\*<\/a><\/sup> can refer/)
  assert.match(h, /<div epub:type="footnote"[^>]*>\s*<p class="Nota-al-pie"><a[^>]*role="doc-backlink">\*<\/a> Unfortunately, MCs can refer/)
  assert.match(h, /without <span[^>]*pagebreak[^>]*\/>breaking the paragraph/)
})
