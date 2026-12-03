// Inset blocks: smaller-size inset quotes become blockquote.extract (with internal paragraph indents preserved); hang blocks with bold run-in emit p.hang.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { htmlOf } from './herbal-helper.ts'

test('smaller-size inset lines become blockquote.extract and deeper internal indent starts a new extract paragraph', async () => {
  const h = await htmlOf((add, f) => {
    const p = add()
    p.drawText('The author introduced the following passage from the old book:', { x: 60, y: 500, size: 11, font: f.serif })
    // 10 pt inset quote at x=78 (body is 11 pt at x=60)
    p.drawText('First line of the smaller quoted passage set in from the left.', { x: 78, y: 474, size: 10, font: f.serif })
    p.drawText('Second line of the smaller quoted passage ends a sentence.', { x: 78, y: 461, size: 10, font: f.serif })
    // deeper indent inside extract starts a second extract paragraph
    p.drawText('Second paragraph inside the quote starts deeper in.', { x: 92, y: 448, size: 10, font: f.serif })
    p.drawText('And continues back at the extract left margin.', { x: 78, y: 435, size: 10, font: f.serif })
    // back to flush body
    p.drawText('Then the main text resumes at the normal left margin.', { x: 60, y: 410, size: 11, font: f.serif })
  })
  assert.match(h, /<blockquote class="extract">[\s\S]*First line of the smaller quoted passage[\s\S]*<\/p>\s*<p class="extractint">Second paragraph inside the quote[\s\S]*<\/blockquote>/)
  assert.match(h, /<\/blockquote>\s*<p class="noindent[^"]*">Then the main text resumes/)
})
