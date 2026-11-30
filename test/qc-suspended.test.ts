import { test } from 'node:test'
import assert from 'node:assert/strict'
import { detectQc } from '../src/engine/review/qc-detect.ts'
import type { Files } from '../src/engine/zip.ts'

const enc = new TextEncoder()
const doc = (body: string) => `<html xmlns:epub="x"><body>${body}</body></html>`
const files = (o: Record<string, string>): Files => new Map(Object.entries(o).map(([k, v]) => ['OEBPS/' + k, enc.encode(v)]))
const lineEnd = (f: Files) => detectQc(f).filter((i) => i.kind === 'Line-end hyphens left in the text')

test('TXT-010: a suspended compound is never offered for joining', () => {
  for (const p of ['the pro- and anti-inflammatory balance', 'pre- and post-operative care', 'up- or downstream', 'mid- to late summer', 'Vor- und Nachteile', 'destructive- and protective forces'])
    assert.deepEqual(lineEnd(files({ 'a.xhtml': doc(`<p>${p}</p>`) })), [], p)
})

test('TXT-010: a real split word is still listed, also next to a suspended compound', () => {
  assert.equal(lineEnd(files({ 'a.xhtml': doc('<p>a recon- figuration</p>') })).length, 1)
  const items = lineEnd(files({ 'a.xhtml': doc('<p>pro- and anti- and then recon- figuration</p>') }))
  assert.equal(items.length, 1)
  assert.match(items[0].msg, /recon- figuration/)
})
