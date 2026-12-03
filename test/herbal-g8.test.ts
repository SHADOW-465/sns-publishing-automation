// Vertical spacing from print: heading margins come from measured gaps, and blank lines between body paragraphs emit space-before.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { epubOf } from './herbal-helper.ts'

const LINE = 'the work of the field and the people who lived there shaped the history'

test('subhead margin-top and margin-bottom reflect print gaps and blank lines add space-before', async () => {
  const { html, css } = await epubOf((add, f) => {
    for (let pg = 0; pg < 3; pg++) {
      const p = add()
      const n = 5 + pg * 2
      for (let i = 0; i < n; i++) p.drawText(LINE, { x: 60, y: 500 - i * 13, size: 11, font: f.serif })
      const subY = 500 - (n - 1) * 13 - 39 // 3*lead = 2 blank lines above
      p.drawText('Section Heading', { x: 60, y: subY, size: 13, font: f.bold })
      p.drawText('First line right under the heading with no blank line.', { x: 60, y: subY - 13, size: 11, font: f.serif })
      p.drawText('Second line of that paragraph continues right below it.', { x: 60, y: subY - 26, size: 11, font: f.serif })
      // blank line (>= 1.8 * lead = 26pt) before next paragraph
      p.drawText('Paragraph after a blank line in the print book.', { x: 60, y: subY - 52, size: 11, font: f.serif })
    }
  })
  // 2*lead = 26pt / 13pt = 2em top; 0 extra bottom (expanded by CSS normalizer)
  assert.match(css, /h1\.subhead, h2\.subhead[\s\S]*?margin-top:(1\.9|2|2\.1)em;[\s\S]*?margin-bottom:0;/)
  assert.match(css, /p\.space-before[\s\S]*?margin-top:1em;/)
  assert.match(html, /<p class="noindent space-before">Paragraph after a blank line/)
})
