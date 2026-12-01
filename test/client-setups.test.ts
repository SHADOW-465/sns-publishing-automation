import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { BrowserStore, MemoryStore, setStore, store } from '../src/engine/spec/store.ts'
import { SupabaseStore } from '../src/engine/spec/supabase-store.ts'
import { createClient, deleteClient, duplicateClient, listClientSetups, saveClientFonts } from '../src/engine/spec/client-setups.ts'
import { openSpec, setRule } from '../src/engine/spec/session.ts'
import { resolve } from '../src/engine/spec/layers.ts'
import { CLIENT_FILES } from '../src/clients/index.ts'
import { parseWithBytes, stringifyWithBytes } from '../src/engine/spec/bytes-json.ts'
import { setSettings, DEFAULT_SETTINGS, settings } from '../src/engine/settings.ts'
import { chooseFont, fontStack } from '../src/engine/fonts/substitutes.ts'

const read = (rel: string) => readFileSync(new URL(`../src/${rel}`, import.meta.url), 'utf8')
const fresh = () => setStore(new MemoryStore())
const shipped = CLIENT_FILES[0].name

test('deleteLayer removes a saved layer and says whether there was one', async () => {
  const s = new MemoryStore()
  await s.saveLayer({ level: 'client', name: 'Acme', values: {}, sources: {}, waivers: {}, updatedAt: '' })
  assert.equal(await s.deleteLayer('client', 'acme'), true)
  assert.equal(await s.getLayer('client', 'Acme'), undefined)
  assert.equal(await s.deleteLayer('client', 'Acme'), false)
})

test('SupabaseStore.deleteLayer sends an HTTP DELETE on level and name', async () => {
  const calls: { url: string; method?: string }[] = []
  const real = globalThis.fetch
  globalThis.fetch = (async (url: string, init?: RequestInit) => (calls.push({ url: String(url), method: init?.method }), new Response('[{"level":"client"}]', { status: 200 }))) as typeof fetch
  try {
    assert.equal(await new SupabaseStore('https://x.supabase.co', 'key').deleteLayer('client', ' Acme Books '), true)
  } finally {
    globalThis.fetch = real
  }
  assert.equal(calls[0].method, 'DELETE')
  assert.match(calls[0].url, /layers\?level=eq\.client&name=eq\.Acme%20Books$/)
})

test('add, duplicate and delete a client; decisions are appended, never rewritten', async () => {
  fresh()
  await createClient('Acme Books', 'Acme Imprint', 'Sam')
  await assert.rejects(createClient('acme books', '', 'Sam'), /already a client/)
  await assert.rejects(createClient('  ', '', 'Sam'), /name/)
  await assert.rejects(createClient(shipped, '', 'Sam'), /already a client/, 'a shipped name is taken too')
  let sp = await openSpec({ client: 'Acme Books', series: '', book: '' })
  sp = await setRule(sp, 'client', 'A11Y-01', 'warn', 'Sam')
  const copy = await duplicateClient('Acme Books', 'Acme Kids', 'Sam')
  assert.equal(copy.values['A11Y-01'], 'warn')
  assert.equal(copy.match, 'Acme Imprint')
  assert.equal((await store().getLayer('client', 'Acme Books'))?.values['A11Y-01'], 'warn', 'the original is untouched')
  const before = (await store().listDecisions()).length
  assert.equal(await deleteClient('Acme Kids', 'Sam'), 'removed')
  assert.equal(await store().getLayer('client', 'Acme Kids'), undefined)
  const after = await store().listDecisions()
  assert.equal(after.length, before + 1)
  assert.match(after[0].detail, /deleted/)
  assert.ok(sp)
})

test('a shipped client can be copied, edited into an overlay, and its overlay deleted; the shipped file stays', async () => {
  fresh()
  const files = readdirSync(new URL('../src/clients/', import.meta.url)).sort()
  assert.equal((await listClientSetups()).find((c) => c.name === shipped)?.saved, undefined)
  assert.equal(await deleteClient(shipped, 'Sam'), 'built-in', 'nothing saved: nothing to delete')
  let sp = await openSpec({ client: shipped, series: '', book: '' })
  sp = await setRule(sp, 'client', 'TYP-01', 'justify', 'Sam')
  const row = (await listClientSetups()).find((c) => c.name === shipped)!
  assert.ok(row.shipped && row.saved)
  assert.equal(row.layer.values['TYP-01'], 'justify')
  assert.equal(await deleteClient(shipped, 'Sam'), 'reverted')
  const back = (await listClientSetups()).find((c) => c.name === shipped)!
  assert.ok(back.shipped && !back.saved, 'the shipped profile is still listed')
  assert.notEqual(back.layer.values['TYP-01'], 'justify')
  assert.deepEqual(readdirSync(new URL('../src/clients/', import.meta.url)).sort(), files)
  assert.equal((await duplicateClient(shipped, 'Shipped copy', 'Sam')).name, 'Shipped copy')
})

test('font bytes survive a save: base64 in storage, Uint8Array back', async () => {
  const bytes = new Uint8Array([0, 1, 2, 250, 251, 255, ...Array.from({ length: 70000 }, (_, i) => i % 256)])
  const text = stringifyWithBytes({ a: { regular: bytes }, n: 1 })
  assert.match(text, /\$u8/)
  assert.ok(!text.includes('"0":'), 'not the {"0":…} form')
  const back = parseWithBytes<{ a: { regular: Uint8Array } }>(text)
  assert.ok(back.a.regular instanceof Uint8Array)
  assert.deepEqual([...back.a.regular], [...bytes])

  const mem = new Map<string, string>()
  Object.assign(globalThis, { localStorage: { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) } })
  try {
    setStore(new BrowserStore())
    await createClient('Fonty', '', 'Sam')
    await saveClientFonts('Fonty', { fontMap: { 'Gill Sans': 'Cabin' }, fontFiles: { GillSans: { regular: bytes } } }, 'Sam')
    const reopened = new BrowserStore()
    const l = (await reopened.getLayer('client', 'Fonty'))!
    assert.equal(l.fontMap?.['Gill Sans'], 'Cabin')
    assert.ok(l.fontFiles?.GillSans.regular instanceof Uint8Array)
    assert.deepEqual([...(l.fontFiles!.GillSans.regular as Uint8Array)], [...bytes])
    assert.equal(await reopened.deleteLayer('client', 'Fonty'), true)
    assert.equal((await new BrowserStore().listLayers('client')).length, 0, 'the delete reached storage')
  } finally {
    delete (globalThis as { localStorage?: unknown }).localStorage
    fresh()
  }
})

test('a client layer’s fontMap and fontFiles reach the settings the engine builds with', async () => {
  fresh()
  const bytes = new Uint8Array([1, 2, 3])
  await createClient('Fonty', '', 'Sam')
  await saveClientFonts('Fonty', { fontMap: { 'GillSans': 'Alegreya Sans' }, fontFiles: { GillSans: { regular: bytes } } }, 'Sam')
  const sp = await openSpec({ client: 'Fonty', series: '', book: '' })
  assert.equal(sp.resolved.settings.fontMap.GillSans, 'Alegreya Sans')
  assert.equal(sp.resolved.settings.fontFiles.GillSans.regular, bytes)
  assert.deepEqual(resolve([]).settings.fontMap, {})
  try {
    setSettings(sp.resolved.settings)
    assert.equal(chooseFont('ABCDEF+GillSans').fallback?.family, 'Alegreya Sans', 'the client’s choice beats the built-in Cabin')
    assert.match(fontStack('ABCDEF+GillSans'), /Alegreya Sans/)
    assert.equal(settings().fontFiles.GillSans.regular, bytes)
  } finally {
    setSettings(DEFAULT_SETTINGS)
  }
})

test('Settings has Clients and Rules tabs, add/view/duplicate/delete, a Fonts section and the Saved notice', () => {
  const flow = read('ui/SettingsFlow.tsx')
  assert.match(flow, />Clients</)
  assert.match(flow, />Rules</)
  assert.match(flow, /<ClientSetups \/>/)
  assert.match(flow, /<RulesPane house=\{houseRules\} \/>/)
  const ui = read('ui/ClientSetups.tsx')
  for (const s of ['Add a client', 'View / edit', 'Duplicate', 'Remove my changes', 'Built in', 'ConfirmDialog', 'Fonts appear here after a book is added', 'Saved — applies to the next build.', 'RuleList', 'BUNDLED']) assert.ok(ui.includes(s), s)
  assert.doesNotMatch(ui, /disabled=/, 'nothing is silently greyed')
})

test('the detected PDF fonts and an uploaded font file survive a reload; a later book replaces the list', async () => {
  const { detectedOf, loadDetectedFonts, saveDetectedFonts } = await import('../src/engine/fonts/detected.ts')
  const { fontPackage } = await import('../src/engine/fonts/embed.ts')
  const { resetFontUse, fontsUsed } = await import('../src/engine/fonts/substitutes.ts')
  const mem = new Map<string, string>()
  Object.assign(globalThis, { localStorage: { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) } })
  try {
    setStore(new BrowserStore())
    // a build asks for its font stacks and packages the fonts: that is when the list is saved
    resetFontUse()
    fontStack('ABCDEF+GillSans')
    fontStack('ABCDEF+Garamond-Italic')
    await fontPackage()
    await createClient('Fonty', '', 'Sam')
    const bytes = new Uint8Array([9, 8, 7, 255, 0])
    await saveClientFonts('Fonty', { fontMap: { GillSans: 'Alegreya Sans' }, fontFiles: { GillSans: { bold: bytes } } }, 'Sam')

    // "reload": nothing in memory but what the browser kept
    resetFontUse()
    assert.equal(fontsUsed().length, 0)
    const listed = loadDetectedFonts()
    const gill = listed.find((f) => f.key === 'GillSans')!
    assert.equal(gill.fallback, 'Cabin')
    assert.ok(listed.length === 2)
    const l = (await new BrowserStore().getLayer('client', 'Fonty'))!
    assert.equal(l.fontMap?.GillSans, 'Alegreya Sans')
    assert.deepEqual([...(l.fontFiles!.GillSans.bold as Uint8Array)], [...bytes])

    // a later book refreshes the list; one with no PDF fonts keeps the last
    resetFontUse()
    fontStack('XYZABC+Cabin-Regular')
    await fontPackage()
    assert.deepEqual(loadDetectedFonts().map((f) => f.key), ['Cabin'])
    saveDetectedFonts([])
    assert.deepEqual(loadDetectedFonts().map((f) => f.key), ['Cabin'])
    assert.deepEqual(detectedOf([]), [])
    const ui = read('ui/ClientSetups.tsx')
    assert.match(ui, /loadDetectedFonts\(\)/)
  } finally {
    delete (globalThis as { localStorage?: unknown }).localStorage
    fresh()
  }
})
