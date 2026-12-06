import { test } from 'node:test'
import assert from 'node:assert/strict'
import { withHeavyUiJob, isHeavyUiBusy, currentHeavyUiJob } from '../src/ui/heavy-lock.ts'
import { probeNativeDetector, detectNativePage, unloadNativeDetector, probeNativeVlm, askNativeVlmPage, unloadNativeVlm } from '../src/engine/ai/native.ts'
import type { PageEvidence } from '../src/engine/pdf/evidence.ts'

test('withHeavyUiJob serializes concurrent jobs in strict FIFO order', async () => {
  assert.equal(isHeavyUiBusy(), false)
  assert.equal(currentHeavyUiJob(), null)

  const trace: string[] = []
  let active = 0
  let maxActive = 0

  const job = (label: string, ms: number) =>
    withHeavyUiJob(label, async () => {
      active++
      maxActive = Math.max(maxActive, active)
      assert.equal(isHeavyUiBusy(), true)
      assert.equal(currentHeavyUiJob(), label)
      trace.push(`${label}:start`)
      await new Promise((r) => setTimeout(r, ms))
      trace.push(`${label}:end`)
      active--
      return label.toUpperCase()
    })

  const results = await Promise.all([job('first', 25), job('second', 10), job('third', 5)])
  assert.deepEqual(results, ['FIRST', 'SECOND', 'THIRD'])
  assert.equal(maxActive, 1)
  assert.deepEqual(trace, ['first:start', 'first:end', 'second:start', 'second:end', 'third:start', 'third:end'])
  assert.equal(isHeavyUiBusy(), false)
  assert.equal(currentHeavyUiJob(), null)
})

test('withHeavyUiJob recovers cleanly after async rejection and sync throw', async () => {
  const order: string[] = []

  const p1 = withHeavyUiJob('fail-async', async () => {
    order.push('p1')
    throw new Error('boom async')
  })
  const p2 = withHeavyUiJob('fail-sync', () => {
    order.push('p2')
    throw new Error('boom sync')
  })
  const p3 = withHeavyUiJob('ok-after', async () => {
    assert.equal(currentHeavyUiJob(), 'ok-after')
    order.push('p3')
    return 42
  })

  await assert.rejects(p1, /boom async/)
  await assert.rejects(p2, /boom sync/)
  assert.equal(await p3, 42)
  assert.deepEqual(order, ['p1', 'p2', 'p3'])
  assert.equal(isHeavyUiBusy(), false)
  assert.equal(currentHeavyUiJob(), null)
})

test('probeNativeDetector handles 200, non-200, and network failures', async () => {
  const ok = await probeNativeDetector(async (url) => {
    assert.equal(url, '/api/detect')
    return new Response(JSON.stringify({ available: true, models: ['egret', 'ppv3'], providers: ['cpu'], loaded: 'egret' }), { status: 200 })
  })
  assert.deepEqual(ok, { available: true, models: ['egret', 'ppv3'], providers: ['cpu'], loaded: 'egret' })

  const non200 = await probeNativeDetector(async () => new Response('unavailable', { status: 503 }))
  assert.equal(non200, null)

  const netErr = await probeNativeDetector(async () => {
    throw new Error('ECONNREFUSED')
  })
  assert.equal(netErr, null)
})

test('detectNativePage sends base64 RGBA payload to POST /api/detect and parses boxes', async () => {
  const rgba = new Uint8ClampedArray(100_000)
  for (let i = 0; i < rgba.length; i++) rgba[i] = i % 251

  let seenUrl = ''
  let seenMethod = ''
  let seenBody: Record<string, unknown> = {}

  const res = await detectNativePage(
    { rgba, width: 250, height: 100, ptPerPx: 0.75, tier: 'egret', ep: 'cpu' },
    async (url, init) => {
      seenUrl = String(url)
      seenMethod = init?.method ?? 'GET'
      seenBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      return new Response(JSON.stringify({ boxes: [{ cls: 2, score: 0.91, bbox: [10, 20, 100, 50] }], tier: 'egret', ms: 185 }), { status: 200 })
    },
  )

  assert.equal(seenUrl, '/api/detect')
  assert.equal(seenMethod, 'POST')
  assert.equal(seenBody.width, 250)
  assert.equal(seenBody.height, 100)
  assert.equal(seenBody.ptPerPx, 0.75)
  assert.equal(seenBody.tier, 'egret')
  assert.equal(seenBody.ep, 'cpu')
  assert.equal(typeof seenBody.rgbaBase64, 'string')
  const roundTrip = new Uint8ClampedArray(Buffer.from(seenBody.rgbaBase64 as string, 'base64'))
  assert.deepEqual(roundTrip, rgba)
  assert.deepEqual(res, { boxes: [{ cls: 2, score: 0.91, bbox: [10, 20, 100, 50] }], tier: 'egret', ms: 185 })

  await assert.rejects(
    detectNativePage({ rgba: new Uint8ClampedArray(4), width: 1, height: 1, ptPerPx: 1, tier: 'ppv3' }, async () => new Response('err', { status: 500 })),
    /Native detector failed \(500\)/,
  )
})

test('unloadNativeDetector posts to /api/detect/unload and ignores errors', async () => {
  let called = ''
  let method = ''
  await unloadNativeDetector(async (url, init) => {
    called = String(url)
    method = init?.method ?? ''
    return new Response(null, { status: 204 })
  })
  assert.equal(called, '/api/detect/unload')
  assert.equal(method, 'POST')

  await unloadNativeDetector(async () => {
    throw new Error('offline')
  })
})

test('probeNativeVlm queries /api/vlm and returns null on error', async () => {
  const up = await probeNativeVlm(async (url) => {
    assert.equal(url, '/api/vlm')
    return new Response(JSON.stringify({ available: true, running: true, port: 18080 }), { status: 200 })
  })
  assert.deepEqual(up, { available: true, running: true, port: 18080 })

  const down = await probeNativeVlm(async () => new Response('no', { status: 503 }))
  assert.equal(down, null)
})

test('askNativeVlmPage handles valid PageAnswer, invalid JSON, 503, and network throws', async () => {
  const ev: PageEvidence = {
    page: 3,
    printed: '3',
    w: 400,
    h: 600,
    columns: [[40, 360]],
    blocks: [
      { id: 'p3.b01', kind: 'text', bbox: [40, 40, 360, 70], size: 18, bodySize: 11, lines: 1, text: 'Chapter 1', lineIds: ['p3.l01'], role: 'H1' },
    ],
  }
  const answer = {
    page: 3,
    ops: [{ op: 'role', id: 'p3.b01', role: 'H1' }],
    confidence: 0.94,
    reasons: [{ op: 0, why: 'Heading size' }],
  }

  let seenUrl = ''
  let seenMethod = ''
  let seenBody: Record<string, unknown> = {}
  const ok = await askNativeVlmPage(
    { ev, pngBase64: 'AAAA', rules: ['H1 starts chapter'], hints: ['Check title'] },
    async (url, init) => {
      seenUrl = String(url)
      seenMethod = init?.method ?? 'GET'
      seenBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) } }] }), { status: 200 })
    },
  )

  assert.equal(seenUrl, '/api/vlm/chat/completions')
  assert.equal(seenMethod, 'POST')
  assert.equal(seenBody.temperature, 0)
  assert.equal(seenBody.seed, 7)
  assert.equal(seenBody.max_tokens, 4096)
  assert.equal((seenBody.response_format as { type?: string })?.type, 'json_schema')
  assert.equal(ok.ok, true)
  if (ok.ok) assert.deepEqual(ok.answer, answer)

  const invalid = await askNativeVlmPage(
    { ev, pngBase64: 'AAAA' },
    async () => new Response(JSON.stringify({ choices: [{ message: { content: 'not json at all' } }] }), { status: 200 }),
  )
  assert.equal(invalid.ok, false)

  const unavailable = await askNativeVlmPage(
    { ev, pngBase64: 'AAAA' },
    async () => new Response('down', { status: 503 }),
  )
  assert.deepEqual(unavailable, { ok: false, why: 'Local page model is unavailable.' })

  const thrown = await askNativeVlmPage(
    { ev, pngBase64: 'AAAA' },
    async () => {
      throw new Error('ECONNREFUSED')
    },
  )
  assert.deepEqual(thrown, { ok: false, why: 'Local page model is unavailable.' })
})

test('unloadNativeVlm posts to /api/vlm/unload and ignores errors', async () => {
  let called = ''
  let method = ''
  await unloadNativeVlm(async (url, init) => {
    called = String(url)
    method = init?.method ?? ''
    return new Response(JSON.stringify({ ok: true }), { status: 200 })
  })
  assert.equal(called, '/api/vlm/unload')
  assert.equal(method, 'POST')

  await unloadNativeVlm(async () => {
    throw new Error('offline')
  })
})
