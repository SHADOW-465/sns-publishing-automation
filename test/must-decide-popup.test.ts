// UO-11: Must-Decide Popup on Step 2 — fixItemsToNeeds, NeedsDialog quick actions & Go to it, and flow wiring.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { JSDOM } from 'jsdom'
import { fixCardId, fixItemsToNeeds, type Need } from '../src/ui/needs.ts'
import type { FixItem } from '../src/ui/fix-items.ts'

const dom = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true })
Object.assign(globalThis, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, IS_REACT_ACT_ENVIRONMENT: true })
const { createElement: h, act } = await import('react')
const { createRoot } = await import('react-dom/client')
const { NeedsDialog } = await import('../src/ui/NeedsDialog.ts')

const sampleItems: FixItem[] = [
  {
    id: 'pic:OEBPS/images/fig1.jpg',
    key: 'pic:OEBPS/images/fig1.jpg',
    keepKey: 'pic:OEBPS/images/fig1.jpg',
    severity: 'red',
    headingKey: 'images',
    title: 'Picture has no description',
    detail: 'Picture fig1.jpg needs picture words.',
    where: 'Chapter 1, page 12',
    fixKind: 'picture-words',
    payload: { src: 'OEBPS/images/fig1.jpg' },
  },
  {
    id: 'left:style:tital',
    key: 'left:style:tital',
    keepKey: 'left:style:tital',
    severity: 'amber',
    headingKey: 'structure',
    title: 'Style “tital” was left unsure',
    detail: 'Style “tital” was left unsure.',
    where: 'style “tital”',
    fixKind: 'accept-guess',
  },
  {
    id: 'book:missing-title',
    key: 'book:missing-title',
    keepKey: 'book:missing-title',
    severity: 'red',
    headingKey: 'metadata',
    title: 'Book title is missing',
    detail: 'Add a book title.',
    where: 'Book details',
    fixKind: 'book-detail',
    payload: { field: 'title' },
  },
  {
    id: 'amber:info:page12',
    key: 'amber:info:page12',
    keepKey: 'amber:info:page12',
    severity: 'amber',
    headingKey: 'formatting',
    title: 'Page 12 looks slightly different in print',
    detail: 'Page 12 looks slightly different in print.',
    where: 'page 12',
    fixKind: 'info-only',
  },
  {
    id: 'amber:hyphen:1',
    key: 'amber:hyphen:1',
    keepKey: 'amber:hyphen:1',
    severity: 'amber',
    headingKey: 'text',
    title: 'Split word “posses- sion”',
    detail: 'Line-end hyphen left in text.',
    where: 'Chapter 2, page 24',
    fixKind: 'join-word',
  },
]

test('fixItemsToNeeds maps Red + accept-guess FixItems to Need[] with fixCardId and quickAction, one for every open item', () => {
  assert.equal(fixCardId('pic:OEBPS/images/fig1.jpg'), 'fix-pic_OEBPS_images_fig1_jpg')

  const needs = fixItemsToNeeds(sampleItems)
  assert.equal(needs.length, sampleItems.length, 'the dialog says the same number as the list')
  assert.deepEqual(needs.map((n) => n.id), sampleItems.map((i) => i.id))
  assert.deepEqual(needs[3].quickAction, { label: 'Keep as is', kind: 'keep' })

  const pic = needs[0]
  assert.equal(pic.fixItemId, 'pic:OEBPS/images/fig1.jpg')
  assert.equal(pic.target, 'fix-pic_OEBPS_images_fig1_jpg')
  assert.equal(pic.label, 'Picture has no description')
  assert.equal(pic.where, 'Chapter 1, page 12')
  assert.equal(pic.kind, 'choice')
  assert.deepEqual(pic.quickAction, { label: 'Decoration (skip)', kind: 'decorative' })

  const guess = needs[1]
  assert.equal(guess.fixItemId, 'left:style:tital')
  assert.equal(guess.target, 'fix-left_style_tital')
  assert.equal(guess.kind, 'acceptable')
  assert.deepEqual(guess.quickAction, { label: 'Keep as is', kind: 'keep' })

  const title = needs[2]
  assert.equal(title.kind, 'choice')
  assert.equal(title.quickAction, undefined)
})

async function render(el: unknown) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  await act(async () => root.render(el as never))
  return { host, root }
}
const click = async (el: Element) => act(async () => void (el as HTMLElement).click())

test('NeedsDialog renders quick actions and Go to it, calling onQuickAction and onGoTo cleanly', async () => {
  const needs = fixItemsToNeeds(sampleItems)
  const target = document.createElement('article')
  target.id = needs[0].target!
  document.body.append(target)

  let closed = 0
  const quickCalls: Need[] = []
  const goToCalls: Need[] = []

  const { host, root } = await render(h(NeedsDialog, {
    needs,
    onClose: () => closed++,
    onQuickAction: (n) => quickCalls.push(n),
    onGoTo: (n) => goToCalls.push(n),
  }))

  const buttons = [...host.querySelectorAll('button')]
  const decoBtn = buttons.find((b) => b.textContent === 'Decoration (skip)')
  const keepBtn = buttons.find((b) => b.textContent === 'Keep as is')
  assert.ok(decoBtn, 'renders Decoration (skip) quick action for picture-words')
  assert.ok(keepBtn, 'renders Keep as is quick action for accept-guess')

  await click(decoBtn!)
  assert.equal(quickCalls.length, 1)
  assert.equal(quickCalls[0].id, 'pic:OEBPS/images/fig1.jpg')
  assert.equal(closed, 0, 'quick action does not crash or close prematurely')

  await click(keepBtn!)
  assert.equal(quickCalls.length, 2)
  assert.equal(quickCalls[1].id, 'left:style:tital')

  const goBtn = [...decoBtn!.closest('li')!.querySelectorAll('button')].find((b) => b.textContent === 'Go to it')!
  assert.ok(goBtn, 'renders Go to it button beside quick action for the picture item')
  await click(goBtn)
  await act(async () => void (await new Promise((r) => setTimeout(r, 5))))

  assert.equal(closed, 1, 'Go to it closes the modal')
  assert.equal(goToCalls.length, 1)
  assert.equal(goToCalls[0].id, 'pic:OEBPS/images/fig1.jpg')
  assert.ok(target.classList.contains('need-highlight'), 'Go to it flashes the target card')

  await act(async () => root.unmount())
  host.remove()
  target.remove()
})

test('IndesignFlow, PdfFlow, and PdfUaFlow wire fixItemsToNeeds onto Step 2 Next: Download StepNav and Decide trigger', () => {
  const ui = join(import.meta.dirname, '..', 'src', 'ui')
  for (const file of ['IndesignFlow.tsx', 'PdfFlow.tsx', 'PdfUaFlow.tsx']) {
    const src = readFileSync(join(ui, file), 'utf8')
    assert.match(src, /fixItemsToNeeds/, `${file}: imports and uses fixItemsToNeeds`)
    assert.match(src, /onOpenDecide=\{/, `${file}: wires Decide trigger on Step 2 ReviewBoard`)
    assert.match(src, /jumpToId=\{jumpToId\}/, `${file}: wires jumpToId on Step 2 ReviewBoard`)
    const dlIdx = src.indexOf('next="Next: Download"')
    assert.ok(dlIdx > 0, `${file}: has Next: Download StepNav`)
    const dlBlock = src.slice(Math.max(0, dlIdx - 120), dlIdx + 550)
    assert.match(dlBlock, /step2Needs/, `${file}: Next: Download StepNav uses step2Needs`)
    assert.match(dlBlock, /onGoTo=\{onStep2GoTo\}/, `${file}: Next: Download StepNav wires onGoTo`)
    assert.match(dlBlock, /onQuickAction=\{onStep2QuickAction\}/, `${file}: Next: Download StepNav wires onQuickAction`)
  }
  const fixListSrc = readFileSync(join(ui, 'FixList.tsx'), 'utf8')
  assert.match(fixListSrc, /id=\{fixCardId\(item\.id\)\}/, 'FixList puts fixCardId on each fix-card')
  assert.match(fixListSrc, /Decide \{decideNeeds\.length\}/, 'FixList renders Decide N items button in traffic-light bar')
})
