import { test } from 'node:test'
import assert from 'node:assert/strict'
import { measureAlign, wordMatch, norm, score, type PdfRead, type EpubRead } from './score-pdf-epub.ts'

const L = 72
const R = 407
test('alignment is measured from line extents', () => {
  const full = (y: number) => ({ x0: L, x1: R, y })
  assert.equal(measureAlign([full(0), full(1), full(2), { x0: L, x1: 232 }], L, R, 12), 'justify')
  assert.equal(measureAlign([{ x0: L, x1: 380 }, { x0: L, x1: 395 }, { x0: L, x1: 360 }, { x0: L, x1: 200 }], L, R, 12), 'left')
  assert.equal(measureAlign([{ x0: 200, x1: 279 }, { x0: 180, x1: 299 }], L, R, 12), 'center')
  assert.equal(measureAlign([{ x0: 251, x1: 407 }, { x0: 196, x1: 407 }, { x0: 239, x1: 407 }], L, R, 12), 'right')
  assert.equal(measureAlign([{ x0: L, x1: R }], L, R, 12), undefined)
})

test('word match counts words in order and survives a lost word', () => {
  const pdf = 'the quick brown fox jumps over the lazy dog'.split(' ')
  const epub = 'the quick brown jumps over the lazy dog'.split(' ')
  const m = wordMatch(pdf, epub)
  assert.equal(m.matched, 8)
  assert.deepEqual(m.lost, ['fox'])
  assert.equal(norm('Immunol-ogy,'), 'immunology')
})

test('score computes per-block styleMatch, worstPages, and addedText', () => {
  const pdf: PdfRead = {
    paras: [
      { words: ['chapter', 'one', 'title'], align: 'center', size: 18, page: 0, lines: 1, bold: true, italic: false, heading: true, indented: false },
      { words: ['the', 'body', 'paragraph', 'here'], align: 'justify', size: 10, page: 0, lines: 3, bold: false, italic: false, heading: false, indented: true },
      { words: ['centred', 'epigraph', 'line'], align: 'center', size: 10, page: 1, lines: 1, bold: false, italic: true, heading: false, indented: false },
    ],
    words: ['chapter', 'one', 'title', 'the', 'body', 'paragraph', 'here', 'centred', 'epigraph', 'line'],
    heads: new Set(), bodySize: 10, bigLines: [], contentsEntries: [], pageLines: [],
  }
  const ep: EpubRead = {
    blocks: [
      { tag: 'h1', cls: 'ch-head1', text: 'Chapter One Title', words: ['chapter', 'one', 'title'], align: 'center', file: 'chapter01.xhtml', bold: true, italic: false, heading: true, indented: false },
      { tag: 'p', cls: 'indent', text: 'The body paragraph here', words: ['the', 'body', 'paragraph', 'here'], align: 'justify', file: 'chapter01.xhtml', bold: false, italic: false, heading: false, indented: true },
      { tag: 'p', cls: 'noindent al-center', text: 'Centred epigraph line extra', words: ['centred', 'epigraph', 'line', 'extra'], align: 'center', file: 'chapter01.xhtml', bold: false, italic: true, heading: false, indented: false },
    ],
    words: ['chapter', 'one', 'title', 'the', 'body', 'paragraph', 'here', 'centred', 'epigraph', 'line', 'extra'],
    navTitles: ['Chapter One Title'], headings: [{ text: 'Chapter One Title', level: 1 }], opf: {}, pagebreaks: [], raw: '',
  }
  const sc = score(pdf, ep)
  assert.equal(sc.metrics.styleMatch, 100)
  assert.equal((sc.detail.addedText as { count: number }).count, 1)
  assert.deepEqual((sc.detail.addedText as { sample: string[] }).sample, ['chapter01.xhtml:extra'])
})
