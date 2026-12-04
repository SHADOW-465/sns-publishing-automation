// Inset blocks: smaller-size inset quotes become blockquote.extract (with internal paragraph indents preserved); hang blocks with bold run-in emit p.hang.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { PDFFont } from 'pdf-lib'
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

const W = 'a patient came in with a long story about the field and the people who lived there and what they did'.split(' ')
const fill = (font: PDFFont, size: number, w: number, end = '') => { let s = ''; for (let i = 0; ; i++) { const n = (s ? s + ' ' : '') + W[i % W.length]; if (font.widthOfTextAtSize(n + end, size) > w) return s + end; s = n } }

test('a deeper-indented paragraph inside a hang block stays in the block (p.hang-cont), not a block quote', async () => {
  const h = await htmlOf((add, f) => {
    const b = add() // indented body paragraphs, so the book has a first-line step
    for (let l = 0; l < 30; l++) b.drawText(fill(f.serif, 11, l % 5 === 0 ? 262 : 280, l % 5 === 4 ? '.' : ''), { x: l % 5 === 0 ? 78 : 60, y: 520 - l * 13, size: 11, font: f.serif })
    const p = add()
    p.drawText(fill(f.serif, 11, 280, '.'), { x: 60, y: 520, size: 11, font: f.serif })
    p.drawText('Case History.', { x: 60, y: 494, size: 11, font: f.bold })
    p.drawText(fill(f.serif, 11, 340 - 132), { x: 132, y: 494, size: 11, font: f.serif })
    p.drawText(fill(f.serif, 11, 262), { x: 78, y: 481, size: 11, font: f.serif })
    p.drawText(fill(f.serif, 11, 150, '.'), { x: 78, y: 468, size: 11, font: f.serif })
    p.drawText('Second ' + fill(f.serif, 11, 200), { x: 96, y: 455, size: 11, font: f.serif })
    p.drawText(fill(f.serif, 11, 120, '.'), { x: 78, y: 442, size: 11, font: f.serif })
  })
  assert.match(h, /<p class="hang[^"]*"><strong>Case History\.<\/strong>/)
  assert.match(h, /<p class="hang-cont">Second /)
  assert.doesNotMatch(h, /<blockquote/)
})