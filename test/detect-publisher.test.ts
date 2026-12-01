import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { detectPublisher } from '../src/engine/spec/detect-publisher.ts'
import { CLIENT_FILES } from '../src/clients/index.ts'
import { confirmPublisher, jobChoice, setJobChoice } from '../src/ui/job-choice.ts'

test('a clear publisher line is a strong suggestion', () => {
  const s = detectPublisher(['The Crowood Press Ltd'])
  assert.equal(s?.name, 'The Crowood Press')
  assert.equal(s?.confidence, 'strong')
  assert.equal(detectPublisher(['Published by BeBra Verlag GmbH'])?.name, CLIENT_FILES.find((c) => c.match.startsWith('bebra'))?.name)
})

test('a known imprint suggests its publisher, from data not code', () => {
  assert.ok(CLIENT_FILES.find((c) => c.imprints?.includes('Healing Arts Press')))
  assert.match(detectPublisher(['Healing Arts Press', 'Rochester, Vermont'])?.name ?? '', /^Inner Traditions/)
})

test('nothing, weak or ambiguous evidence suggests nothing', () => {
  assert.equal(detectPublisher([]), undefined)
  assert.equal(detectPublisher(['']), undefined)
  assert.equal(detectPublisher(['Penguin Random House']), undefined)
  assert.equal(detectPublisher(['The Press']), undefined, 'a generic start is not a match')
  assert.equal(detectPublisher(['The Crowood Press', 'Arkano Books']), undefined, 'two clients are ambiguous')
  assert.equal(detectPublisher(['Inn']), undefined, 'too short')
})

test('a saved client layer is matched by its name, once', () => {
  assert.equal(detectPublisher(['Acme Books Ltd'], [], ['Acme Books'])?.name, 'Acme Books')
  assert.equal(detectPublisher(['The Crowood Press'], undefined, ['The Crowood Press (Ceramics)'])?.name, 'The Crowood Press (Ceramics)', 'saved copy of a shipped client is one hit')
})

test('a suggestion is applied only by Confirm, and a typed publisher is never overwritten', () => {
  setJobChoice({ client: '', output: 'accessible-epub', items: [] })
  assert.equal(jobChoice()?.client, '', 'detecting does not set the client')
  confirmPublisher('The Crowood Press')
  assert.equal(jobChoice()?.client, 'The Crowood Press')
  assert.equal(jobChoice()?.output, 'accessible-epub')
  const src = readFileSync(new URL('../src/ui/PublisherSuggestion.tsx', import.meta.url), 'utf8')
  assert.match(src, /if \(jobChoice\(\)\?\.client\?\.trim\(\)\) return null/)
  assert.match(src, /Use this publisher’s house style\?/)
  assert.match(src, /Confirm[\s\S]*Dismiss/)
  for (const f of ['PdfFlow', 'IndesignFlow']) assert.match(readFileSync(new URL(`../src/ui/${f}.tsx`, import.meta.url), 'utf8'), /<PublisherSuggestion/)
})
