// Book data must not leave the computer: no Groq, no OpenRouter, no /api/ai-fix.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { askPage } from '../src/engine/pdf/page-model.ts'
import { askHeadingTie, type TieQuery } from '../src/engine/pdf/headings.ts'
import { matchRequirements } from '../src/engine/spec/ai.ts'
import { readRequirements } from '../src/engine/spec/requirements.ts'
import { compileInstruction } from '../src/engine/spec/instruction.ts'
import { draftPictureAlts } from '../src/engine/epub/alt-ai.ts'
import { aiDetails, callAiFix, frontMatterText } from '../src/engine/review/ai-fix.ts'
import { handleRequest } from '../api/ai-fix.ts'
import { DEFAULT_SETTINGS, setSettings, settings, setHouseSettings, houseSettings } from '../src/engine/settings.ts'
import type { PageEvidence } from '../src/engine/pdf/evidence.ts'

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const ev = (page: number): PageEvidence => ({
  page, printed: String(page), w: 200, h: 300, columns: [[40, 160]],
  blocks: [{ id: `p${page}.b01`, kind: 'text', bbox: [40, 40, 160, 60], size: 12, bodySize: 11, lines: 1, text: 'Chapter', lineIds: [`p${page}.l01`], role: 'H1' }],
  engineOrder: [`p${page}.b01`], engineConfidence: 0.5,
})

function hostsOf(urls: string[]): string[] {
  return urls.map((u) => {
    try { return new URL(u, 'http://local.test').host } catch { return u }
  })
}

test('PDF and picture entry points do not fetch a cloud host or /api/ai-fix', async () => {
  const urls: string[] = []
  const prev = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    urls.push(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    return new Response('{}', { status: 500 })
  }) as typeof fetch
  setSettings({ cloudFix: true })
  try {
    const page = await askPage(
      { apiKey: 'k', baseUrl: 'https://api.groq.com/openai/v1', model: 'm' },
      { ev: ev(1), images: [{ dpi: 72, png: PNG }] },
    )
    assert.equal(page.status, 'unavailable')
    const local = await askPage(
      { apiKey: '', baseUrl: 'http://127.0.0.1:9/v1', model: 'm' },
      { ev: ev(1), images: [{ dpi: 72, png: PNG }] },
      { fetch: globalThis.fetch },
    )
    assert.equal(local.status, 'unavailable')
    const tie: TieQuery = { clusters: [{ key: 'k', look: 'bold', votes: { 1: 1, 2: 1 }, samples: ['Chapter'], pages: [1] }] }
    assert.equal(await askHeadingTie({ apiKey: '', baseUrl: 'https://openrouter.ai/api/v1', model: 'm' }, tie), undefined)
    const compiled = await compileInstruction('Chapters are H1', { apiKey: 'k', baseUrl: 'https://api.groq.com/openai/v1', model: 'm' }, { pages: 2 })
    assert.equal(compiled.ok, false)
    const alts = await draftPictureAlts(
      [{ id: 'a', bytes: PNG, mime: 'image/png', caption: 'A hall', nearby: 'by the field' }],
      'en',
      { apiKey: 'k', baseUrl: 'https://api.groq.com/openai/v1', model: 'm' },
    )
    assert.equal(alts[0].alt, '')
    const meta = { title: '', authors: '', publisher: '', eisbn: '' }
    const details = await aiDetails(meta, frontMatterText(['First published by Example Press']))
    assert.equal(details.meta, meta)
    assert.equal(await callAiFix({ task: 'details', text: 'secret page text' }), undefined)
    const route = await handleRequest(new Request('http://x/api/ai-fix', { method: 'POST', body: JSON.stringify({ task: 'details', text: 'page one', missing: ['title'] }) }))
    assert.deepEqual(await route.json(), { fallback: true })
    const bad = urls.filter((u) => {
      const host = hostsOf([u])[0]
      return u.includes('/api/ai-fix') || (host !== '127.0.0.1:9' && !host.startsWith('127.0.0.1:') && host !== 'localhost')
    })
    assert.deepEqual(bad, [], `unexpected fetches: ${urls.join(', ')}`)
  } finally {
    globalThis.fetch = prev
    setSettings(DEFAULT_SETTINGS)
  }
})

test('source under src has no cloud chat endpoint, with no exceptions', () => {
  const root = join(import.meta.dirname, '..', 'src')
  const walk = (d: string): string[] => readdirSync(d).flatMap((n) => {
    const p = join(d, n)
    return statSync(p).isDirectory() ? walk(p) : [p]
  })
  const hits: string[] = []
  for (const f of walk(root)) {
    if (!/\.(ts|tsx)$/.test(f)) continue
    const text = readFileSync(f, 'utf8')
    if (/api\.groq\.com|openrouter/i.test(text)) hits.push(f)
    if (/https?:\/\/(?!127\.0\.0\.1|localhost)\S*chat\/completions/.test(text)) hits.push(f + ' (remote chat/completions)')
  }
  assert.deepEqual(hits, [])
})

test('api/ai-fix handler never calls fetch', async () => {
  const src = readFileSync(join(import.meta.dirname, '..', 'api', 'ai-fix.ts'), 'utf8')
  assert.doesNotMatch(src, /fetch\s*\(/)
  let calls = 0
  const prev = globalThis.fetch
  globalThis.fetch = (async () => { calls++; return new Response('upstream') }) as typeof fetch
  try {
    await handleRequest(new Request('http://x/api/ai-fix', { method: 'POST', body: '{"task":"choose","items":[]}' }))
    assert.equal(calls, 0)
  } finally {
    globalThis.fetch = prev
  }
})

test('cloudFix stays false even if stored true', () => {
  setSettings({ cloudFix: true })
  setHouseSettings({ cloudFix: true })
  try {
    assert.equal(settings().cloudFix, false)
    assert.equal(houseSettings().cloudFix, false)
  } finally {
    setSettings(DEFAULT_SETTINGS)
    setHouseSettings(DEFAULT_SETTINGS)
  }
})

test('requirements matching makes no fetch at all', async () => {
  let calls = 0
  const prev = globalThis.fetch
  globalThis.fetch = (async () => { calls++; return new Response('{}') }) as typeof fetch
  try {
    const { items } = readRequirements('r.txt', new TextEncoder().encode('Tables must not have header cells\nUse Garamond'))
    assert.ok(items.length > 0)
    await matchRequirements(items)
    assert.equal(calls, 0)
  } finally {
    globalThis.fetch = prev
  }
})
