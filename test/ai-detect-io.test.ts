// detect-io on synthetic tensors: the layouts the real model files have (read from them, 1 Dec 2026).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tensorOf, ppExtras, decodeEgret, decodePP, SIDE } from '../src/engine/ai/detect-io.ts'
import { PP_CLASSES } from '../src/engine/ai/classes.ts'

test('tensorOf: CHW, /255 for Egret, ImageNet mean/std for PP', () => {
  const rgba = Uint8Array.from([255, 0, 51, 255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255])
  const e = tensorOf(rgba, 2, 'egret')
  assert.equal(e.length, 12)
  assert.deepEqual([e[0], e[4], e[8]].map((x) => +x.toFixed(2)), [1, 0, 0.2])
  const p = tensorOf(rgba, 2, 'ppv3')
  assert.equal(+p[0].toFixed(3), +((1 - 0.485) / 0.229).toFixed(3))
  assert.equal(+p[4].toFixed(3), +((0 - 0.456) / 0.224).toFixed(3))
  assert.deepEqual(SIDE, { egret: 640, ppv3: 800 })
})

test('ppExtras: scale is 800 over the picture height, then width', () => {
  assert.deepEqual(ppExtras(500, 400), { imShape: [800, 800], scaleFactor: [2, 1.6] })
})

test('decodeEgret: best class per query, sigmoid score, cx/cy/w/h to page points, weak queries dropped', () => {
  const nc = 17
  const logits = new Float32Array(2 * nc).fill(-10)
  logits[9] = 3 // query 0: Text
  logits[nc + 7] = -5 // query 1 stays weak
  const boxes = Float32Array.from([0.5, 0.25, 0.5, 0.1, 0.1, 0.1, 0.1, 0.1])
  const d = decodeEgret(logits, boxes, 2, 400, 600)
  assert.equal(d.length, 1)
  assert.equal(d[0].cls, 9)
  assert.ok(Math.abs(d[0].score - 1 / (1 + Math.exp(-3))) < 1e-6)
  assert.deepEqual(d[0].bbox.map((x) => Math.round(x)), [100, 120, 300, 180])
})

test('decodePP: rows of 7, picture pixels to points, count and cut respected', () => {
  const rows = Float32Array.from([22, 0.9, 10, 20, 110, 220, 0, 2, 0.2, 0, 0, 1, 1, 1, 22, 0.9, 0, 0, 1, 1, 2])
  const d = decodePP(rows, 2, 2)
  assert.equal(d.length, 1)
  assert.deepEqual(d[0], { cls: 22, score: Math.fround(0.9), bbox: [20, 40, 220, 440], order: 0 })
  assert.equal(PP_CLASSES[22], 'text')
  assert.equal(PP_CLASSES[17], 'paragraph_title')
})
