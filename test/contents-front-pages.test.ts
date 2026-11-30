import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readContents, matchContentsSection, type ContentsEntry } from '../src/engine/pdfepub/contents.ts'
import { frontParas, isTitleLike, paragraphAlign, textColumn } from '../src/engine/pdfepub/frontpage.ts'
import type { PLine } from '../src/engine/pdfepub/analyze.ts'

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
