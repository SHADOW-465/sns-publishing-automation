// Basic Settings: two plain house values, a five-switch Basic tab, and no always-on picture drafting.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DEFAULT_SETTINGS, setSettings, settings } from '../src/engine/settings.ts'

const src = (rel: string) => readFileSync(new URL(`../src/${rel}`, import.meta.url), 'utf8')

test('clientWritesAlt and defaultLanguage are sanitized with the other plain settings', () => {
  try {
    assert.equal(DEFAULT_SETTINGS.clientWritesAlt, false)
    assert.equal(typeof DEFAULT_SETTINGS.clientWritesAlt, 'boolean')
    assert.equal(DEFAULT_SETTINGS.defaultLanguage, 'en')

    setSettings({ clientWritesAlt: true, defaultLanguage: 'de' })
    assert.equal(settings().clientWritesAlt, true)
    assert.equal(settings().defaultLanguage, 'de')

    setSettings({ clientWritesAlt: false, defaultLanguage: 'he' })
    assert.equal(settings().clientWritesAlt, false)
    assert.equal(settings().defaultLanguage, 'he')

    setSettings({ clientWritesAlt: 'yes' as never, defaultLanguage: 'xx' as never })
    assert.equal(settings().clientWritesAlt, false)
    assert.equal(settings().defaultLanguage, 'en')
  } finally {
    setSettings(DEFAULT_SETTINGS)
  }
})

test('Settings opens on Basic with five plain switches; workflows do not force the online helper on', () => {
  const ui = src('ui/SettingsFlow.tsx')
  assert.match(ui, /role="tablist"/)
  assert.match(ui, /useState<'basic' \| 'clients' \| 'rules' \| 'admin'>\('basic'\)/)
  assert.match(ui, />Basic</)
  assert.match(ui, />Admin</)
  assert.match(ui, /className="basic-switches"/)
  const basicPaneAt = ui.indexOf("{pane === 'basic' && (")
  const basicAt = ui.indexOf('className="basic-switches"')
  const adminAt = ui.indexOf("{pane === 'admin' && (")
  assert.ok(basicPaneAt >= 0 && basicAt > basicPaneAt && adminAt > basicAt, 'the five switches are on the Basic tab, before Admin')
  const basicPane = ui.slice(basicPaneAt, adminAt)
  const basic = ui.slice(basicAt, adminAt)
  assert.doesNotMatch(basicPane, /<h2>Settings<\/h2>/)
  for (const label of [
    'Default output',
    'Accessible e-book',
    'Standard e-book',
    'defaultProfile',
    'Default book language',
    'defaultLanguage',
    'Space above chapter titles',
    '>Compact<',
    '>Normal<',
    '>Large<',
    '>Custom<',
    'headingSpaceAboveEm',
    'Client writes picture words',
    'clientWritesAlt',
    'Hide missing picture-word alerts when the client supplies descriptions separately',
    'Allow optional online helper',
    'toggleCloudFix',
    'Off = everything stays on this computer. On = sends page text or pictures online only when you ask for an online suggestion.',
  ]) {
    assert.ok(basic.includes(label), label)
  }
  assert.doesNotMatch(basic, /\(2 em\)|\(3 em\)|\(4\.5 em\)|} em</)
  assert.doesNotMatch(basic, /QA-|HD-|DOC-|API key|stylesheet/)
  assert.match(ui.slice(adminAt), /RuleList/)
  assert.match(ui, /<ConfirmDialog/)
  assert.match(ui, /title="Turn on optional online helper\?"/)
  assert.doesNotMatch(ui, /window\.confirm/)

  const privacyOn = 'Optional online helper is ON (see Settings): text or pictures are sent online only when you ask for a suggestion.'
  const privacyOff = 'Everything stays on this computer.'
  for (const file of ['App.tsx', 'ui/IndesignFlow.tsx', 'ui/PdfFlow.tsx', 'ui/PdfUaFlow.tsx']) {
    const code = src(file)
    assert.match(code, /settings\(\)\.cloudFix|house\.cloudFix/)
    assert.ok(code.includes(privacyOn), file)
    assert.ok(code.includes(privacyOff), file)
  }
  for (const file of ['ui/IndesignFlow.tsx', 'ui/PdfFlow.tsx', 'ui/PdfUaFlow.tsx']) {
    assert.doesNotMatch(src(file), /const visionOn = true/)
    assert.match(src(file), /const visionOn = settings\(\)\.cloudFix/)
  }
  const css = src('styles.css')
  assert.match(css, /\.settings-tabs/)
  assert.match(css, /\.basic-switches/)
})
