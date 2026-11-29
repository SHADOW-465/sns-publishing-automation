// Reactive privacy footer and online-helper status across App and mounted workflows.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { JSDOM } from 'jsdom'
import { DEFAULT_SETTINGS, houseSettings, setHouseSettings, subscribeSettings } from '../src/engine/settings.ts'

const src = (rel: string) => readFileSync(new URL(`../src/${rel}`, import.meta.url), 'utf8')

const PRIVACY_OFF = 'Everything stays on this computer.'
const PRIVACY_ON = 'Optional online helper is ON (see Settings): text or pictures are sent online only when you ask for a suggestion.'

test('subscribeSettings notifies on setHouseSettings, unsubscribes cleanly, and keeps snapshot referential stability', () => {
  try {
    setHouseSettings(DEFAULT_SETTINGS)
    const snap0 = houseSettings()
    assert.equal(houseSettings(), snap0, 'houseSettings() returns a stable reference between updates')
    assert.equal(snap0.cloudFix, false)

    let calls = 0
    const unsub = subscribeSettings(() => {
      calls++
    })

    setHouseSettings({ cloudFix: true })
    assert.equal(calls, 1)
    const snap1 = houseSettings()
    assert.notEqual(snap1, snap0)
    assert.equal(snap1.cloudFix, true)
    assert.equal(houseSettings(), snap1)

    setHouseSettings({ cloudFix: false })
    assert.equal(calls, 2)
    assert.equal(houseSettings().cloudFix, false)

    unsub()
    setHouseSettings({ cloudFix: true })
    assert.equal(calls, 2, 'unsubscribed listener is not called again')
  } finally {
    setHouseSettings(DEFAULT_SETTINGS)
  }
})

test('useHouseSettings reactively switches privacy footer between offline and online button in jsdom', async () => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true })
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    HTMLElement: dom.window.HTMLElement,
    Node: dom.window.Node,
    IS_REACT_ACT_ENVIRONMENT: true,
  })
  const { createElement: h, act } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { useHouseSettings } = await import('../src/ui/use-settings.ts')

  let openedTab = ''
  function PrivacyFooter() {
    const house = useHouseSettings()
    return house.cloudFix
      ? h(
          'button',
          { type: 'button', className: 'side-foot online', onClick: () => { openedTab = 'settings' } },
          h('span', { 'data-icon': 'alert' }),
          h('span', null, PRIVACY_ON),
        )
      : h(
          'p',
          { className: 'side-foot offline' },
          h('span', { 'data-icon': 'lock' }),
          h('span', null, PRIVACY_OFF),
        )
  }

  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  try {
    setHouseSettings(DEFAULT_SETTINGS)
    await act(async () => root.render(h(PrivacyFooter)))

    const off = host.querySelector('p.side-foot.offline')
    assert.ok(off, 'renders offline footer when cloudFix is off')
    assert.ok(off.textContent?.includes(PRIVACY_OFF))
    assert.ok(off.querySelector('[data-icon="lock"]'))
    assert.equal(host.querySelector('.side-foot.online'), null)

    await act(async () => {
      setHouseSettings({ cloudFix: true })
    })

    const on = host.querySelector('button.side-foot.online') as HTMLButtonElement | null
    assert.ok(on, 'switches immediately to online button when cloudFix turns on')
    assert.ok(on.textContent?.includes(PRIVACY_ON))
    assert.ok(on.querySelector('[data-icon="alert"]'))
    assert.equal(on.querySelector('[data-icon="lock"]'), null, 'no lock icon in online mode')
    assert.equal(host.querySelector('.side-foot.offline'), null)

    await act(async () => {
      on.click()
    })
    assert.equal(openedTab, 'settings', 'clicking online footer jumps to Settings')

    await act(async () => {
      setHouseSettings({ cloudFix: false })
    })
    assert.ok(host.querySelector('p.side-foot.offline'), 'restores offline footer when cloudFix turns off')
    assert.equal(host.querySelector('.side-foot.online'), null)
  } finally {
    await act(async () => root.unmount())
    host.remove()
    setHouseSettings(DEFAULT_SETTINGS)
  }
})

test('App, workflows, and CSS keep online-helper status reactive, amber, and visible on narrow screens', () => {
  const app = src('App.tsx')
  assert.match(app, /const house = useHouseSettings\(\)/)
  assert.doesNotMatch(app, /setHouseRev/)
  assert.match(app, /<button type="button" className="side-foot online" onClick=\{\(\) => setTab\('settings'\)\}>/)
  assert.match(app, /<p className="side-foot offline">/)
  const onlineBlock = app.slice(app.indexOf('className="side-foot online"'), app.indexOf('className="side-foot offline"'))
  assert.match(onlineBlock, /<Icon name="alert"/)
  assert.doesNotMatch(onlineBlock, /<Icon name="lock"/)
  assert.ok(onlineBlock.includes(PRIVACY_ON))

  for (const flow of ['ui/IndesignFlow.tsx', 'ui/PdfFlow.tsx', 'ui/PdfUaFlow.tsx']) {
    const code = src(flow)
    assert.match(code, /useHouseSettings\(\)/, `${flow} subscribes to house settings`)
  }

  const css = src('styles.css')
  assert.match(css, /\.side-foot\.online\s*\{[^}]*background:\s*var\(--warn-soft\)[^}]*color:\s*var\(--warn\)/)
  const mediaStart = css.indexOf('@media (max-width: 900px)')
  assert.ok(mediaStart >= 0)
  const mediaBlock = css.slice(mediaStart, css.indexOf('}', css.indexOf('.main {', mediaStart)) + 1)
  assert.match(mediaBlock, /\.nav-label,\s*\.side-foot\.offline\s*\{\s*display:\s*none;\s*\}/)
  assert.doesNotMatch(mediaBlock, /\.side-foot\s*\{\s*display:\s*none/)
  assert.doesNotMatch(mediaBlock, /\.side-foot\.online[^}]*display:\s*none/)
})
