import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { handle, groq, POST, handleRequest } from '../api/ai-fix.ts'
import { aiDetails, callAiFix, frontMatterText } from '../src/engine/review/ai-fix.ts'
import { setTokenGetter } from '../src/auth/token.ts'
import { DEFAULT_SETTINGS, setSettings, settings } from '../src/engine/settings.ts'

test('ai-fix route: every task is fallback and groq does not call fetch', async () => {
  let calls = 0
  const prev = globalThis.fetch
  globalThis.fetch = (async () => { calls++; return new Response('no') }) as typeof fetch
  try {
    assert.deepEqual(await handle(), { fallback: true })
    await assert.rejects(groq(), /cloud inference is off/)
    assert.equal(calls, 0)
  } finally {
    globalThis.fetch = prev
  }
})

test('ai-fix route: handleRequest is fallback and does not call fetch', async () => {
  let calls = 0
  const prev = globalThis.fetch
  globalThis.fetch = (async () => { calls++; return new Response('no') }) as typeof fetch
  try {
    const r = await handleRequest(new Request('http://x/api/ai-fix', { method: 'POST', headers: { 'x-cloud-fix': '1' }, body: JSON.stringify({ task: 'vision', image: 'data:image/jpeg;base64,AAAA' }) }))
    assert.equal(r.status, 200)
    assert.deepEqual(await r.json(), { fallback: true })
    assert.equal(calls, 0)
  } finally {
    globalThis.fetch = prev
  }
})

test('ai-fix route: POST without CLERK_SECRET_KEY is 503', async () => {
  const old = process.env.CLERK_SECRET_KEY
  delete process.env.CLERK_SECRET_KEY
  try {
    const r = await POST(new Request('http://x/api/ai-fix', { method: 'POST', body: '{}' }))
    assert.equal(r.status, 503)
    const body = await r.json() as { fallback?: boolean; error?: string }
    assert.equal(body.fallback, true)
    assert.equal(body.error, 'sign-in is not configured')
    assert.equal(r.headers.get('cache-control'), 'no-store')
  } finally {
    if (old === undefined) delete process.env.CLERK_SECRET_KEY
    else process.env.CLERK_SECRET_KEY = old
  }
})

test('client: callAiFix never fetches, even when cloudFix was stored true', async () => {
  setSettings({ cloudFix: true })
  let calls = 0
  const spy = (async () => { calls++; return new Response(JSON.stringify({ found: { publisher: 'Cybirdy Publishing' } }), { status: 200 }) }) as unknown as typeof fetch
  setTokenGetter(async () => 'session-token')
  try {
    assert.equal(settings().cloudFix, false)
    assert.equal(await callAiFix({ task: 'details', text: 'abc', missing: ['title'] }, { fetchImpl: spy }), undefined)
    const meta = { title: 'T', authors: 'A', publisher: '', eisbn: '' }
    const r = await aiDetails(meta, frontMatterText(['First published by Cybirdy Publishing']), { fetchImpl: spy })
    assert.equal(r.meta, meta)
    assert.equal(r.notes.length, 0)
    assert.equal(calls, 0)
  } finally {
    setTokenGetter(null)
    setSettings(DEFAULT_SETTINGS)
  }
})

test('no browser source mentions GROQ_API_KEY', () => {
  const walk = (d: string): string[] => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]))
  for (const f of walk('src')) assert.ok(!readFileSync(f, 'utf8').includes('GROQ_API_KEY'), f)
})
