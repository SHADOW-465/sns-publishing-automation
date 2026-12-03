// Stepped outlines become nested ul.outline (no bullets); parenthesised numbered items with turnovers become ol.num.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { htmlOf } from './herbal-helper.ts'

test('three stepped lines at x 78/114/150 become a 3-level nested ul.outline with no bullets', async () => {
  const h = await htmlOf((add, f) => {
    const p = add()
    p.drawText('Immune Cells', { x: 78, y: 500, size: 11, font: f.serif })
    p.drawText('Phagocytes', { x: 114, y: 487, size: 11, font: f.serif })
    p.drawText('Macrophages', { x: 150, y: 474, size: 11, font: f.serif })
    p.drawText('Dendritic Cells', { x: 150, y: 461, size: 11, font: f.serif })
    p.drawText('Back to normal body text at the left margin of the page.', { x: 60, y: 430, size: 11, font: f.serif })
  })
  assert.match(h, /<ul class="outline">[\s\S]*<li>(?:<span[^>]*\/>)?Immune Cells\n<ul>\n<li>Phagocytes\n<ul>\n<li>Macrophages<\/li>\n<li>Dendritic Cells<\/li>\n<\/ul>\n<\/li>\n<\/ul>\n<\/li>\n<\/ul>/)
})

test('parenthesised numbered items with hanging turnover become ol.num and end at flush body', async () => {
  const h = await htmlOf((add, f) => {
    const p = add()
    p.drawText('(1) First item text that wraps onto the next line', { x: 78, y: 500, size: 11, font: f.serif })
    p.drawText('continuing under the text edge of the first item.', { x: 96, y: 487, size: 11, font: f.serif })
    p.drawText('(2) Second item text on a single line.', { x: 78, y: 474, size: 11, font: f.serif })
    p.drawText('Body paragraph resumes flush at the column margin.', { x: 60, y: 448, size: 11, font: f.serif })
  })
  assert.match(h, /<ol class="num">\n<li>(?:<span[^>]*\/>)?\(1\) First item text that wraps onto the next line continuing under the text edge of the first item\.<\/li>\n<li>\(2\) Second item text on a single line\.<\/li>\n<\/ol>/)
  assert.match(h, /<\/ol>\n<p class="noindent[^"]*">Body paragraph resumes/)
})
