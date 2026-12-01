// Page reader on a real book, in node: the same detect-io + match + agree + resolve as the browser, onnxruntime-web WASM on one thread.
// Skips unless SNS_AI_RUNTIME (a folder with `npm i onnxruntime-web@1.31.1` and models/egret.onnx, models/ppv3.onnx) is set. Prints counts, never book text.
//   1. SNS_AI_DUMP=1 node --import ./test/setup.ts test/ai-checks.ts <pdf> <cover> <baseDir>        (before: evidence.json, open.json)
//   2. SNS_AI_RUNTIME=<dir> node --import ./test/setup.ts test/ai-eval.ts <pdf> <cover> <baseDir> <afterDir> [egret|ppv3]
import { resolve } from 'node:path'
import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import { createCanvas } from '@napi-rs/canvas'
import { SIDE, tensorOf, ppExtras, decodeEgret, decodePP, type Tier } from '../src/engine/ai/detect-io.ts'
import { resolvePage, pageBlocks, changingOps, type OpenItem } from '../src/engine/ai/resolve.ts'
import type { BookRole } from '../src/engine/ai/classes.ts'
import type { PageEvidence } from '../src/engine/pdf/evidence.ts'
import type { PageDecision } from '../src/engine/pdf/decision.ts'
import { read } from './samples.ts'

const runtime = process.env.SNS_AI_RUNTIME
if (!runtime) {
  console.log('ai-eval: SNS_AI_RUNTIME not set, skipped')
  process.exit(0)
}
const [pdf, cover, baseDir, afterDir, tierArg] = process.argv.slice(2)
const tier: Tier = tierArg === 'ppv3' ? 'ppv3' : 'egret'
const ort = createRequire(resolve(runtime, 'package.json'))('onnxruntime-web')
ort.env.wasm.numThreads = 1

const { evidence, rules: engineRoles } = JSON.parse(readFileSync(resolve(baseDir, 'evidence.json'), 'utf8')) as { evidence: PageEvidence[]; rules: Record<string, string> }
const open = JSON.parse(readFileSync(resolve(baseDir, 'open.json'), 'utf8')) as (Omit<OpenItem, 'blocks'> & { heading?: string })[]
const ROLE: Record<string, BookRole> = { body: 'P', title: 'H1', subhead: 'H2', subhead2: 'H3', caption: 'Caption', drop: 'Artifact' }
const rules: Record<string, BookRole> = Object.fromEntries(Object.entries(engineRoles).flatMap(([id, r]) => (ROLE[r] ? [[id, ROLE[r]]] : [])))
const LAYOUT = new Set(['Layout and style', 'Headings and sections', 'Tables', 'Order of the parts', 'Pages, notes and links'])

// items by evidence page (the item's page is the printed one)
const evOfPrinted = new Map<string, PageEvidence>()
for (const e of evidence) if (!evOfPrinted.has(e.printed)) evOfPrinted.set(e.printed, e)
const byPage = new Map<number, OpenItem[]>()
for (const it of open) {
  const e = it.page ? evOfPrinted.get(it.page) : undefined
  if (!e || !LAYOUT.has(it.kind)) continue
  byPage.set(e.page, [...(byPage.get(e.page) ?? []), { ...it, blocks: pageBlocks(e, rules) }])
}
const limit = Number(process.env.SNS_AI_LIMIT) || Infinity // a short run only checks the model's output; it skips the rebuild
const pages = [...byPage.keys()].sort((a, b) => a - b).slice(0, limit)
console.log(`${tier}: ${pages.length} pages with layout checks, ${[...byPage.values()].flat().length} items`)

const doc = await pdfjs.getDocument({ data: new Uint8Array(read(resolve(pdf))), useSystemFonts: true } as never).promise
const session = await ort.InferenceSession.create(resolve(runtime, 'models', tier === 'ppv3' ? 'ppv3.onnx' : 'egret.onnx'), { executionProviders: ['wasm'] })
const side = SIDE[tier]
let peak = 0
const decisions: PageDecision[] = []
const resolved: Record<string, unknown> = {}
const byKind = new Map<string, number>()
let ms = 0
let ops = 0
let agreed = 0
let boxesN = 0
for (const n of pages) {
  const t0 = Date.now()
  const page = await doc.getPage(n)
  const vp1 = page.getViewport({ scale: 1 })
  const k = 800 / Math.max(vp1.width, vp1.height)
  const vp = page.getViewport({ scale: k })
  const full = createCanvas(Math.round(vp.width), Math.round(vp.height))
  const g = full.getContext('2d')
  g.fillStyle = '#fff'
  g.fillRect(0, 0, full.width, full.height)
  await page.render({ canvasContext: g, viewport: vp, canvas: full, intent: 'print' } as never).promise
  const sq = createCanvas(side, side)
  sq.getContext('2d').drawImage(full, 0, 0, side, side)
  const px = sq.getContext('2d').getImageData(0, 0, side, side).data
  const t = new ort.Tensor('float32', tensorOf(px, side, tier), [1, 3, side, side])
  const ptPerPx = 1 / k
  let boxes
  if (tier === 'egret') {
    const o = await session.run({ pixel_values: t })
    boxes = decodeEgret(o.logits.data, o.pred_boxes.data, o.logits.dims[1], full.width * ptPerPx, full.height * ptPerPx)
  } else {
    const x = ppExtras(full.width, full.height)
    const o = await session.run({
      image: t,
      im_shape: new ort.Tensor('float32', Float32Array.from(x.imShape), [1, 2]),
      scale_factor: new ort.Tensor('float32', Float32Array.from(x.scaleFactor), [1, 2]),
    })
    boxes = decodePP(o.fetch_name_0.data, ptPerPx, Number(o.fetch_name_1.data[0]))
  }
  boxesN += boxes.length
  if (limit < 3) console.log('debug', full.width, full.height, ptPerPx.toFixed(3), evidence[n - 1].w, evidence[n - 1].h, JSON.stringify(boxes.slice(0, 4).map((b) => [b.cls, +b.score.toFixed(2), ...b.bbox.map(Math.round)])), JSON.stringify(evidence[n - 1].blocks.slice(0, 3).map((b) => b.bbox.map(Math.round))))
  const ev = evidence[n - 1]
  const r = resolvePage({ ev, boxes, tier, rules, items: byPage.get(n) })
  const keep = changingOps(r.decision.ops, rules)
  agreed += r.decision.ops.length
  if (keep.length) (decisions.push({ ...r.decision, ops: keep }), (ops += keep.length))
  for (const x of r.resolutions) {
    resolved[x.key] = x.resolution
    const it = byPage.get(n)!.find((i) => i.blocks.join() === x.resolution.blocks.join())
    byKind.set(it?.kind ?? '?', (byKind.get(it?.kind ?? '?') ?? 0) + 1)
  }
  page.cleanup()
  ms += Date.now() - t0
  peak = Math.max(peak, process.memoryUsage().rss)
}
mkdirSync(resolve(afterDir), { recursive: true })
writeFileSync(resolve(afterDir, 'decisions.json'), JSON.stringify(decisions))
writeFileSync(resolve(afterDir, 'resolved.json'), JSON.stringify(resolved))
console.log(`boxes ${boxesN}, roles agreed ${agreed}, ops that change anything ${ops} on ${decisions.length} pages, resolved ${Object.keys(resolved).length}`)
console.log('resolved by kind:', JSON.stringify(Object.fromEntries(byKind)))
console.log(`seconds per page ${(ms / 1000 / pages.length).toFixed(2)}, peak RSS ${(peak / 1e6).toFixed(0)} MB`)

if (limit < Infinity) process.exit(0)
const run = spawnSync(process.execPath, ['--max-old-space-size=3000', '--import', './test/setup.ts', 'test/ai-checks.ts', pdf, cover, afterDir], {
  env: { ...process.env, SNS_AI_DECISIONS: resolve(afterDir, 'decisions.json'), SNS_AI_RESOLVED: resolve(afterDir, 'resolved.json'), SNS_AI_RUNTIME: '' },
  encoding: 'utf8',
  maxBuffer: 1 << 28,
})
const lines = (run.stdout ?? '').split('\n').filter((l) => /^== |^ai lock|decided by the page reader|block lock/.test(l))
console.log(lines.join('\n'))
if (run.status) console.log('ai-checks exit', run.status, (run.stderr ?? '').slice(-400))
