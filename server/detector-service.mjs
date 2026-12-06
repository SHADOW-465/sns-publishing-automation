// Tier 1 local layout detector (Egret-m / PP-DocLayoutV3) over onnxruntime-node.
// Plain ESM, self-contained (no imports from src/).
//   GET  /api/detect         → { available, models, providers, loaded }
//   POST /api/detect         → { boxes, tier, ms, ep } | 503 { error }
//   POST /api/detect/unload  → { ok: true }
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { cpus } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { withHeavyLock } from './heavy-lock.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const req = createRequire(import.meta.url)

/** @type {Record<'egret' | 'ppv3', number>} */
export const SIDE = { egret: 640, ppv3: 800 }

const MEAN = [0.485, 0.456, 0.406]
const STD = [0.229, 0.224, 0.225]

/**
 * RGBA pixels of a side×side picture → CHW float32.
 * @param {ArrayLike<number>} rgba
 * @param {number} side
 * @param {'egret' | 'ppv3'} tier
 * @returns {Float32Array}
 */
export function tensorOf(rgba, side, tier) {
  const n = side * side
  const f = new Float32Array(3 * n)
  for (let i = 0; i < n; i++)
    for (let k = 0; k < 3; k++) {
      const v = rgba[i * 4 + k] / 255
      f[k * n + i] = tier === 'ppv3' ? (v - MEAN[k]) / STD[k] : v
    }
  return f
}

/**
 * The two extra inputs of PP-DocLayoutV3 for a picture that was w×h before it was stretched to 800×800.
 * @param {number} w
 * @param {number} h
 * @returns {{ imShape: number[], scaleFactor: number[] }}
 */
export const ppExtras = (w, h) => ({ imShape: [800, 800], scaleFactor: [800 / h, 800 / w] })

const sigmoid = (x) => 1 / (1 + Math.exp(-x))

/**
 * Egret: best class per query, boxes to page points. `w`,`h` = the page in points.
 * @param {ArrayLike<number>} logits
 * @param {ArrayLike<number>} boxes
 * @param {number} q
 * @param {number} w
 * @param {number} h
 * @param {number} [nc]
 * @param {number} [cut]
 * @returns {Array<{ cls: number, score: number, bbox: [number, number, number, number] }>}
 */
export function decodeEgret(logits, boxes, q, w, h, nc = 17, cut = 0.3) {
  const out = []
  for (let i = 0; i < q; i++) {
    let best = 0
    for (let c = 1; c < nc; c++) if (logits[i * nc + c] > logits[i * nc + best]) best = c
    const score = sigmoid(logits[i * nc + best])
    if (score < cut) continue
    const [cx, cy, bw, bh] = [boxes[i * 4], boxes[i * 4 + 1], boxes[i * 4 + 2], boxes[i * 4 + 3]]
    out.push({ cls: best, score, bbox: [(cx - bw / 2) * w, (cy - bh / 2) * h, (cx + bw / 2) * w, (cy + bh / 2) * h] })
  }
  return out
}

/**
 * PP-DocLayoutV3: rows of 7 in picture pixels; `ptPerPx` takes them to page points. `count` is `fetch_name_1[0]` when there is one.
 * @param {ArrayLike<number>} rows
 * @param {number} ptPerPx
 * @param {number} [count]
 * @param {number} [cut]
 * @returns {Array<{ cls: number, score: number, bbox: [number, number, number, number], order: number }>}
 */
export function decodePP(rows, ptPerPx, count, cut = 0.3) {
  const n = Math.min(Math.floor(rows.length / 7), count ?? Infinity)
  const out = []
  for (let i = 0; i < n; i++) {
    const r = i * 7
    if (rows[r + 1] < cut || rows[r] < 0) continue
    out.push({ cls: rows[r], score: rows[r + 1], bbox: [rows[r + 2] * ptPerPx, rows[r + 3] * ptPerPx, rows[r + 4] * ptPerPx, rows[r + 5] * ptPerPx], order: rows[r + 6] })
  }
  return out
}

/** @returns {string[]} */
export function ortDirs() {
  return [
    process.env.ORT_HOME,
    process.resourcesPath && join(process.resourcesPath, 'tools', 'ort'),
    resolve(here, '../tools/ort'),
  ].filter(Boolean)
}

/** @returns {string[]} */
export function modelDirs() {
  return [
    process.env.MODELS_HOME,
    process.resourcesPath && join(process.resourcesPath, 'tools', 'models'),
    resolve(here, '../tools/models'),
  ].filter(Boolean)
}

/** @returns {string | null} */
export function findOrt() {
  for (const dir of ortDirs()) {
    const nested = join(dir, 'node_modules', 'onnxruntime-node')
    if (existsSync(join(nested, 'package.json'))) return nested
    const pkgPath = join(dir, 'package.json')
    if (existsSync(pkgPath)) {
      try {
        if (JSON.parse(readFileSync(pkgPath, 'utf8')).name === 'onnxruntime-node') return dir
      } catch { /* ignore invalid package.json */ }
    }
  }
  return null
}

const MODEL_FILES = {
  egret: ['egret.onnx', 'model.onnx'],
  ppv3: ['PP-DocLayoutV3.onnx', 'ppv3.onnx'],
}

/**
 * @param {'egret' | 'ppv3'} tier
 * @returns {string | null}
 */
export function findModel(tier) {
  const names = MODEL_FILES[tier]
  if (!names) return null
  for (const dir of modelDirs()) {
    for (const name of names) {
      const p = join(dir, name)
      if (existsSync(p)) return p
    }
  }
  return null
}

/** @returns {string[]} */
export function availableModels() {
  return /** @type {Array<'egret' | 'ppv3'>} */ (['egret', 'ppv3']).filter((t) => !!findModel(t))
}

/** @returns {string[]} */
export function availableProviders() {
  return process.platform === 'win32' ? ['cpu', 'dml'] : ['cpu']
}

/** @type {any} */
let session = null
/** @type {'egret' | 'ppv3' | null} */
let loadedTier = null
/** @type {'cpu' | 'dml' | null} */
let loadedEp = null

/** Release the currently loaded ONNX session, if any. Must not acquire withHeavyLock. */
export async function unloadDetector() {
  const s = session
  session = null
  loadedTier = null
  loadedEp = null
  if (s) await s.release?.()
}

/** @returns {{ available: boolean, models: string[], providers: string[], loaded: string | null }} */
export function detectorStatus() {
  const models = availableModels()
  return {
    available: Boolean(findOrt() && models.length > 0),
    models,
    providers: availableProviders(),
    loaded: loadedTier,
  }
}

/**
 * Run layout detection on an RGBA page buffer under the heavy-job FIFO lock.
 * @param {{ rgbaBase64: string | Uint8Array, width: number, height: number, ptPerPx?: number, tier?: 'egret' | 'ppv3', ep?: 'cpu' | 'dml' }} opts
 * @returns {Promise<{ boxes: Array<{ cls: number, score: number, bbox: [number, number, number, number], order?: number }>, tier: 'egret' | 'ppv3', ms: number, ep: 'cpu' | 'dml' } | null>}
 */
export async function runDetect(opts) {
  const tier = opts?.tier === 'ppv3' ? 'ppv3' : 'egret'
  const ortPath = findOrt()
  const modelPath = findModel(tier)
  if (!ortPath || !modelPath) return null

  const effectiveEp = opts?.ep === 'dml' || (!opts?.ep && process.env.ORT_EP === 'dml') ? 'dml' : 'cpu'
  const ptPerPx = typeof opts?.ptPerPx === 'number' && opts.ptPerPx > 0 ? opts.ptPerPx : 1

  return withHeavyLock('detect', async () => {
    const ort = req(ortPath)
    if (session && (loadedTier !== tier || loadedEp !== effectiveEp)) {
      await unloadDetector()
    }
    if (!session) {
      const intraOpNumThreads = Math.max(1, Math.min(4, Math.floor(cpus().length / 2) || 1))
      const executionProviders = effectiveEp === 'dml' ? ['dml', 'cpu'] : ['cpu']
      session = await ort.InferenceSession.create(modelPath, { executionProviders, intraOpNumThreads })
      loadedTier = tier
      loadedEp = effectiveEp
    }

    const side = SIDE[tier]
    const rgba = typeof opts.rgbaBase64 === 'string' ? Buffer.from(opts.rgbaBase64, 'base64') : opts.rgbaBase64
    if (!rgba || rgba.length < side * side * 4) {
      throw new Error(`Expected ${side * side * 4} RGBA bytes for ${tier}, got ${rgba ? rgba.length : 0}`)
    }

    const t0 = Date.now()
    const input = new ort.Tensor('float32', tensorOf(rgba, side, tier), [1, 3, side, side])
    let boxes
    if (tier === 'egret') {
      const out = await session.run({ pixel_values: input })
      boxes = decodeEgret(out.logits.data, out.pred_boxes.data, out.logits.dims[1], opts.width * ptPerPx, opts.height * ptPerPx)
    } else {
      const x = ppExtras(opts.width, opts.height)
      const out = await session.run({
        image: input,
        im_shape: new ort.Tensor('float32', Float32Array.from(x.imShape), [1, 2]),
        scale_factor: new ort.Tensor('float32', Float32Array.from(x.scaleFactor), [1, 2]),
      })
      const count = out.fetch_name_1 ? Number(out.fetch_name_1.data[0]) : undefined
      boxes = decodePP(out.fetch_name_0.data, ptPerPx, count)
    }
    return { boxes, tier, ms: Date.now() - t0, ep: effectiveEp }
  })
}

/**
 * Read request body up to `limit` bytes.
 * @param {import('node:http').IncomingMessage} req
 * @returns {Promise<Buffer>}
 */
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

/**
 * Connect-style handler for `/api/detect` and `/api/detect/unload`.
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 */
export function detectorHandler(req, res) {
  res.setHeader('content-type', 'application/json')
  const pathname = new URL(req.url ?? '/', 'http://x').pathname
  if (req.method !== 'POST') {
    return void res.end(JSON.stringify(detectorStatus()))
  }
  if (pathname === '/unload' || pathname === '/api/detect/unload') {
    void withHeavyLock('detect-unload', () => unloadDetector())
      .then(() => {
        res.statusCode = 200
        res.end(JSON.stringify({ ok: true }))
      })
      .catch((err) => {
        res.statusCode = 500
        res.end(JSON.stringify({ error: String(err?.message ?? err) }))
      })
    return
  }

  void readBody(req)
    .then(async (buf) => {
      let body
      try {
        body = buf.length ? JSON.parse(buf.toString('utf8')) : {}
      } catch {
        res.statusCode = 400
        return void res.end(JSON.stringify({ error: 'Invalid JSON body' }))
      }
      const tier = body?.tier === 'ppv3' ? 'ppv3' : 'egret'
      if (!findOrt() || !findModel(tier)) {
        res.statusCode = 503
        return void res.end(JSON.stringify({ error: 'Local detector is not installed in tools/' }))
      }
      if (typeof body?.rgbaBase64 !== 'string' || typeof body?.width !== 'number' || typeof body?.height !== 'number') {
        res.statusCode = 400
        return void res.end(JSON.stringify({ error: 'Missing rgbaBase64, width, or height' }))
      }
      const result = await runDetect(body)
      res.statusCode = result ? 200 : 503
      res.end(JSON.stringify(result ?? { error: 'Local detector is not installed in tools/' }))
    })
    .catch((err) => {
      res.statusCode = 500
      res.end(JSON.stringify({ error: String(err?.message ?? err) }))
    })
}

/** @returns {import('vite').Plugin} */
export function detectorPlugin() {
  return {
    name: 'detector-service',
    configureServer: (s) => void s.middlewares.use('/api/detect', detectorHandler),
    configurePreviewServer: (s) => void s.middlewares.use('/api/detect', detectorHandler),
  }
}
