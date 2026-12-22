// Layout, formatting and structure edits on one block of a page. None of them adds, removes or changes a letter:
// a split moves the second half of a block into a new block, a join moves a block into the one before it, the rest set
// attributes. Pure: they work on a Document and a block index.
import { blocksOf, blockFeatures, styleOf } from './blocks.ts'

export type Align = 'left' | 'center' | 'right' | 'justify'
export const ROLES = ['body', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'epigraph', 'quote', 'attribution', 'caption', 'decoration'] as const
export type Role = (typeof ROLES)[number]
export const ROLE_LABEL: Record<Role, string> = {
  body: 'Body text', h1: 'Heading 1', h2: 'Heading 2', h3: 'Heading 3', h4: 'Heading 4', h5: 'Heading 5', h6: 'Heading 6',
  epigraph: 'Epigraph', quote: 'Quote', attribution: 'Attribution', caption: 'Caption', decoration: 'Decoration',
}

export type EditAction =
  | { type: 'align'; value: Align }
  | { type: 'style'; prop: 'bold' | 'italic' | 'smallCaps' }
  /** bold / italic / small caps on part of a block: the characters [start, end) of its text go inside an inline span (a toggle) */
  | { type: 'rangeStyle'; prop: 'bold' | 'italic' | 'smallCaps'; start: number; end: number }
  | { type: 'indent'; delta: 1 | -1 }
  | { type: 'font'; value: string }
  | { type: 'role'; value: Role }
  | { type: 'split'; offset: number }
  | { type: 'join' }
  /** the look of one block copied onto another (what "apply to similar" does): explicit values, so a replay gives the same result */
  | { type: 'format'; tag: string; cls: string; epubType: string; style: string; hidden: boolean }
  /**
   * The first line of the block starts at the margin ('flush') or indented ('indent'). With `swap`, the block's class changes
   * (`indent` → `noindent`), the way a person fixes it by hand in the XHTML; without it, the block's own text-indent is set.
   */
  | { type: 'firstLine'; value: 'indent' | 'flush'; swap?: { from: string; to: string } }
  /** the space above or below a block, as the value it should have (in em of the block), so a replay gives the same result */
  | { type: 'space'; side: Side; em: number }

export type Side = 'above' | 'below'
const SPACE_STEP = 0.5
/** What the page shows, in px: the block's own margin on that side, the margin of the block it meets there, and the block's font size. */
export interface SpaceNow { own: number; neighbour: number; font: number }

/**
 * The value for one click on more / less space. It starts from the space on screen, not from the block's own style: most space comes
 * from the stylesheet, and where two blocks meet only the larger margin shows. Throws a plain sentence when this block cannot do it.
 */
export function nextSpace(side: Side, dir: 1 | -1, now: SpaceNow): number {
  const em = (px: number) => px / (now.font || 16)
  if (dir < 0 && now.own <= 0 && now.neighbour <= 0) throw new Error(`There is no space ${side} this block to take away.`)
  if (dir < 0 && now.neighbour >= now.own) throw new Error(side === 'above' ? 'This space belongs to the block before. Click that block and use Less space below.' : 'This space belongs to the block after. Click that block and use Less space above.')
  const from = dir > 0 ? Math.max(now.own, now.neighbour, 0) : now.own
  return Math.max(0, Math.round((em(from) + dir * SPACE_STEP) * 100) / 100)
}

const EPUB_NS = 'http://www.idpf.org/2007/ops'
/** classes the editor manages: a role change drops these and sets the new one's */
const ROLE_CLASS: Partial<Record<Role, string>> = { epigraph: 'epigraph', quote: 'extract1', attribution: 'attribution', caption: 'caption1', decoration: 'decoration' }
const MANAGED = new Set(Object.values(ROLE_CLASS))
const INDENT_STEP = 1.5

const setStyle = (el: Element, prop: string, value: string | null) => {
  const st = styleOf(el)
  if (value === null) delete st[prop]
  else st[prop] = value
  const text = Object.entries(st).map(([k, v]) => `${k}: ${v}`).join('; ')
  if (text) el.setAttribute('style', text)
  else el.removeAttribute('style')
}

function rename(el: Element, name: string): Element {
  if (el.localName === name) return el
  const next = el.ownerDocument.createElementNS(el.namespaceURI, name)
  for (const a of [...el.attributes]) next.setAttributeNS(a.namespaceURI, a.name, a.value)
  while (el.firstChild) next.appendChild(el.firstChild)
  el.replaceWith(next)
  return next
}

const setClass = (el: Element, keep: (c: string) => boolean, add?: string) => {
  const cls = (el.getAttribute('class') ?? '').split(/\s+/).filter((c) => c && keep(c))
  if (add && !cls.includes(add)) cls.push(add)
  if (cls.length) el.setAttribute('class', cls.join(' '))
  else el.removeAttribute('class')
}

export function roleOf(el: Element): Role {
  const tag = el.localName.toLowerCase()
  if (/^h[1-6]$/.test(tag)) return tag as Role
  const cls = (el.getAttribute('class') ?? '').split(/\s+/)
  for (const [role, c] of Object.entries(ROLE_CLASS)) if (cls.includes(c!)) return role as Role
  return 'body'
}

function setRole(el: Element, role: Role): Element {
  const wasHeading = /^h[1-6]$/.test(el.localName)
  const target = /^h[1-6]$/.test(role) ? role : 'p'
  const out = rename(el, target)
  // a heading's own class belongs to heading styling: it does not follow the block into body text
  setClass(out, (c) => !MANAGED.has(c) && !(wasHeading && target === 'p'), ROLE_CLASS[role])
  out.removeAttributeNS(EPUB_NS, 'type')
  out.removeAttribute('epub:type')
  out.removeAttribute('aria-hidden')
  if (role === 'epigraph') out.setAttributeNS(EPUB_NS, 'epub:type', 'epigraph')
  if (role === 'decoration') out.setAttribute('aria-hidden', 'true')
  if (role === 'attribution') setStyle(out, 'text-align', 'right')
  return out
}

/** Character position inside a block of a point (node, offset) in it: how many characters of the block's text come before it. */
export function textOffsetIn(block: Element, node: Node, offset: number): number {
  const r = block.ownerDocument.createRange()
  r.setStart(block, 0)
  r.setEnd(node, offset)
  return r.toString().length
}

const STYLE_OF = {
  bold: { css: 'font-weight', on: 'bold', off: 'normal', is: (v: string) => /^(bold|[6-9]00)$/.test(v) },
  italic: { css: 'font-style', on: 'italic', off: 'normal', is: (v: string) => v === 'italic' },
  smallCaps: { css: 'font-variant', on: 'small-caps', off: 'normal', is: (v: string) => v === 'small-caps' },
} as const

/** The text node and offset where character `at` of the block's text sits (the end of a node, not the start of the next, for a boundary). */
function pointAt(el: Element, at: number): { node: Text; off: number } | undefined {
  const walker = el.ownerDocument.createTreeWalker(el, 4 /* SHOW_TEXT */)
  let seen = 0
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
  const len = (n as Text).data.length
    if (seen + len >= at) return { node: n as Text, off: at - seen }
    seen += len
  }
}

/** Put characters [start, end) of a block inside a styled inline span, or take the style off them again (the opposite value is set, so it also beats an outer style). Letters stay as they are. */
function rangeStyle(el: Element, prop: keyof typeof STYLE_OF, start: number, end: number): void {
  const total = (el.textContent ?? '').length
  if (!(start >= 0 && end > start && end <= total)) throw new Error('Select some text inside the block first.')
  const a = pointAt(el, start)
  const b = pointAt(el, end)
  if (!a || !b) throw new Error('That selection is not in the text.')
  const def = STYLE_OF[prop]
  // is the style on at the start of the selection? the nearest element that says wins, then the block's own look
  let on = blockFeatures(el)[prop]
  for (let n: Node | null = a.node.parentNode; n && n !== el.parentNode; n = n.parentNode) {
    const v = n.nodeType === 1 ? styleOf(n as Element)[def.css] : undefined
    if (v) { on = def.is(v); break }
  }
  const doc = el.ownerDocument
  const range = doc.createRange()
  range.setStart(a.node, a.off)
  range.setEnd(b.node, b.off)
  const span = doc.createElementNS(el.namespaceURI, 'span')
  span.setAttribute('style', `${def.css}: ${on ? def.off : def.on}`)
  span.appendChild(range.extractContents())
  range.insertNode(span)
  // a partly selected element is cloned by the extraction: an id stays on the first one only
  const seen = new Set<string>()
  for (const e of el.querySelectorAll('[id]')) {
    const id = e.getAttribute('id')!
    if (seen.has(id)) e.removeAttribute('id')
    else seen.add(id)
  }
  el.normalize() // neighbouring text pieces become one again
}

function split(el: Element, offset: number): Element {
  const total = (el.textContent ?? '').length
  if (offset <= 0 || offset >= total) throw new Error('Put the cursor inside the line, between two words, to split it.')
  const doc = el.ownerDocument
  const walker = doc.createTreeWalker(el, 4 /* SHOW_TEXT */)
  let seen = 0
  let at: { node: Text; off: number } | undefined
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const len = (n as Text).data.length
    if (seen + len >= offset) {
      at = { node: n as Text, off: offset - seen }
      break
    }
    seen += len
  }
  if (!at) throw new Error('That spot is not in the text.')
  const second = el.cloneNode(false) as Element
  second.removeAttribute('id') // an id belongs to one place
  const range = doc.createRange()
  range.setStart(at.node, at.off)
  range.setEndAfter(el.lastChild!)
  second.appendChild(range.extractContents())
  el.after(second)
  // white space at the cut is layout, not letters: it does not start the second block or end the first
  const lead = doc.createTreeWalker(second, 4).nextNode() as Text | null
  if (lead) lead.data = lead.data.replace(/^\s+/u, '')
  const w = doc.createTreeWalker(el, 4)
  let last: Text | undefined
  for (let n = w.nextNode(); n; n = w.nextNode()) last = n as Text
  if (last) last.data = last.data.replace(/\s+$/u, '')
  return second
}

function join(el: Element, next: Element): void {
  const a = el.textContent ?? ''
  const b = next.textContent ?? ''
  if (a && b && !/\s$/u.test(a) && !/^\s/u.test(b)) el.appendChild(el.ownerDocument.createTextNode(' ')) // two lines read as two words
  while (next.firstChild) el.appendChild(next.firstChild)
  next.remove()
}

/** Apply one edit to block `index` of the page. Returns the index of the block the cursor belongs in afterwards. */
export function applyAction(doc: Document, index: number, action: EditAction): number {
  const blocks = blocksOf(doc)
  const el = blocks[index]
  if (!el) throw new Error('That block is no longer on the page.')
  switch (action.type) {
    case 'align':
      setStyle(el, 'text-align', action.value)
      if (action.value === 'center' || action.value === 'right') setStyle(el, 'text-indent', '0')
      return index
    case 'style': {
      const f = blockFeatures(el)
      if (action.prop === 'bold') setStyle(el, 'font-weight', f.bold ? 'normal' : 'bold')
      else if (action.prop === 'italic') setStyle(el, 'font-style', f.italic ? 'normal' : 'italic')
      else setStyle(el, 'font-variant', f.smallCaps ? 'normal' : 'small-caps')
      return index
    }
    case 'rangeStyle':
      rangeStyle(el, action.prop, action.start, action.end)
      return index
    case 'indent': {
      const cur = parseFloat(styleOf(el)['margin-left'] ?? '0') || 0
      const next = Math.max(0, Math.round((cur + action.delta * INDENT_STEP) * 10) / 10)
      setStyle(el, 'margin-left', next ? `${next}em` : null)
      return index
    }
    case 'firstLine': {
      const swap = action.swap
      if (swap && (el.getAttribute('class') ?? '').split(/\s+/).includes(swap.from)) {
        setClass(el, (c) => c !== swap.from, swap.to)
        setStyle(el, 'text-indent', null)
      } else setStyle(el, 'text-indent', action.value === 'flush' ? '0' : `${INDENT_STEP}em`)
      return index
    }
    case 'space':
      if (/^t[dh]$/i.test(el.localName)) throw new Error('The space around a table cell cannot be changed here.')
      setStyle(el, action.side === 'above' ? 'margin-top' : 'margin-bottom', action.em ? `${action.em}em` : '0')
      return index
    case 'font':
      setStyle(el, 'font-family', action.value || null)
      return index
    case 'role':
      setRole(el, action.value)
      return index
    case 'split':
      split(el, action.offset)
      return index + 1
    case 'join': {
      const next = blocks[index + 1]
      if (!next || next.parentNode !== el.parentNode) throw new Error('There is no block after this one to join it with.')
      join(el, next)
      return index
    }
    case 'format': {
      const out = rename(el, action.tag)
      if (action.cls) out.setAttribute('class', action.cls)
      else out.removeAttribute('class')
      out.removeAttributeNS(EPUB_NS, 'type')
      if (action.epubType) out.setAttributeNS(EPUB_NS, 'epub:type', action.epubType)
      if (action.style) out.setAttribute('style', action.style)
      else out.removeAttribute('style')
      if (action.hidden) out.setAttribute('aria-hidden', 'true')
      else out.removeAttribute('aria-hidden')
      return index
    }
  }
}

/** The look of a block as a `format` action, to copy onto similar blocks. */
export function formatOf(el: Element): Extract<EditAction, { type: 'format' }> {
  return { type: 'format', tag: el.localName, cls: el.getAttribute('class') ?? '', epubType: el.getAttributeNS(EPUB_NS, 'type') ?? el.getAttribute('epub:type') ?? '', style: el.getAttribute('style') ?? '', hidden: el.getAttribute('aria-hidden') === 'true' }
}
