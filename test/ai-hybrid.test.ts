// Hybrid structure: the page reader's label decides where it is sure and the build can make it; the rules back it up; every disagreement is a row.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { PageEvidence } from '../src/engine/pdf/evidence.ts'
import { EGRET_CLASSES } from '../src/engine/ai/classes.ts'
import { hybridPage, hybridBook, hybridSummary, levelFor, type RuleRole } from '../src/engine/ai/hybrid.ts'
import type { DetBox } from '../src/engine/ai/protocol.ts'

const E = (n: string) => EGRET_CLASSES.indexOf(n as never)
const box = (cls: string, score: number, bbox: [number, number, number, number]): DetBox => ({ cls: E(cls), score, bbox })
const ev: PageEvidence = {
  page: 5, printed: '5', w: 400, h: 600, columns: [[40, 360]],
  blocks: [
    { id: 'p5.b01', kind: 'text', bbox: [40, 20, 360, 30], size: 9, lines: 1, text: 'Running head' },
    { id: 'p5.b02', kind: 'text', bbox: [40, 80, 200, 94], size: 12, lines: 1, text: 'Constituents' },
    { id: 'p5.b03', kind: 'text', bbox: [40, 100, 360, 160], size: 11, lines: 4, text: 'A long paragraph of body text that ends.' },
    { id: 'p5.b04', kind: 'text', bbox: [40, 170, 360, 230], size: 11, lines: 4, text: 'Another paragraph, with a full stop.' },
    { id: 'p5.b05', kind: 'text', bbox: [40, 240, 360, 254], size: 14, lines: 1, text: 'Chapter Title' },
    { id: 'p5.b06', kind: 'text', bbox: [40, 300, 360, 330], size: 11, lines: 2, text: 'In the body band.' },
  ],
}
const rules: Record<string, RuleRole> = {
  'p5.b01': { role: 'Artifact' },
  'p5.b02': { role: 'P' },
  'p5.b03': { role: 'P' },
  'p5.b04': { role: 'P' },
  'p5.b05': { role: 'H1', hard: true },
  'p5.b06': { role: 'P' },
}
const sizes = { H2: 14, H3: 12 }

test('a sure heading label on a short body line makes a heading at the nearest level; the rules keep the rest', () => {
  const boxes = [
    box('Page-header', 0.9, [40, 20, 360, 30]),
    box('Section-header', 0.9, [40, 80, 200, 94]),
    box('Text', 0.95, [40, 100, 360, 160]),
    box('List-item', 0.9, [40, 170, 360, 230]),
    box('Text', 0.99, [40, 240, 360, 254]),
    box('Page-footer', 0.9, [40, 300, 360, 330]),
  ]
  const { rows, ops } = hybridPage({ ev, boxes, tier: 'egret', rules, sizes })
  assert.deepEqual(ops, [{ op: 'role', id: 'p5.b02', role: 'H3' }])
  const by = Object.fromEntries(rows.map((r) => [r.id, r]))
  assert.equal(by['p5.b01'].why, '') // agreed
  assert.equal(by['p5.b03'].by, 'ai')
  assert.match(by['p5.b04'].why, /code builds LI/) // recorded, rules kept
  assert.equal(by['p5.b05'].final, 'H1') // a chapter title is not demoted
  assert.equal(by['p5.b06'].why, 'not in the page margin') // never drop body-band text on the model's word
  assert.equal(rows.length, 6)
})

test('below the threshold, or with no box, the rules decide', () => {
  const { rows, ops } = hybridPage({ ev, boxes: [box('Section-header', 0.4, [40, 80, 200, 94])], tier: 'egret', rules, sizes })
  assert.equal(ops.length, 0)
  assert.match(rows.find((r) => r.id === 'p5.b02')!.why, /score 0.40 < 0.5/)
  assert.equal(rows.find((r) => r.id === 'p5.b03')!.why, '')
  assert.equal(rows.find((r) => r.id === 'p5.b03')!.ai, 'abstain')
})

test('a heading change needs the strong score; a paragraph-shaped block never becomes a heading', () => {
  const mid = hybridPage({ ev, boxes: [box('Section-header', 0.7, [40, 80, 200, 94]), box('Section-header', 0.95, [40, 100, 360, 160])], tier: 'egret', rules, sizes })
  assert.equal(mid.ops.length, 0)
  assert.match(mid.rows.find((r) => r.id === 'p5.b02')!.why, /needs 0.8/)
  assert.equal(mid.rows.find((r) => r.id === 'p5.b03')!.why, 'not heading-shaped')
})

test('levels, the book, and the summary', () => {
  assert.equal(levelFor(13.6, sizes), 'H2')
  assert.equal(levelFor(11.5, sizes), 'H3')
  assert.equal(levelFor(30, {}), 'H3')
  const b = hybridBook({ evidence: [ev], boxes: { 5: [box('Section-header', 0.9, [40, 80, 200, 94])] }, tier: 'egret', rules })
  assert.deepEqual(b.decisions, [{ page: 5, by: 'ai', ops: [{ op: 'role', id: 'p5.b02', role: 'H3' }] }])
  const s = hybridSummary(b.rows)
  assert.equal(s.aiChanged, 1)
  assert.deepEqual(s.changes, { 'P→H3': 1 })
})
