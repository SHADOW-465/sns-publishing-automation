// Accessible PDF: a paragraph is one P tag. Synthetic books only (FIX_PROPOSAL_ALIGNMENT, groups 1-3).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import { analyzeUa, buildUa } from '../src/engine/pdfua/index.ts'
import { nodeRaster } from './raster-node.ts'
import { readTags } from './read-tags.ts'
import { buildStructure, type SNode, type UaRole } from '../src/engine/pdfua/structure.ts'
import type { PdfBook, PLine } from '../src/engine/pdfepub/analyze.ts'

const PARAS = [
  ['The river crosses the plain and the old road follows it down to the sea', 'where the fishermen kept their boats drawn up on the shingle all winter,', 'and nobody walked there after dark because the tide came in so fast.'],
  ['In spring the farmers drove their carts to the market in the old town', 'and sold their cheese and their apples to the people from the coast,', 'who paid in silver and went home before the evening bells had rung.'],
]

test('a page whose crop box does not start at 0: every line is tagged in its own paragraph', async () => {
  const doc = await PDFDocument.create()
  const font = await doc.embedFont(StandardFonts.TimesRoman)
  {
    const page = doc.addPage([480, 700])
    page.setCropBox(15, 15, 449, 665)
    let y = 600
    for (const p of PARAS) {
      for (const t of p) page.drawText(t, { x: 50, y, size: 11, font }), (y -= 15)
      y -= 15
    }
  }
  const a = await analyzeUa(pdfjs, nodeRaster, { main: new Uint8Array(await doc.save()), extras: [] })
  const r = await buildUa(a, { styles: a.styles, meta: { ...a.meta, isbn: '' }, alt: {}, cropToTrim: false, sourceName: 'crop.pdf' })
  assert.equal(r.stats.unmatchedText, 0)
  const ps = (await readTags(r.pdf, 1, 1)).filter((t) => /^p1 +P:/.test(t)).map((t) => t.replace(/^p1 +P: /, ''))
  assert.deepEqual(ps, PARAS.map((p) => p.join(' ').slice(0, 110)))
})

// ---- unit rules on synthetic layouts (the shape of test/pdfua-rules.test.ts) ----
const line = (page: number, text: string, x0: number, x1: number, y: number, size: number, key: string, extra: Partial<PLine> = {}): PLine => ({
  runs: [{ text, x0, x1, font: 'F', size, bold: false, italic: false }],
  x0, x1, y, base: y + size * 0.8, size, font: 'F', text, marker: false, key, page, col: 40, ...extra,
})
const bookOf = (pages: PLine[][]) =>
  ({
    pages: pages.map((lines, index) => ({ index, width: 400, height: 560, lines, images: [], fills: [], rules: { h: [], v: [] }, shades: [] })),
    front: [], lead: 14, step: 18, bodySize: 11, numbers: pages.map((_, i) => i + 1),
  }) as unknown as PdfBook
const roles = new Map<string, UaRole>([['B 11', 'P'], ['I 15', 'P']])
const find = (root: SNode, tag: string): SNode[] => (root.tag === tag ? [root] : []).concat(root.kids.flatMap((k) => find(k, tag)))
const fig = (page: number, y0: number, y1: number): never => ({ page, box: { x0: 150, x1: 250, y0, y1 }, lines: [], caption: '', vector: false }) as never
const body = (page: number, y: number, t: string, x0 = 40, x1 = 340) => line(page, t, x0, x1, y, 11, 'B 11')
const words = (n: SNode) => n.lines.map((l) => l.text).join(' ')

test('a picture at the foot of a page and at the top of the next does not cut the paragraph that runs past it', () => {
  const book = bookOf([
    [body(0, 60, 'The river crosses the plain and the old road follows'), body(0, 74, 'it down to the sea where the fishermen kept their'), body(0, 88, 'boats drawn up on the shingle all through the')],
    [body(1, 160, 'winter, and nobody walked there after dark at all.', 40, 260)],
  ])
  // PDF space (y up, page 560 high): page 0 below the text, page 1 above the text
  const st = buildStructure(book, roles, new Map([[0, [fig(0, 100, 200)]], [1, [fig(1, 440, 540)]]]))
  const ps = find(st.root, 'P')
  assert.equal(ps.length, 1)
  assert.match(words(ps[0]), /all through the winter, and nobody/)
  const kids = st.root.kids.flatMap((k) => (k.tag === 'Sect' ? k.kids : [k])).map((k) => k.tag)
  assert.deepEqual(kids, ['P', 'Figure', 'Figure']) // the pictures follow the paragraph
})

test('a picture after a finished sentence still closes the paragraph', () => {
  const book = bookOf([[body(0, 60, 'The river crosses the plain and the old road follows'), body(0, 74, 'it down to the sea.', 40, 160)], [body(1, 160, '    Nobody walked there after dark at all.', 58, 300)]])
  const st = buildStructure(book, roles, new Map([[0, [fig(0, 100, 200)]]]))
  const kids = st.root.kids.flatMap((k) => (k.tag === 'Sect' ? k.kids : [k])).map((k) => k.tag)
  assert.deepEqual(kids, ['P', 'Figure', 'P'])
})

test('turnovers of a bulleted list do not make the page a hanging-indent page: prose lines ending in a hyphen or comma go on', () => {
  const item = (y: number, t: string) => body(0, y, `• ${t}`)
  const turn = (y: number, t: string) => body(0, y, t, 56, 300)
  const book = bookOf([[
    item(60, 'The first point of the plan runs right across the column'), turn(74, 'and wraps under its own words.'),
    item(88, 'The second point of the plan runs right across the column'), turn(102, 'and wraps under its own words.'),
    item(116, 'The third point of the plan runs right across the column'), turn(130, 'and wraps under its own words.'),
    body(0, 160, 'The committee met in the old town hall and dis-'), body(0, 174, 'cussed the plans for the new bridge over the river,'), body(0, 188, 'which had been put off for many years by the war.', 40, 280),
  ]])
  const st = buildStructure(book, roles, new Map())
  const ps = find(st.root, 'P')
  assert.equal(ps.length, 1, ps.map(words).join(' | '))
  assert.match(words(ps[0]), /^The committee met .* by the war\.$/)
})

test('on a real hanging-indent page a flush line after a full line ending in a hyphen, comma or quote goes on', () => {
  const entry = (y: number, t: string, x0 = 40, x1 = 340) => body(0, y, t, x0, x1)
  const turn = (y: number, t: string) => body(0, y, t, 58, 300)
  const book = bookOf([[
    entry(60, 'Adams, J. A History of the River Valley and its Towns in'), turn(74, 'the Middle Ages. London, 1990.'),
    entry(88, 'Brown, K. The Market Towns of the Coast and their Trade in'), turn(102, 'the Early Modern Period. York, 2001.'),
    entry(116, 'Clark, L. Bridges and Roads of the Northern Counties from'), turn(130, 'Roman Times. Leeds, 2005.'),
    entry(160, 'This list was drawn up by the committee in the old hall-'), entry(174, 'way of the library from the notes of the late Dr. Evans,'), entry(188, 'who kept them for forty years.', 40, 200),
  ]])
  const st = buildStructure(book, roles, new Map())
  const ps = find(st.root, 'P').map(words)
  assert.ok(ps.includes('This list was drawn up by the committee in the old hall- way of the library from the notes of the late Dr. Evans, who kept them for forty years.'), ps.join(' | '))
  assert.equal(ps.filter((t) => /^(Adams|Brown|Clark)/.test(t)).length, 3) // each entry is still its own paragraph
})

test('a larger-type intro keeps its own line spacing: it is one paragraph, not one per line', () => {
  const intro = (y: number, t: string, x1 = 340) => line(0, t, 40, x1, y, 15, 'I 15')
  const book = bookOf([[intro(60, 'Every recipe in this book was cooked'), intro(82, 'in a small kitchen with ordinary pans'), intro(104, 'and tested by friends at the table.', 300), body(0, 160, 'The first chapter is about breakfast.', 40, 260)]])
  const st = buildStructure(book, roles, new Map())
  const ps = find(st.root, 'P').map(words)
  assert.deepEqual(ps, ['Every recipe in this book was cooked in a small kitchen with ordinary pans and tested by friends at the table.', 'The first chapter is about breakfast.'])
})
