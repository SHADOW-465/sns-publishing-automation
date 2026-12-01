// Page-reader worker. Fetches the pinned runtime and detector from jsdelivr / huggingface, checks sha256, caches in OPFS,
// and answers with ids and numbers only. Nothing here sends the book anywhere.
import { RUNTIME, detectorFile, ORT_WASM_PATH, needBytes, type PinnedFile } from '../../engine/ai/models.ts'
import { pickDetector } from '../../engine/ai/device.ts'
import type { FailStage, FromWorker, ToWorker } from '../../engine/ai/protocol.ts'

const post = (m: FromWorker) => (self as unknown as Worker).postMessage(m)
let abort: AbortController | undefined
let session: { run(f: Record<string, unknown>): Promise<Record<string, { data: ArrayLike<number> }>>; inputNames: string[] } | undefined
let ort: { Tensor: new (t: string, d: ArrayLike<number>, s: number[]) => unknown } | undefined
let side = 800

class Fail extends Error {
  constructor(readonly stage: FailStage) { super(stage) }
}

const sha = async (b: Uint8Array) =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', b as BufferSource))].map((x) => x.toString(16).padStart(2, '0')).join('')

const cacheDir = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('page-reader', { create: true })

/** Bytes of a pinned file: from OPFS if it hashes right, else downloaded (with progress) and hashed before it is kept. */
async function bytesOf(f: PinnedFile): Promise<Uint8Array> {
  const dir = await cacheDir().catch(() => undefined)
  const name = f.sha256 + '.bin'
  if (dir) {
    try {
      const file = await (await dir.getFileHandle(name)).getFile()
      if (file.size === f.bytes) {
        const b = new Uint8Array(await file.arrayBuffer())
        if ((await sha(b)) === f.sha256) return b
      }
    } catch { /* not cached */ }
  }
  let res: Response
  try { res = await fetch(f.url, { signal: abort?.signal }) } catch (e) { if ((e as Error).name === 'AbortError') throw e; throw new Fail('download') }
  if (!res.ok || !res.body) throw new Fail('download')
  const out = new Uint8Array(f.bytes)
  let n = 0
  const rd = res.body.getReader()
  for (;;) {
    let r: ReadableStreamReadResult<Uint8Array>
    try { r = await rd.read() } catch (e) { if ((e as Error).name === 'AbortError') throw e; throw new Fail('download') }
    if (r.done) break
    if (n + r.value.length > f.bytes) throw new Fail('hash')
    out.set(r.value, n)
    n += r.value.length
    post({ t: 'progress', file: f.id, loaded: n, total: f.bytes })
  }
  if (n !== f.bytes || (await sha(out)) !== f.sha256) throw new Fail('hash')
  try {
    if (dir) {
      const w = await (await dir.getFileHandle(name, { create: true })).createWritable()
      await w.write(out as BufferSource)
      await w.close()
    }
  } catch { /* the cache is optional */ }
  return out
}

async function probe() {
  type Adapter = { features: Set<string>; isFallbackAdapter?: boolean; info?: { vendor: string; architecture: string } }
  const gpuApi = (navigator as unknown as { gpu?: { requestAdapter(): Promise<Adapter | null> } }).gpu
  const ad = gpuApi ? await gpuApi.requestAdapter().catch(() => null) : null
  const est = await navigator.storage.estimate().catch(() => ({ quota: 0, usage: 0 }))
  const persisted = await navigator.storage.persist().catch(() => false)
  const mem = (navigator as unknown as { deviceMemory?: number }).deviceMemory ?? 0
  const gpu = ad ? { f16: ad.features.has('shader-f16'), vendor: ad.info?.vendor ?? '', arch: ad.info?.architecture ?? '', fallback: Boolean(ad.isFallbackAdapter) } : null
  post({ t: 'device', gpu, mem, cores: navigator.hardwareConcurrency ?? 1, quota: est.quota ?? 0, usage: est.usage ?? 0, persisted })
  return { gpu, mem, free: (est.quota ?? 0) - (est.usage ?? 0) }
}

async function load(tier: 'egret' | 'ppv3') {
  const t0 = performance.now()
  const p = await probe()
  const pick = pickDetector(p)
  if (pick.tier === 'none') throw new Fail('space')
  const use = tier === 'ppv3' && pick.tier === 'ppv3' ? 'ppv3' : 'egret'
  const model = detectorFile(use)
  if (p.free < needBytes(model.bytes)) throw new Fail('space')
  let lib: unknown
  try {
    const js = await bytesOf(RUNTIME[0])
    lib = await import(/* @vite-ignore */ URL.createObjectURL(new Blob([js as BlobPart], { type: 'text/javascript' })))
  } catch (e) {
    if (e instanceof Fail || (e as Error).name === 'AbortError') throw e
    throw new Fail('runtime')
  }
  const onnx = lib as {
    env: { wasm: { numThreads: number; wasmPaths: string } }
    InferenceSession: { create(b: Uint8Array, o: unknown): Promise<NonNullable<typeof session>> }
    Tensor: NonNullable<typeof ort>['Tensor']
  }
  onnx.env.wasm.numThreads = 1 // ponytail: one thread; the page is not cross-origin isolated
  onnx.env.wasm.wasmPaths = ORT_WASM_PATH
  const bytes = await bytesOf(model)
  const backend = use === 'ppv3' ? 'webgpu' : 'wasm'
  try {
    session = await onnx.InferenceSession.create(bytes, { executionProviders: [backend] })
  } catch { throw new Fail('init') }
  ort = onnx
  side = use === 'ppv3' ? 800 : 640
  post({ t: 'ready', backend, ms: Math.round(performance.now() - t0) })
}

/** UNVERIFIED against the real model files: input names and [n,6|7] output rows follow the export notes; the eval run checks them. */
async function detect(page: number, img: ImageBitmap, ptPerPx: number) {
  if (!session || !ort) throw new Fail('init')
  const t0 = performance.now()
  const g = new OffscreenCanvas(side, side).getContext('2d')!
  g.drawImage(img, 0, 0, side, side)
  const px = g.getImageData(0, 0, side, side).data
  const f = new Float32Array(3 * side * side)
  for (let i = 0; i < side * side; i++) for (let k = 0; k < 3; k++) f[k * side * side + i] = px[i * 4 + k] / 255
  const sx = (img.width / side) * ptPerPx
  const sy = (img.height / side) * ptPerPx
  const feeds: Record<string, unknown> = {}
  for (const n of session.inputNames) {
    if (n === 'im_shape') feeds[n] = new ort.Tensor('float32', Float32Array.of(side, side), [1, 2])
    else if (n === 'scale_factor') feeds[n] = new ort.Tensor('float32', Float32Array.of(1, 1), [1, 2])
    else feeds[n] = new ort.Tensor('float32', f, [1, 3, side, side])
  }
  const d = Object.values(await session.run(feeds))[0].data
  const w = d.length % 7 === 0 && d.length % 6 !== 0 ? 7 : 6
  const boxes = []
  for (let i = 0; i + w <= d.length; i += w) {
    if (d[i + 1] < 0.3) continue
    boxes.push({
      cls: d[i], score: d[i + 1],
      bbox: [d[i + 2] * sx, d[i + 3] * sy, d[i + 4] * sx, d[i + 5] * sy] as [number, number, number, number],
      ...(w === 7 ? { order: d[i + 6] } : {}),
    })
  }
  img.close()
  post({ t: 'boxes', page, boxes, ms: Math.round(performance.now() - t0) })
}

self.onmessage = async (e: MessageEvent<ToWorker>) => {
  const m = e.data
  try {
    if (m.t === 'probe') await probe()
    else if (m.t === 'load') { abort = new AbortController(); await load(m.tier === 'ppv3' ? 'ppv3' : 'egret') }
    else if (m.t === 'detect') await detect(m.page, m.img, m.ptPerPx)
    else if (m.t === 'cancel') { abort?.abort(); post({ t: 'cancelled' }) }
    else if (m.t === 'dispose') { session = undefined; self.close() }
  } catch (err) {
    if ((err as Error).name === 'AbortError') return post({ t: 'cancelled' })
    post({ t: 'error', stage: err instanceof Fail ? err.stage : 'init' })
  }
}
