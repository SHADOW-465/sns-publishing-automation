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

test('Step 3 renders GatedDownload without duplicating ReviewBoard, while Step 2 keeps ReviewBoard', () => {
  const gated = ui('GatedDownload.tsx')
  assert.match(gated, /onBackToFix\?: \(\) => void/, 'GatedDownload supports onBackToFix')
  assert.match(gated, /Back to Check &amp; fix/, 'GatedDownload renders Back to Check & fix button')

  for (const f of ['IndesignFlow.tsx', 'PdfFlow.tsx']) {
    const code = ui(f)
    const step3Idx = code.indexOf('{step === 2 &&')
    assert.ok(step3Idx > 0, `${f} has a step === 2 block`)
    const beforeStep3 = code.slice(0, step3Idx)
    const step3End = code.indexOf('</section>', step3Idx)
    assert.ok(step3End > step3Idx, `${f} closes step 3 section`)
    const step3 = code.slice(step3Idx, step3End)
    assert.match(beforeStep3, /<ReviewBoard\b/, `${f} Step 2 still renders ReviewBoard`)
    assert.match(step3, /<GatedDownload\b/, `${f} Step 3 renders GatedDownload`)
    assert.match(step3, /onBackToFix=\{\(\) => setStep\(1\)\}/, `${f} Step 3 wires onBackToFix`)
    assert.doesNotMatch(step3, /<ReviewBoard\b/, `${f} Step 3 does not duplicate ReviewBoard`)
    assert.doesNotMatch(step3, /No cover uploaded:/, `${f} Step 3 does not duplicate the missing-cover error box`)
    assert.match(step3, /<details className="flow-fold">\s*<summary>Peek inside the finished book[\s\S]*?<Outline\b/, `${f} Step 3 collapses Outline inside a closed details drawer`)
    assert.doesNotMatch(step3, /<details[^>]*\bopen\b[^>]*>[\s\S]*?<Outline\b/, `${f} Step 3 Outline drawer is not open by default`)
  }

  const ua = ui('PdfUaFlow.tsx')
  const uaResultIdx = ua.indexOf('function UaResult(')
  assert.ok(uaResultIdx > 0, 'PdfUaFlow has UaResult')
  const beforeUaResult = ua.slice(0, uaResultIdx)
  const uaResult = ua.slice(uaResultIdx)
  assert.match(beforeUaResult, /<ReviewBoard\b/, 'PdfUaFlow Step 2 still renders ReviewBoard')
  assert.match(uaResult, /<h2>3\. Download<\/h2>/, 'PdfUaFlow Step 3 uses 3. Download heading')
  assert.match(uaResult, /<GatedDownload\b/, 'PdfUaFlow Step 3 renders GatedDownload')
  assert.doesNotMatch(uaResult, /<ReviewBoard\b/, 'PdfUaFlow Step 3 does not duplicate ReviewBoard')

  const reviewNotes = ui('ReviewNotes.tsx')
  assert.match(reviewNotes, /defaultOpen = false/, 'ReviewSummary defaults to collapsed')
  assert.match(reviewNotes, /<details className="panel review-notes flow-fold" open=\{defaultOpen\}>/, 'ReviewSummary uses open={defaultOpen} with flow-fold')
})
