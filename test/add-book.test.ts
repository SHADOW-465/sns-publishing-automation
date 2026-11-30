import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { JSDOM } from 'jsdom'
import { createServer, type ViteDevServer } from 'vite'
import react from '@vitejs/plugin-react'
import { jobChoice, profileFor, setJobChoice, setJobItems, subscribeJobChoice } from '../src/ui/job-choice.ts'
import type { DroppedItem } from '../src/ui/smart-drop.ts'

const epub: DroppedItem = { id: 'book', name: 'book.epub', data: new Uint8Array(1024), role: 'indesign' }
const cover: DroppedItem = { id: 'cover', name: 'cover.png', data: new Uint8Array([1]), role: 'cover' }

test('jobChoice remembers the publisher, the output, picture words, and the files', () => {
  assert.equal(jobChoice(), undefined)
  setJobItems([epub])
  assert.equal(jobChoice(), undefined, 'files wait until a choice exists')

  const seen: string[] = []
  const stop = subscribeJobChoice((choice) => seen.push(choice?.output ?? ''))
  setJobChoice({ client: 'Crowood', output: 'accessible-epub', clientWritesAlt: true, items: [epub] })
  setJobItems([epub, cover])
  assert.deepEqual(jobChoice(), { client: 'Crowood', output: 'accessible-epub', clientWritesAlt: true, items: [epub, cover] })
  assert.equal(profileFor(jobChoice()?.output), 'accessible')
  stop()
  setJobChoice({ client: 'Arkano', output: 'check', clientWritesAlt: false, items: [] })
  assert.deepEqual(seen, ['accessible-epub', 'accessible-epub'])
  assert.equal(jobChoice()?.client, 'Arkano')
  assert.equal(jobChoice()?.output, 'check')
  assert.equal(jobChoice()?.clientWritesAlt, false)
  assert.deepEqual(jobChoice()?.items, [])
  assert.equal(profileFor('standard-epub'), 'standard')
  assert.equal(profileFor('accessible-epub'), 'accessible')
  assert.equal(profileFor('accessible-pdf'), undefined)
  assert.equal(profileFor('check'), undefined)
  assert.equal(profileFor(undefined), undefined)
})

test('AddBookStep never disables Start for a missing file, and names every output', () => {
  const src = readFileSync(new URL('../src/ui/AddBookStep.tsx', import.meta.url), 'utf8')
  assert.deepEqual([...src.matchAll(/disabled=\{([^}]*)\}/g)].map((m) => m[1]), ['!!busy'])
  for (const text of [
    'Drop your book files here',
    'InDesign export (.epub, .zip, or folder), print PDF, Word (.docx), cover image, or book sheet',
    'Choose files',
    'Choose a folder',
    'webkitdirectory',
    'filesOfFolder',
    'filesOfDropped',
    'packFolder',
    'zipFiles',
    'Publisher',
    'Their saved house style is applied automatically.',
    'Accessible e-book',
    'Ready for stores, libraries, and screen readers.',
    'Standard e-book',
    'Clean e-book for stores without extra accessibility tags.',
    'Accessible PDF',
    'Tagged print PDF that screen readers follow in order.',
    'Just check an e-book',
    'Check any finished e-book without rebuilding it.',
    'What do you want to make?',
    'Client writes picture words (hide missing picture-word alerts)',
    'Switch to Accessible e-book and start',
    'Start checking',
    'role="radiogroup"',
    'flow-fold book-options',
    'Book options',
    'CLIENT_FILES',
    "listLayers('client')",
  ]) assert.ok(src.includes(text), text)
  const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8')
  for (const sel of ['\\.smart-drop\\b', '\\.file-list\\b', '\\.output-cards\\b', '\\.output-card\\.on\\b', '\\.check-mini-card\\b', '\\.book-options\\b']) {
    assert.match(css, new RegExp(sel))
  }
})

test('AddBookStep explains a missing or mismatched file and can switch output', async () => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true })
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, IS_REACT_ACT_ENVIRONMENT: true })
  const server: ViteDevServer = await createServer({
    configFile: false,
    plugins: [
      {
        name: 'stub-clients',
        transform(code, id) {
          if (!id.replace(/\\/g, '/').endsWith('/src/clients/index.ts')) return
          const names = ['Arkano', 'Bebra', 'Crowood', 'Inner Traditions', 'Pen and Sword']
          return `export const CLIENT_FILES = ${JSON.stringify(names.map((name) => ({ name, match: name.toLowerCase() })))}\n`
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
    const { AddBookStep } = await server.ssrLoadModule('/src/ui/AddBookStep.tsx') as typeof import('../src/ui/AddBookStep.tsx')
    const choice = await server.ssrLoadModule('/src/ui/job-choice.ts') as typeof import('../src/ui/job-choice.ts')
    const named = (root: ParentNode, text: string) => [...root.querySelectorAll('button')].find((b) => b.textContent?.includes(text))
    const click = async (el: Element | undefined) => {
      assert.ok(el, 'missing button')
      await act(async () => void (el as HTMLElement).click())
    }
    const mount = async (el: unknown) => {
      const host = document.createElement('div')
      document.body.append(host)
      const root = createRoot(host)
      await act(async () => { root.render(el as never) })
      await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
      return { host, root }
    }

    const started: { tab?: string }[] = []
    const empty = await mount(h(AddBookStep, { onStart: (payload: { tab: string }) => started.push(payload) }))
    const start = empty.host.querySelector('button.primary') as HTMLButtonElement
    assert.equal(start.disabled, false)
    const optionsFold = empty.host.querySelector('details.flow-fold.book-options') as HTMLDetailsElement
    assert.ok(optionsFold, 'Book options collapsible details exists')
    assert.equal(optionsFold.open, false, 'Book options starts collapsed')
    const publisher = optionsFold.querySelector('input[list="publishers"]') as HTMLInputElement
    const altBox = optionsFold.querySelector('input[type="checkbox"]') as HTMLInputElement
    assert.ok(publisher, 'Publisher input is inside Book options')
    assert.ok(altBox, 'Picture words checkbox is inside Book options')
    assert.equal(altBox.checked, false)
    const publishers = [...optionsFold.querySelectorAll('#publishers option')].map((o) => o.getAttribute('value'))
    assert.ok(publishers.length >= 5)
    // no shipped client's house rules are pre-picked: an empty publisher auto-detects from the book (a BeBra default put h2.chapter-b and tdm on every book)
    assert.equal(publisher.value, '')
    assert.match(optionsFold.querySelector('summary')?.textContent ?? '', /Book options.*Publisher: Auto-detect.*Picture alerts: Shown/)
    for (const title of ['Accessible e-book', 'Standard e-book', 'Accessible PDF', 'Just check an e-book']) {
      assert.equal((named(empty.host, title) as HTMLButtonElement).disabled, false, title)
    }
    await click(start)
    assert.equal(started.length, 0)
    assert.match(empty.host.querySelector('[role="status"]')?.textContent ?? '', /InDesign export, a Word manuscript, or a print PDF/)
    assert.equal(named(empty.host, 'Switch to Accessible e-book and start'), undefined)
    await act(async () => empty.root.unmount())
    empty.host.remove()

    const got: { tab: string; client: string; output: string; clientWritesAlt: boolean; items: DroppedItem[] }[] = []
    const mismatch = await mount(h(AddBookStep, {
      initialItems: [epub],
      initialClient: 'Crowood',
      initialOutput: 'accessible-pdf',
      initialClientWritesAlt: true,
      onStart: (next: (typeof got)[number]) => { got.push(next) },
    }))
    assert.equal((mismatch.host.querySelector('button.primary') as HTMLButtonElement).disabled, false)
    const mismatchFold = mismatch.host.querySelector('details.flow-fold.book-options') as HTMLDetailsElement
    assert.match(mismatchFold?.querySelector('summary')?.textContent ?? '', /Book options.*Publisher: Crowood.*Picture alerts: Hidden \(client writes them\)/)
    assert.equal((mismatchFold.querySelector('input[type="checkbox"]') as HTMLInputElement).checked, true)
    assert.equal((mismatchFold.querySelector('input[list="publishers"]') as HTMLInputElement).value, 'Crowood')
    assert.match(mismatch.host.textContent ?? '', /book\.epub/)
    assert.match(mismatch.host.textContent ?? '', /1\.0 KB/)
    assert.equal((mismatch.host.querySelector('select') as HTMLSelectElement).value, 'indesign')
    await click(mismatch.host.querySelector('button.primary')!)
    assert.equal(got.length, 0)
    const status = mismatch.host.querySelector('[role="status"]')
    assert.match(status?.textContent ?? '', /print PDF/)
    await click(named(mismatch.host, 'Switch to Accessible e-book and start'))
    assert.equal(got.at(-1)?.tab, 'indd')
    assert.equal(got.at(-1)?.output, 'accessible-epub')
    assert.equal(got.at(-1)?.client, 'Crowood')
    assert.equal(got.at(-1)?.clientWritesAlt, true)
    assert.equal(got.at(-1)?.items[0]?.role, 'indesign')
    assert.equal(choice.jobChoice()?.client, 'Crowood')
    assert.equal(choice.jobChoice()?.output, 'accessible-epub')
    assert.equal(choice.jobChoice()?.clientWritesAlt, true)
    assert.equal(choice.jobChoice()?.items?.[0]?.name, 'book.epub')

    const select = mismatch.host.querySelector('select') as HTMLSelectElement
    await act(async () => {
      select.value = 'word'
      select.dispatchEvent(new dom.window.Event('change', { bubbles: true }))
    })
    assert.equal(select.value, 'word')
    await click(mismatch.host.querySelector('button.primary')!)
    assert.equal(got.at(-1)?.tab, 'word')
    assert.equal(got.at(-1)?.items[0]?.role, 'word')

    await click(named(mismatch.host, 'Remove'))
    await click(named(mismatch.host, 'Just check an e-book'))
    await click(mismatch.host.querySelector('button.primary')!)
    assert.match(mismatch.host.querySelector('[role="status"]')?.textContent ?? '', /e-book file/)
    assert.equal(got.length, 2, 'a missing file does not start a new job')

    await act(async () => mismatch.root.render(h(AddBookStep, { busy: true, onStart: () => {} })))
    const busyStart = mismatch.host.querySelector('button.primary') as HTMLButtonElement
    assert.equal(busyStart.disabled, true)
    for (const b of mismatch.host.querySelectorAll('button')) {
      if (b === busyStart) continue
      assert.equal((b as HTMLButtonElement).disabled, false)
    }
    await act(async () => mismatch.root.unmount())
    mismatch.host.remove()
  } finally {
    await server.close()
  }
})
