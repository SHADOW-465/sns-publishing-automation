// Space above / below a block (15 of the client's 76 notes on Immune Herbal): starts from the space on screen, survives a rebuild, never changes a letter.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { strToU8 } from 'fflate'
import { text, type Files } from '../src/engine/zip.ts'
import { blocksOf, parseXhtml } from '../src/engine/editor/blocks.ts'
import { nextSpace } from '../src/engine/editor/ops.ts'
import { EditorSession, replayOps } from '../src/engine/editor/session.ts'

const page = (body: string) => `<?xml version="1.0" encoding="UTF-8"?>\n<html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title></head><body>${body}</body></html>`
const book = (body = '<h2 class="a">Garlic</h2><p class="t">One two.</p><h2 class="a">Sumac</h2><p class="t">Three four.</p>'): Files => new Map([['OEBPS/c.xhtml', strToU8(page(body))]])
const at = (f: Files, i: number) => blocksOf(parseXhtml(f.get('OEBPS/c.xhtml')!))[i].getAttribute('style')

test('a click starts from the space on screen, so "more" never shrinks a heading the stylesheet already spaced', () => {
  assert.equal(nextSpace('above', 1, { own: 32, neighbour: 0, font: 16 }), 2.5)
  assert.equal(nextSpace('above', -1, { own: 32, neighbour: 0, font: 16 }), 1.5)
  assert.equal(nextSpace('below', 1, { own: 0, neighbour: 0, font: 20 }), 0.5)
  assert.equal(nextSpace('below', -1, { own: 4, neighbour: 0, font: 16 }), 0, 'never below zero')
})

test('where two blocks meet only the larger space shows: "more" goes past it, "less" says which block owns it', () => {
  assert.equal(nextSpace('above', 1, { own: 0, neighbour: 16, font: 16 }), 1.5)
  assert.throws(() => nextSpace('above', -1, { own: 0, neighbour: 16, font: 16 }), /block before.*Less space below/)
  assert.throws(() => nextSpace('below', -1, { own: 8, neighbour: 16, font: 16 }), /block after.*Less space above/)
  assert.throws(() => nextSpace('above', -1, { own: 0, neighbour: 0, font: 16 }), /no space above/)
})

test('the edit sets only that side, undoes, replays on a rebuild and keeps every letter', () => {
  const s = new EditorSession(book())
  s.apply('OEBPS/c.xhtml', 1, { type: 'space', side: 'above', em: 1.5 }, 'More space above')
  s.apply('OEBPS/c.xhtml', 1, { type: 'space', side: 'below', em: 0 }, 'Less space below')
  assert.equal(at(s.files, 1), 'margin-top: 1.5em; margin-bottom: 0', 'zero is written: it has to beat the stylesheet')
  assert.equal(at(s.files, 0), null)
  assert.deepEqual(s.verify(), { ok: true })
  const again = replayOps(book(), s.ops)
  assert.equal(again.applied, 2)
  assert.equal(text(again.files.get('OEBPS/c.xhtml')!), text(s.files.get('OEBPS/c.xhtml')!))
  s.undo()
  assert.equal(at(s.files, 1), 'margin-top: 1.5em')
})

test('Apply to similar carries the space to the same kind of block everywhere (the client\'s "(global)" notes)', async () => {
  const s = new EditorSession(book())
  s.select('OEBPS/c.xhtml', 0)
  s.apply('OEBPS/c.xhtml', 0, { type: 'space', side: 'above', em: 2 }, 'More space above')
  assert.equal(await s.applyToSimilar('OEBPS/c.xhtml', 0), 1)
  assert.equal(at(s.files, 2), 'margin-top: 2em')
  assert.equal(at(s.files, 1), null)
  assert.deepEqual(s.verify(), { ok: true })
})

test('a table cell is refused with a sentence, not silently ignored', () => {
  const s = new EditorSession(book('<table><tr><td>A</td></tr></table>'))
  assert.throws(() => s.apply('OEBPS/c.xhtml', 0, { type: 'space', side: 'above', em: 1 }, 'x'), /table cell/)
  assert.equal(s.canUndo, false)
})
