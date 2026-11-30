import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { JSDOM } from 'jsdom'
import { createServer, type ViteDevServer } from 'vite'
import react from '@vitejs/plugin-react'
import { percentOf, useJob } from '../src/ui/use-job.ts'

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

const server: ViteDevServer = await createServer({
  configFile: false,
  plugins: [react()],
  server: { middlewareMode: true },
  appType: 'custom',
  optimizeDeps: { noDiscovery: true },
  logLevel: 'error',
})
test.after(async () => {
  await server.close()
})

const { ProgressCard } = (await server.ssrLoadModule('/src/ui/ProgressCard.tsx')) as typeof import('../src/ui/ProgressCard.tsx')

async function render(el: unknown) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  await act(async () => root.render(el as never))
  return {
    host,
    cleanup: async () => {
      await act(async () => root.unmount())
      host.remove()
    },
  }
}

test('percentOf handles normal, clamped, and indeterminate edge cases', () => {
  assert.equal(percentOf(0, 10), 0)
  assert.equal(percentOf(5, 10), 50)
  assert.equal(percentOf(12, 10), 100)
  assert.equal(percentOf(-3, 10), 0)
  assert.equal(percentOf(0, 0), undefined)
  assert.equal(percentOf(5, 0), undefined)
  assert.equal(percentOf(undefined, 10), undefined)
  assert.equal(percentOf(5, undefined), undefined)
  assert.equal(percentOf(Number.NaN, 10), undefined)
})

test('ProgressCard renders step, percentage, aria-valuenow, detail, and fires onCancel', async () => {
  let cancelled = 0
  const view = await render(
    h(ProgressCard, {
      title: 'Reading the print pages',
      detail: 'Page 14 of 29',
      step: 2,
      totalSteps: 4,
      done: 14,
      total: 29,
      onCancel: () => {
        cancelled++
      },
    }),
  )
  try {
    const status = view.host.querySelector('[role="status"]')
    assert.ok(status, 'renders role="status"')
    assert.match(status!.textContent ?? '', /Step 2 of 4/)
    assert.match(status!.textContent ?? '', /Reading the print pages/)
    assert.match(status!.textContent ?? '', /48%/)
    assert.match(status!.textContent ?? '', /Page 14 of 29/)

    const bar = view.host.querySelector('[role="progressbar"]')
    assert.ok(bar, 'renders role="progressbar"')
    assert.equal(bar!.getAttribute('aria-valuenow'), '48')

    const btn = [...view.host.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Cancel')
    assert.ok(btn, 'renders Cancel button')
    assert.equal((btn as HTMLButtonElement).disabled, false, 'Cancel button is never disabled')
    await act(async () => {
      btn!.click()
    })
    assert.equal(cancelled, 1)
  } finally {
    await view.cleanup()
  }
})

test('ProgressCard indeterminate mode renders cleanly without NaN', async () => {
  const view = await render(
    h(ProgressCard, {
      title: 'Running EPUBCheck',
      step: 3,
      totalSteps: 4,
      done: 0,
      total: 0,
    }),
  )
  try {
    const text = view.host.textContent ?? ''
    assert.match(text, /Working…/)
    assert.doesNotMatch(text, /NaN/)
    const bar = view.host.querySelector('[role="progressbar"]')
    assert.ok(bar)
    assert.equal(bar!.getAttribute('aria-valuenow'), null)
    const fill = view.host.querySelector('.progress-fill')
    assert.ok(fill?.classList.contains('indeterminate'))
  } finally {
    await view.cleanup()
  }
})

test('useJob cancel aborts signal, bumps runId, clears active, and ignores late updates', async () => {
  let api!: ReturnType<typeof useJob>
  function Harness() {
    api = useJob()
    return h('div', null, api.job.active ? api.job.title : 'idle')
  }
  const view = await render(h(Harness))
  try {
    let started!: { runId: number; signal: AbortSignal }
    await act(async () => {
      started = api.start('Reading the print pages', { step: 1, totalSteps: 4 })
    })
    assert.equal(api.job.active, true)
    assert.equal(api.isCurrent(started.runId), true)
    assert.equal(started.signal.aborted, false)

    await act(async () => {
      api.update(started.runId, { done: 5, total: 10, detail: 'Page 5 of 10' })
    })
    assert.equal(api.job.done, 5)
    assert.equal(api.job.total, 10)

    await act(async () => {
      api.cancel()
    })
    assert.equal(api.job.active, false)
    assert.equal(started.signal.aborted, true)
    assert.equal(api.isCurrent(started.runId), false)

    // Late update from cancelled run must not resurrect active state
    await act(async () => {
      api.update(started.runId, { title: 'Stale write', done: 9, total: 10 })
    })
    assert.equal(api.job.active, false)
    assert.equal(api.job.title, '')
  } finally {
    await view.cleanup()
  }
})

test('CSS removes sticky positioning from .busy and styles .progress-card', () => {
  const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8')
  assert.doesNotMatch(css, /\.busy\s*\{[^}]*position\s*:\s*sticky/, '.busy must not be position: sticky')
  assert.match(css, /\.progress-card\s*\{/)
  assert.match(css, /\.progress-fill\.indeterminate\s*\{/)
})

test('Step 2 hides .stepnav-download until result is ready across all three flows', () => {
  for (const file of ['../src/ui/IndesignFlow.tsx', '../src/ui/PdfFlow.tsx', '../src/ui/PdfUaFlow.tsx']) {
    const src = readFileSync(new URL(file, import.meta.url), 'utf8')
    const idx = src.indexOf('stepnav-download')
    assert.ok(idx > 0, `${file} contains .stepnav-download`)
    const before = src.slice(Math.max(0, idx - 120), idx)
    assert.match(before, /step === 1 && result &&/, `${file} must guard .stepnav-download behind result`)
  }
})
