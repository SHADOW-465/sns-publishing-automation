// Step 1's publisher and output are the ones every route builds with.
// Book details no longer ask for the output type a second time.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8')
const indesign = read('../src/ui/IndesignFlow.tsx')
const pdf = read('../src/ui/PdfFlow.tsx')
const ua = read('../src/ui/PdfUaFlow.tsx')
const shared = read('../src/ui/shared.tsx')

const bookDetails = shared.slice(shared.indexOf('export function BookDetails'), shared.indexOf('export function useObjectUrls'))
const helper = 'const chosenClient = (fallback: string) => jobChoice()?.client?.trim() || fallback'

test('InDesign, PDF/Word and Accessible PDF open specs with the Step 1 publisher', () => {
  for (const src of [indesign, pdf, ua]) assert.match(src, new RegExp(helper.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
  const clients = [...indesign.matchAll(/openSpec\(\{ client: ([^,}]+)/g)].map((m) => m[1])
  assert.ok(clients.length >= 4, 'InDesign opens a spec in each step that applies rules')
  assert.ok(clients.every((c) => c === 'clientName' || c.startsWith('chosenClient(')), clients.join(', '))
  assert.match(indesign, /const clientName = chosenClient\(a\.meta\.publisher\)/)
  assert.match(pdf, /openSpec\(\{ client: chosenClient\(metaNow\.publisher\), series: '', book: metaNow\.eisbn \|\| metaNow\.title, kind: outputKind \}\)/)
  assert.match(ua, /const clientName = chosenClient\(a!\.book\.meta\.publisher\)/)
  assert.match(ua, /openSpec\(\{ client: clientName, series: '', book, kind: 'accessible-pdf'/)
  assert.match(ua, /remember<Record<string, UaRole>>\('uaprofile', clientName\)/)
  assert.match(ua, /remember\('uaprofile', clientName,/)
})

test('PDF/Word applies the spec and records its fingerprint on download', () => {
  assert.match(pdf, /applySpec\(sp\)/)
  assert.match(pdf, /specHash: spec \? specHash\(spec\.resolved\.settings\) : undefined/)
  assert.match(pdf, /client: chosenClient\(meta\.publisher\)/)
  assert.match(pdf, /from '\.\.\/engine\/spec\/layers\.ts'/)
})

test('Book details shows the output already chosen, and does not ask again', () => {
  assert.doesNotMatch(bookDetails, /name="profile"/)
  assert.doesNotMatch(bookDetails, /<fieldset className="profiles">/)
  assert.match(bookDetails, /meta\.profile \?\? settings\(\)\.defaultProfile/)
  assert.match(bookDetails, /Output: \{\(meta\.profile \?\? settings\(\)\.defaultProfile\) === 'standard' \? 'Standard e-book' : 'Accessible e-book'\}/)
})
