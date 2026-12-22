import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildFixItems } from '../src/ui/fix-items.ts'
import type { QcHeadingKey, QcItem, QcSection } from '../src/engine/review/qc.ts'

const ui = (...f: string[]) => readFileSync(join(import.meta.dirname, '..', 'src', 'ui', ...f), 'utf8')

function item(partial: Partial<QcItem> & Pick<QcItem, 'id' | 'msg'>): QcItem {
  return {
    level: 'warn',
    heading: 'text',
    kind: 'Note',
    source: 'Test',
    ...partial,
  }
}

function section(key: QcHeadingKey, items: QcItem[], notRun: string[] = []): QcSection {
  return {
    key,
    title: key,
    checks: '',
    items,
    errors: items.filter((i) => i.level === 'error').length,
    warnings: items.filter((i) => i.level === 'warn').length,
    notRun,
  }
}

test('red problems sort before amber ones, whatever order they arrived in', () => {
  const amberFirst = section('text', [
    item({ id: 'a1', msg: 'Look at this hyphen.' }),
    item({ id: 'r1', level: 'error', msg: 'This link is broken.' }),
    item({ id: 'a2', msg: 'Another look.' }),
  ])
  const redLater = section('metadata', [
    item({ id: 'r2', level: 'error', heading: 'metadata', msg: 'The package is not well formed.' }),
  ])
  const got = buildFixItems({ sections: [amberFirst, redLater] })
  assert.deepEqual(got.items.map((i) => i.id), ['r1', 'r2', 'a1', 'a2'])
  assert.deepEqual(got.items.map((i) => i.severity), ['red', 'red', 'amber', 'amber'])
})

test('the traffic light and the headline follow the red and amber counts', () => {
  const clear = buildFixItems({ sections: [section('text', [])] })
  assert.equal(clear.status, 'green')
  assert.equal(clear.headline, 'All clear! Ready to download.')
  assert.deepEqual(clear.counts, { red: 0, amber: 0 })

  const amber = buildFixItems({ sections: [section('text', [item({ id: 'a', msg: 'One thing to look at.' })])] })
  assert.equal(amber.status, 'amber')
  assert.equal(amber.headline, 'Almost ready — 1 quick thing to look at.')

  const two = buildFixItems({ sections: [section('text', [
    item({ id: 'a', msg: 'One.' }),
    item({ id: 'b', msg: 'Two.' }),
  ])] })
  assert.equal(two.headline, 'Almost ready — 2 quick things to look at.')

  const red = buildFixItems({ sections: [section('text', [
    item({ id: 'r1', level: 'error', msg: 'Broken link.' }),
    item({ id: 'r2', level: 'error', msg: 'Broken link two.' }),
    item({ id: 'a', msg: 'Also look.' }),
  ])] })
  assert.equal(red.status, 'red')
  assert.equal(red.counts.red, 2)
  assert.equal(red.counts.amber, 1)
  assert.equal(red.headline, '2 problems to fix first, then 1 to check.')

  const one = buildFixItems({ sections: [section('text', [item({ id: 'r', level: 'error', msg: 'Broken.' })])] })
  assert.equal(one.headline, '1 problem to fix first.')
})

test('clientWritesAlt hides missing picture words and reports how many', () => {
  const sections = [section('images', [
    item({ id: 'p1', level: 'error', heading: 'images', kind: 'Pictures', msg: 'Picture images/a.jpg has no alt attribute.' }),
    item({ id: 'p2', level: 'error', heading: 'images', kind: 'Pictures', msg: 'Figure on page 5 has missing alt text.' }),
    item({ id: 'p3', level: 'warn', heading: 'images', kind: 'Pictures', msg: 'Picture images/b.png has no description.' }),
    item({ id: 'hy', heading: 'text', kind: 'Soft hyphens', msg: '1 soft hyphen in this file.' }),
  ])]
  const hidden = buildFixItems({ sections, clientWritesAlt: true })
  assert.equal(hidden.hiddenAltCount, 3)
  assert.deepEqual(hidden.items.map((i) => i.id), ['hy'])
  assert.equal(hidden.counts.red, 0)
  assert.equal(hidden.status, 'amber')
  const shown = buildFixItems({ sections, clientWritesAlt: false })
  assert.equal(shown.hiddenAltCount, 0)
  assert.equal(shown.items.filter((i) => i.fixKind === 'picture-words').length, 3)
  assert.equal(shown.status, 'red')
})

test('ignoredIds drops those problems and does not count them as hidden picture words', () => {
  const sections = [section('images', [
    item({ id: 'p1', level: 'error', heading: 'images', kind: 'Pictures', msg: 'Picture a.jpg has no alt attribute.' }),
    item({ id: 'keep', msg: 'A line to check.' }),
  ])]
  const got = buildFixItems({ sections, clientWritesAlt: true, ignoredIds: new Set(['||Picture a.jpg has no alt attribute.']) })
  assert.deepEqual(got.items.map((i) => i.id), ['keep'])
  assert.equal(got.hiddenAltCount, 0)
})

test('fixKind matches split words, hidden dashes, picture words, headings, and ISBN', () => {
  const sections = [section('text', [
    item({ id: 'join', kind: 'Line-end hyphens left in the text', file: 'OEBPS/chapter01.xhtml', page: '12', msg: 'A line-end hyphen is still in the text: “recon- figura”.' }),
    item({ id: 'soft', kind: 'Soft hyphens', msg: '2 soft hyphens (invisible, from InDesign) in this file. The rule says there are none.' }),
    item({ id: 'pic', level: 'error', heading: 'images', kind: 'Pictures', msg: 'Picture images/a.jpg has no alt attribute.' }),
    item({ id: 'head', heading: 'structure', kind: 'Headings and structure', msg: 'PHD-002: Heading level skipped from H1 to H3.' }),
    item({ id: 'isbn', level: 'error', heading: 'metadata', kind: 'Book details and package', msg: 'DOC-01: the e-book ISBN is missing.' }),
    item({ id: 'sec', heading: 'structure', kind: 'Headings and sections', msg: '“Cambia” is an unknown kind of section.' }),
    item({ id: 'guess', kind: 'Left unsure', msg: 'Style “tital”: still unsure, kept as the tool guessed.' }),
  ], ['EPUBCheck did not run here.'])]
  const got = buildFixItems({ sections, bookSections: [{ file: 'chapter01.xhtml', type: 'chapter' }] })
  const byId = Object.fromEntries(got.items.map((i) => [i.id, i]))
  assert.equal(byId.join.fixKind, 'join-word')
  assert.deepEqual(byId.join.payload, { broken: 'recon- figura' })
  assert.equal(byId.join.where, 'Chapter 1, page 12')
  assert.equal(byId.join.preview?.snippet, 'recon- figura')
  assert.equal(byId.soft.fixKind, 'strip-soft-hyphen')
  assert.match(byId.soft.title, /hidden dash/i)
  assert.match(byId.soft.detail, /hidden dash/i)
  assert.equal(byId.pic.fixKind, 'picture-words')
  assert.equal(byId.pic.severity, 'red')
  assert.equal(byId.head.fixKind, 'heading')
  assert.match(byId.head.detail, /Book title/)
  assert.equal(byId.head.tech?.rule, 'PHD-002')
  assert.equal(byId.isbn.fixKind, 'book-detail')
  assert.deepEqual(byId.isbn.payload, { field: 'isbn' })
  assert.match(byId.isbn.detail, /No E-book ISBN is entered yet/)
  assert.equal(byId.isbn.tech?.rule, 'DOC-01')
  assert.equal(byId.sec.fixKind, 'section-type')
  assert.equal(byId.guess.fixKind, 'accept-guess')
  assert.equal(byId['not-run:text:0'], undefined, 'nobody can act on it here, so it is not a task')
  assert.deepEqual(got.info.map((i) => i.id), ['not-run:text:0'], 'but it is still shown')
  assert.deepEqual(got.items.filter((i) => i.severity === 'red').map((i) => i.id), ['pic', 'isbn'])
})

test('the check screen leads with the problem list, collapsible Red/Amber groups, and no 7-areas toggle', () => {
  const list = ui('FixList.tsx')
  const board = ui('ReviewBoard.tsx')
  const css = readFileSync(join(import.meta.dirname, '..', 'src', 'styles.css'), 'utf8')
  assert.match(list, /traffic-bar/)
  assert.match(list, /Picture words are handled by the client/)
  assert.match(list, /Show anyway/)
  assert.match(list, /All \(\{total\}\)/)
  assert.match(list, /Must fix \(\{built\.counts\.red\}\)/)
  assert.match(list, /Quick check \(\{built\.counts\.amber\}\)/)
  assert.match(list, /Must fix first \(\{redItems\.length\}\)/)
  assert.match(list, /Quick things to check \(\{amberItems\.length\}\)/)
  assert.match(list, /className="fix-group red"/)
  assert.match(list, /className="fix-group amber"/)
  assert.match(list, /Tech details/)
  assert.doesNotMatch(list, /disabled=/)
  assert.match(board, /<FixList/)
  assert.doesNotMatch(board, /Group by 7 check areas/)
  assert.match(css, /\.traffic-bar\.red/)
  assert.match(css, /\.traffic-bar\.amber/)
  assert.match(css, /\.traffic-bar\.green/)
  assert.match(css, /\.fix-card\.red/)
  assert.match(css, /\.fix-card\.amber/)
  assert.match(css, /\.fix-card\.on/)
  assert.match(css, /\.fix-filters/)
  assert.match(css, /\.fix-group/)
  assert.match(css, /\.count-pill/)
})

test('a finding the page reader resolved leaves the counts and is listed to undo; its key survives a rebuild', async () => {
  const { qcKey } = await import('../src/engine/review/qc.ts')
  const mk = (id: string, n: number) => item({ id, rule: 'TXT-006', kind: 'Styled runs', file: 'ch1.xhtml', page: '12', msg: `A bold run holds only “(${n})” on page ${n}.` })
  const key = qcKey(mk('f1', 1))
  assert.equal(qcKey(mk('f99', 7)), key, 'ids and the numbers and quoted words in the message do not change the key')
  assert.notEqual(qcKey({ ...mk('f1', 1), page: '13' }), key)
  assert.notEqual(qcKey({ ...mk('f1', 1), rule: 'TXT-010' }), key)
  const s = section('formatting', [mk('f1', 1), item({ id: 'f2', msg: 'Another look.' })])
  const resolution = { how: 'ai' as const, role: 'Epigraph', sources: ['rule', 'det'], p: 0.91, blocks: ['p12.b03'], rule: 'centred' }
  const r = buildFixItems({ sections: [s], resolved: new Map([[key, resolution]]) })
  assert.equal(r.counts.amber, 1)
  assert.deepEqual(r.items.map((i) => i.id), ['f2'])
  assert.deepEqual(r.decided.map((d) => [d.item.id, d.resolution.role]), [['f1', 'Epigraph']])
  assert.equal(buildFixItems({ sections: [s], resolved: new Map() }).counts.amber, 2, 'undo: the item is back')
})
