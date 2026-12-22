// Hyphen fixes from the problem list: they live with the layout edits, survive a rebuild together, and change nothing but hyphens.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { strToU8 } from 'fflate'
import { text, zipEpub, type Files } from '../src/engine/zip.ts'
import { lockFor, reapplyEdits, resetEditing, sessionFor } from '../src/engine/editor/state.ts'
import { rebase, takeBaseline } from '../src/engine/editor/lock.ts'
import { detectQc } from '../src/engine/review/qc-detect.ts'
import { buildFixItems } from '../src/ui/fix-items.ts'
import { bookMetaPatch, joinSplitWordInHtml } from '../src/ui/fix-actions.ts'
import type { QcItem } from '../src/engine/review/qc.ts'

const page = (body: string) => `<?xml version="1.0" encoding="UTF-8"?>\n<html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title></head><body>${body}</body></html>`
const book = (): Files => new Map([
  ['OEBPS/a.xhtml', strToU8(page('<p>One.</p><p>Der posses- sion und die Lebens-qualität.</p>'))],
  ['OEBPS/b.xhtml', strToU8(page('<p>Mehr lebens-qualität, mehr Lebensqualität.</p>'))],
])
const body = (f: Files, p: string) => text(f.get(p)!).match(/<body.*<\/body>/s)![0]

test('a rebuild keeps both the layout edits and the hyphen fixes, whichever came first', () => {
  resetEditing()
  const s = sessionFor(book())
  s.apply('OEBPS/a.xhtml', 1, { type: 'align', value: 'center' }, 'Centre')
  assert.equal(s.fixText({ type: 'joinWord', broken: 'posses- sion' }, 'Join split word', 'OEBPS/a.xhtml'), 1)
  assert.equal(s.fixText({ type: 'joinWord', broken: 'Lebens-qualität' }, 'Join split word'), 2, 'everywhere, whatever the first letter')
  s.apply('OEBPS/a.xhtml', 1, { type: 'space', side: 'above', em: 1 }, 'More space above')
  assert.deepEqual(lockFor(s.files), { ok: true }, 'the download is not refused')
  const want = [body(s.files, 'OEBPS/a.xhtml'), body(s.files, 'OEBPS/b.xhtml')]
  assert.match(want[0], /Der possession und die Lebensqualität\./)
  const f = book()
  const r = reapplyEdits({ files: f, epub: zipEpub(f) })
  assert.equal(r.skipped.length, 0)
  assert.deepEqual([body(r.result.files, 'OEBPS/a.xhtml'), body(r.result.files, 'OEBPS/b.xhtml')], want)
  assert.deepEqual(lockFor(r.result.files), { ok: true })
})

test('undo takes a hyphen fix back and the text check follows', () => {
  resetEditing()
  const s = sessionFor(book())
  s.fixText({ type: 'joinWord', broken: 'Lebens-qualität' }, 'Join split word')
  s.undo()
  assert.match(body(s.files, 'OEBPS/a.xhtml'), /Lebens-qualität/)
  assert.deepEqual(s.verify(), { ok: true })
  s.redo()
  assert.deepEqual(s.verify(), { ok: true })
})

test('the text check only follows a change of hyphens: any other letter is refused', () => {
  const files = book()
  const base = takeBaseline(files)
  files.set('OEBPS/b.xhtml', strToU8(page('<p>Mehr lebensqualitat, mehr Lebensqualität.</p>')))
  assert.throws(() => rebase(base, files, 'OEBPS/b.xhtml'), /more than a hyphen/)
})

test('a hyphen before a capital or after an abbreviation was typed on purpose: no card, and joining leaves it alone', () => {
  const kinds = (html: string) => detectQc(new Map([['OEBPS/a.xhtml', strToU8(page(html))]])).filter((i) => i.rule === 'TXT-010').map((i) => i.snippet)
  assert.deepEqual(kinds('<p>Online-Poker und onlinepoker, IFN-γ and ifnγ, C-B and cb.</p>'), [])
  assert.deepEqual(kinds('<p>über-mäßigen und übermäßigen</p>'), ['über-mäßigen'])
  const r = joinSplitWordInHtml('<p>anti-viral Anti-Viral anti-viral-drug</p>', 'anti-viral')
  assert.equal(r.html, '<p>antiviral Anti-Viral anti-viral-drug</p>')
})

test('cards that only said "Keep as is" now carry their fix', () => {
  const qc = (msg: string, extra: Partial<QcItem> = {}): QcItem => ({ id: msg, level: 'warn', heading: 'text', kind: 'x', source: 's', msg, ...extra })
  const files: Files = new Map([['OEBPS/a.xhtml', strToU8(page('<p>über-mäßigen und übermäßigen</p>'))]])
  const items = [...detectQc(files), qc('No publisher (dc:publisher).'), qc('Page navigation is declared without pageBreakSource')]
  const got = buildFixItems({ sections: [{ key: 'text', title: '', checks: '', items, errors: 0, warnings: 0, notRun: [] }] }).items
  assert.deepEqual(got.map((i) => i.fixKind), ['join-word', 'book-detail', 'book-detail'])
  assert.deepEqual(got[0].payload, { broken: 'über-mäßigen', everywhere: true })
  assert.deepEqual(got.slice(1).map((i) => i.payload?.field), ['publisher', 'printIsbn'])
  assert.deepEqual(bookMetaPatch('printIsbn', '978-0-306-40615-7'), { ok: true, patch: { printIsbn: '978-0-306-40615-7' } })
  assert.equal(bookMetaPatch('printIsbn', '978-0-306-40615-0').ok, false)
})

test('a table without headers is listed per chapter, not a second time as a total', () => {
  const qc = (msg: string, file?: string): QcItem => ({ id: msg, level: 'warn', heading: 'structure', kind: 'x', source: 's', msg, file })
  const total = qc('A table has no header cells (th): screen readers cannot announce the column names. (2×)')
  const list = (items: QcItem[]) => buildFixItems({ sections: [{ key: 'structure', title: '', checks: '', items, errors: 0, warnings: 0, notRun: [] }] }).items.map((i) => i.tech?.raw)
  assert.deepEqual(list([total, qc('a.xhtml: a table has no header cells', 'a.xhtml')]), ['a.xhtml: a table has no header cells'])
  assert.equal(list([total]).length, 1, 'on its own the total stays')
})

test('a German suspended compound is never offered for joining, and a split word is quoted whole', () => {
  const hits = (html: string) => detectQc(new Map([['OEBPS/a.xhtml', strToU8(page(html))]])).filter((i) => i.rule === 'TXT-010').map((i) => i.snippet)
  assert.deepEqual(hits('<p>Medien- bzw. Internetsucht, eher zu- als abnehmend, Vor- und Nachteile</p>'), [])
  assert.deepEqual(hits('<p>jede Entwicklungs- stufe</p>'), ['Entwicklungs- stufe'])
  assert.deepEqual(hits('<p>neuro-endocrine-immune, neuroendocrine</p>'), [], 'a chain is typed on purpose')
  assert.equal(joinSplitWordInHtml('<p>Die For-sa-Studie, for-sa.</p>', 'For-sa').html, '<p>Die Forsa-Studie, forsa.</p>')
})
