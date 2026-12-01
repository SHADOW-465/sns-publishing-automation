// The block text lock (DESIGN_AI 1e): data-b on the elements made from blocks the page reader touched, verifyAiLock, the strip.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PDFDocument, StandardFonts, type PDFFont, type PDFPage } from 'pdf-lib'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import { strToU8 } from 'fflate'
import { analyzePdf } from '../src/engine/pdfepub/analyze.ts'
import { buildPdfEpub } from '../src/engine/pdfepub/build.ts'
import type { PageDecision } from '../src/engine/pdf/decision.ts'
import { rulesFor } from '../src/engine/epub/imprint.ts'
import { text, unzip, type Files } from '../src/engine/zip.ts'
import { canon, stripDataB, verifyAiLock, lockOf, omissionFor, LEAVE_REASONS, retargetLeaders } from '../src/engine/ai/lock.ts'
import { nodeRaster } from './raster-node.ts'

const PNG = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'))
const W = 400
const H = 600
const WORDS = 'the old road ran past the mill and down to the river where the carts waited for the tide and the men talked of weather and prices and the long winter ahead'.split(' ')
const words = (n: number, seed: number) => Array.from({ length: n }, (_, i) => WORDS[(seed + i) % WORDS.length]).join(' ')

/** A title page; a chapter page (p2): a heading, paragraphs Alpha and Bravo, a one-line paragraph "The Weir", a picture cut in two
 *  pieces with a gap (p2.i01, p2.i02), an italic caption with a line of text under it in the same face (one block, p2.b05), Delta,
 *  a source line, Echo running to the foot of the page; and p3, which goes on with Foxtrot (a new indented paragraph in print). */
async function book(): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  const serif = await doc.embedFont(StandardFonts.TimesRoman)
  const it = await doc.embedFont(StandardFonts.TimesRomanItalic)
  const img = await doc.embedPng(PNG)
  const put = (p: PDFPage, t: string, x: number, top: number, size = 11, font: PDFFont = serif) => p.drawText(t, { x, y: H - top, size, font })
  const para = (p: PDFPage, first: string, top: number, seed: number) => (put(p, `${first} ${words(9, seed)}`, 72, top), put(p, words(10, seed + 9), 60, top + 13), put(p, `${words(6, seed + 19)}.`, 60, top + 26))
  const t = doc.addPage([W, H])
  put(t, 'THE MILL', 110, 200, 40)
  put(t, 'Ada Lovelace-Stone', 140, 300, 16)
  const c = doc.addPage([W, H])
  put(c, 'Chapter One', 60, 70, 24)
  para(c, 'Alpha', 120, 0)
  para(c, 'Bravo', 159, 3)
  put(c, 'The Weir', 60, 211)
  c.drawImage(img, { x: 60, y: H - 330, width: 120, height: 90 })
  c.drawImage(img, { x: 210, y: H - 330, width: 120, height: 90 })
  put(c, 'Figure 1. The mill and the weir.', 60, 346, 11, it)
  put(c, 'Charlie the carts waited by the water.', 60, 359, 11, it)
  para(c, 'Delta', 400, 5)
  put(c, 'Source: the town museum.', 60, 452)
  put(c, `Echo ${words(9, 7)}`, 72, 490)
  put(c, words(10, 16), 60, 503)
  put(c, words(10, 26), 60, 516) // mid-sentence at the foot of the page
  const n = doc.addPage([W, H])
  para(n, 'Foxtrot', 70, 2)
  para(n, 'Golf', 122, 4)
  return new Uint8Array(await doc.save())
}
const data = await book()

const build = async (o: { decisions?: PageDecision[]; lockAll?: boolean } = {}) => {
  const b = await analyzePdf(pdfjs, data, nodeRaster)
  const r = await buildPdfEpub(b, { styles: b.styles, meta: { ...b.meta, eisbn: '9780306406157' }, rules: rulesFor('en'), cover: { name: 'cover.png', data: PNG }, ...o }, nodeRaster)
  return { b, r }
}
const marked = (files: Files) => [...files].filter(([p]) => p.endsWith('.xhtml')).flatMap(([, d]) => [...text(d).matchAll(/ data-b="([^"]+)"/g)].map((m) => m[1]))

test('canon: letters only (NFC, no white space, soft hyphen or hyphens)', () => {
  assert.equal(canon('Re- ad­ing  the é-book ‐'), 'Readingtheébook')
})

test('a build with no page reader decision and no lockAll carries no marks and no lock', async () => {
  const { r } = await build()
  assert.deepEqual(marked(r.files), [])
  assert.equal(r.aiLock, undefined)
})

test('lockAll: every paragraph is marked, the letters match the PDF, the delivered file carries no marks', async () => {
  const { b, r } = await build({ lockAll: true })
  assert.ok(r.lockStats && r.lockStats.checked > 5, `checked ${r.lockStats?.checked}`)
  assert.deepEqual(r.lockStats!.mismatches, [])
  assert.deepEqual(r.lockStats!.missing, [])
  assert.equal(r.lockStats!.checked, r.lockStats!.matched)
  assert.deepEqual(r.review.filter((x) => /VAL-AI/.test(x.msg)), [])
  assert.ok(marked(r.files).length > 5)
  assert.deepEqual(marked(unzip(r.epub)), [], 'data-b is stripped from the file that is written')
  const accounted = r.lockStats!.checked + r.lockStats!.leftOut.reduce((n, g) => n + g.ids.length, 0)
  assert.equal(accounted, Object.keys(b.lock!).length, `checked ${r.lockStats!.checked} + left out ${accounted - r.lockStats!.checked} covers every text block`)
  // the lock itself: hashes only, one per text block, built from the full line texts
  assert.ok(Object.keys(b.lock!).length >= r.lockStats!.checked)
  assert.ok(Object.values(b.lock!).every((e) => /^[0-9a-f]{64}$/.test(e.h) && e.n > 0))
})

test('a page reader decision marks only the blocks it touched, and a changed letter is found', async () => {
  const d: PageDecision[] = [{ page: 2, by: 'ai', ops: [{ op: 'role', id: 'p2.b02', role: 'P' }] }]
  const { r } = await build({ decisions: d })
  assert.deepEqual(marked(r.files).map((m) => m.split(' ')[0]), ['p2.b02'])
  assert.deepEqual(r.lockStats!.mismatches, [])
  assert.deepEqual(verifyAiLock(r.files, r.aiLock!, ['p2.b02']).missing, [])
  const bad = new Map(r.files)
  const path = [...bad.keys()].find((p) => p.endsWith('chapter01.xhtml'))!
  bad.set(path, strToU8(text(bad.get(path)!).replace(/(data-b="p2\.b02"[^>]*>)Alpha/, '$1Alpna')))
  assert.deepEqual(verifyAiLock(bad, r.aiLock!).mismatches, ['p2.b02'])
  assert.deepEqual(verifyAiLock(stripDataB(bad), r.aiLock!, ['p2.b02']).missing, ['p2.b02'], 'a touched block that is gone is reported')
})

test('lockOf hashes the full text of a long block (not the shortened evidence text), by its lines', () => {
  const words = Array.from({ length: 60 }, (_, i) => `w${i}`)
  const ev = { page: 3, printed: '3', w: 400, h: 600, columns: [], blocks: [{ id: 'p3.b01', kind: 'text', bbox: [0, 0, 1, 1], text: 'w0 … w59', lineIds: ['p3.l01', 'p3.l02'] }, { id: 'p3.f01', kind: 'figure', bbox: [0, 0, 1, 1] }] } as never
  const lock = lockOf(ev, new Map([['p3.l01', words.slice(0, 30).join(' ')], ['p3.l02', words.slice(30).join(' ')]]))
  assert.deepEqual(Object.keys(lock), ['p3.b01'], 'text blocks only')
  assert.equal(lock['p3.b01'].n, canon(words.join(' ')).length)
})

test('a merged element is cut back into its blocks, a split block is read across its elements', () => {
  const lock = lockOf({ page: 1, printed: '1', w: 1, h: 1, columns: [], blocks: [{ id: 'p1.b01', kind: 'text', bbox: [0, 0, 1, 1], lineIds: ['a'] }, { id: 'p1.b02', kind: 'text', bbox: [0, 0, 1, 1], lineIds: ['b'] }] } as never, new Map([['a', 'First part'], ['b', 'Second part']]))
  const page = (body: string) => new Map([['OEBPS/a.xhtml', strToU8(`<html xmlns="http://www.w3.org/1999/xhtml"><body>${body}</body></html>`)]])
  assert.deepEqual(verifyAiLock(page('<p data-b="p1.b01 p1.b02">First  part, <em>Second</em> part</p>'.replace(',', '')), lock), { checked: 2, matched: 2, mismatches: [], missing: [], leftOut: [] })
  assert.deepEqual(verifyAiLock(page('<p data-b="p1.b01">First</p><p data-b="p1.b01 p1.b02">part Second part</p>'), lock).mismatches, [])
  assert.deepEqual(verifyAiLock(page('<p data-b="p1.b01 p1.b02">First part Second Part</p>'), lock).mismatches, ['p1.b02'])
  assert.deepEqual(verifyAiLock(page('<p data-b="p1.b09">x</p>'), lock).mismatches, ['p1.b09'], 'an id that is not in the lock')
})

test('each reason the build can leave a block out is named, and an omitted block is not a mismatch', () => {
  const reasons = [
    omissionFor({ furniture: 'folio' }),
    omissionFor({ furniture: 'running-head' }),
    omissionFor({ leaderOnly: true }),
    omissionFor({ contentsPage: true }),
    omissionFor({ printFurniture: true }),
    omissionFor({ duplicate: true }),
    omissionFor({ titlePicture: true }),
    omissionFor({ publisherAd: true }),
    omissionFor({ imprintRemoved: true }),
    omissionFor({ inFigure: true }),
  ]
  assert.deepEqual(reasons.filter((r) => !!r).sort(), [...LEAVE_REASONS].sort())
  assert.equal(omissionFor({ furniture: 'folio', inFigure: true }), 'folio', 'a folio is not also inside a figure')
  assert.equal(omissionFor({}), undefined)
  const lock = lockOf({ page: 1, printed: '1', w: 1, h: 1, columns: [], blocks: [{ id: 'p1.b01', kind: 'text', bbox: [0, 0, 1, 1], lineIds: ['a'] }, { id: 'p1.b02', kind: 'text', bbox: [0, 0, 1, 1], lineIds: ['b'] }] } as never, new Map([['a', 'Kept words'], ['b', 'Chapter One']]))
  const page = new Map([['OEBPS/a.xhtml', strToU8('<html xmlns="http://www.w3.org/1999/xhtml"><body><p data-b="p1.b01">Kept words</p></body></html>')]])
  const omitted = new Map([['p1.b02', 'running-head' as const]])
  const v = verifyAiLock(page, lock, ['p1.b01', 'p1.b02'], omitted)
  assert.deepEqual(v.mismatches, [])
  assert.deepEqual(v.missing, [])
  assert.equal(v.matched, 1)
  assert.deepEqual(v.leftOut, [{ reason: 'running-head', ids: ['p1.b02'] }])
  retargetLeaders(lock, () => 'Title …… 12', ['p1.b01'], '12')
  assert.equal(lock['p1.b01'].n, canon('Title').length)
})

test('the download check: lockFor re-verifies the marked blocks and that taking the marks off changes no letter', async () => {
  const { lockFor, reapplyEdits, resetEditing } = await import('../src/engine/editor/state.ts')
  const { r } = await build({ lockAll: true })
  resetEditing()
  assert.equal(reapplyEdits(r).applied, 0)
  assert.deepEqual(lockFor(r.files), { ok: true })
  const bad = new Map(r.files)
  const path = [...bad.keys()].find((p) => p.endsWith('chapter01.xhtml'))!
  bad.set(path, strToU8(text(bad.get(path)!).replace(/(data-b="[^"]+"[^>]*>)(\w)/, '$1Q')))
  const res = lockFor(bad)
  assert.equal(res.ok, false)
  assert.match(!res.ok ? res.problems[0].found : '', /^page reader block p\d+\.b\d+ differs$/, 'block ids only, no text')
  resetEditing()
})
