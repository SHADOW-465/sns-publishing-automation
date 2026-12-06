// Tier 2 local VLM (llama-server + Qwen3.5-0.8B GGUF) bound strictly to 127.0.0.1.
// Plain ESM, self-contained (no imports from src/).
//   GET  /api/vlm                   → { available, running, port }
//   POST /api/vlm/unload            → { ok: true }
//   POST /api/vlm/chat/completions  → OpenAI-compatible response | 503 { error }
import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createServer } from 'node:net'
import { cpus } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { modelDirs, unloadDetector } from './detector-service.mjs'
import { withHeavyLock } from './heavy-lock.mjs'

const here = dirname(fileURLToPath(import.meta.url))

export const IDLE_MS = 90_000
const STARTUP_TIMEOUT_MS = 60_000

/** @returns {string[]} */
export function llamaDirs() {
  return [
    process.env.LLAMA_HOME,
    process.resourcesPath && join(process.resourcesPath, 'tools', 'llama'),
    resolve(here, '../tools/llama'),
  ].filter(Boolean)
}

/** @returns {string | null} */
export function findLlamaBin() {
  const name = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server'
  for (const dir of llamaDirs()) {
    for (const candidate of [join(dir, name), join(dir, 'bin', name)]) {
      if (existsSync(candidate)) return candidate
    }
  }
  return null
}

/**
 * @param {string | undefined} envVal
 * @param {string} defaultName
 * @returns {string | null}
 */
function resolveModelFile(envVal, defaultName) {
  if (envVal && existsSync(envVal)) return envVal
  const name = envVal || defaultName
  for (const dir of modelDirs()) {
    const p = join(dir, name)
    if (existsSync(p)) return p
  }
  return null
}

/** @returns {{ model: string, mmproj: string } | null} */
export function findVlmModels() {
  const model = resolveModelFile(process.env.VLM_MODEL, 'Qwen3.5-0.8B-Q4_K_M.gguf')
  const mmproj = resolveModelFile(process.env.VLM_MMPROJ, 'mmproj-F16.gguf')
  return model && mmproj ? { model, mmproj } : null
}

/** @type {import('node:child_process').ChildProcess | null} */
let child = null
/** @type {number | null} */
let activePort = null
/** @type {Promise<number> | null} */
let starting = null
/** @type {ReturnType<typeof setTimeout> | null} */
let idleTimer = null

function touchIdleTimer() {
  if (idleTimer) clearTimeout(idleTimer)
  idleTimer = setTimeout(() => {
    void shutdownLlama()
  }, IDLE_MS)
  idleTimer.unref?.()
}

/** @returns {Promise<number>} */
function pickEphemeralPort() {
  return new Promise((resolvePort, rejectPort) => {
    const srv = createServer()
    srv.unref()
    srv.on('error', rejectPort)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      srv.close((err) => (err ? rejectPort(err) : resolvePort(port)))
    })
  })
}

/** Shut down any running `llama-server` process cleanly. */
export async function shutdownLlama() {
  if (idleTimer) {
    clearTimeout(idleTimer)
    idleTimer = null
  }
  const proc = child
  child = null
  activePort = null
  starting = null
  if (!proc) return
  try {
    proc.kill()
  } catch { /* already exited */ }
  if (process.platform === 'win32' && proc.pid) {
    await new Promise((done) =>
      execFile('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { windowsHide: true }, () => done()),
    )
  }
}

/** @returns {{ available: boolean, running: boolean, port: number | null }} */
export function llamaStatus() {
  const running = Boolean(child && !child.killed && child.exitCode === null && activePort !== null)
  return {
    available: Boolean(findLlamaBin() && findVlmModels()),
    running,
    port: running ? activePort : null,
  }
}

/**
 * Ensure `llama-server` is running on `127.0.0.1:<port>`, unloading Tier 1 first.
 * @returns {Promise<number>}
 */
async function ensureLlama() {
  if (child && !child.killed && child.exitCode === null && activePort !== null) {
    touchIdleTimer()
    return activePort
  }
  if (starting) return starting

  starting = (async () => {
    const bin = findLlamaBin()
    const models = findVlmModels()
    if (!bin || !models) throw new Error('Local VLM (llama-server / GGUF) is not installed in tools/')

    // Strict Tier 1 / Tier 2 mutual exclusion: release any ONNX detector session before spawning llama-server.
    await unloadDetector()

    const port = await pickEphemeralPort()
    const threads = Math.max(1, Math.min(4, Math.floor(cpus().length / 2) || 1))
    const args = [
      '-m', models.model,
      '--mmproj', models.mmproj,
      '--host', '127.0.0.1',
      '--port', String(port),
      '-c', '2048',
      '--threads', String(threads),
      '-ngl', '0',
    ]

    const proc = spawn(bin, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true })
    let stderrTail = ''
    let exited = false
    proc.stderr?.on('data', (chunk) => {
      stderrTail = (stderrTail + chunk.toString('utf8')).slice(-1024)
    })
    proc.on('exit', () => {
      exited = true
      if (child === proc) {
        child = null
        activePort = null
        if (idleTimer) {
          clearTimeout(idleTimer)
          idleTimer = null
        }
      }
    })

    child = proc
    activePort = port

    const deadline = Date.now() + STARTUP_TIMEOUT_MS
    const healthUrl = `http://127.0.0.1:${port}/health`
    while (Date.now() < deadline) {
      if (exited || child !== proc) {
        throw new Error(`llama-server exited before becoming ready${stderrTail ? `: ${stderrTail.trim()}` : ''}`)
      }
      try {
        const res = await fetch(healthUrl)
        if (res.ok) {
          touchIdleTimer()
          return port
        }
      } catch { /* still starting */ }
      await new Promise((r) => setTimeout(r, 200))
    }

    await shutdownLlama()
    throw new Error('llama-server timed out waiting for /health')
  })().finally(() => {
    starting = null
  })

  return starting
}

/** @param {import('node:http').IncomingMessage} req @returns {Promise<Buffer>} */
function readBody(req) {
  return new Promise((resolveBody, rejectBody) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => resolveBody(Buffer.concat(chunks)))
    req.on('error', rejectBody)
  })
}

/**
 * Connect-style handler for `/api/vlm`, `/api/vlm/unload`, and `/api/vlm/chat/completions`.
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 */
export function llamaHandler(req, res) {
  res.setHeader('content-type', 'application/json')
  const pathname = new URL(req.url ?? '/', 'http://x').pathname

  if (req.method === 'GET' && (pathname === '/' || pathname === '/api/vlm')) {
    return void res.end(JSON.stringify(llamaStatus()))
  }

  if (req.method === 'POST' && (pathname === '/unload' || pathname === '/api/vlm/unload')) {
    void withHeavyLock('vlm-unload', () => shutdownLlama())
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

  if (req.method === 'POST' && (pathname === '/chat/completions' || pathname === '/api/vlm/chat/completions')) {
    if (!findLlamaBin() || !findVlmModels()) {
      res.statusCode = 503
      return void res.end(JSON.stringify({ error: 'Local VLM (llama-server / GGUF) is not installed in tools/' }))
    }

    void readBody(req)
      .then(async (buf) => {
        const result = await withHeavyLock('vlm', async () => {
          const port = await ensureLlama()
          touchIdleTimer()
          const upstream = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: buf,
          })
          const text = await upstream.text()
          touchIdleTimer()
          return { status: upstream.status, text }
        })
        res.statusCode = result.status
        res.end(result.text)
      })
      .catch((err) => {
        res.statusCode = 503
        res.end(JSON.stringify({ error: String(err?.message ?? err) }))
      })
    return
  }

  res.statusCode = 404
  res.end(JSON.stringify({ error: 'Not found' }))
}

/** @returns {import('vite').Plugin} */
export function llamaPlugin() {
  return {
    name: 'llama-service',
    configureServer: (s) => void s.middlewares.use('/api/vlm', llamaHandler),
    configurePreviewServer: (s) => void s.middlewares.use('/api/vlm', llamaHandler),
  }
}
