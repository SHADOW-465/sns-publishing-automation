import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { JSDOM } from 'jsdom'
import { createServer, type ViteDevServer } from 'vite'
import react from '@vitejs/plugin-react'
import { writeXlsx } from '../src/engine/spec/office.ts'
import { classifyFile, resolveRoute, ROLE_LABELS, type DroppedItem, type FileRole, type SmartOutput } from '../src/ui/smart-drop.ts'

const bytes = (...n: number[]) => new Uint8Array(n)
const zip = bytes(0x50, 0x4b, 0x03, 0x04, 0, 0)
const empty = bytes()
const junk = bytes(1, 2, 3, 4)

const bookSheet = writeXlsx([{
  name: 'NAV-NCX',
  rows: [
    ['Chapter Name', 'Navigation Level', 'Title', 'Start Page', 'End Page', 'epub:type (Accesible EPUB Only)'],
    ['chapter01.xhtml', '1', 'One', '1', '4', 'epub:type="chapter" role="doc-chapter"'],
  ],
}])
const pictureSheet = writeXlsx([{ name: 'Pictures', rows: [['File', 'Words'], ['cover.jpg', 'A red barn']] }])

function item(name: string, role: FileRole, data = empty): DroppedItem {
  return { id: name, name, data, role }
}

function roleOf(name: string, data: Uint8Array = empty, existing: DroppedItem[] = []) {
  const out = classifyFile({ name, data }, existing)
  assert.equal(out.reject, undefined, `${name} should be accepted`)
  return out.role
}

test('classifyFile names every supported book file', () => {
  assert.equal(roleOf('Export.epub', junk), 'indesign')
  assert.equal(roleOf('folder/book.EPUB'), 'indesign')
  assert.equal(roleOf('package.ZIP', zip), 'indesign')
  assert.equal(roleOf('manuscript.docx'), 'word')
  assert.equal(roleOf('alternative.docx'), 'word')
  assert.equal(roleOf('alt-text.docx'), 'pictureWords')
  assert.equal(roleOf('Chapter_descriptions.docx'), 'pictureWords')
  assert.equal(roleOf('bilder.docx'), 'pictureWords')
  assert.equal(roleOf('mypicture.docx'), 'word')
  assert.equal(roleOf('picture words.docx'), 'pictureWords')
  assert.equal(roleOf('imagenes.docx'), 'pictureWords')
  assert.equal(roleOf('print.pdf'), 'pdf')
  assert.equal(roleOf('Plates.pdf'), 'plates')
  assert.equal(roleOf('lamina.pdf'), 'plates')
  assert.equal(roleOf('tafeln.pdf'), 'plates')
  assert.equal(roleOf('notes.pdf', empty, [item('print.pdf', 'pdf')]), 'extra')
  assert.equal(roleOf('plates.pdf', empty, [item('print.pdf', 'pdf')]), 'plates')
  assert.equal(roleOf('second.pdf', empty, [item('only-plates.pdf', 'plates')]), 'pdf')
  assert.equal(roleOf('cover.JPG'), 'cover')
  assert.equal(roleOf('cover.jpeg'), 'cover')
  assert.equal(roleOf('cover.png'), 'cover')
  assert.equal(roleOf('notes.xlsx', bookSheet), 'bookDetails')
  assert.equal(roleOf('Book_Details.xlsx', empty), 'bookDetails')
  assert.equal(roleOf('Book-Details.xlsx', junk), 'bookDetails')
  assert.equal(roleOf('Book Details.xlsx', pictureSheet), 'bookDetails')
  assert.equal(roleOf('alts.xlsx', pictureSheet), 'pictureWords')
  assert.equal(roleOf('alts.xlsx', empty), 'pictureWords')
  assert.equal(roleOf('sheet.xls'), 'pictureWords')
  assert.equal(roleOf('Book_Details.csv'), 'pictureWords')
})

test('classifyFile rejects a fake zip and any other file type', () => {
  const fake = classifyFile({ name: 'export.zip', data: junk }, [])
  assert.equal(fake.role, undefined)
  assert.match(fake.reject ?? '', /zip/i)
  const none = classifyFile({ name: 'notes.txt', data: junk }, [])
  assert.equal(none.role, undefined)
  assert.equal(none.reject, 'This file type is not used here. Drop an InDesign export (.epub/.zip/folder), print PDF, Word file (.docx), cover image (JPG/PNG), or book sheet (.xlsx).')
})

test('ROLE_LABELS uses the plain names', () => {
  assert.deepEqual(ROLE_LABELS, {
    indesign: 'InDesign book',
    word: 'Word manuscript',
    pdf: 'Print PDF',
    plates: 'Plates PDF',
    extra: 'Extra PDF',
    cover: 'Cover image',
    bookDetails: 'Book sheet',
    pictureWords: 'Picture words',
  })
})

test('resolveRoute sends each output to its screen, or says what is missing', () => {
  const epub = [item('book.epub', 'indesign')]
  const word = [item('book.docx', 'word')]
  const pdf = [item('book.pdf', 'pdf')]
  const cover = [item('cover.jpg', 'cover')]
  const go = (items: DroppedItem[], output: SmartOutput) => resolveRoute(items, output)

  assert.deepEqual(go(epub, 'check'), { ok: true, tab: 'check' })
  const checkMissing = go(pdf, 'check')
  assert.equal(checkMissing.ok, false)
  if (!checkMissing.ok) {
    assert.match(checkMissing.message, /e-book/i)
    assert.equal(checkMissing.suggestOutput, undefined)
  }

  assert.deepEqual(go(pdf, 'accessible-pdf'), { ok: true, tab: 'pdfua' })
  assert.deepEqual(go([...pdf, ...epub], 'accessible-pdf'), { ok: true, tab: 'pdfua' })
  for (const items of [epub, word]) {
    const miss = go(items, 'accessible-pdf')
    assert.equal(miss.ok, false)
    if (!miss.ok) {
      assert.match(miss.message, /print PDF/)
      assert.equal(miss.suggestOutput, 'accessible-epub')
    }
  }
  const pdfMissing = go(cover, 'accessible-pdf')
  assert.equal(pdfMissing.ok, false)
  if (!pdfMissing.ok) assert.equal(pdfMissing.suggestOutput, undefined)

  for (const output of ['accessible-epub', 'standard-epub'] as const) {
    assert.deepEqual(go(epub, output), { ok: true, tab: 'indd' })
    assert.deepEqual(go([...epub, ...word], output), { ok: true, tab: 'indd' })
    assert.deepEqual(go(word, output), { ok: true, tab: 'word' })
    assert.deepEqual(go(pdf, output), { ok: true, tab: 'word' })
    const miss = go(cover, output)
    assert.equal(miss.ok, false)
    if (!miss.ok) assert.match(miss.message, /InDesign export, a Word manuscript, or a print PDF/)
  }
})

test('the new icons and the step bar are present, and no step is disabled', () => {
  const icons = readFileSync(new URL('../src/ui/icons.tsx', import.meta.url), 'utf8')
  for (const name of ['undo', 'compare', 'trash']) assert.match(icons, new RegExp(`${name}: '`))
  const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8')
  assert.match(css, /\.simple-steps\b/)
  assert.match(css, /\.step-hint\b/)
  const src = readFileSync(new URL('../src/ui/SimpleSteps.tsx', import.meta.url), 'utf8')
  assert.doesNotMatch(src, /disabled/)
})

const dom = new JSDOM('<!doctype html><html><body></body></html>', { pretendToBeVisual: true })
Object.assign(globalThis, { window: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, IS_REACT_ACT_ENVIRONMENT: true })
const server: ViteDevServer = await createServer({ configFile: false, plugins: [react()], server: { middlewareMode: true }, appType: 'custom', optimizeDeps: { noDiscovery: true }, logLevel: 'error' })
test.after(async () => { await server.close() })
const { createElement: h, act } = await import('react')
const { createRoot } = await import('react-dom/client')
const { SimpleSteps } = await server.ssrLoadModule('/src/ui/SimpleSteps.tsx') as typeof import('../src/ui/SimpleSteps.tsx')

async function render(el: unknown) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  await act(async () => root.render(el as never))
  return { host, root }
}
const click = async (el: Element) => act(async () => void (el as HTMLElement).click())

test('SimpleSteps explains instead of greying out Check and Download', async () => {
  const gone: Array<0 | 1 | 2> = []
  const onGo = (step: 0 | 1 | 2) => { gone.push(step) }
  const { host, root } = await render(h(SimpleSteps, {
    at: 0,
    canCheck: false,
    canDownload: false,
    onGo,
    right: h('button', { type: 'button' }, 'Undo'),
  }))
  const labels = [...host.querySelectorAll('strong')].map((el) => el.textContent)
  assert.deepEqual(labels, ['1. Add book', '2. Check & fix', '3. Download'])
  assert.equal(host.querySelector('.undo-btn')?.textContent?.replace(/\s+/g, ' ').trim(), 'Undo')
  assert.equal(host.querySelector('.simple-steps-right button:not(.undo-btn)')?.textContent, 'Undo')
  await click(host.querySelector('.undo-btn')!)
  assert.equal(host.querySelector('.undo-note')?.textContent, 'Nothing to undo yet.')
  for (const b of host.querySelectorAll('button')) assert.equal((b as HTMLButtonElement).disabled, false)
  await click(host.querySelectorAll('ol button')[1])
  assert.deepEqual(gone, [])
  assert.equal(host.querySelector('.step-hint')?.textContent, 'Add your book files and press Start checking first.')
  await click(host.querySelectorAll('ol button')[2])
  assert.deepEqual(gone, [])
  await click(host.querySelectorAll('ol button')[0])
  assert.deepEqual(gone, [0])
  assert.equal(host.querySelector('.step-hint'), null)
  const ready = h(SimpleSteps, { at: 1 as const, canCheck: true, canDownload: false, onGo })
  await act(async () => root.render(ready))
  await click(host.querySelectorAll('ol button')[1])
  assert.deepEqual(gone, [0, 1])
  await click(host.querySelectorAll('ol button')[2])
  assert.equal(host.querySelector('.step-hint')?.textContent, 'Add your book files and press Start checking first.')
  await act(async () => root.unmount())
})
