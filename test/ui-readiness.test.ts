import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { flowUiState } from '../src/ui/ui-state.ts'

const src = (rel: string) => readFileSync(new URL(`../src/${rel}`, import.meta.url), 'utf8')

test('flowUiState returns loading, error, ready, and idle with strict precedence', () => {
  assert.equal(flowUiState({}), 'idle')
  assert.equal(flowUiState({ busy: false, error: false, ready: false }), 'idle')
  assert.equal(flowUiState({ ready: true }), 'ready')
  assert.equal(flowUiState({ error: true }), 'error')
  assert.equal(flowUiState({ error: true, ready: true }), 'error')
  assert.equal(flowUiState({ busy: true }), 'loading')
  assert.equal(flowUiState({ busy: true, error: true }), 'loading')
  assert.equal(flowUiState({ busy: true, ready: true }), 'loading')
  assert.equal(flowUiState({ busy: true, error: true, ready: true }), 'loading')
})

test('every screen exposes data-ui-state and book flows expose data-step', () => {
  for (const file of [
    'ui/IndesignFlow.tsx',
    'ui/PdfFlow.tsx',
    'ui/PdfUaFlow.tsx',
    'ui/CheckFlow.tsx',
    'ui/AddBookStep.tsx',
    'ui/SettingsFlow.tsx',
  ]) {
    const code = src(file)
    assert.match(code, /data-ui-state=/, `${file} exposes data-ui-state=`)
  }
  for (const file of ['ui/IndesignFlow.tsx', 'ui/PdfFlow.tsx', 'ui/PdfUaFlow.tsx']) {
    const code = src(file)
    assert.match(code, /data-step=\{step\}/, `${file} exposes data-step={step}`)
  }
})

test('Settings Admin tab wraps its sections in six collapsible flow-fold drawers', () => {
  const ui = src('ui/SettingsFlow.tsx')
  const adminAt = ui.indexOf("{pane === 'admin' && (")
  assert.ok(adminAt >= 0, 'Admin pane exists')
  const admin = ui.slice(adminAt)
  const folds = admin.match(/<details className="flow-fold"/g) ?? []
  assert.equal(folds.length, 6, 'Admin tab has 6 collapsible flow-fold drawers')
  assert.doesNotMatch(admin, /<section className="card">/, 'Admin tab has no uncollapsed card sections')
  assert.match(admin, /open=\{filter\.trim\(\)\.length > 0 \|\| undefined\}/, 'House rules drawer auto-opens on search')
  for (const summary of [
    'Save, load, or reset settings',
    'House rules ({RULES.length})',
    'Lines removed from the copyright page',
    'Words shown to readers (16 languages)',
    'Optional online helper settings',
    'Client styles and decision record ({clients.length} styles · {log.length} records)',
  ]) {
    assert.ok(admin.includes(`<summary>${summary}</summary>`), `Admin drawer summary: ${summary}`)
  }
})
