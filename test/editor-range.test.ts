import { test } from 'node:test'
import assert from 'node:assert/strict'
import { strToU8 } from 'fflate'
import { blocksOf, blockText, bodyText, hashText, parseXhtml, wordsOf } from '../src/engine/editor/blocks.ts'
import { applyAction } from '../src/engine/editor/ops.ts'
import { EditorSession, replayOps } from '../src/engine/editor/session.ts'
import type { Files } from '../src/engine/zip.ts'

const page = (body: string) => `<?xml version="1.0" encoding="UTF-8"?>\n<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>t</title></head><body>${body}</body></html>`
const P = '<p id="a">The quick <em>brown fox</em> jumps<span id="page-4" epub:type="pagebreak"/> over the lazy dog.</p><p>Second.</p>'
const doc = () => parseXhtml(strToU8(page(P)))
const MID = { start: 4, end: 21 } // "quick brown fox j": crosses the <em> boundary
const snap = (d: Document) => ({ words: wordsOf(blocksOf(d)[0]), hash: hashText(blockText(blocksOf(d)[0])), body: hashText(bodyText(d)) })

for (const prop of ['bold', 'italic', 'smallCaps'] as const) {
  test(`${prop}: a mid-block range and the whole block keep the words and the hash`, () => {
    const d = doc()
    const before = snap(d)
    applyAction(d, 0, { type: 'rangeStyle', prop, ...MID })
    const el = blocksOf(d)[0]
    assert.deepEqual(snap(d), before, 'letters, order and word boundaries are unchanged')
    assert.equal(el.querySelectorAll('span[style]').length >= 1, true, 'the range is wrapped in an inline span')
    assert.equal(el.getAttribute('style'), null, 'the block itself is not restyled')
    assert.equal(el.querySelectorAll('em').length >= 1, true, 'existing inline markup survives')
    assert.equal(el.querySelectorAll('[id="page-4"]').length, 1, 'the page marker stays once')
    applyAction(d, 0, { type: 'style', prop })
    assert.deepEqual(snap(d), before, 'the whole-block fallback keeps them too')
    assert.match(el.getAttribute('style') ?? '', /font-/)
  })
}

test('a styled range toggles back off, and the block text outside the range is untouched', () => {
  const d = doc()
  applyAction(d, 0, { type: 'rangeStyle', prop: 'bold', start: 0, end: 3 })
  const span = () => blocksOf(d)[0].querySelector('span[style]')!
  assert.match(span().getAttribute('style')!, /font-weight: bold/)
  assert.equal(span().textContent, 'The')
  applyAction(d, 0, { type: 'rangeStyle', prop: 'bold', start: 0, end: 3 })
  const off = [...blocksOf(d)[0].querySelectorAll('span[style]')].find((e) => e.textContent === 'The' && /font-weight: normal/.test(e.getAttribute('style')!))
  assert.ok(off, 'the opposite value is set on the same letters, so it also beats an outer style')
  assert.equal(blocksOf(d)[0].textContent, 'The quick brown fox jumps over the lazy dog.')
})

test('a selection that is empty or outside the block is refused with a sentence, not applied', () => {
  const d = doc()
  assert.throws(() => applyAction(d, 0, { type: 'rangeStyle', prop: 'bold', start: 5, end: 5 }), /Select some text/)
  assert.throws(() => applyAction(d, 0, { type: 'rangeStyle', prop: 'bold', start: 0, end: 999 }), /Select some text/)
})

test('range styles go through the session: verify passes, undo restores, the overlay replays', () => {
  const files: Files = new Map([['OEBPS/c.xhtml', strToU8(page(P))]])
  const s = new EditorSession(files)
  s.apply('OEBPS/c.xhtml', 0, { type: 'rangeStyle', prop: 'italic', ...MID }, 'Italic')
  s.apply('OEBPS/c.xhtml', 0, { type: 'rangeStyle', prop: 'smallCaps', start: 30, end: 38 }, 'Small caps')
  assert.deepEqual(s.verify(), { ok: true })
  const re = replayOps(new Map(files), s.ops)
  assert.equal(re.applied, 2)
  assert.equal(re.skipped.length, 0)
  s.undo(); s.undo()
  assert.equal(s.files, files)
})

test('split and join still never change a character', () => {
  const d = doc()
  const before = snap(d)
  applyAction(d, 0, { type: 'rangeStyle', prop: 'bold', ...MID })
  applyAction(d, 0, { type: 'split', offset: 20 })
  applyAction(d, 0, { type: 'join' })
  assert.deepEqual(snap(d), before)
})

test('wordsOf splits on white space, not on the letter s', () => {
  const d = parseXhtml(strToU8(page('<p>Sassy cats  see\nsuns.</p>')))
  assert.deepEqual(wordsOf(blocksOf(d)[0]), ['Sassy', 'cats', 'see', 'suns.'])
})
