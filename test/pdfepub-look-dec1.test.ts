// Look items from the ImHeCL review (Dec 1): the label-to-title gap of an opener, a centred short quotation, small caps on credits.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { addLetterWidths, markSmallCapPhrases, smallCapPhrases, type GlyphChunk, type Line } from '../src/engine/pdf/layout.ts'
import { openerHeadSpanStyle } from '../src/engine/pdfepub/build.ts'
import { pdfBookCss } from '../src/engine/pdfepub/css.ts'

const lowers = (s: string, w: (u: string) => number): [string, number][] => [...s].filter((u) => /\p{Ll}/u.test(u)).map((u) => [u, w(u)])
const chunk = (text: string, font: string, w: (u: string) => number): GlyphChunk => ({ text, avg: 400, font, lowers: lowers(text, w) })
const normal = (u: string) => ({ m: 780, i: 230, l: 230, t: 300 } as Record<string, number>)[u] ?? 420
const small = (u: string) => normal(u) * 1.45 // lowercase letters drawn as small capitals are far wider than the font's lowercase

test('small-caps credits: capitals + lowercase drawn wide in the font, found against that font’s own letter widths', () => {
  const body = ['the quick brown fox jumps over the lazy dog and rests', 'a long line of ordinary running text in the same font', 'more running text to give the font a typical width'].map((t) => chunk(t, 'Garamond', normal))
  const table = addLetterWidths(new Map(), body)
  const credit = chunk('Andrew Lange, ND,', 'Garamond', small)
  const italicTitle = chunk('An Immune', 'Garamond', normal) // wide letters (m) but ordinary widths
  const otherFont = chunk('Andrew Lange', 'Sans', small) // no running text of that font: nothing to compare with
  assert.deepEqual(smallCapPhrases([...body, credit, italicTitle, otherFont], table), ['Andrew Lange, ND,'])
  // an all-lowercase credit line ("and author of") is found by its widths alone; a plain lowercase phrase or a short wide one is not
  const lower = chunk('and author of', 'Garamond', small)
  const plain = chunk('and author of', 'Garamond', normal)
  const short = chunk('of it', 'Garamond', small)
  assert.deepEqual(smallCapPhrases([...body, lower, plain, short], table), ['and author of'])
})

test('a small-caps string splits its run and keeps the text', () => {
  const run = { text: 'See Andrew Lange, ND, now', x0: 0, x1: 1, font: 'G', size: 10, bold: false, italic: false, base: 0 }
  const line = { runs: [run], text: run.text } as unknown as Line
  markSmallCapPhrases([line], ['Andrew Lange, ND,'])
  assert.deepEqual(line.runs.map((r) => [r.text, !!r.scFont]), [['See ', false], ['Andrew Lange, ND,', true], [' now', false]])
  assert.equal(line.runs.map((r) => r.text).join(''), 'See Andrew Lange, ND, now')
})

test('a centred short quotation (verse lines) stays centred', () => {
  const css = pdfBookCss('#333', { panel: '#eee' })
  assert.match(css, /p\.verse\.al-center, p\.verse-end\.al-center \{ text-align: center; \}/)
})

test('the opener label keeps the print gap above the title', () => {
  const label = { text: 'INTRODUCTION', font: 'GillSansMTPro-Bold', size: 11, base: 119.5, x0: 216, x1: 320, page: 6, runs: [] }
  const title = { text: 'Immune Nation', font: 'AngieSansStd-Regular', size: 28, base: 160.5, x0: 171, x1: 365, page: 6, runs: [] }
  const gap = openerHeadSpanStyle(label as never, title as never, true).match(/margin-bottom:([\d.]+)em;/)
  assert.ok(gap, 'a gap is set')
  // 41pt between baselines, less 0.25 × 11 + 0.95 × 28 the two lines give on their own, in label ems
  assert.ok(Math.abs(Number(gap[1]) - (41 - 0.25 * 11 - 0.95 * 28) / 11) < 0.02)
  // lines already as far apart as stacked lines are need no margin
  assert.doesNotMatch(openerHeadSpanStyle({ ...label, base: 150 } as never, title as never, true), /margin-bottom/)
})
