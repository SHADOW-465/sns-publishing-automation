// Step 3 download: a clean file keeps its name; anything still open is a _DRAFT copy, and the screen does not contradict itself.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { draftFileName, gateReport, type ExportGate, type GateOverride } from '../src/engine/check/exportgate.ts'

const ui = (...f: string[]) => readFileSync(join(import.meta.dirname, '..', 'src', 'ui', ...f), 'utf8')

const gate = (blocked: boolean): ExportGate => ({
  kind: 'epub',
  fixes: blocked ? [{ source: 'EPUBCheck', msg: 'element not allowed' }] : [],
  checks: [],
  ran: ['EPUBCheck'],
  skipped: [],
  blocked,
  at: '2026-01-01T00:00:00.000Z',
})

test('draftFileName inserts _DRAFT before the extension and leaves an existing mark alone', () => {
  assert.equal(draftFileName('9781234567897.epub'), '9781234567897_DRAFT.epub')
  assert.equal(draftFileName('book.pdf'), 'book_DRAFT.pdf')
  assert.equal(draftFileName('book_DRAFT.epub'), 'book_DRAFT.epub')
})

test('gateReport says DRAFT COPY when the file goes out with open issues', () => {
  const open = gate(true)
  assert.match(gateReport(open, undefined, 'book.epub'), /\*\*Status: DRAFT COPY\*\*/)
  const o: GateOverride = { actor: 'Ana', reason: 'Pictures follow next week', at: open.at, fixes: 1 }
  assert.match(gateReport(open, o, 'book_DRAFT.epub'), /\*\*Status: DRAFT COPY\*\*/)
  assert.doesNotMatch(gateReport(gate(false), undefined, 'book.epub'), /DRAFT COPY/)
})

test('the download screen has one verdict and does not say the download stays off', () => {
  const wizard = ui('wizard.tsx')
  const gated = ui('GatedDownload.tsx')
  assert.doesNotMatch(wizard, /download stays off/)
  assert.match(wizard, /Fix these before downloading a final copy, or download a draft copy with a note\./)
  assert.match(gated, /Download final book/)
  assert.match(gated, /Download draft copy/)
  assert.match(gated, /hasSignedInName\(\)/)
  assert.match(gated, /Recorded under:/)
  for (const f of ['IndesignFlow.tsx', 'PdfFlow.tsx']) {
    assert.doesNotMatch(ui(f), /<EpubcheckBox|<AccessibilityBox/, `${f} step 3 does not repeat the check boxes`)
  }
})
