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
const jobChoiceSrc = read('../src/ui/job-choice.ts')

test('InDesign, PDF/Word and Accessible PDF open specs with the Step 1 publisher', () => {
  for (const src of [indesign, pdf, ua]) {
    assert.ok(/import \{[^}]*\bchosenClient\b[^}]*\} from '\.\/job-choice\.ts'/.test(src))
    assert.doesNotMatch(src, /const chosenClient =/, 'one shared helper, no per-flow fallback to the book’s publisher')
    assert.doesNotMatch(src, /chosenClient\([^)]/, 'nothing from the book is passed in')
  }
  const clients = [...indesign.matchAll(/openSpec\(\{ client: ([^,}]+)/g)].map((m) => m[1])
  assert.ok(clients.length >= 4, 'InDesign opens a spec in each step that applies rules')
  assert.ok(clients.every((c) => c === 'clientName' || c === 'chosenClient()'), clients.join(', '))
  assert.match(indesign, /const clientName = chosenClient\(\)/)
  assert.match(pdf, /openSpec\(\{ client: chosenClient\(\), series: '', book: metaNow\.eisbn \|\| metaNow\.title, kind: outputKind \}\)/)
  assert.match(ua, /const clientName = chosenClient\(\)/)
  assert.match(ua, /openSpec\(\{ client: clientName, series: '', book, kind: 'accessible-pdf'/)
  assert.match(ua, /remember<Record<string, UaRole>>\('uaprofile', clientName\)/)
  assert.match(ua, /remember\('uaprofile', clientName,/)
})

test('PDF/Word applies the spec and records its fingerprint on download', () => {
  assert.match(pdf, /applySpec\(sp\)/)
  assert.match(pdf, /specHash: spec \? specHash\(spec\.resolved\.settings\) : undefined/)
  assert.match(pdf, /client: chosenClient\(\)/)
  assert.match(pdf, /from '\.\.\/engine\/spec\/layers\.ts'/)
})

test('Book details shows the output already chosen, and does not ask again', () => {
  assert.doesNotMatch(bookDetails, /name="profile"/)
  assert.doesNotMatch(bookDetails, /<fieldset className="profiles">/)
  assert.match(bookDetails, /meta\.profile \?\? settings\(\)\.defaultProfile/)
  assert.match(bookDetails, /Output: \{\(meta\.profile \?\? settings\(\)\.defaultProfile\) === 'standard' \? 'Standard e-book' : 'Accessible e-book'\}/)
})

test('a publisher is never taken from the book: empty stays empty until typed or confirmed', async () => {
  const { chosenClient, setJobChoice, confirmPublisher } = await import('../src/ui/job-choice.ts')
  const { detectPublisher } = await import('../src/engine/spec/detect-publisher.ts')
  const { openSpec } = await import('../src/engine/spec/session.ts')
  const { setStore, MemoryStore } = await import('../src/engine/spec/store.ts')
  setStore(new MemoryStore())
  setJobChoice({ client: '', output: 'accessible-epub', items: [] })
  const bookPublisher = 'The Crowood Press Ltd'
  assert.equal(detectPublisher([bookPublisher])?.name, 'The Crowood Press', 'a strong match is found…')
  assert.equal(chosenClient(), '', '…but is not the choice')
  let sp = await openSpec({ client: chosenClient(), series: '', book: 'B' })
  assert.equal(sp.layers.find((l) => l.level === 'client'), undefined, 'no house style layer without a choice')
  assert.equal(sp.resolved.from['TYP-01']?.level, 'default')
  confirmPublisher('The Crowood Press')
  assert.equal(chosenClient(), 'The Crowood Press')
  sp = await openSpec({ client: chosenClient(), series: '', book: 'B' })
  assert.equal(sp.layers.find((l) => l.level === 'client')?.name, 'The Crowood Press')
  // a name typed on the add-book screen is the person's choice and is not replaced by a suggestion
  setJobChoice({ client: 'Typed Press', output: 'accessible-epub', items: [] })
  assert.equal(chosenClient(), 'Typed Press')
  assert.match(read('../src/ui/PublisherSuggestion.tsx'), /if \(jobChoice\(\)\?\.client\?\.trim\(\)\) return null/)
  assert.match(jobChoiceSrc, /export const chosenClient = \(\) => current\?\.client\?\.trim\(\) \?\? ''/)
  for (const f of ['PdfFlow', 'IndesignFlow', 'PdfUaFlow']) assert.match(read(`../src/ui/${f}.tsx`), /<PublisherSuggestion/, f)
})
