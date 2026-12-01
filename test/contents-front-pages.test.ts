import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import { readContents, matchContentsSection, type ContentsEntry } from '../src/engine/pdfepub/contents.ts'
import { frontParas, isTitleLike, paragraphAlign, textColumn } from '../src/engine/pdfepub/frontpage.ts'
import { analyzePdf, type PLine } from '../src/engine/pdfepub/analyze.ts'
import { buildPdfEpub } from '../src/engine/pdfepub/build.ts'
import { rulesFor } from '../src/engine/epub/imprint.ts'
import { nodeRaster } from './raster-node.ts'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64')
const text = (b: Uint8Array) => new TextDecoder().decode(b)

const ln = (page: number, text: string, x0: number, x1: number, base: number, size = 11): PLine =>
  ({ page, text, x0, x1, y: base - size * 0.8, base, size, font: 'F', key: `F ${size}`, col: 0, marker: false, runs: [{ text, x0, x1, font: 'F', size, bold: false, italic: false }] }) as PLine
const W = 400
/** a centred entry "Title 12" with the chapter number above it and an italic subtitle below, as a designed contents page sets it */
const entry = (page: number, n: number, title: string, ref: number, y: number): PLine[] => {
  const w = title.length * 6
  const x0 = (W - w - 20) / 2
  return [ln(page, String(n), 195, 205, y), ln(page, `${title} ${ref}`, x0, x0 + w + 20, y + 18, 12), ln(page, 'a subtitle line', 150, 250, y + 34, 10)]
}

test('a centred contents page goes on over the next page, and none of its entries is a subheading', () => {
  const heading = ln(0, 'Contents', 160, 240, 80, 28)
  const p0 = [heading, ...entry(0, 0, 'Introduction', 1, 140), ...entry(0, 1, 'Inflammation', 10, 220), ...entry(0, 2, 'Keeping the Balance', 22, 300), ...entry(0, 3, 'Viruses and Cells', 37, 380)]
  const p1 = [...entry(1, 4, 'The Cell Defends Itself', 57, 60), ...entry(1, 5, 'Thermoregulation', 94, 140), ...entry(1, 6, 'The Periphery', 118, 220), ...entry(1, 7, 'The Core', 147, 300), ln(1, 'Index 394', 175, 225, 360, 12)]
  const body = [ln(2, 'Some body text here that is long enough to be text on a page.', 60, 340, 100)]
  const pages = [p0, p1, body].map((lines, index) => ({ index, width: W, lines }))
  const c = readContents(pages, 11)
  assert.ok(c)
  assert.deepEqual(c!.pages, [0, 1])
  assert.deepEqual(c!.entries.filter((e) => e.kind === 'entry').map((e) => [e.text, e.page]), [
    ['Introduction', 1], ['Inflammation', 10], ['Keeping the Balance', 22], ['Viruses and Cells', 37],
    ['The Cell Defends Itself', 57], ['Thermoregulation', 94], ['The Periphery', 118], ['The Core', 147], ['Index', 394],
  ])
  assert.ok(c!.entries.filter((e) => e.kind === 'entry').every((e) => e.level === 1))
})

test('a page number alone on the row under its title belongs to that title', () => {
  const rows = (page: number) => ['One', 'Two', 'Three', 'Four'].flatMap((t, i) => [ln(page, `Chapter ${t}`, 60, 160, 100 + i * 40), ln(page, String(10 + i * 12), 360, 372, 118 + i * 40)])
  const c = readContents([{ index: 0, width: W, lines: [ln(0, 'Contents', 60, 140, 60, 20), ...rows(0)] }], 11)
  assert.ok(c)
  assert.deepEqual(c!.entries.map((e) => [e.text, e.page]), [['Chapter One', 10], ['Chapter Two', 22], ['Chapter Three', 34], ['Chapter Four', 46]])
})

test('front page paragraphs are aligned as the lines sit: justified, flush right, centred', () => {
  const quote = [0, 1, 2, 3].map((i) => ln(0, 'x'.repeat(50), 60, 360, 100 + i * 14)).concat(ln(0, 'and rest.', 60, 120, 156))
  const credit = ln(0, 'A. Reviewer, herbalist', 240, 360, 190, 10)
  const paras = frontParas([...quote, credit])
  assert.deepEqual(paras.map((p) => p.align), ['justify', 'right'])
  assert.equal(paragraphAlign([{ x0: 160, x1: 260 }, { x0: 140, x1: 280 }], 60, 360, 11), 'center')
  assert.equal(paragraphAlign([{ x0: 160, x1: 260 }, { x0: 164, x1: 256 }, { x0: 160, x1: 260 }], 60, 360, 11), 'left')
  assert.deepEqual(textColumn(quote), { L: 60, R: 360 })
})

test('a title page is a few short lines over small type; a page of wrapped text is not', () => {
  const title = [ln(0, 'HERBAL NOTES', 100, 300, 200, 30), ln(0, 'A Guide', 160, 240, 250, 16), ln(0, 'Jane Roe', 170, 230, 400, 14)]
  assert.equal(isTitleLike(title), true)
  const text = Array.from({ length: 12 }, (_, i) => ln(0, 'x'.repeat(50), 60, 360, 100 + i * 14))
  assert.equal(isTitleLike(text), false)
})

test('matchContentsSection prefers printed page number and unused sections over fuzzy title reuse', () => {
  const secs = [
    { stem: 'chapter09', type: 'chapter', number: '9', title: 'Innate Immune System', firstPage: 213 },
    { stem: 'chapter10', type: 'chapter', number: '10', title: 'Herbs for the Innate Immune System: Essential Fatty Acids', firstPage: 263 },
  ]
  const mk = (text: string, page?: number): ContentsEntry => ({ text, page, kind: 'entry', lines: [], on: 0 })
  const taken = new Set<(typeof secs)[number]>()
  const m9 = matchContentsSection(mk('Innate Immune System', 213), secs, (x) => x.title, taken)
  assert.equal(m9?.stem, 'chapter09')
  taken.add(m9!)
  // With page number: must match chapter10, not reuse chapter09 via endsWith
  const m10 = matchContentsSection(mk('Herbs for the Innate Immune System', 263), secs, (x) => x.title, taken)
  assert.equal(m10?.stem, 'chapter10')
  // Even without page number: must still pick unused chapter10, not taken chapter09
  const m10NoPage = matchContentsSection(mk('Herbs for the Innate Immune System'), secs, (x) => x.title, taken)
  assert.equal(m10NoPage?.stem, 'chapter10')
})

test('centred stacked contents page reproduces printed layout (number, title + page, italic subtitle, no invented colons)', async () => {
  const doc = await PDFDocument.create()
  const reg = await doc.embedFont(StandardFonts.TimesRoman)
  const bold = await doc.embedFont(StandardFonts.TimesRomanBold)
  const ital = await doc.embedFont(StandardFonts.TimesRomanItalic)
  const W = 400
  const H = 600
  const drawC = (p: ReturnType<typeof doc.addPage>, s: string, y: number, size: number, f = reg) =>
    p.drawText(s, { x: (W - f.widthOfTextAtSize(s, size)) / 2, y, size, font: f })
  // p1: title page
  const p1 = doc.addPage([W, H])
  drawC(p1, 'Herbal Notes', 400, 24, bold)
  drawC(p1, 'Jane Roe', 300, 14, reg)
  // p2: centred contents page
  const p2 = doc.addPage([W, H])
  drawC(p2, 'Contents', 520, 22, reg)
  drawC(p2, 'Introduction 1', 470, 12, bold)
  drawC(p2, 'Immune Nation', 454, 10, ital)
  drawC(p2, '1', 428, 12, bold)
  drawC(p2, 'Inflammation 2', 412, 12, bold)
  drawC(p2, 'The Mother of All Disease,', 396, 10, ital)
  drawC(p2, 'and the Flame of Life', 382, 10, ital)
  drawC(p2, '2', 356, 12, bold)
  drawC(p2, 'Keeping the Balance 3', 340, 12, bold)
  drawC(p2, 'Neuro-Endocrine Regulation', 324, 10, ital)
  drawC(p2, 'Bibliography 4', 290, 12, bold)
  // p3..p6: Introduction + ch1 + ch2 + Bibliography
  const bodyPara = 'The body maintains balance through many interconnected systems and careful regulation of every tissue.'
  const addSec = (folio: string, num: string | null, title: string) => {
    const p = doc.addPage([W, H])
    if (num) drawC(p, num, 520, 18, bold)
    drawC(p, title, num ? 495 : 510, 18, bold)
    for (let i = 0; i < 6; i++) p.drawText(bodyPara, { x: 50, y: 440 - i * 16, size: 10, font: reg })
    drawC(p, folio, 30, 10, reg)
  }
  addSec('1', null, 'Introduction')
  addSec('2', '1', 'Inflammation')
  addSec('3', '2', 'Keeping the Balance')
  addSec('4', null, 'Bibliography')

  const pdf = new Uint8Array(await doc.save())
  const b = await analyzePdf(pdfjs, pdf, nodeRaster, {}, undefined, { splitSpreads: true })
  assert.equal(b.contents?.centred, true)
  const r = await buildPdfEpub(b, { styles: b.styles, meta: { ...b.meta, title: 'Herbal Notes' }, rules: rulesFor('en'), cover: { name: 'cover.png', data: PNG } }, nodeRaster)
  const toc = text(r.files.get('OEBPS/toc.xhtml')!)
  const nav = text(r.files.get('OEBPS/nav.xhtml')!)
  assert.match(toc, /<p class="toc_c"><a href="intro\.xhtml"><strong>Introduction<\/strong><\/a>&#160;&#160;<span class="toc_pg"><strong>1<\/strong><\/span><br\/><em>Immune Nation<\/em><\/p>/)
  assert.match(toc, /<p class="toc_c"><a href="chapter01\.xhtml"><strong>1<\/strong><br\/><strong>Inflammation<\/strong><\/a>&#160;&#160;<span class="toc_pg"><strong>2<\/strong><\/span><br\/><em>The Mother of All Disease,<\/em><br\/><em>and the Flame of Life<\/em><\/p>/)
  assert.match(toc, /<p class="toc_c"><a href="chapter02\.xhtml"><strong>2<\/strong><br\/><strong>Keeping the Balance<\/strong><\/a>&#160;&#160;<span class="toc_pg"><strong>3<\/strong><\/span><br\/><em>Neuro-Endocrine Regulation<\/em><\/p>/)
  assert.doesNotMatch(toc, /1:\s*Inflammation|2:\s*Keeping/)
  assert.doesNotMatch(nav, /1:\s*Inflammation|2:\s*Keeping/)
  assert.match(nav, /<a href="chapter01\.xhtml">1 Inflammation<\/a>/)
})

test('classic left-aligned contents page keeps left list layout without invented colons', async () => {
  const doc = await PDFDocument.create()
  const reg = await doc.embedFont(StandardFonts.TimesRoman)
  const bold = await doc.embedFont(StandardFonts.TimesRomanBold)
  const W = 400
  const H = 600
  const p1 = doc.addPage([W, H])
  p1.drawText('Classic Book', { x: 60, y: 400, size: 22, font: bold })
  p1.drawText('Ada Stone', { x: 60, y: 360, size: 13, font: reg })
  const p2 = doc.addPage([W, H])
  p2.drawText('Contents', { x: 60, y: 520, size: 20, font: bold })
  const rows: [string, string][] = [['Introduction', '1'], ['Chapter 1 The Road', '2'], ['Chapter 2 The River', '3'], ['Bibliography', '4']]
  rows.forEach(([t, pg], i) => {
    p2.drawText(t, { x: 60, y: 470 - i * 22, size: 11, font: reg })
    p2.drawText(pg, { x: 330, y: 470 - i * 22, size: 11, font: reg })
  })
  const bodyPara = 'This is a normal prose paragraph in a classic left aligned book with standard typography.'
  const addSec = (folio: string, num: string | null, title: string) => {
    const p = doc.addPage([W, H])
    if (num) p.drawText(num, { x: 60, y: 520, size: 16, font: bold })
    p.drawText(title, { x: 60, y: num ? 495 : 510, size: 18, font: bold })
    for (let i = 0; i < 6; i++) p.drawText(bodyPara, { x: 60, y: 440 - i * 16, size: 10, font: reg })
    p.drawText(folio, { x: 195, y: 30, size: 10, font: reg })
  }
  addSec('1', null, 'Introduction')
  addSec('2', 'Chapter 1', 'The Road')
  addSec('3', 'Chapter 2', 'The River')
  addSec('4', null, 'Bibliography')

  const pdf = new Uint8Array(await doc.save())
  const b = await analyzePdf(pdfjs, pdf, nodeRaster, {}, undefined, { splitSpreads: true })
  assert.equal(b.contents?.centred, false)
  const r = await buildPdfEpub(b, { styles: b.styles, meta: { ...b.meta, title: 'Classic Book' }, rules: rulesFor('en'), cover: { name: 'cover.png', data: PNG } }, nodeRaster)
  const toc = text(r.files.get('OEBPS/toc.xhtml')!)
  assert.doesNotMatch(toc, /class="toc_c"/)
  assert.match(toc, /<p class="toc_1a"><a href="chapter01\.xhtml">Chapter 1 The Road<\/a><\/p>/)
  assert.match(toc, /<p class="toc_1a"><a href="chapter02\.xhtml">Chapter 2 The River<\/a><\/p>/)
})
