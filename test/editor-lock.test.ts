import { test } from 'node:test'
import assert from 'node:assert/strict'
import { strToU8 } from 'fflate'
import { zipEpub, text, type Files } from '../src/engine/zip.ts'
import { blocksOf, blockText, parseXhtml, stripWs, bodyText } from '../src/engine/editor/blocks.ts'
import { applyAction, roleOf } from '../src/engine/editor/ops.ts'
import { keyIntent, takeBaseline, verifyExport, verifyText, allowInputType } from '../src/engine/editor/lock.ts'
import { EditorSession, replayOps } from '../src/engine/editor/session.ts'
import { resetTrainingLabels, trainingLabels } from '../src/engine/review/training.ts'

const page = (body: string) => `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE html>\n<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>t</title></head><body>${body}</body></html>`
const BODY = '<h1 id="t">INTRODUCTION Immune Nation</h1><p class="indent">The first <em>line</em> of text.</p><p class="indent">A second paragraph.</p><p class="indent">A third paragraph.</p>'
const book = (): Files => new Map([['OEBPS/ch1.xhtml', strToU8(page(BODY))], ['OEBPS/ch2.xhtml', strToU8(page('<p class="indent">Other.</p><p class="indent">More.</p>'))]])
const letters = (files: Files) => [...files].filter(([p]) => p.endsWith('.xhtml')).map(([, d]) => bodyText(parseXhtml(d))).join('|')

test('the keyboard may only do structure: Enter splits, Backspace at the start joins, nothing types or deletes', () => {
  assert.equal(keyIntent({ key: 'Enter' }, false), 'split')
  assert.equal(keyIntent({ key: 'Backspace' }, true), 'join-previous')
  assert.equal(keyIntent({ key: 'Backspace' }, false), 'block', 'Backspace mid-block would delete a letter')
  for (const key of ['a', 'Z', '5', ' ', 'é', 'Delete', 'Process']) assert.equal(keyIntent({ key }, false), 'block', key)
  for (const key of ['v', 'x', 'b', 'i']) assert.equal(keyIntent({ key, ctrlKey: true }, false), 'block', `Ctrl+${key}: paste, cut and shortcuts are blocked`)
  assert.equal(keyIntent({ key: 'z', ctrlKey: true }, false), 'undo')
  assert.equal(keyIntent({ key: 'z', ctrlKey: true, shiftKey: true }, false), 'redo')
  assert.equal(keyIntent({ key: 'ArrowLeft' }, false), 'move')
  for (const t of ['insertText', 'insertFromPaste', 'insertCompositionText', 'deleteContentBackward', 'deleteByCut', 'insertFromDrop', 'insertParagraph']) assert.equal(allowInputType(t), false, t)
})

test('split and join move letters but never change them', () => {
  const doc = parseXhtml(book().get('OEBPS/ch1.xhtml')!)
  const before = bodyText(doc)
  const n = blocksOf(doc).length
  const at = 'INTRODUCTION'.length // between the two words
  applyAction(doc, 0, { type: 'split', offset: at })
  assert.equal(blocksOf(doc).length, n + 1)
  assert.equal(blocksOf(doc)[0].textContent, 'INTRODUCTION')
  assert.equal(blocksOf(doc)[1].textContent, 'Immune Nation')
  assert.equal(blocksOf(doc)[1].localName, 'h1')
  assert.equal(blocksOf(doc)[1].getAttribute('id'), null, 'an id stays in one place')
  assert.equal(bodyText(doc), before)
  applyAction(doc, 0, { type: 'join' })
  assert.equal(blocksOf(doc).length, n)
  assert.equal(blocksOf(doc)[0].textContent, 'INTRODUCTION Immune Nation')
  assert.equal(bodyText(doc), before)
  // a split inside inline markup keeps both halves' markup and every letter
  applyAction(doc, 1, { type: 'split', offset: 'The first li'.length })
  assert.equal(bodyText(doc), before)
  assert.throws(() => applyAction(doc, 1, { type: 'split', offset: 0 }), /cursor/)
})

test('role, alignment, font and the look do not change the text', () => {
  const doc = parseXhtml(book().get('OEBPS/ch1.xhtml')!)
  const before = bodyText(doc)
  applyAction(doc, 1, { type: 'role', value: 'h2' })
  assert.equal(blocksOf(doc)[1].localName, 'h2')
  applyAction(doc, 2, { type: 'role', value: 'epigraph' })
  assert.equal(roleOf(blocksOf(doc)[2]), 'epigraph')
  applyAction(doc, 3, { type: 'role', value: 'attribution' })
  applyAction(doc, 3, { type: 'align', value: 'center' })
  applyAction(doc, 3, { type: 'style', prop: 'bold' })
  applyAction(doc, 3, { type: 'style', prop: 'smallCaps' })
  applyAction(doc, 3, { type: 'indent', delta: 1 })
  applyAction(doc, 3, { type: 'font', value: '"Gill Sans", Cabin, sans-serif' })
  assert.match(blocksOf(doc)[3].getAttribute('style') ?? '', /text-align: center.*font-weight: bold.*font-variant: small-caps.*margin-left: 1.5em.*font-family/)
  applyAction(doc, 3, { type: 'style', prop: 'bold' })
  assert.match(blocksOf(doc)[3].getAttribute('style') ?? '', /font-weight: normal/)
  assert.equal(bodyText(doc), before)
})

test('a changed letter fails the text check; the same letters pass', () => {
  const files = book()
  const base = takeBaseline(files)
  assert.deepEqual(verifyText(files, base), { ok: true })
  const edited = new Map(files)
  edited.set('OEBPS/ch1.xhtml', strToU8(page(BODY.replace('second', 'secand'))))
  const bad = verifyText(edited, base)
  assert.equal(bad.ok, false)
  if (!bad.ok) {
    assert.equal(bad.problems[0].file, 'OEBPS/ch1.xhtml')
    assert.equal(bad.problems[0].block, 3, 'points at the block holding the first changed letter')
  }
  // white space is layout
  const ws = new Map(files)
  ws.set('OEBPS/ch1.xhtml', strToU8(page(BODY.replace('A second', 'A   second\n'))))
  assert.deepEqual(verifyText(ws, base), { ok: true })
  // a page that vanished is a difference too
  const gone = new Map(files)
  gone.delete('OEBPS/ch2.xhtml')
  assert.equal(verifyText(gone, base).ok, false)
})

test('export is refused when the zipped book differs from the baseline, allowed when it matches', () => {
  const files = book()
  const base = takeBaseline(files)
  const zip = (f: Files) => zipEpub(new Map([...f, ['mimetype', strToU8('application/epub+zip')]]))
  assert.deepEqual(verifyExport(zip(files), base), { ok: true })
  const tampered = new Map(files).set('OEBPS/ch1.xhtml', strToU8(page(BODY.replace('first', 'forst'))))
  assert.equal(verifyExport(zip(tampered), base).ok, false)
})

test('the session: edits keep the letters, undo and redo walk the history, the overlay replays on a rebuild', async () => {
  resetTrainingLabels()
  const files = book()
  const s = new EditorSession(files)
  s.select('OEBPS/ch1.xhtml', 1)
  s.apply('OEBPS/ch1.xhtml', 0, { type: 'split', offset: 12 }, 'Split line')
  s.apply('OEBPS/ch1.xhtml', 1, { type: 'role', value: 'h2' }, 'Heading 2')
  assert.deepEqual(s.verify(), { ok: true })
  assert.equal(letters(s.files), letters(files))
  assert.equal(blocksOf(parseXhtml(s.files.get('OEBPS/ch1.xhtml')!)).length, 5)
  assert.ok(s.canUndo)
  s.undo()
  assert.equal(blocksOf(parseXhtml(s.files.get('OEBPS/ch1.xhtml')!))[1].localName, 'h1')
  assert.ok(s.canRedo)
  s.redo()
  assert.equal(blocksOf(parseXhtml(s.files.get('OEBPS/ch1.xhtml')!))[1].localName, 'h2')
  s.undo(); s.undo()
  assert.equal(s.files, files, 'back to the book as loaded')
  s.redo(); s.redo()
  // a rebuild gives fresh files: the overlay re-applies without touching words
  const re = replayOps(book(), s.ops)
  assert.equal(re.skipped.length, 0)
  assert.equal(re.applied, 2)
  assert.equal(letters(re.files), letters(files))
  assert.equal(text(re.files.get('OEBPS/ch1.xhtml')!), text(s.files.get('OEBPS/ch1.xhtml')!))
  // a block whose letters changed in the rebuild is skipped, not forced
  const changed = book().set('OEBPS/ch1.xhtml', strToU8(page(BODY.replace('INTRODUCTION', 'INTRODUCCION'))))
  assert.equal(replayOps(changed, s.ops).skipped.length, 2)
  assert.ok(trainingLabels().length >= 1)
})

test('apply to similar copies the look onto blocks detected the same way, with progress, as one undo step', async () => {
  resetTrainingLabels()
  const s = new EditorSession(book())
  s.select('OEBPS/ch1.xhtml', 1)
  s.apply('OEBPS/ch1.xhtml', 1, { type: 'role', value: 'quote' }, 'Quote')
  s.apply('OEBPS/ch1.xhtml', 1, { type: 'align', value: 'center' }, 'Centre')
  const steps: number[] = []
  const n = await s.applyToSimilar('OEBPS/ch1.xhtml', 1, (d) => steps.push(d))
  assert.equal(n, 4, 'two more in chapter 1 and two in chapter 2 were the same kind of paragraph')
  assert.deepEqual(steps, [1, 2])
  const b = blocksOf(parseXhtml(s.files.get('OEBPS/ch2.xhtml')!))
  assert.ok(b.every((el) => roleOf(el) === 'quote' && /text-align: center/.test(el.getAttribute('style') ?? '')))
  assert.deepEqual(s.verify(), { ok: true })
  const labels = trainingLabels()
  assert.equal(labels.at(-1)?.kind, 'applied-to-similar')
  assert.equal(labels.at(-1)?.similar, 4)
  s.undo()
  assert.equal(blocksOf(parseXhtml(s.files.get('OEBPS/ch2.xhtml')!)).every((el) => roleOf(el) === 'body'), true, 'one undo reverts the whole batch')
})

test('a resolved role is written as a training label with features and no words', () => {
  resetTrainingLabels()
  const s = new EditorSession(book())
  s.select('OEBPS/ch1.xhtml', 1)
  s.apply('OEBPS/ch1.xhtml', 1, { type: 'role', value: 'h2' }, 'Heading 2', 'review-7')
  s.acceptLayout('OEBPS/ch1.xhtml', 2)
  const [a, b] = trainingLabels()
  assert.equal(a.kind, 'role-chosen')
  assert.equal(a.role, 'h2')
  assert.equal(a.reviewId, 'review-7')
  assert.equal(a.features.tag, 'p', 'the features are how the block was detected, before the choice')
  assert.equal(a.features.cls, 'indent')
  assert.equal(b.kind, 'layout-accepted')
  assert.ok(!JSON.stringify(trainingLabels()).includes('paragraph'), 'no book text in a label')
  assert.equal(stripWs(blockText(blocksOf(parseXhtml(s.files.get('OEBPS/ch1.xhtml')!))[1])), 'Thefirstlineoftext.')
})
