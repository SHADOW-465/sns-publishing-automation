import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { strToU8 } from 'fflate'
import type { Files } from '../src/engine/zip.ts'
import { zipEpub } from '../src/engine/zip.ts'
import { blocksOf, parseXhtml } from '../src/engine/editor/blocks.ts'
import { lockFor, reapplyEdits, resetEditing, sessionFor } from '../src/engine/editor/state.ts'

const read = (rel: string) => readFileSync(new URL(`../src/${rel}`, import.meta.url), 'utf8')
const page = (body: string) => `<?xml version="1.0" encoding="UTF-8"?>\n<html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title></head><body>${body}</body></html>`
const book = (body = '<h1>INTRODUCTION Immune Nation</h1><p>One two.</p>'): Files => new Map([['OEBPS/c.xhtml', strToU8(page(body))]])

test('the editor locks words in the UI: input guard, no contenteditable, nothing silently grey', () => {
  const ui = read('ui/EditablePreview.tsx')
  for (const s of ['beforeinput', 'paste', 'cut', 'drop', 'compositionstart', 'keyIntent', 'allowInputType']) assert.ok(ui.includes(s), s)
  assert.doesNotMatch(ui, /contentEditable|contenteditable/i, 'no editable text: structure is done by Enter, Backspace and the bar')
  assert.doesNotMatch(ui, /disabled=/, 'a button that cannot act explains why instead of going grey')
  assert.match(ui, /Click a block in the preview first/)
  for (const s of ['Align left', 'Centre', 'Align right', 'Justify', 'Bold', 'Italic', 'Small caps', 'Move the whole paragraph right (indent more)', 'First-line indent on or off', 'Font', 'Role', 'Split line', 'Join with', 'Apply this look to similar', 'Undo', 'Redo']) assert.ok(ui.includes(s), s)
  assert.match(ui, /<progress /, 'apply to similar shows progress')
})

test('the preview keeps its highlight and scroll, and tells the editor when a page loads', () => {
  const p = read('ui/Preview.tsx')
  assert.match(p, /scrollPreview\(e\.currentTarget, anchor\)/)
  assert.match(p, /data-sns-hl/)
  assert.match(p, /onFrameLoad\?\.\(e\.currentTarget\)/)
  assert.match(p, /sandbox="allow-same-origin"/, 'still no scripts in the book page')
  assert.match(p, /woff2\?\|ttf\|otf/, 'the page is drawn with the fonts of the book')
})

test('the review board offers the editor only when a caller takes the edited files; both flows do, and export is gated on the word check', () => {
  const rb = read('ui/ReviewBoard.tsx')
  assert.match(rb, /onFilesChange && \(/)
  assert.match(rb, /<EditablePreview/)
  for (const f of ['IndesignFlow', 'PdfFlow']) {
    const s = read(`ui/${f}.tsx`)
    assert.match(s, /<ReviewBoard onFilesChange={onLayoutEdit}/, f)
    assert.match(s, /<GatedDownload textLock=\{\(\) => lockFor\(result\.files\)\}/, f)
    assert.match(s, /reapplyEdits\(/, f)
    assert.match(s, /resetEditing\(\)/, f)
  }
  const g = read('ui/GatedDownload.tsx')
  assert.match(g, /if \(refusedByTextLock\(\)\) return/)
  assert.match(g, /<NeedsDialog/)
  assert.match(g, /onGoTo=\{\(\) => onBackToFix\?\.\(\)\}/, 'a Go to it link')
  assert.match(g, /EDITOR_TARGET/)
})

test('lockFor: unedited files pass, edited layout passes, a changed letter refuses', () => {
  resetEditing()
  const files = book()
  assert.deepEqual(lockFor(files), { ok: true }, 'no session: nothing was edited')
  const s = sessionFor(files)
  s.apply('OEBPS/c.xhtml', 0, { type: 'split', offset: 12 }, 'Split')
  assert.deepEqual(lockFor(s.files), { ok: true }, 'layout changed, letters did not')
  // someone swaps a file for one with a changed letter and passes it as the book's files
  const bad: Files = new Map(s.files).set('OEBPS/c.xhtml', strToU8(page('<h1>INTRODUCTION</h1><h1>Immune Nacion</h1><p>One two.</p>')))
  assert.equal(lockFor(bad).ok, true, 'files the session did not produce are a new build, not this session’s')
  const forged = sessionFor(s.files)
  forged.files = bad // the session’s own files were altered behind its back
  const r = lockFor(bad)
  assert.equal(r.ok, false)
  resetEditing()
})

test('a rebuild gets the layout edits back; a block whose words changed is skipped', () => {
  resetEditing()
  const first = book()
  const s = sessionFor(first)
  s.apply('OEBPS/c.xhtml', 0, { type: 'split', offset: 12 }, 'Split')
  s.apply('OEBPS/c.xhtml', 2, { type: 'role', value: 'quote' }, 'Quote')
  const rebuilt = { files: book(), epub: new Uint8Array() }
  const re = reapplyEdits(rebuilt)
  assert.equal(re.applied, 2)
  assert.equal(re.skipped.length, 0)
  assert.equal(blocksOf(parseXhtml(re.result.files.get('OEBPS/c.xhtml')!)).length, 3)
  assert.ok(re.result.epub.length > 0, 'the zipped book is rebuilt from the replayed files')
  assert.deepEqual(lockFor(re.result.files), { ok: true })
  const changed = reapplyEdits({ files: book('<h1>INTRODUCTION Immune Nation</h1><p>One three.</p>'), epub: new Uint8Array() })
  assert.equal(changed.skipped.length, 1, 'the quote edit was made on “One two.”; the words differ now')
  assert.equal(changed.applied, 1)
  resetEditing()
  assert.ok(zipEpub(book()).length > 0)
})
