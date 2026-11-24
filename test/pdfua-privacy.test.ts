// Accessible PDF picture drafting stays on this computer unless the online helper is switched on.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { draftPictureAlts, saveVisionConfig, type VisionConfig } from '../src/engine/epub/alt-ai.ts'
import { DEFAULT_SETTINGS, setSettings } from '../src/engine/settings.ts'
import { draftUaPictures } from '../src/ui/ua-draft.ts'

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const fig = { key: 'fig-1', thumb: png, caption: 'A hall' }

test('with the switch off, Accessible PDF picture drafting makes no online call and does not read the saved key', async () => {
  setSettings(DEFAULT_SETTINGS)
  const mem = new Map<string, string>()
  const prevLs = globalThis.localStorage
  Object.assign(globalThis, {
    localStorage: {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => mem.set(k, v),
      removeItem: (k: string) => mem.delete(k),
    },
  })
  saveVisionConfig({ apiKey: 'sk-stored', baseUrl: 'https://api.groq.com/openai/v1', model: 'qwen/qwen3.8-27b' })
  let calls = 0
  const prev = globalThis.fetch
  globalThis.fetch = (async () => { calls++; return Response.json({ choices: [{ message: { content: 'leaked' } }] }) }) as typeof fetch
  try {
    const r = await draftUaPictures([fig], ['fig-1'], 'en')
    assert.deepEqual(r, { ok: false, reason: 'off' })
    assert.equal(calls, 0)
    const direct = await draftPictureAlts(
      [{ id: fig.key, bytes: png, mime: 'image/jpeg', caption: fig.caption, nearby: '' }],
      'en',
      { apiKey: 'sk-stored', baseUrl: 'https://api.groq.com/openai/v1', model: 'qwen/qwen3.8-27b' } satisfies VisionConfig,
      undefined,
      globalThis.fetch,
    )
    assert.equal(calls, 0)
    assert.equal(direct[0].alt, '')
  } finally {
    globalThis.fetch = prev
    Object.assign(globalThis, { localStorage: prevLs })
    setSettings(DEFAULT_SETTINGS)
  }
})

test('the Accessible PDF screen does not call the picture service unless the Settings switch is on', () => {
  const root = join(import.meta.dirname, '..', 'src')
  const ua = readFileSync(join(root, 'ui', 'ua-draft.ts'), 'utf8')
  const guard = ua.indexOf('if (!settings().cloudFix) return { ok: false, reason: \'off\' }')
  const draftCall = ua.indexOf('draftPictureAlts(')
  const keyRead = ua.indexOf('visionConfig()')
  assert.ok(guard >= 0 && draftCall > guard && keyRead > guard, 'the switch is checked before any picture request or saved key is read')
  const screen = readFileSync(join(root, 'ui', 'PdfUaFlow.tsx'), 'utf8')
  assert.match(screen, /settings\(\)\.cloudFix/)
  assert.match(screen, /draftUaPictures\(/)
  assert.doesNotMatch(screen, /const visionOn = true/)
  assert.doesNotMatch(screen, /draftPictureAlts\(|visionConfig\(/)
  assert.match(screen, /The optional online helper is off/)
  for (const f of ['PdfFlow.tsx', 'IndesignFlow.tsx']) {
    const code = readFileSync(join(root, 'ui', f), 'utf8')
    assert.match(code, /const visionOn = settings\(\)\.cloudFix/, `${f} uses the same switch`)
    assert.match(code, /if \(!settings\(\)\.cloudFix\) return undefined/, `${f} does not call the picture service while the switch is off`)
    assert.doesNotMatch(code, /const visionOn = true/, `${f} is not always on`)
  }
})
