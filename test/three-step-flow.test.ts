// The whole app is one 3-step flow: Add book, Check & fix, Download.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8')

test('the three conversion routes use the shared 3-step bar', () => {
  for (const file of ['../src/ui/IndesignFlow.tsx', '../src/ui/PdfFlow.tsx', '../src/ui/PdfUaFlow.tsx']) {
    const code = read(file)
    assert.match(code, /<SimpleSteps/)
    assert.doesNotMatch(code, /<Steps[\s>]/)
    assert.doesNotMatch(code, /title: 'House style'/)
    assert.doesNotMatch(code, /title: 'Document details'/)
    assert.match(code, /onBackToAdd\?\.\(\)/)
    assert.match(code, /Change publisher rules/)
    assert.match(code, /next="Next: Download"/)
    assert.doesNotMatch(code, /next="[^"]*→[^"]*"/, `${file}: StepNav already draws the arrow icon`)
    assert.match(code, /setStep\(1\)/)
    assert.match(code, /<details className="flow-fold">/)
  }
  assert.match(read('../src/ui/IndesignFlow.tsx'), /rebuild\(1\)/)
  assert.match(read('../src/ui/PdfFlow.tsx'), /buildAnd\(1\)/)
  assert.match(read('../src/ui/PdfUaFlow.tsx'), /await onBuild\(\)/)
})

test('the home screen starts the book and hands the files to every route', () => {
  const app = read('../src/App.tsx')
  assert.match(app, /<AddBookStep/)
  assert.match(app, /<SimpleSteps at=\{0\} canCheck=\{false\} canDownload=\{false\}/)
  assert.match(app, /onStart=\{start\}/)
  assert.match(app, /setJobChoice\(/)
  assert.match(app, /setTab\(payload\.tab\)/)
  assert.match(app, /Make a book/)
  assert.match(app, /Just check an e-book/)
  assert.doesNotMatch(app, /<AddBookStep[\s\S]*Just check an e-book/, 'no stray duplicate Just check an e-book button below AddBookStep')
  assert.doesNotMatch(app, /\bonPick\b/, 'unused onPick helper removed')
  assert.match(app, /hidden=\{tab !== 'home'\}/)
  assert.match(app, /hidden=\{tab !== 'settings'\}/)
  for (const id of ['indd', 'word', 'pdfua', 'check']) {
    assert.match(app, new RegExp(`launch=\\{tab === '${id}' \\? launch`))
  }
  const check = read('../src/ui/CheckFlow.tsx')
  assert.match(check, /launchFile\(launch\.items, 'indesign'\)/)
  assert.match(check, /checkRef\.current\(/)
})
