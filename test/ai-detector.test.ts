// The page reader's pure parts, with a fake detector: classes, matching, agreement, resolve, pins, protocol, device.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { PageEvidence } from '../src/engine/pdf/evidence.ts'
import { classOf, PP_CLASSES, EGRET_CLASSES } from '../src/engine/ai/classes.ts'
import { matchPage, fakeDetector, filterBoxes } from '../src/engine/ai/match.ts'
import { agree, AGREE_SCORE } from '../src/engine/ai/agree.ts'
import { resolvePage } from '../src/engine/ai/resolve.ts'
import { pickDetector } from '../src/engine/ai/device.ts'
import { RUNTIME, PPV3, EGRET, VLM_Q4F16, VLM_Q4, VLM_CPU, needBytes, detectorFile } from '../src/engine/ai/models.ts'
import { qcKey } from '../src/engine/review/qc.ts'

const ev: PageEvidence = {
  page: 2, printed: '2', w: 400, h: 600, columns: [[40, 360]],
  blocks: [
    { id: 'p2.b01', kind: 'text', bbox: [40, 40, 360, 70], size: 24, bodySize: 11, lines: 1, role: 'H1' },
    { id: 'p2.b02', kind: 'text', bbox: [40, 100, 360, 160], size: 11, bodySize: 11, lines: 4, role: 'P' },
    { id: 'p2.b03', kind: 'text', bbox: [40, 170, 360, 230], size: 11, bodySize: 11, lines: 4, role: 'P' },
    { id: 'p2.f01', kind: 'figure', bbox: [40, 240, 200, 340] },
  ],
}
const PPV = (n: string) => PP_CLASSES.indexOf(n as never)
const boxes = [
  { cls: PPV('doc_title'), score: 0.95, bbox: [40, 40, 360, 70] as [number, number, number, number] },
  { cls: PPV('text'), score: 0.92, bbox: [38, 98, 362, 162] as [number, number, number, number] },
  { cls: PPV('footnote'), score: 0.6, bbox: [40, 170, 360, 230] as [number, number, number, number] },
  { cls: PPV('image'), score: 0.9, bbox: [40, 240, 200, 340] as [number, number, number, number] },
]

test('class maps cover every index and abstain beyond them', () => {
  for (let i = 0; i < PP_CLASSES.length; i++) assert.ok(classOf('ppv3', i))
  for (let i = 0; i < EGRET_CLASSES.length; i++) assert.ok(classOf('egret', i))
  assert.equal(classOf('ppv3', 99).kind, 'abstain')
  assert.equal(classOf('egret', 7).kind, 'heading')
})

test('match: coverage for text, IoU for figures, weak boxes dropped', () => {
  const m = matchPage(ev, fakeDetector(boxes), 'ppv3')
  assert.equal(m.find((x) => x.id === 'p2.b02')!.abstain, false)
  assert.equal(m.find((x) => x.id === 'p2.f01')!.role?.kind, 'figure')
  assert.equal(filterBoxes([{ cls: 2, score: 0.1, bbox: [0, 0, 1, 1] }]).length, 0)
  assert.ok(matchPage(ev, [], 'ppv3').every((x) => x.abstain))
})

test('agree: only same role, high score, not high-impact', () => {
  assert.equal(agree({ rule: 'P', det: 'P', score: AGREE_SCORE }), 'auto')
  assert.equal(agree({ rule: 'P', det: 'P', score: 0.5 }), 'needs a look')
  assert.equal(agree({ rule: 'P', det: 'Note', score: 0.99 }), 'needs a look')
  assert.equal(agree({ rule: 'H1', det: 'heading', score: 0.99 }), 'needs a look')
  assert.equal(agree({ rule: 'Artifact', det: 'Artifact', score: 0.99, bodySized: true }), 'needs a look')
})

test('resolve: agreed block gets an op and closes its item; disagreement stays open; no words anywhere', () => {
  const item = (b: string[], msg: string) => ({ blocks: b, rule: 'r', kind: 'k', file: 'f', page: '2', msg })
  const open = [item(['p2.b02'], 'one'), item(['p2.b03'], 'two')]
  const r = resolvePage({ ev, boxes, tier: 'ppv3', rules: { 'p2.b01': 'H1', 'p2.b02': 'P', 'p2.b03': 'P' }, items: open })
  assert.deepEqual(r.decision.ops, [{ op: 'role', id: 'p2.b02', role: 'P' }])
  assert.equal(r.decision.by, 'ai')
  assert.equal(r.resolutions.length, 1)
  assert.equal(r.resolutions[0].key, qcKey({ rule: 'r', kind: 'k', file: 'f', page: '2', msg: 'one' }))
  assert.equal(r.resolutions[0].resolution.how, 'ai')
  const left = open.filter((i) => !r.resolutions.some((x) => x.key === qcKey({ rule: i.rule, kind: i.kind, file: i.file, page: i.page, msg: i.msg })))
  assert.equal(left.length, 1)
  assert.equal(left[0].msg, 'two')
  assert.ok(!r.decision.ops.some((o) => o.op === 'merge'))
})

test('device tiers', () => {
  assert.equal(pickDetector({ gpu: { f16: true, fallback: false }, mem: 8, free: 1e9 }).tier, 'ppv3')
  assert.equal(pickDetector({ gpu: { f16: true, fallback: true }, mem: 8, free: 1e9 }).tier, 'egret')
  assert.equal(pickDetector({ gpu: null, mem: 2, free: 1e9 }).tier, 'none')
  assert.deepEqual(pickDetector({ gpu: null, mem: 8, free: 1e6 }), { tier: 'none', why: 'quota' })
})

test('pins: full sha256, commit-pinned hosts only', () => {
  const all = [...RUNTIME, PPV3, EGRET, ...VLM_Q4F16, ...VLM_Q4, ...VLM_CPU]
  for (const f of all) {
    assert.match(f.sha256, /^[0-9a-f]{64}$/)
    assert.ok(f.bytes > 0)
    const u = new URL(f.url)
    assert.ok(['huggingface.co', 'cdn.jsdelivr.net'].includes(u.host), f.url)
    if (u.host === 'huggingface.co') assert.match(u.pathname, /\/resolve\/[0-9a-f]{40}\//)
  }
  assert.equal(detectorFile('egret'), EGRET)
  assert.equal(needBytes(100e6), 320e6)
})

test('protocol: no free-text string fields in worker answers', () => {
  const src = readFileSync(join(import.meta.dirname, '..', 'src/engine/ai/protocol.ts'), 'utf8')
  const out = src.slice(src.indexOf('export type FromWorker'), src.indexOf('/** Box in PDF'))
  // every string-typed field is an id, a GPU vendor/arch id, or a file id
  const strings = [...out.matchAll(/(\w+): string/g)].map((m) => m[1]).sort()
  assert.deepEqual(strings, ['arch', 'file', 'id', 'vendor'])
  assert.doesNotMatch(out, /\b(text|msg|message|reason|prose)\??:/)
})

test('src/engine/ai and src/ui/ai fetch only huggingface.co / cdn.jsdelivr.net and never import ai-fix', () => {
  const root = join(import.meta.dirname, '..', 'src')
  const walk = (d: string): string[] => {
    try { return readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : [p] }) } catch { return [] }
  }
  for (const f of [...walk(join(root, 'engine', 'ai')), ...walk(join(root, 'ui', 'ai'))].filter((p) => /\.tsx?$/.test(p))) {
    const t = readFileSync(f, 'utf8')
    assert.doesNotMatch(t, /ai-fix/, f)
    for (const m of t.matchAll(/https?:\/\/([a-z0-9.-]+)/gi)) assert.ok(['huggingface.co', 'cdn.jsdelivr.net'].includes(m[1]), `${f}: ${m[1]}`)
  }
})
