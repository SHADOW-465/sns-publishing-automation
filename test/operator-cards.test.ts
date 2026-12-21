// Step 2 cards an operator can act on: unsure-style cards say which text they mean and lead to the choice,
// first-line indent cards fix the first line (not the whole paragraph) and survive a rebuild, no card loses words.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { strToU8 } from 'fflate'
import { JSDOM } from 'jsdom'
import { text, type Files } from '../src/engine/zip.ts'
import { blocksOf, parseXhtml, bodyText } from '../src/engine/editor/blocks.ts'
import { EditorSession, replayOps } from '../src/engine/editor/session.ts'
import { whereOfItem } from '../src/engine/review/decisions.ts'
import { buildFixItems } from '../src/ui/fix-items.ts'
import { bookHasClass, findBlock, firstLineAction } from '../src/ui/fix-actions.ts'
import { plainCard, visibleLeaks } from '../src/ui/plain-cards.ts'
import { targetId } from '../src/ui/needs.ts'
import { goToNeed } from '../src/ui/NeedsDialog.ts'
import type { QcItem, QcSection } from '../src/engine/review/qc.ts'

const page = (body: string) => `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE html>\n<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>t</title></head><body>${body}</body></html>`
const CSS = 'p.indent { text-indent: 1.5em; }\np.noindent { text-indent: 0; }\n'
const book = (css = CSS): Files => new Map([
  ['OEBPS/css/style.css', strToU8(css)],
  ['OEBPS/chapter03.xhtml', strToU8(page('<h2>Rebecca</h2><p class="indent">Rebecca es terapeuta masajista y maestra de reiki y tiene treinta y muchos años.</p><p class="indent">Otro párrafo.</p>'))],
])
const section = (items: QcItem[]): QcSection => ({ key: 'text', title: 'text', checks: '', items, errors: 0, warnings: items.length, notRun: [] })
const qc = (msg: string, extra: Partial<QcItem> = {}): QcItem => ({ id: 'f1', level: 'warn', heading: 'text', kind: 'Left unsure', source: 'Structure', msg, ...extra })

// the line that reaches Step 2 for an unsure style, as qc.ts formats it from the review note
const STYLE_MSG = (where: string) => `Style “Bullet” (135×) is read as: bullet (${where}): still unsure, kept as the tool guessed.`

test('an unsure-style card quotes the text it means and the tool’s guess, not just a count', () => {
  const where = whereOfItem({ id: 'style:Bullet', area: 'style', ref: 'Bullet', title: 'Style “Bullet” (135×) is read as: bullet', why: 'Lines start with a bullet character. Example: “• El 84 por ciento de los adultos estadounidenses señalan que se sienten estresados.”' })
  assert.match(where, /for example “• El 84 por ciento/)
  const card = plainCard(STYLE_MSG(where))
  assert.match(card.title, /^Text like “• El 84 por ciento.*” is used 135 times\. The tool read it as a bulleted list item, but is not sure\.$/)
  assert.ok(!/Choose what it is\.$/.test(card.title), 'the card is no longer only "Choose what it is"')
  assert.equal(visibleLeaks(card.title), false)
})

test('without an example the card still says the count and the guess', () => {
  const card = plainCard('Style “Bullet” (12×) is read as: p: still unsure, kept as the tool guessed.')
  assert.match(card.title, /is used 12 times\. The tool read it as normal text, but is not sure\./)
})

test('an unsure-style card leads to its row in Structure › Check these first', () => {
  const where = 'style “Bullet”, for example “• El 84 por ciento de los adultos”'
  const { items } = buildFixItems({ sections: [section([qc(STYLE_MSG(where))])] })
  assert.equal(items[0].fixKind, 'accept-guess')
  assert.equal(items[0].payload?.target, targetId('style:Bullet'))
  assert.equal(items[0].preview?.snippet, '• El 84 por ciento de los adultos', 'the page highlight looks for the book text, not the style name')
})

test('"Go to it" opens the folded Structure part before it scrolls to the row', () => {
  const dom = new JSDOM('<details id="fold"><summary>Structure</summary><ol><li id="check-style_Bullet">row</li></ol></details>')
  const g = globalThis as Record<string, unknown>
  const before = g.document
  g.document = dom.window.document
  try {
    goToNeed('check-style_Bullet')
    assert.equal((dom.window.document.getElementById('fold') as HTMLDetailsElement).open, true)
  } finally {
    g.document = before
  }
})

const INDENT_MSG = 'Page 65: “Rebecca es terapeuta masajista y maestra de reiki y tiene treinta y mu” has a first-line indent in the e-book (class indent) but starts at the margin in print.'

test('a first-line indent card offers the fix that matches print', () => {
  const { items } = buildFixItems({ sections: [section([qc(INDENT_MSG, { kind: 'Looks like the print book', file: 'chapter03.xhtml', page: '65' })])] })
  assert.equal(items[0].fixKind, 'first-line')
  assert.equal(items[0].payload?.want, 'flush')
  const back = buildFixItems({ sections: [section([qc(INDENT_MSG.replace('has a first-line indent in the e-book (class indent) but starts at the margin', 'starts at the margin in the e-book (class noindent) but has a first-line indent'), { kind: 'Looks like the print book' })])] })
  assert.equal(back.items[0].payload?.want, 'indent')
})

test('the fix swaps indent for the book’s noindent class: only the first line moves, the words stay', () => {
  const files = book()
  const at = findBlock(files, 'OEBPS/', 'chapter03.xhtml', 'Rebecca es terapeuta masajista y maestra de reiki y tiene treinta y mu')
  assert.deepEqual(at, { path: 'OEBPS/chapter03.xhtml', block: 1 })
  const action = firstLineAction(files, 'flush')
  assert.deepEqual(action, { type: 'firstLine', value: 'flush', swap: { from: 'indent', to: 'noindent' } })
  const s = new EditorSession(files)
  s.apply(at!.path, at!.block, action, 'Remove first-line indent')
  const html = text(s.files.get(at!.path)!)
  assert.match(html, /<p class="noindent">Rebecca es terapeuta/)
  assert.ok(!/margin-left/.test(html), 'the whole paragraph does not move')
  assert.match(html, /<p class="indent">Otro párrafo/, 'the next paragraph is untouched')
  assert.equal(bodyText(parseXhtml(s.files.get(at!.path)!)), bodyText(parseXhtml(files.get(at!.path)!)))
  assert.equal(s.verify().ok, true, 'the text lock still passes')
})

test('the fix survives a rebuild: the op replays on freshly built files', () => {
  const files = book()
  const s = new EditorSession(files)
  s.apply('OEBPS/chapter03.xhtml', 1, firstLineAction(files, 'flush'), 'Remove first-line indent')
  const rebuilt = replayOps(book(), s.ops)
  assert.equal(rebuilt.applied, 1)
  assert.match(text(rebuilt.files.get('OEBPS/chapter03.xhtml')!), /<p class="noindent">Rebecca/)
})

test('a book without a noindent class gets text-indent on the paragraph instead', () => {
  const files = book('p.indent { text-indent: 1.5em; }\n')
  assert.equal(bookHasClass(files, 'noindent'), false)
  const action = firstLineAction(files, 'flush')
  assert.equal(action.swap, undefined)
  const s = new EditorSession(files)
  s.apply('OEBPS/chapter03.xhtml', 1, action, 'Remove first-line indent')
  const el = blocksOf(parseXhtml(s.files.get('OEBPS/chapter03.xhtml')!))[1]
  assert.match(el.getAttribute('style') ?? '', /text-indent: 0/)
})

test('a sentence that loses its markup keeps its meaning: <sup> becomes a word, never "wrapped in."', () => {
  const card = plainCard('chapter05.xhtml: a note number is not set as a superscript (<sup>) like the other note numbers')
  assert.ok(!/wrapped in\.?$/.test(card.title), card.title)
  assert.match(card.title, /superscript/)
  const old = plainCard('chapter05.xhtml: a note reference is not wrapped in <sup>')
  assert.ok(!/wrapped in\.$/.test(old.title), `an old message is not cut off either: ${old.title}`)
})
