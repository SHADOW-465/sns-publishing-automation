// Tech details: rule codes and raw file paths stay off the screen until the person asks for them.
// Node strips types in .ts files but not JSX, so the screens are loaded through Vite (no extra toolchain).
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { JSDOM } from 'jsdom'
import { createServer, type ViteDevServer } from 'vite'
import react from '@vitejs/plugin-react'
import type { CheckReport } from '../src/engine/check/epub.ts'
import type { Files } from '../src/engine/zip.ts'

const dom = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true })
Object.assign(globalThis, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, IS_REACT_ACT_ENVIRONMENT: true })
const server: ViteDevServer = await createServer({ configFile: false, plugins: [react()], server: { middlewareMode: true }, appType: 'custom', optimizeDeps: { noDiscovery: true }, logLevel: 'error' })
test.after(async () => { await server.close() })
const { createElement: h, act } = await import('react')
const { createRoot } = await import('react-dom/client')
const { ReviewBoard } = await server.ssrLoadModule('/src/ui/ReviewBoard.tsx') as typeof import('../src/ui/ReviewBoard.tsx')

function visibleText(root: ParentNode): string {
  const parts: string[] = []
  const walk = (node: Node) => {
    if (node.nodeType === 3) {
      parts.push(node.textContent ?? '')
      return
    }
    if (node.nodeType !== 1) return
    const el = node as Element
    if (el.getAttribute('aria-hidden') === 'true' || el.hasAttribute('hidden')) return
    if (el.tagName === 'DETAILS' && !el.hasAttribute('open')) {
      const summary = [...el.children].find((c) => c.tagName === 'SUMMARY')
      if (summary) walk(summary)
      return
    }
    for (const child of el.childNodes) walk(child)
  }
  walk(root as unknown as Node)
  return parts.join(' ')
}

async function render(el: unknown) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  await act(async () => root.render(el as never))
  return { host, root }
}
const click = async (el: Element) => act(async () => void (el as HTMLElement).click())

const html = '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>Chapter</title></head><body><span id="page-12"></span><p>Hello.</p></body></html>'
const files: Files = new Map([['OEBPS/chapter01.xhtml', new TextEncoder().encode(html)]])
const report: CheckReport = {
  groups: [{
    id: 'content',
    title: 'Content',
    explain: 'Words of the book.',
    findings: [
      { level: 'warn', msg: 'NAV-008: Contents entry has a soft hyphen on page 12', where: 'chapter01.xhtml' },
      { level: 'warn', msg: 'TXT-007: Picture is missing alt text on page 12', where: 'chapter01.xhtml' },
    ],
  }],
  errors: 0,
  warnings: 2,
  stats: { documents: 1, words: 1, pages: 1, images: 0, notes: 0 },
}

test('ReviewBoard hides rule codes and file paths until Tech details', async () => {
  const { host, root } = await render(h(ReviewBoard, { files, report }))
  const seen = () => visibleText(host)
  assert.equal(seen().includes('NAV-008'), false)
  assert.equal(seen().includes('TXT-007'), false)
  assert.equal(seen().includes('chapter01.xhtml'), false)
  assert.ok(seen().includes('Chapter 1, page 12'), seen())
  assert.ok(seen().includes('hidden dash'), seen())
  assert.ok(seen().includes('picture words'), seen())
  const tech = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Tech details')!
  assert.equal(tech.getAttribute('aria-expanded'), 'false')
  await click(tech)
  const open = visibleText(host)
  assert.ok(open.includes('NAV-008'), open)
  assert.ok(open.includes('TXT-007'), open)
  assert.ok(open.includes('chapter01.xhtml'), open)
  assert.equal([...host.querySelectorAll('button')].some((b) => b.textContent === 'Hide tech details'), true)
  await act(async () => root.unmount())
  host.remove()
})

test('rule list and check-first keep rule codes behind Tech details', async () => {
  const { resolve } = await import('../src/engine/spec/layers.ts')
  const { RuleList } = await server.ssrLoadModule('/src/ui/SpecEditor.tsx') as typeof import('../src/ui/SpecEditor.tsx')
  const { CheckFirst } = await server.ssrLoadModule('/src/ui/CheckFirst.tsx') as typeof import('../src/ui/CheckFirst.tsx')
  const spec = await render(h(RuleList, { resolved: resolve([]), onSet: () => {}, only: ['DOC-01'], plain: true }))
  assert.equal(spec.host.querySelector('.rule-id'), null)
  assert.equal(visibleText(spec.host).includes('DOC-01'), false)
  await click([...spec.host.querySelectorAll('button')].find((b) => b.textContent === 'Tech details')!)
  assert.equal(spec.host.querySelector('.rule-id')?.textContent, 'DOC-01')
  await act(async () => spec.root.unmount())
  spec.host.remove()

  const check = await render(h(CheckFirst, {
    input: {
      styles: [{ key: 'body', count: 2, samples: ['Hello'], role: 'p', outClass: 'p', unsure: true, reason: 'a guess' }],
      sources: {},
      meta: { title: 'A book', authors: 'Ada', publisher: 'Press', eisbn: '9780000000000' },
      sections: [],
      notes: [],
    },
    setStyle: () => {},
    onType: () => {},
    onMeta: () => {},
    onRule: () => {},
    standard: false,
  }))
  assert.equal(visibleText(check.host).includes('TXT-01'), false)
  const house = [...check.host.querySelectorAll('summary')].find((s) => s.textContent === 'House rules for this part')!
  ;(house.parentElement as HTMLDetailsElement).open = true
  assert.equal(visibleText(check.host).includes('TXT-01'), false)
  assert.ok(visibleText(check.host).includes('Paragraphs changed by hand in InDesign'))
  const fold = [...check.host.querySelectorAll('summary')].find((s) => s.textContent === 'Tech details')!
  ;(fold.parentElement as HTMLDetailsElement).open = true
  assert.ok(visibleText(check.host).includes('TXT-01'))
  await act(async () => check.root.unmount())
  check.host.remove()
})

test('the check report banner is one plain sentence; checker names stay in Tech details', async () => {
  const { GateBanner } = await server.ssrLoadModule('/src/ui/gate-banner.tsx') as typeof import('../src/ui/gate-banner.tsx')
  const notes = [
    'EPUBCheck could not run here, so this file is not cleared for delivery.',
    'Ace by DAISY did not run here, so the pages were checked with axe-core, the engine inside Ace; run the full Ace before an accessibility certification.',
  ]
  const tools = /EPUBCheck|Ace by DAISY|axe-core/
  const amber = await render(h(GateBanner, { verdict: 'amber', problems: 0, notes }))
  const bar = amber.host.querySelector('[role="status"]')!
  assert.equal(bar.textContent, 'No errors found. A final official check still needs to run before delivery.')
  assert.match(bar.className, /\bwarn\b/)
  assert.match(bar.className, /\bamber\b/)
  assert.doesNotMatch(bar.className, /\b(bad|err|box|meh)\b/)
  assert.equal(tools.test(visibleText(amber.host)), false)
  const tech = [...amber.host.querySelectorAll('button')].find((b) => b.textContent === 'Tech details')!
  assert.equal(tech.getAttribute('aria-expanded'), 'false')
  await click(tech)
  const open = visibleText(amber.host)
  assert.match(open, /EPUBCheck could not run here/)
  assert.match(open, /Ace by DAISY/)
  assert.match(open, /axe-core, the engine inside Ace/)
  assert.equal(tools.test(bar.textContent ?? ''), false)
  await act(async () => amber.root.unmount())
  amber.host.remove()

  const green = await render(h(GateBanner, { verdict: 'green', problems: 0, notes: [] }))
  assert.equal(green.host.querySelector('[role="status"]')?.textContent, 'No errors found. Ready to download.')
  assert.match(green.host.querySelector('[role="status"]')!.className, /\bgood\b/)
  assert.equal(green.host.querySelector('button'), null)
  await act(async () => green.root.unmount())
  green.host.remove()

  const red = await render(h(GateBanner, { verdict: 'red', problems: 3, notes }))
  const redBar = red.host.querySelector('[role="status"]')!
  assert.equal(redBar.textContent, '3 problems need fixing before download.')
  assert.match(redBar.className, /\bbad\b/)
  assert.doesNotMatch(redBar.className, /\b(warn|amber)\b/)
  assert.equal(tools.test(visibleText(red.host)), false)
  await act(async () => red.root.unmount())
  red.host.remove()

  const css = readFileSync(join(import.meta.dirname, '..', 'src', 'styles.css'), 'utf8')
  assert.match(css, /\.verdict\.warn,\s*\.verdict\.amber \{[^}]*var\(--warn\)/)
  const check = readFileSync(join(import.meta.dirname, '..', 'src', 'ui', 'CheckFlow.tsx'), 'utf8')
  assert.match(check, /<GateBanner/)
  assert.doesNotMatch(check, /verdict\.notes\.join/)
  assert.doesNotMatch(check, /className=\{`box/)
})

test('FixList cards show the plain sentence and keep the generator line under Tech details', async () => {
  const { FixList } = await server.ssrLoadModule('/src/ui/FixList.tsx') as typeof import('../src/ui/FixList.tsx')
  const style = 'Style p.Parte_NUMERO is set to “default” alignment, but 3 of 3 of its paragraphs are “center” in the source.'
  const toc = 'TOC entry "PRIMERA PARTE Identifica tu programación subconsciente" could not be linked to any section.'
  const sections = [{
    key: 'text' as const,
    title: 'Text',
    checks: '',
    errors: 2,
    warnings: 0,
    notRun: [],
    items: [
      { id: 's', level: 'error' as const, heading: 'text' as const, kind: 'Note', source: 'InDesign', msg: style },
      { id: 't', level: 'error' as const, heading: 'text' as const, kind: 'Note', source: 'InDesign', msg: toc, file: 'toc.xhtml' },
    ],
  }]
  const { host, root } = await render(h(FixList, { sections, onSelect: () => {} }))
  const seen = () => visibleText(host)
  assert.match(seen(), /Part number heading should be centred/)
  assert.match(seen(), /Chapter list link is broken: PRIMERA PARTE/)
  assert.match(seen(), /programación subconsciente/)
  assert.equal(seen().includes('Parte_NUMERO'), false)
  assert.equal(seen().includes('could not be linked'), false)
  assert.equal(seen().includes('toc.xhtml'), false)
  const tech = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Tech details')!
  await click(tech)
  const open = visibleText(host)
  assert.ok(open.includes('p.Parte_NUMERO'), open)
  assert.ok(open.includes('could not be linked'), open)
  assert.ok(open.includes('toc.xhtml'), open)
  await act(async () => root.unmount())
  host.remove()
})

test('ReviewBoard has no Group by 7 check areas button, renders one Tech details toggle with extraTech, and CheckFlow explains when no EPUB is attached', async () => {
  const { FixList } = await server.ssrLoadModule('/src/ui/FixList.tsx') as typeof import('../src/ui/FixList.tsx')
  const { GateBanner } = await server.ssrLoadModule('/src/ui/gate-banner.tsx') as typeof import('../src/ui/gate-banner.tsx')
  const { CheckFlow } = await server.ssrLoadModule('/src/ui/CheckFlow.tsx') as typeof import('../src/ui/CheckFlow.tsx')

  const extra = ['EPUBCheck could not run here, so this file is not cleared for delivery.']
  const rb = await render(h(ReviewBoard, { files, report, extraTech: extra }))
  const rbButtons = [...rb.host.querySelectorAll('button')]
  assert.equal(rbButtons.filter((b) => b.textContent === 'Group by 7 check areas').length, 0)
  const techButtons = rbButtons.filter((b) => b.textContent === 'Tech details')
  assert.equal(techButtons.length, 1)
  assert.equal(visibleText(rb.host).includes('EPUBCheck could not run here'), false)
  await click(techButtons[0])
  assert.ok(visibleText(rb.host).includes('EPUBCheck could not run here'))
  await act(async () => rb.root.unmount())
  rb.host.remove()

  // GateBanner with hideTech renders no second Tech details toggle
  const hiddenBanner = await render(h(GateBanner, { verdict: 'amber', problems: 0, notes: extra, hideTech: true }))
  assert.equal(hiddenBanner.host.querySelector('button'), null)
  await act(async () => hiddenBanner.root.unmount())
  hiddenBanner.host.remove()

  // FixList collapses Quick things to check when Red items exist, and opens it when Red === 0
  const both = await render(h(FixList, {
    sections: [{
      key: 'text' as const,
      title: 'Text',
      checks: '',
      errors: 1,
      warnings: 1,
      notRun: [],
      items: [
        { id: 'r1', level: 'error' as const, heading: 'text' as const, kind: 'Note', source: 'Test', msg: 'Broken link.' },
        { id: 'a1', level: 'warn' as const, heading: 'text' as const, kind: 'Note', source: 'Test', msg: 'Look at this hyphen.' },
      ],
    }],
    onSelect: () => {},
  }))
  const redGroup = both.host.querySelector('details.fix-group.red') as HTMLDetailsElement
  const amberGroup = both.host.querySelector('details.fix-group.amber') as HTMLDetailsElement
  assert.equal(redGroup.hasAttribute('open'), true)
  assert.equal(amberGroup.hasAttribute('open'), false)
  await act(async () => both.root.unmount())
  both.host.remove()

  const amberOnly = await render(h(FixList, {
    sections: [{
      key: 'text' as const,
      title: 'Text',
      checks: '',
      errors: 0,
      warnings: 1,
      notRun: [],
      items: [
        { id: 'a1', level: 'warn' as const, heading: 'text' as const, kind: 'Note', source: 'Test', msg: 'Look at this hyphen.' },
      ],
    }],
    onSelect: () => {},
  }))
  const amberOpen = amberOnly.host.querySelector('details.fix-group.amber') as HTMLDetailsElement
  assert.equal(amberOpen.hasAttribute('open'), true)
  await act(async () => amberOnly.root.unmount())
  amberOnly.host.remove()

  // CheckFlow Check button is never disabled without an EPUB and explains plainly
  const cf = await render(h(CheckFlow, {}))
  const checkBtn = [...cf.host.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Check') as HTMLButtonElement
  assert.ok(checkBtn)
  assert.equal(checkBtn.disabled, false)
  await click(checkBtn)
  assert.ok(visibleText(cf.host).includes('Drop an e-book (.epub) above first, then press Check.'))
  await act(async () => cf.root.unmount())
  cf.host.remove()
})
