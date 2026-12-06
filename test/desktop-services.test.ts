import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type RequestListener } from 'node:http'
import type { AddressInfo } from 'node:net'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { withHeavyLock, heavyLockState } from '../server/heavy-lock.mjs'
import {
  SIDE as srvSIDE,
  tensorOf as srvTensorOf,
  ppExtras as srvPpExtras,
  decodeEgret as srvDecodeEgret,
  decodePP as srvDecodePP,
  detectorHandler,
} from '../server/detector-service.mjs'
import { llamaHandler } from '../server/llama-service.mjs'
import { parseVerapdfOutput, verapdfHandler } from '../server/verapdf-service.mjs'
import {
  SIDE as srcSIDE,
  tensorOf as srcTensorOf,
  ppExtras as srcPpExtras,
  decodeEgret as srcDecodeEgret,
  decodePP as srcDecodePP,
} from '../src/engine/ai/detect-io.ts'

async function withServer(handler: RequestListener, fn: (baseUrl: string) => Promise<void>) {
  const srv = createServer(handler)
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve))
  const port = (srv.address() as AddressInfo).port
  try {
    await fn(`http://127.0.0.1:${port}`)
  } finally {
    srv.closeAllConnections?.()
    await new Promise<void>((resolve) => srv.close(() => resolve()))
  }
}

test('withHeavyLock serializes jobs in FIFO order, tracks state, and recovers from errors', async () => {
  assert.deepEqual(heavyLockState(), { active: null, queued: 0 })

  const events: string[] = []
  let concurrent = 0
  let maxConcurrent = 0

  const p1 = withHeavyLock('job-1', async () => {
    concurrent++
    maxConcurrent = Math.max(maxConcurrent, concurrent)
    events.push('start-1')
    assert.equal(heavyLockState().active, 'job-1')
    await new Promise((r) => setTimeout(r, 20))
    events.push('end-1')
    concurrent--
    return 'r1'
  })

  const p2 = withHeavyLock('job-2', async () => {
    concurrent++
    maxConcurrent = Math.max(maxConcurrent, concurrent)
    try {
      events.push('start-2')
      assert.equal(heavyLockState().active, 'job-2')
      throw new Error('boom')
    } finally {
      concurrent--
    }
  })

  const p3 = withHeavyLock('job-3', async () => {
    concurrent++
    maxConcurrent = Math.max(maxConcurrent, concurrent)
    events.push('start-3')
    assert.equal(heavyLockState().active, 'job-3')
    await new Promise((r) => setTimeout(r, 10))
    events.push('end-3')
    concurrent--
    return 'r3'
  })

  assert.equal(heavyLockState().active, 'job-1')
  assert.equal(heavyLockState().queued, 2)

  assert.equal(await p1, 'r1')
  await assert.rejects(p2, /boom/)
  assert.equal(await p3, 'r3')

  assert.equal(maxConcurrent, 1)
  assert.deepEqual(events, ['start-1', 'end-1', 'start-2', 'start-3', 'end-3'])
  assert.deepEqual(heavyLockState(), { active: null, queued: 0 })
})

test('detector-service math matches src/engine/ai/detect-io.ts exactly', () => {
  assert.deepEqual(srvSIDE, srcSIDE)

  const rgba = Uint8Array.from([
    255, 128, 51, 255,
    10, 20, 30, 255,
    200, 100, 50, 128,
    0, 0, 0, 255,
  ])
  assert.deepEqual(srvTensorOf(rgba, 2, 'egret'), srcTensorOf(rgba, 2, 'egret'))
  assert.deepEqual(srvTensorOf(rgba, 2, 'ppv3'), srcTensorOf(rgba, 2, 'ppv3'))

  assert.deepEqual(srvPpExtras(500, 400), srcPpExtras(500, 400))
  assert.deepEqual(srvPpExtras(612, 792), srcPpExtras(612, 792))

  const nc = 17
  const logits = new Float32Array(3 * nc).fill(-10)
  logits[9] = 3.2
  logits[nc + 7] = -4.5
  logits[2 * nc + 2] = 0.8
  const boxes = Float32Array.from([
    0.5, 0.25, 0.5, 0.1,
    0.1, 0.1, 0.1, 0.1,
    0.3, 0.6, 0.2, 0.4,
  ])
  assert.deepEqual(srvDecodeEgret(logits, boxes, 3, 400, 600), srcDecodeEgret(logits, boxes, 3, 400, 600))

  const rows = Float32Array.from([
    22, 0.91, 10, 20, 110, 220, 0,
    2, 0.2, 0, 0, 1, 1, 1,
    17, 0.77, 30, 40, 200, 90, 2,
    22, 0.9, 0, 0, 1, 1, 3,
  ])
  assert.deepEqual(srvDecodePP(rows, 1.5, 3), srcDecodePP(rows, 1.5, 3))
})

test('parseVerapdfOutput handles JSON pass, JSON fail, XML MRR fail, and invalid output', () => {
  const jsonPass = JSON.stringify({
    report: {
      jobs: [{
        validationReport: {
          profileName: 'PDF/UA-1 validation profile',
          isCompliant: true,
          ruleSummaries: [
            { ruleId: { specification: 'ISO_14289_1', clause: '7.1', testNumber: 1 }, ruleStatus: 'PASSED', description: 'Tagged PDF' },
          ],
        },
      }],
    },
  })
  assert.deepEqual(parseVerapdfOutput(jsonPass), {
    compliant: true,
    errors: [],
    warnings: [],
    profile: 'ua1',
  })

  const jsonFail = JSON.stringify({
    report: {
      jobs: [{
        validationReport: {
          isCompliant: false,
          ruleSummaries: [
            { ruleId: { specification: 'ISO_14289_1', clause: '7.1', testNumber: 3 }, status: 'FAILED', description: 'Missing document title' },
            { ruleId: { specification: 'ISO_14289_1', clause: '7.2', testNumber: 1 }, status: 'PASSED', description: 'Ok' },
          ],
        },
      }],
    },
  })
  assert.deepEqual(parseVerapdfOutput(jsonFail), {
    compliant: false,
    errors: ['[ISO_14289_1 7.1-3] Missing document title'],
    warnings: [],
    profile: 'ua1',
  })

  const xmlFail = `<?xml version="1.0" encoding="utf-8"?>
  <report>
    <jobs><job>
      <validationReport profileName="PDF/UA-1" isCompliant="false">
        <details>
          <ruleSummaries>
            <rule specification="ISO 14289-1:2014" clause="7.3" testNumber="1" status="failed">
              <description>Figure &amp; alt text required</description>
            </rule>
            <rule specification="ISO 14289-1:2014" clause="7.4" testNumber="2" status="passed">
              <description>Headings OK</description>
            </rule>
          </ruleSummaries>
        </details>
      </validationReport>
    </job></jobs>
  </report>`
  assert.deepEqual(parseVerapdfOutput(xmlFail), {
    compliant: false,
    errors: ['[ISO 14289-1:2014 7.3-1] Figure & alt text required'],
    warnings: [],
    profile: 'ua1',
  })

  assert.equal(parseVerapdfOutput(''), null)
  assert.equal(parseVerapdfOutput('Error: Unable to access jarfile'), null)
})

test('detectorHandler GET/POST responses when binaries are not installed', async () => {
  await withServer(detectorHandler, async (base) => {
    const getRes = await fetch(`${base}/api/detect`)
    assert.equal(getRes.status, 200)
    const status = await getRes.json() as { available: boolean; models: string[]; providers: string[]; loaded: string | null }
    assert.equal(typeof status.available, 'boolean')
    assert.ok(Array.isArray(status.models))
    assert.ok(status.providers.includes('cpu'))
    assert.equal(status.loaded, null)

    const unloadRes = await fetch(`${base}/api/detect/unload`, { method: 'POST' })
    assert.equal(unloadRes.status, 200)
    assert.deepEqual(await unloadRes.json(), { ok: true })

    if (!status.available) {
      const postRes = await fetch(`${base}/api/detect`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ tier: 'egret' }),
      })
      assert.equal(postRes.status, 503)
      const body = await postRes.json() as { error: string }
      assert.ok(body.error)
    }
  })
})

test('llamaHandler GET/POST responses when binaries are not installed', async () => {
  await withServer(llamaHandler, async (base) => {
    const getRes = await fetch(`${base}/api/vlm`)
    assert.equal(getRes.status, 200)
    const status = await getRes.json() as { available: boolean; running: boolean; port: number | null }
    assert.equal(typeof status.available, 'boolean')
    assert.equal(status.running, false)
    assert.equal(status.port, null)

    const unloadRes = await fetch(`${base}/api/vlm/unload`, { method: 'POST' })
    assert.equal(unloadRes.status, 200)
    assert.deepEqual(await unloadRes.json(), { ok: true })

    if (!status.available) {
      const postRes = await fetch(`${base}/api/vlm/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ messages: [] }),
      })
      assert.equal(postRes.status, 503)
      const body = await postRes.json() as { error: string }
      assert.ok(body.error)
    }
  })
})

test('verapdfHandler GET/POST responses when binaries are not installed', async () => {
  await withServer(verapdfHandler, async (base) => {
    const getRes = await fetch(`${base}/api/verapdf`)
    assert.equal(getRes.status, 200)
    const status = await getRes.json() as { available: boolean }
    assert.equal(typeof status.available, 'boolean')

    if (!status.available) {
      const postRes = await fetch(`${base}/api/verapdf`, {
        method: 'POST',
        body: new Uint8Array([0x25, 0x50, 0x44, 0x46]),
      })
      assert.equal(postRes.status, 503)
      const body = await postRes.json() as { error: string }
      assert.ok(body.error)
    }
  })
})

test('server/*.mjs files never import anything from src/', () => {
  const root = join(import.meta.dirname, '..')
  for (const name of ['heavy-lock.mjs', 'detector-service.mjs', 'llama-service.mjs', 'verapdf-service.mjs']) {
    const code = readFileSync(join(root, 'server', name), 'utf8')
    assert.doesNotMatch(code, /from\s+['"][^'"]*src\//, `${name} must not import from src/`)
  }
})
