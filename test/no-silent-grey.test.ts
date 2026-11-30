// Client rule (Oct 26): buttons are never silently greyed out; explain instead.
// Covers PdfPagePreview edge navigation, busy primary buttons, and no double arrows on Step 2.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { JSDOM } from 'jsdom'
import { createServer, type ViteDevServer } from 'vite'
import react from '@vitejs/plugin-react'

const findButton = (host: Element, text: string) =>
  [...host.querySelectorAll('button')].find((b) => b.textContent?.includes(text)) as HTMLButtonElement | undefined

test('PdfPagePreview keeps Previous/Next clickable at edges and busy primary buttons show Working…', async () => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true })
  Object.assign(globalThis, {
    window: dom.window,
    document: dom.window.document,
    HTMLElement: dom.window.HTMLElement,
    Node: dom.window.Node,
    IS_REACT_ACT_ENVIRONMENT: true,
  })
  const server: ViteDevServer = await createServer({
    configFile: false,
    plugins: [
      {
        name: 'stub-clients',
        transform(_code, id) {
          if (!id.replace(/\\/g, '/').endsWith('/src/clients/index.ts')) return
          return `export const CLIENT_FILES = [{ name: 'Test', match: 'test' }]\n`
        },
      },
      react(),
    ],
    server: { middlewareMode: true },
    appType: 'custom',
    optimizeDeps: { noDiscovery: true },
    logLevel: 'error',
  })
  try {
    const { createElement: h, act } = await import('react')
    const { createRoot } = await import('react-dom/client')
    const { PdfPagePreview } = (await server.ssrLoadModule('/src/ui/PdfPagePreview.tsx')) as typeof import('../src/ui/PdfPagePreview.tsx')
    const { StepNav } = (await server.ssrLoadModule('/src/ui/wizard.tsx')) as typeof import('../src/ui/wizard.tsx')
    const { AddBookStep } = (await server.ssrLoadModule('/src/ui/AddBookStep.tsx')) as typeof import('../src/ui/AddBookStep.tsx')
    const { GatedDownload } = (await server.ssrLoadModule('/src/ui/GatedDownload.tsx')) as typeof import('../src/ui/GatedDownload.tsx')

    const render = async (el: unknown) => {
      const host = document.createElement('div')
      document.body.append(host)
      const root = createRoot(host)
      await act(async () => root.render(el as never))
      return {
        host,
        rerender: async (next: unknown) => {
          await act(async () => root.render(next as never))
        },
        cleanup: async () => {
          await act(async () => root.unmount())
          host.remove()
        },
      }
    }

    // 1. PdfPagePreview at page 0 and last page
    const changes: number[] = []
    const pdfData = new Uint8Array(0)
    const view = await render(
      h(PdfPagePreview, {
        pdfData,
        pageIndex: 0,
        totalPages: 3,
        onPageChange: (next) => changes.push(next),
      }),
    )
    try {
      const prev = findButton(view.host, 'Previous')!
      const next = findButton(view.host, 'Next')!
      assert.ok(prev && next)
      assert.equal(prev.disabled, false, 'Previous is never disabled on page 0')
      assert.equal(next.disabled, false, 'Next is never disabled on page 0')

      await act(async () => void prev.click())
      assert.equal(changes.length, 0)
      assert.match(view.host.textContent ?? '', /Already on the first page\./)

      // Changing page clears the hint
      await view.rerender(
        h(PdfPagePreview, {
          pdfData,
          pageIndex: 2,
          totalPages: 3,
          onPageChange: (n) => changes.push(n),
        }),
      )
      assert.doesNotMatch(view.host.textContent ?? '', /Already on the first page\./)

      const nextLast = findButton(view.host, 'Next')!
      assert.equal(nextLast.disabled, false, 'Next is never disabled on the last page')
      await act(async () => void nextLast.click())
      assert.equal(changes.length, 0)
      assert.match(view.host.textContent ?? '', /Already on the last page\./)
    } finally {
      await view.cleanup()
    }

    // 2. Busy primary buttons render spinner, Working… text, and aria-busy="true"
    const nav = await render(h(StepNav, { onNext: () => {}, next: 'Next: Download', nextDisabled: true }))
    try {
      const btn = nav.host.querySelector('button.primary') as HTMLButtonElement
      assert.equal(btn.disabled, true)
      assert.equal(btn.getAttribute('aria-busy'), 'true')
      assert.ok(btn.querySelector('.spinner'))
      assert.match(btn.textContent ?? '', /Working…/)
    } finally {
      await nav.cleanup()
    }

    const add = await render(h(AddBookStep, { busy: true, onStart: () => {} }))
    try {
      const btn = add.host.querySelector('button.primary.big') as HTMLButtonElement
      assert.equal(btn.disabled, true)
      assert.equal(btn.getAttribute('aria-busy'), 'true')
      assert.ok(btn.querySelector('.spinner'))
      assert.match(btn.textContent ?? '', /Working…/)
    } finally {
      await add.cleanup()
    }

    const dl = await render(
      h(GatedDownload, {
        gate: { kind: 'epub', fixes: [], checks: [], ran: ['Quality check'], skipped: [], blocked: false, at: '2026-10-26T10:00:00.000Z' },
        data: new Uint8Array([1, 2, 3]),
        name: 'book.epub',
        type: 'application/epub+zip',
        label: 'Download EPUB',
        ctx: { client: 'Test', book: 'Book' },
        busy: true,
      }),
    )
    try {
      const btn = dl.host.querySelector('button.primary.big') as HTMLButtonElement
      assert.equal(btn.disabled, true)
      assert.equal(btn.getAttribute('aria-busy'), 'true')
      assert.ok(btn.querySelector('.spinner'))
      assert.match(btn.textContent ?? '', /Working…/)
    } finally {
      await dl.cleanup()
    }
  } finally {
    await server.close()
  }
})

test('no flow has double arrows (next="Next: Download →")', () => {
  const ui = join(import.meta.dirname, '..', 'src', 'ui')
  for (const f of ['IndesignFlow.tsx', 'PdfFlow.tsx', 'PdfUaFlow.tsx']) {
    const code = readFileSync(join(ui, f), 'utf8')
    assert.doesNotMatch(code, /next="Next: Download →"/, `${f} must not repeat the arrow inside next`)
    assert.doesNotMatch(code, /next="[^"]*→[^"]*"/, `${f} must not put a literal arrow in StepNav next`)
  }
})
