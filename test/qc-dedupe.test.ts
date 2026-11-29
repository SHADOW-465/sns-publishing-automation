import { test } from 'node:test'
import assert from 'node:assert/strict'
import { whereOfItem, type DecisionNote } from '../src/engine/review/decisions.ts'
import { buildQc, buildPdfQc } from '../src/engine/review/qc.ts'
import { plainCard } from '../src/ui/plain-cards.ts'
import type { CheckReport } from '../src/engine/check/epub.ts'
import type { Files } from '../src/engine/zip.ts'

const report = (groups: CheckReport['groups'] = []): CheckReport => ({
  groups,
  errors: 0,
  warnings: 0,
  stats: { documents: 1, words: 1, pages: 1, images: 0, notes: 0 },
})

const emptyFiles: Files = new Map()

test('whereOfItem on an area: "note" item returns empty string and never repeats title', () => {
  const title = '.jpg is missing or only InDesign’s grey placeholder, and could not be found in the print PDF.'
  assert.equal(whereOfItem({ id: 'note:0', area: 'note', title }), '')
})

test('buildQc deduplicates a grey-placeholder red review error against a matching left note', () => {
  const review = [
    {
      level: 'error' as const,
      msg: "fig1.jpg is missing or only InDesign's grey placeholder, and could not be found in the print PDF. Where InDesign gave a grey placeholder, that placeholder is still in the EPUB: replace it by hand.",
      where: 'picture file fig1.jpg, printed page 12',
    },
  ]
  const left: DecisionNote[] = [
    {
      step: 'Structure',
      item: "fig1.jpg is missing or only InDesign's grey placeholder, and could not be found in the print PDF…",
      chosen: 'Left as the tool guessed; it is still unsure.',
      how: 'left',
      where: "fig1.jpg is missing or only InDesign's grey placeholder, and cou",
    },
  ]
  const sections = buildQc({ files: emptyFiles, report: report(), review, left })
  const all = sections.flatMap((s) => s.items)
  assert.equal(all.length, 1, `expected 1 finding, got ${all.length}: ${all.map((i) => i.msg).join(' | ')}`)
  assert.equal(all[0].level, 'error')
  assert.doesNotMatch(all[0].msg, /still unsure, kept as the tool guessed/i)
})

test('buildQc deduplicates No cover uploaded error against No cover image was added left note', () => {
  const review = [
    {
      level: 'error' as const,
      msg: 'No cover uploaded — used the cover image from the InDesign export. InDesign often exports a blank placeholder: check it.',
    },
  ]
  const left: DecisionNote[] = [
    {
      step: 'Files',
      item: 'No cover image was added',
      chosen: 'The placeholder cover from InDesign was kept.',
      how: 'left',
      where: 'Files › Cover image',
    },
  ]
  const sections = buildQc({ files: emptyFiles, report: report(), review, left })
  const coverItems = sections.flatMap((s) => s.items).filter((i) => /cover/i.test(i.msg))
  assert.equal(coverItems.length, 1, `expected 1 cover finding, got ${coverItems.length}`)
  assert.equal(coverItems[0].level, 'error')
})

test('buildQc and buildPdfQc omit parenthesized where when already contained in item', () => {
  const left: DecisionNote[] = [
    {
      step: 'Pictures',
      item: 'Picture on page 5 needs a look',
      chosen: 'Left as the tool guessed; it is still unsure.',
      how: 'left',
      where: 'page 5',
    },
  ]
  const epubItems = buildQc({ files: emptyFiles, report: report(), left }).flatMap((s) => s.items)
  assert.equal(epubItems.length, 1)
  assert.equal(epubItems[0].msg, 'Picture on page 5 needs a look: still unsure, kept as the tool guessed.')

  const pdfItems = buildPdfQc({ review: [], left }).flatMap((s) => s.items)
  assert.equal(pdfItems.length, 1)
  assert.equal(pdfItems[0].msg, 'Picture on page 5 needs a look: still unsure, kept as the tool guessed.')
})

test('plainCard rewrites still-unsure lines cleanly without UI breadcrumbs and preserves raw', () => {
  const raw = 'No cover image was added (Files ??? Cover image): still unsure, kept as the tool guessed.'
  const card = plainCard(raw)
  assert.equal(card.title, 'Needs your check: No cover image was added.')
  assert.doesNotMatch(card.title, /Files \?\?\?|\bstill unsure\b/i)
  assert.equal(card.raw, raw)

  const rawChevron = 'Publisher not found (Book details › publisher): still unsure, kept as the tool guessed.'
  const cardChevron = plainCard(rawChevron)
  assert.equal(cardChevron.title, 'Needs your check: Publisher not found.')
  assert.equal(cardChevron.raw, rawChevron)
})
