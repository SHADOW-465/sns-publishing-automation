// Run the page reader's layout model on every page of a PDF, in node, and keep its boxes (numbers only, never book text).
// The build reads them back with SNS_AI_BOXES (test/ai-checks.ts): the same render + detect-io as the browser worker.
//   SNS_AI_RUNTIME=<dir> node --import ./test/setup.ts test/ai-boxes.ts <pdf> <out.json> [egret|ppv3]
import { resolve } from 'node:path'
import { createRequire } from 'node:module'
import { writeFileSync } from 'node:fs'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import { createCanvas } from '@napi-rs/canvas'
import { SIDE, tensorOf, ppExtras, decodeEgret, decodePP, type Tier } from '../src/engine/ai/detect-io.ts'
import type { DetBox } from '../src/engine/ai/protocol.ts'
import { pdfOpen } from '../src/engine/pdf/wasm.ts'
import { read } from './samples.ts'

const runtime = process.env.SNS_AI_RUNTIME
if (!runtime) {
  console.log('ai-boxes: SNS_AI_RUNTIME not set, skipped')
  process.exit(0)
}
const [pdf, outFile, tierArg] = process.argv.slice(2)
const tier: Tier = tierArg === 'ppv3' ? 'ppv3' : 'egret'
const ort = createRequire(resolve(runtime, 'package.json'))('onnxruntime-web')
ort.env.wasm.numThreads = 1
const session = await ort.InferenceSession.create(resolve(runtime, 'models', `${tier}.onnx`), { executionProviders: ['wasm'] })
const doc = await pdfjs.getDocument(pdfOpen(new Uint8Array(read(resolve(pdf)))) as never).promise
const side = SIDE[tier]
const pages: Record<number, DetBox[]> = {}
const t0 = Date.now()
for (let n = 1; n <= doc.numPages; n++) {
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
  const t = new ort.Tensor('float32', tensorOf(sq.getContext('2d').getImageData(0, 0, side, side).data, side, tier), [1, 3, side, side])
  const ptPerPx = 1 / k
  if (tier === 'egret') {
    const o = await session.run({ pixel_values: t })
    pages[n] = decodeEgret(o.logits.data, o.pred_boxes.data, o.logits.dims[1], full.width * ptPerPx, full.height * ptPerPx)
  } else {
    const x = ppExtras(full.width, full.height)
    const o = await session.run({ image: t, im_shape: new ort.Tensor('float32', Float32Array.from(x.imShape), [1, 2]), scale_factor: new ort.Tensor('float32', Float32Array.from(x.scaleFactor), [1, 2]) })
    pages[n] = decodePP(o.fetch_name_0.data, ptPerPx, Number(o.fetch_name_1.data[0]))
  }
  page.cleanup()
  if (n % 40 === 0) console.log(`${n}/${doc.numPages} ${((Date.now() - t0) / 1000 / n).toFixed(2)} s/page`)
}
const r = (x: number) => Math.round(x * 100) / 100
writeFileSync(resolve(outFile), JSON.stringify({ tier, pages: Object.fromEntries(Object.entries(pages).map(([n, bs]) => [n, bs.map((b) => ({ ...b, score: r(b.score), bbox: b.bbox.map(r) }))])) }))
console.log(`${tier}: ${doc.numPages} pages, ${Object.values(pages).flat().length} boxes, ${((Date.now() - t0) / 1000).toFixed(0)} s → ${outFile}`)
