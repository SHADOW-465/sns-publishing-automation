// "Are you sure?" before Reset and Revoke. The dialog renders in jsdom; the screens are checked from source.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { JSDOM } from 'jsdom'

const dom = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true })
Object.assign(globalThis, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, IS_REACT_ACT_ENVIRONMENT: true })
const { createElement: h, act } = await import('react')
const { createRoot } = await import('react-dom/client')
const { ConfirmDialog } = await import('../src/ui/ConfirmDialog.ts')

async function render(el: unknown) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  await act(async () => root.render(el as never))
  return { host, root }
}
const press = async (el: Element, key: string, shiftKey = false) =>
  act(async () => void el.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, shiftKey, bubbles: true })))
const click = async (el: Element) => act(async () => void (el as HTMLElement).click())

test('dialog: labelled modal, focus on Cancel, Escape cancels, Confirm runs once', async () => {
  const opener = document.createElement('button')
  opener.textContent = 'Reset to defaults'
  document.body.append(opener)
  opener.focus()
  let confirmed = 0
  let cancelled = 0
  const { host, root } = await render(h(ConfirmDialog, {
    title: 'Are you sure?',
    message: 'This resets every house setting back to the factory defaults. You cannot undo this reset.',
    confirmLabel: 'Yes, reset to defaults',
    cancelLabel: 'Cancel',
    tone: 'danger',
    onConfirm: () => confirmed++,
    onCancel: () => cancelled++,
  }))
  const dlg = host.querySelector('[data-testid="confirm-dialog"]')!
  assert.equal(dlg.getAttribute('role'), 'dialog')
  assert.equal(dlg.getAttribute('aria-modal'), 'true')
  assert.equal(document.getElementById(dlg.getAttribute('aria-labelledby')!)!.textContent, 'Are you sure?')
  assert.match(document.getElementById(dlg.getAttribute('aria-describedby')!)!.textContent ?? '', /factory defaults/)
  const buttons = [...dlg.querySelectorAll('button')]
  assert.equal(buttons.length, 2)
  for (const b of buttons) assert.equal(b.disabled, false, 'neither button is disabled')
  const cancel = buttons.find((b) => b.textContent === 'Cancel')!
  const yes = buttons.find((b) => b.textContent === 'Yes, reset to defaults')!
  assert.equal(document.activeElement, cancel, 'focus lands on Cancel')
  assert.ok(dlg.contains(document.activeElement))

  await press(dlg, 'Tab')
  assert.equal(document.activeElement, yes)
  await press(dlg, 'Tab')
  assert.equal(document.activeElement, cancel, 'Tab stays inside the dialog')
  await press(dlg, 'Tab', true)
  assert.equal(document.activeElement, yes, 'Shift+Tab stays inside the dialog')

  await press(dlg, 'Escape')
  assert.equal(cancelled, 1)
  assert.equal(confirmed, 0, 'Escape does not confirm')

  await click(yes)
  assert.equal(confirmed, 1)
  assert.equal(cancelled, 1)

  await act(async () => root.unmount())
  assert.equal(document.activeElement, opener, 'focus returns to the button that opened the dialog')
  host.remove()
  opener.remove()
})

test('Reset and Revoke ask first; the Reset button does not apply defaults itself', () => {
  const settings = readFileSync(new URL('../src/ui/SettingsFlow.tsx', import.meta.url), 'utf8')
  const invites = readFileSync(new URL('../src/ui/InvitesFlow.tsx', import.meta.url), 'utf8')
  assert.match(settings, /<button onClick=\{\(\) => setConfirmReset\(true\)\}>Reset to defaults<\/button>/)
  assert.doesNotMatch(settings, /<button[^>]*onClick=\{\(\) => update\(DEFAULT_SETTINGS\)\}>Reset to defaults<\/button>/, 'Reset does not call update(DEFAULT_SETTINGS) from the button')
  assert.match(settings, /onConfirm=\{\(\) => \{ setConfirmReset\(false\); update\(DEFAULT_SETTINGS\) \}\}/)
  assert.match(settings, /<ConfirmDialog/)
  assert.match(invites, /<ConfirmDialog/)
  assert.match(invites, /setPendingAction\(\{ title: 'Are you sure\?', message: `Revoke the invitation for \$\{i\.email\}\? They will no longer be able to sign up with that link\.`, confirmLabel: 'Yes, revoke'/)
  assert.match(invites, /message: `Remove admin rights from \$\{u\.email\}\?/)
  assert.match(invites, />Revoke<\/button>/)
})
