import { isPlaceholderAlt } from '../../epub/alt.ts'
import { imageMime, imageSize, mediaType } from '../../epub/image.ts'
import { labelsFor, SECTION_META, sectionTypeOf, type SectionType } from '../../epub/locale.ts'
import type { BookMeta, ReviewItem } from '../../epub/package.ts'
import { isLabelLine, PART_LABEL } from '../../structure/labels.ts'
import { bodyStart, classifyFront, splitPages } from '../../indesign/front.ts'
import type { ImageChoice } from '../../indesign/build.ts'
import { type Decls, type Face, px, REGULAR, StyleSheet } from '../../indesign/css.ts'
import { inlineText, isNoteRef, normalizeHref, tocPageOf } from '../../indesign/inline.ts'
import { type Block, cssClassName, fusedTocPage, type Role, type StyleInfo, tocEntryText, type Export } from '../../indesign/read.ts'
import { classesOf, epubType, pageBreakOf, tag, textOf } from '../../xml.ts'
import type {
  IrAsset,
  IrBlock,
  IrBook,
  IrInline,
  IrLinkTarget,
  IrListBlock,
  IrListItem,
  IrMarks,
  IrMeta,
  IrNote,
  IrParagraphBlock,
  IrSection,
  IrTableBlock,
  IrTableCell,
  IrTableRow,
  IrTocEntry,
} from '../types.ts'
import { extractPlainText } from '../validate.ts'

type PBlock = Extract<Block, { t: 'p' }>

const CAPTION_STYLE = /(?:^|[\s_-])(?:captions?\d*|bildunterschrift|bildlegende|figcaption|leyenda|bu|pie)(?:$|[\s_-])/i
const QUOTE_STYLE = /quote|cita|extract/i
const SUSPENDED_WORD = /^(?:and|or|to|nor|und|oder|bzw|sowie|bis|y|o|u|ni|et|ou|e|en|of|mit|ohne|wie|als|de|con|sin|para|por)$/i
const AUTOLINK = /\b(?:https?:\/\/|www\.)[^\s<>«»"“”]*[^\s<>«»"“”.,;:)\]]|[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}/gi
const PAGE_NUM_CLASS = /seitenzahl|pagenum(?:ber)?|page[-_ ]?number|toc[-_ ]?page/i

interface DraftSec {
  type: SectionType
  stem: string
  headId: string
  label: PBlock[]
  title: PBlock[]
  items: Block[]
  labelText: string
  titleText: string
  nav: string
  parent?: DraftSec
}

const isTocPageSpan = (el: Element): boolean => {
  const cls = el.getAttribute('class') ?? ''
  if (PAGE_NUM_CLASS.test(cls)) return true
  return /optisch|toc|ihv/i.test(cls) && /^\s*(\d{1,4}|[ivxlcdm]{1,8})\s*$/i.test(el.textContent ?? '')
}

function trailingPageSpans(p: Element): Set<Element> {
  const out: Element[] = []
  let done = false
  const back = (el: Element) => {
    for (let i = el.childNodes.length - 1; i >= 0 && !done; i--) {
      const n = el.childNodes[i]
      if (n.nodeType === 3) done = !!(n.textContent ?? '').replace(/[\s\u00A0]/g, '')
      else if (n.nodeType === 1) {
        const c = n as Element
        if (pageBreakOf(c) !== null || tag(c) === 'br') continue
        if (isTocPageSpan(c)) out.push(c)
        else back(c)
      }
    }
  }
  back(p)
  return new Set(out)
}

function faceToMarks(f: Face, base: Face): IrMarks | undefined {
  const m: IrMarks = {}
  const classes: string[] = []
  if (f.italic && !base.italic) m.italic = true
  else if (!f.italic && base.italic) classes.push('nori')
  if (f.bold && !base.bold) m.bold = true
  else if (!f.bold && base.bold) classes.push('normal_1')
  if (f.smallCaps && !base.smallCaps) m.smallCaps = true
  if (f.upper && !base.upper) m.upper = true
  if (f.sup && !base.sup) m.sup = true
  if (f.sub && !base.sub) m.sub = true
  if (f.underline && !base.underline) m.underline = true
  if (f.strike && !base.strike) m.strike = true
  if (classes.length) m.className = classes.join(' ')
  return Object.keys(m).length ? m : undefined
}

function sameMarks(a?: IrMarks, b?: IrMarks): boolean {
  if (!a && !b) return true
  if (!a || !b) return false
  return (
    !!a.italic === !!b.italic &&
    !!a.bold === !!b.bold &&
    !!a.smallCaps === !!b.smallCaps &&
    !!a.upper === !!b.upper &&
    !!a.sup === !!b.sup &&
    !!a.sub === !!b.sub &&
    !!a.underline === !!b.underline &&
    !!a.strike === !!b.strike &&
    !!a.code === !!b.code &&
    (a.className ?? '') === (b.className ?? '')
  )
}

function cleanTextSegment(s: string): string {
  return s
    .replace(/\u00AD/g, '')
    .replace(/[\t ]+/g, ' ')
    .replace(/(\p{L}{2,})[-\u2010\u2011]\s+(\p{Ll}{2,})/gu, (m, a: string, b: string) => (SUSPENDED_WORD.test(b) ? m : a + b))
}

function trimEdgeInlines(inlines: IrInline[]): IrInline[] {
  const out = [...inlines]
  for (let i = 0; i < out.length; i++) {
    const cur = out[i]
    if (cur.kind === 'anchor' || cur.kind === 'pageBreak') continue
    if (cur.kind === 'text') {
      const trimmed = cur.text.replace(/^\s+/, '')
      if (trimmed) {
        out[i] = { ...cur, text: trimmed }
        break
      }
      out.splice(i, 1)
      i--
      continue
    }
    break
  }
  for (let i = out.length - 1; i >= 0; i--) {
    const cur = out[i]
    if (cur.kind === 'anchor' || cur.kind === 'pageBreak') continue
    if (cur.kind === 'text') {
      const trimmed = cur.text.replace(/\s+$/, '')
      if (trimmed) {
        out[i] = { ...cur, text: trimmed }
        break
      }
      out.splice(i, 1)
      continue
    }
    break
  }
  return out
}

function stripLeadingInlines(inlines: IrInline[], re: RegExp): IrInline[] {
  const out = inlines.map((x) => (x.kind === 'text' ? { ...x } : x))
  for (let i = 0; i < out.length; i++) {
    const cur = out[i]
    if (cur.kind === 'anchor' || cur.kind === 'pageBreak') continue
    if (cur.kind === 'break') break
    if (cur.kind === 'text') {
      const next = cur.text.replace(re, '')
      cur.text = next
      if (next) break
      continue
    }
    break
  }
  return out.filter((x) => x.kind !== 'text' || x.text.length > 0)
}

function stripTrailingInlines(inlines: IrInline[], re: RegExp): IrInline[] {
  const texts: Extract<IrInline, { kind: 'text' }>[] = []
  const collect = (list: IrInline[]) => {
    for (const item of list) {
      if (item.kind === 'text') texts.push(item)
      else if (item.kind === 'link') collect(item.children)
    }
  }
  const cloned = inlines.map((x) => (x.kind === 'text' ? { ...x } : x))
  collect(cloned)
  const joined = texts.map((t) => t.text).join('')
  const m = joined.match(re)
  if (!m) return cloned
  let cut = m[0].length
  for (let i = texts.length - 1; i >= 0 && cut > 0; i--) {
    const take = Math.min(cut, texts[i].text.length)
    texts[i].text = texts[i].text.slice(0, texts[i].text.length - take)
    cut -= take
  }
  return cloned.filter((x) => x.kind !== 'text' || x.text.length > 0)
}

function autolinkInlines(inlines: IrInline[]): IrInline[] {
  const out: IrInline[] = []
  for (const item of inlines) {
    if (item.kind !== 'text' || item.marks?.smallCaps || item.marks?.upper) {
      out.push(item)
      continue
    }
    let last = 0
    for (const m of item.text.matchAll(AUTOLINK)) {
      const idx = m.index ?? 0
      if (idx > last) out.push({ ...item, text: item.text.slice(last, idx) })
      const href = normalizeHref('', m[0])
      if (href) {
        out.push({
          kind: 'link',
          target: { kind: 'external', href },
          children: [{ ...item, text: m[0] }],
        })
      } else {
        out.push({ ...item, text: m[0] })
      }
      last = idx + m[0].length
    }
    if (last < item.text.length) out.push({ ...item, text: item.text.slice(last) })
  }
  return out
}

function coalesceTextInlines(inlines: IrInline[]): IrInline[] {
  const out: IrInline[] = []
  for (const item of inlines) {
    if (item.kind === 'link') {
      out.push({ ...item, children: coalesceTextInlines(item.children) })
      continue
    }
    if (item.kind === 'text') {
      if (!item.text) continue
      const prev = out[out.length - 1]
      if (prev?.kind === 'text' && (prev.lang ?? '') === (item.lang ?? '') && sameMarks(prev.marks, item.marks)) {
        prev.text += item.text
      } else {
        out.push({ ...item })
      }
      continue
    }
    out.push(item)
  }
  return out
}

function hrefToIrTarget(href: string, resolveXref?: (id: string) => IrLinkTarget): IrLinkTarget {
  if (href.startsWith('xref:')) {
    const id = href.slice(5)
    return resolveXref ? resolveXref(id) : { kind: 'anchor', id }
  }
  return { kind: 'external', href }
}

function elementToInlines(
  root: Element,
  css: StyleSheet,
  opts: {
    heading?: boolean
    stripBullet?: boolean
    stripPageNumber?: boolean
    base?: Face
    resolveNoteRef?: (rawId: string, label: string) => { noteId: string; label: string } | null
    resolveXref?: (id: string) => IrLinkTarget
    seenPages?: Set<string>
    usedAnchors?: Set<string>
  } = {},
): { inlines: IrInline[]; dropcap?: string } {
  const base = opts.base ?? css.paragraphFace(classesOf(root))
  const trailing = opts.stripPageNumber ? trailingPageSpans(root) : new Set<Element>()
  let dropcap: string | undefined

  const walk = (el: Element, face: Face, curLang: string | undefined): IrInline[] => {
    const out: IrInline[] = []
    for (const n of Array.from(el.childNodes)) {
      if (n.nodeType === 3) {
        const raw = n.textContent ?? ''
        const text = cleanTextSegment(raw)
        if (!text) continue
        if (face.dropcap && !dropcap && text.trim()) {
          dropcap = text.trim()
        }
        const marks = faceToMarks(face, base)
        out.push({
          kind: 'text',
          text,
          ...(marks ? { marks } : {}),
          ...(curLang ? { lang: curLang } : {}),
        })
        continue
      }
      if (n.nodeType !== 1) continue
      const c = n as Element
      const pb = pageBreakOf(c)
      if (pb !== null) {
        if (!opts.seenPages || !opts.seenPages.has(pb)) {
          opts.seenPages?.add(pb)
          out.push({ kind: 'pageBreak', label: pb })
        }
        continue
      }
      const tg = tag(c)
      if (tg === 'math') {
        const mathml = new XMLSerializer().serializeToString(c).replace(/ xmlns:epub="[^"]*"/g, '')
        out.push({ kind: 'math', mathml })
        continue
      }
      if (tg === 'br') {
        out.push(opts.heading ? { kind: 'text', text: ' ' } : { kind: 'break' })
        continue
      }
      if (tg === 'img') continue
      if (trailing.has(c)) continue

      const cLang = c.getAttribute('xml:lang') || c.getAttribute('lang') || curLang
      if (tg === 'a' && isNoteRef(c)) {
        const rawId = (c.getAttribute('href') ?? '').split('#')[1] ?? ''
        const label = textOf(c).trim() || rawId
        const resolved = opts.resolveNoteRef?.(rawId, label)
        if (resolved) {
          out.push({ kind: 'noteRef', noteId: resolved.noteId, label: resolved.label })
        } else if (label) {
          out.push({ kind: 'text', text: label, marks: { sup: true } })
        }
        continue
      }

      if (c.id && !opts.usedAnchors?.has(c.id)) {
        opts.usedAnchors?.add(c.id)
        out.push({ kind: 'anchor', id: c.id })
      }

      if (tg === 'a') {
        const href = normalizeHref(c.getAttribute('href') ?? '', c.textContent ?? '')
        const children = walk(c, face, cLang)
        if (href && children.length) {
          out.push({ kind: 'link', target: hrefToIrTarget(href, opts.resolveXref), children })
        } else {
          out.push(...children)
        }
        continue
      }

      const nextFace = css.spanFace(classesOf(c), face)
      out.push(...walk(c, nextFace, cLang))
    }
    return out
  }

  let inlines = walk(root, { ...base, dropcap: false }, root.getAttribute('xml:lang') || root.getAttribute('lang') || undefined)
  if (opts.stripBullet) inlines = stripLeadingInlines(inlines, /^[\s•●◦▪■·–—-]*\t\s*|^\s*[•●◦▪■·]\s*/)
  if (opts.stripPageNumber) inlines = stripTrailingInlines(inlines, /\s*\t[\s\t]*(\d+|[ivxlcdm]+)\s*$/i)
  inlines = trimEdgeInlines(coalesceTextInlines(autolinkInlines(inlines)))
  return { inlines, ...(dropcap ? { dropcap } : {}) }
}

function buildNestedListBlocks(
  items: { ordered: boolean; depth: number; start?: number; inlines: IrInline[]; className?: string }[],
  from = 0,
  level?: number,
): { lists: IrListBlock[]; next: number } {
  const lists: IrListBlock[] = []
  let i = from
  const baseLevel = level ?? items[from]?.depth ?? 0

  while (i < items.length && items[i].depth >= baseLevel) {
    if (items[i].depth > baseLevel) {
      const sub = buildNestedListBlocks(items, i, items[i].depth)
      const curList = lists[lists.length - 1]
      const prevItem = curList?.items[curList.items.length - 1]
      if (prevItem) prevItem.sublists = [...(prevItem.sublists ?? []), ...sub.lists]
      else lists.push(...sub.lists)
      i = sub.next
      continue
    }

    const ordered = items[i].ordered
    const start = items[i].start
    const listItems: IrListItem[] = []
    while (i < items.length && items[i].depth === baseLevel && items[i].ordered === ordered) {
      const it = items[i]
      listItems.push({
        ...(it.className ? { className: it.className } : {}),
        blocks: [{ kind: 'paragraph', inlines: it.inlines }],
      })
      i++
      if (i < items.length && items[i].depth > baseLevel) {
        const sub = buildNestedListBlocks(items, i, items[i].depth)
        listItems[listItems.length - 1].sublists = sub.lists
        i = sub.next
      }
    }

    lists.push({
      kind: 'list',
      ordered,
      style: ordered ? 'number' : 'bullet',
      ...(ordered && start !== undefined && start !== 1 ? { start } : {}),
      items: listItems,
    })
  }

  return { lists, next: i }
}

function columnWidthsPct(raw: number[]): number[] {
  const sum = raw.reduce((a, b) => a + b, 0) || 1
  const w = raw.map((x) => Math.max(4, Math.round((x / sum) * 100)))
  w[w.length - 1] += 100 - w.reduce((a, b) => a + b, 0)
  return w
}

function domTableToIr(
  el: Element,
  css: StyleSheet,
  opts: {
    resolveNoteRef: (rawId: string, label: string) => { noteId: string; label: string } | null
    resolveXref: (id: string) => IrLinkTarget
    seenPages: Set<string>
    usedAnchors: Set<string>
    nextBlockId: (rawId?: string) => string
  },
): IrTableBlock {
  const directRows = (parent: Element): Element[] =>
    Array.from(parent.children).filter((c) => tag(c) === 'tr')
  const cellsOf = (tr: Element): Element[] =>
    Array.from(tr.children).filter((c) => /^(td|th)$/.test(tag(c)))

  const theadRows = Array.from(el.children)
    .filter((c) => tag(c) === 'thead')
    .flatMap(directRows)
  const tbodyRows = Array.from(el.children)
    .filter((c) => tag(c) === 'tbody')
    .flatMap(directRows)
  const tfootRows = Array.from(el.children)
    .filter((c) => tag(c) === 'tfoot')
    .flatMap(directRows)
  const bareRows = directRows(el)

  const allBodySourceRows = tbodyRows.length || theadRows.length || tfootRows.length ? tbodyRows : bareRows
  const allRowsForWidth = [...theadRows, ...allBodySourceRows, ...tfootRows]
  const ncol = Math.max(1, ...allRowsForWidth.map((r) => cellsOf(r).reduce((n, c) => n + Math.max(1, Number(c.getAttribute('colspan')) || 1), 0)))

  const cols = Array.from(el.querySelectorAll('col'))
  const given = cols.map((c) => px(css.decls('col', classesOf(c))['width'] ?? c.getAttribute('width') ?? ''))
  let rawWidths: number[]
  if (cols.length === ncol && given.every((w) => w > 0)) {
    rawWidths = given
  } else {
    rawWidths = new Array(ncol).fill(4)
    for (const r of allRowsForWidth) {
      cellsOf(r).forEach((c, idx) => {
        if (idx < ncol) rawWidths[idx] = Math.max(rawWidths[idx] ?? 4, Math.min(60, textOf(c).length))
      })
    }
  }

  const convertCell = (c: Element, inThead: boolean, rowIdx: number): IrTableCell => {
    const tg = tag(c)
    const d = css.decls(tg, classesOf(c))
    const pEls = Array.from(c.children).filter((ch) => tag(ch) === 'p')
    const base = { ...REGULAR, bold: tg === 'th' || inThead }
    const blocks: IrParagraphBlock[] = pEls.length
      ? pEls.map((p) => {
          const res = elementToInlines(p, css, {
            resolveNoteRef: opts.resolveNoteRef,
            resolveXref: opts.resolveXref,
            seenPages: opts.seenPages,
            usedAnchors: opts.usedAnchors,
          })
          return { kind: 'paragraph', inlines: res.inlines }
        })
      : [
          {
            kind: 'paragraph',
            inlines: elementToInlines(c, css, {
              base,
              resolveNoteRef: opts.resolveNoteRef,
              resolveXref: opts.resolveXref,
              seenPages: opts.seenPages,
              usedAnchors: opts.usedAnchors,
            }).inlines,
          },
        ]

    const isHeader = inThead || tg === 'th'
    const rawScope = c.getAttribute('scope')
    const scope: IrTableCell['scope'] =
      rawScope === 'col' || rawScope === 'row' || rawScope === 'colgroup' || rawScope === 'rowgroup'
        ? rawScope
        : isHeader
          ? rowIdx === 0 || inThead
            ? 'col'
            : 'row'
          : undefined
    const colspan = parseInt(c.getAttribute('colspan') ?? '', 10)
    const rowspan = parseInt(c.getAttribute('rowspan') ?? '', 10)
    const cellCls = classesOf(c).map(cssClassName).filter(Boolean).join(' ')
    const align = d['text-align']
    const validAlign = align === 'left' || align === 'center' || align === 'right' || align === 'justify' ? align : undefined

    return {
      isHeader,
      ...(scope ? { scope } : {}),
      ...(Number.isInteger(colspan) && colspan > 1 ? { colspan } : {}),
      ...(Number.isInteger(rowspan) && rowspan > 1 ? { rowspan } : {}),
      ...(validAlign ? { align: validAlign } : {}),
      ...(d['background-color'] ? { bgColor: d['background-color'] } : {}),
      ...(cellCls ? { className: cellCls } : {}),
      blocks,
    }
  }

  const convertRow = (tr: Element, inThead: boolean, rowIdx: number): IrTableRow | null => {
    const cells = cellsOf(tr).map((c) => convertCell(c, inThead, rowIdx))
    return cells.length ? { cells } : null
  }

  const head: IrTableRow[] = theadRows
    .map((tr, i) => convertRow(tr, true, i))
    .filter((r): r is IrTableRow => r !== null)
  let body: IrTableRow[] = allBodySourceRows
    .map((tr, i) => convertRow(tr, false, i))
    .filter((r): r is IrTableRow => r !== null)
  const foot: IrTableRow[] = tfootRows
    .map((tr, i) => convertRow(tr, false, i))
    .filter((r): r is IrTableRow => r !== null)

  // Promote an implicit all-<th> first body row into head when no <thead> was present
  if (head.length === 0 && body.length > 1 && body[0].cells.every((c) => c.isHeader)) {
    head.push(body.shift()!)
  }

  const captionEl = Array.from(el.children).find((c) => tag(c) === 'caption')
  const caption = captionEl
    ? elementToInlines(captionEl, css, {
        resolveNoteRef: opts.resolveNoteRef,
        resolveXref: opts.resolveXref,
        seenPages: opts.seenPages,
        usedAnchors: opts.usedAnchors,
      }).inlines
    : undefined

  const cls = cssClassName(classesOf(el).find((c) => c) ?? 'tbl')
  return {
    id: opts.nextBlockId(el.id || undefined),
    kind: 'table',
    className: cls,
    ...(caption?.length ? { caption } : {}),
    colWidthsPct: columnWidthsPct(rawWidths),
    head,
    body,
    ...(foot.length ? { foot } : {}),
  }
}

function normKey(s: string): string {
  return s
    .replace(/\u00AD/g, '')
    .toLocaleLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, '')
}

function sentenceCase(s: string): string {
  return s.replace(/^(\S+\s+)([A-ZÁÉÍÓÚÑÜ][a-záéíóúñü]*)$/, (_, a: string, b: string) => a + b.toLowerCase())
}

/**
 * Convert an InDesign EPUB `Export` and its analyzed styles/images into a canonical `IrBook`.
 */
export function indesignToIr(
  ex: Export,
  input: {
    styles: StyleInfo[]
    meta: BookMeta
    images: ImageChoice[]
    cover?: { name: string; data: Uint8Array }
  },
): IrBook {
  const meta: IrMeta = {
    ...input.meta,
    language: input.meta.language || ex.lang || 'en',
  }
  const lang = meta.language
  const L = labelsFor(lang)
  const review: ReviewItem[] = []
  const droppedText: string[] = []
  const prof = new Map(input.styles.map((s) => [s.key, s]))
  const roleOf = (b: PBlock): Role => prof.get(b.key)?.role ?? 'p'
  const classOf = (b: PBlock): string => prof.get(b.key)?.outClass || cssClassName(b.key)
  const kindOf = (b: PBlock): string => (/^h[1-6]$/.test(tag(b.el)) ? tag(b.el) : 'p')
  const declsOf = (b: PBlock): Decls => ex.css.decls(kindOf(b), b.classes)

  // 1. Split export block stream into front matter, body sections, and imprint
  const lastText = ex.blocks.findLastIndex((b) => b.t === 'p' && !!b.text)
  const blocks = ex.blocks.filter((b, i) => i <= lastText || b.t !== 'pb')
  const start = bodyStart(blocks, roleOf)

  const tocNames = new Set(blocks.flatMap((b) => (b.t === 'p' && b.text && roleOf(b) === 'toc' ? [normKey(tocEntryText(b.el))] : [])))
  const subheadUses = new Map<string, PBlock[]>()
  for (const b of blocks) {
    if (b.t === 'p' && b.text && /^h[2-5]$/.test(roleOf(b))) {
      const k = normKey(b.text)
      subheadUses.set(k, [...(subheadUses.get(k) ?? []), b])
    }
  }
  const lastUse = (b: PBlock) => (subheadUses.get(normKey(b.text))?.length ?? 0) < 2
  const listed = (text: string) => {
    const x = normKey(text)
    if (!x || tocNames.has(x)) return tocNames.has(x)
    for (const n of tocNames) if (n.length >= 4 && x.endsWith(n) && x.length - n.length <= 6) return true
    return false
  }

  const opening: Block[] = []
  const imprint: PBlock[] = []
  const secs: DraftSec[] = []
  let cur = null as DraftSec | null
  let seenChapter = false

  for (const b of blocks.slice(0, start)) {
    if (b.t === 'p' && !b.text) {
      for (const el of Array.from(b.el.querySelectorAll('*'))) {
        const n = pageBreakOf(el)
        if (n !== null) opening.push({ t: 'pb', n })
      }
    } else if (b.t !== 'p' || roleOf(b) !== 'drop') {
      opening.push(b)
    } else {
      droppedText.push(b.text)
    }
  }

  const newSec = (type: SectionType): DraftSec => {
    const s: DraftSec = { type, stem: '', headId: '', label: [], title: [], items: [], labelText: '', titleText: '', nav: '' }
    const prev = cur ? cur.items : opening
    const moved: Block[] = []
    const keep = cur && !prev.some((x) => x.t !== 'pb') ? 1 : 0
    while (prev.length > keep && prev[prev.length - 1].t === 'pb') moved.unshift(prev.pop()!)
    s.items.push(...moved)
    secs.push(s)
    cur = s
    return s
  }

  for (let i = start; i < blocks.length; i++) {
    const b = blocks[i]
    if (b.t !== 'p') {
      ;(cur ? cur.items : opening).push(b)
      continue
    }
    const r = roleOf(b)
    if (!b.text) {
      for (const el of Array.from(b.el.querySelectorAll('*'))) {
        const n = pageBreakOf(el)
        if (n !== null) (cur ? cur.items : opening).push({ t: 'pb', n })
      }
      continue
    }
    if (r === 'imprint') {
      imprint.push(b)
      continue
    }
    if (r === 'drop') {
      droppedText.push(b.text)
      continue
    }

    const takeFollowing = (want: Role, into: PBlock[]) => {
      while (i + 1 < blocks.length) {
        const n = blocks[i + 1]
        if (n.t === 'p' && !n.text) i++
        else if (n.t === 'p' && roleOf(n) === want) into.push(blocks[++i] as PBlock)
        else break
      }
    }
    const takeTitleHeading = (s: DraftSec) => {
      if (s.title.length) return
      let j = i + 1
      while (j < blocks.length && blocks[j].t === 'p' && !(blocks[j] as PBlock).text) j++
      const n = blocks[j]
      if (!n || n.t !== 'p' || !n.text || n.text.length > 160 || isLabelLine(n.text)) return
      if (!/^(section-title|h[2-5]|chapter-title|part-title)$/.test(roleOf(n))) return
      i = j
      s.title.push(n)
    }

    if (cur?.type === 'toc' && b.text.length <= 120 && /[^\d\s.]\s*\d{1,4}$/.test(b.text.trim())) {
      cur.items.push(b)
      continue
    }

    if (r === 'part-label') {
      const s = newSec('part')
      s.label.push(b)
      takeFollowing('part-title', s.title)
      takeTitleHeading(s)
    } else if (r === 'chapter-label' || (r === 'chapter-title' && isLabelLine(b.text))) {
      const t = sectionTypeOf(b.text)
      const part = isLabelLine(b.text) && PART_LABEL.test(b.text)
      const s = newSec(part ? 'part' : t && t !== 'toc' && t !== 'index' ? t : 'chapter')
      s.label.push(b)
      takeFollowing('chapter-title', s.title)
      takeTitleHeading(s)
      seenChapter = true
    } else if (r === 'chapter-title') {
      const t = sectionTypeOf(b.text)
      const s = newSec(t && t !== 'chapter' ? t : 'chapter')
      s.title.push(b)
      takeFollowing('chapter-title', s.title)
      seenChapter = true
    } else if (
      (r === 'section-title' && !(cur?.type === 'chapter' && !sectionTypeOf(b.text))) ||
      ((r === 'h2' || r === 'h3' || r === 'h4' || r === 'h5') &&
        sectionTypeOf(b.text) &&
        b.text.length <= 80 &&
        listed(b.text) &&
        lastUse(b) &&
        !(cur?.type === 'chapter' && secs.some((x) => x.title.some((t) => normKey(t.text) === normKey(b.text)))))
    ) {
      const s = newSec(sectionTypeOf(b.text) ?? 'other')
      s.title.push(b)
      if (s.type === 'other') {
        review.push({
          level: 'warn',
          msg: `Section "${b.text}" has an unknown type — exported as generic ${seenChapter ? 'back' : 'front'} matter.`,
          where: b.text,
        })
      }
    } else {
      ;(cur ? cur.items : opening).push(b)
    }
  }

  // Front pages classification
  const mk = (type: SectionType, items: Block[]): DraftSec => ({
    type,
    stem: '',
    headId: '',
    label: [],
    title: [],
    items,
    labelText: '',
    titleText: '',
    nav: '',
  })
  const front: DraftSec[] = []
  for (const fp of classifyFront(splitPages(opening), roleOf, meta.title)) {
    const type: SectionType = fp.kind
    const last = front[front.length - 1]
    if (last && last.type === type && type !== 'other') last.items.push(...fp.blocks)
    else front.push(mk(type, fp.blocks))
  }
  for (const f of front) {
    if (f.type !== 'other' && f.type !== 'toc') continue
    const h = f.items.find(
      (x): x is PBlock => x.t === 'p' && !!x.text && (roleOf(x) === 'section-title' || (f.type === 'toc' && sectionTypeOf(x.text) === 'toc')),
    )
    if (h) {
      f.title.push(h)
      f.items = f.items.filter((x) => x !== h)
      if (f.type === 'other') f.type = sectionTypeOf(h.text) ?? 'other'
    }
  }

  let cp = front.find((f) => f.type === 'copyright')
  if (imprint.length) {
    if (!cp) {
      cp = mk('copyright', [])
      const tp = front.findLastIndex((f) => f.type === 'title' || f.type === 'halftitle')
      const prev = front[tp]
      if (prev) while (prev.items.length && prev.items[prev.items.length - 1].t === 'pb') cp.items.unshift(prev.items.pop()!)
      front.splice(tp + 1, 0, cp)
    }
    cp.items.push(...imprint)
  }

  const all: DraftSec[] = [...front, ...secs]
  const counters = new Map<string, number>()
  let chapterNo = 0
  let lastPart: DraftSec | undefined
  const firstChapIdx = all.findIndex((x) => x.type === 'chapter')

  for (let idx = 0; idx < all.length; idx++) {
    const s = all[idx]
    const m = SECTION_META[s.type]
    const n = (counters.get(m.file) ?? 0) + 1
    counters.set(m.file, n)
    if (s.type === 'chapter') {
      chapterNo++
      s.stem = `chapter${String(chapterNo).padStart(2, '0')}`
      s.headId = `chap${chapterNo}`
    } else if (s.type === 'part') {
      s.stem = `part${n}`
      s.headId = s.stem
    } else {
      s.stem =
        s.type === 'other'
          ? idx < firstChapIdx
            ? `fm${String(n).padStart(2, '0')}`
            : `bm${n}`
          : n > 1
            ? `${m.file}${n}`
            : m.file
      s.headId = s.stem
    }
    const say = (b: PBlock) => inlineText(b.el, ex.css, lang)
    s.labelText = s.label.map(say).join(' ')
    s.titleText = s.title.map(say).join(' ')
    s.nav =
      s.type === 'part' && s.labelText
        ? `${sentenceCase(s.labelText)}: ${s.titleText}`
        : s.labelText && s.titleText
          ? `${s.labelText}${/[.:]$/.test(s.labelText) ? '' : '.'} ${s.titleText}`
          : s.labelText || s.titleText
    if (s.type === 'part') lastPart = s
    else if (s.type === 'chapter' && lastPart) s.parent = lastPart
    else if (s.type !== 'chapter') lastPart = undefined
  }

  for (const s of all) {
    if (s.type === 'halftitle') s.nav ||= L.halftitle
    else if (s.type === 'title') s.nav ||= L.title
    else if (s.type === 'copyright') s.nav ||= L.copyright
    else if (s.type === 'toc') s.nav ||= L.navTitle
    else if (s.type === 'dedication') s.nav ||= L.dedication
    else if (s.type === 'epigraph') s.nav ||= L.epigraph
    else if (s.type === 'notes') s.nav ||= L.notes
    else s.nav ||= L.front
  }

  // Map element IDs -> owning section ID for xref resolution
  const idToSection = new Map<string, string>()
  for (const s of all) {
    idToSection.set(s.headId, s.stem)
    for (const p of [...s.label, ...s.title]) {
      if (p.el.id) idToSection.set(p.el.id, s.stem)
      for (const el of Array.from(p.el.querySelectorAll('[id]'))) idToSection.set(el.id, s.stem)
    }
    for (const b of s.items) {
      if (b.t === 'p') {
        if (b.el.id) idToSection.set(b.el.id, s.stem)
        for (const el of Array.from(b.el.querySelectorAll('[id]'))) idToSection.set(el.id, s.stem)
      } else if (b.t === 'table' && b.el.id) {
        idToSection.set(b.el.id, s.stem)
      }
    }
  }
  const resolveXref = (id: string): IrLinkTarget => {
    const sec = idToSection.get(id)
    if (sec && all.some((s) => s.headId === id || s.stem === id)) {
      return { kind: 'section', sectionId: sec }
    }
    return { kind: 'anchor', id }
  }

  // Register assets
  const assets: Record<string, IrAsset> = {}
  const choiceBySrc = new Map(input.images.map((c) => [c.src, c]))
  const assetIdBySrc = new Map<string, string>()
  const usedAssetIds = new Set<string>()

  if (input.cover?.data?.length) {
    const coverSize = imageSize(input.cover.data)
    assets.cover = {
      id: 'cover',
      data: input.cover.data,
      mime: imageMime(input.cover.data, mediaType(input.cover.name)),
      width: coverSize.width,
      height: coverSize.height,
      origin: 'cover',
      alt: L.coverAlt(meta),
      longDesc: '',
      decorative: false,
      altSource: 'file',
      approved: true,
    }
    usedAssetIds.add('cover')
  }

  const registerAssetForSrc = (src: string, fallbackAlt = ''): string | null => {
    if (assetIdBySrc.has(src)) return assetIdBySrc.get(src)!
    const choice = choiceBySrc.get(src)
    const bytes = ex.images.get(src)
    if (!choice && !bytes) return null
    if (choice?.placement === 'drop') return null

    const baseName = src.split('/').pop() || 'image.jpg'
    let candidate = `images/${baseName}`
    if (usedAssetIds.has(candidate)) {
      let k = 2
      while (usedAssetIds.has(`images/${baseName.replace(/(\.[a-z0-9]+)?$/i, `-${k}$1`)}`)) k++
      candidate = `images/${baseName.replace(/(\.[a-z0-9]+)?$/i, `-${k}$1`)}`
    }
    usedAssetIds.add(candidate)

    const data = bytes ?? new Uint8Array(0)
    const size = data.length ? imageSize(data) : { width: 0, height: 0 }
    assets[candidate] = {
      id: candidate,
      data,
      mime: data.length ? imageMime(data, mediaType(candidate)) : mediaType(candidate),
      width: choice?.width || size.width,
      height: choice?.height || size.height,
      origin: ex.links.used.has(src) ? 'links' : 'indesign',
      alt: choice ? (choice.decorative ? '' : choice.alt) : fallbackAlt,
      longDesc: choice?.longDesc ?? '',
      decorative: choice?.decorative ?? false,
      altSource: choice?.source ?? 'file',
      approved: choice?.approved ?? true,
    }
    assetIdBySrc.set(src, candidate)
    return candidate
  }

  // Note state
  const notes: Record<string, IrNote> = {}
  const notesSecExisting = all.find((s) => s.type === 'notes')
  const endnotesTargetId = notesSecExisting?.stem ?? 'notes'
  let hasEndnotes = false
  let fnSeq = 0
  const seenNoteByRawId = new Map<string, string>()

  const usedBlockIds = new Set<string>()
  let blockSeq = 0
  const nextBlockId = (rawId?: string): string => {
    if (rawId && !usedBlockIds.has(rawId)) {
      usedBlockIds.add(rawId)
      return rawId
    }
    let id = `id-b${++blockSeq}`
    while (usedBlockIds.has(id)) id = `id-b${++blockSeq}`
    usedBlockIds.add(id)
    return id
  }

  const seenPages = new Set<string>()
  const usedAnchors = new Set<string>()

  const makeNoteResolver = (sectionId: string) => (rawId: string, label: string): { noteId: string; label: string } | null => {
    if (!rawId) return null
    const existing = seenNoteByRawId.get(rawId)
    if (existing) {
      return { noteId: existing, label: notes[existing].sourceLabel }
    }
    const li = ex.footnotes.get(rawId)
    if (!li) {
      review.push({ level: 'error', msg: `Footnote "${rawId}" is referenced but its text is missing.`, where: sectionId })
      return null
    }
    fnSeq++
    const noteId = usedBlockIds.has(rawId) ? `fn-${fnSeq}` : rawId
    usedBlockIds.add(noteId)
    const isEndnote = ex.endnotes.has(rawId)
    if (isEndnote) hasEndnotes = true

    const liText = textOf(li)
    const marker = label || liText.match(/^\s*(\d{1,3}|[*†‡§]+)/)?.[1] || String(fnSeq)
    const pChildren = Array.from(li.children).filter((c) => tag(c) === 'p')
    const noteSources = pChildren.length ? pChildren : [li]
    const noteBlocks: IrBlock[] = noteSources.map((el, idx) => {
      const res = elementToInlines(el, ex.css, { resolveXref, seenPages, usedAnchors })
      let inlines = res.inlines
      if (idx === 0) {
        inlines = stripLeadingInlines(inlines, /^\s*(?:\d{1,3}|[*†‡§]+)[.)]?\s+/)
      }
      return { id: nextBlockId(), kind: 'paragraph', inlines }
    })

    notes[noteId] = {
      id: noteId,
      sourceLabel: marker,
      kind: isEndnote ? 'endnote' : 'footnote',
      sourceSectionId: isEndnote ? endnotesTargetId : sectionId,
      blocks: noteBlocks,
    }
    seenNoteByRawId.set(rawId, noteId)
    return { noteId, label: marker }
  }

  // Convert sections
  const irSections: IrSection[] = []
  const usedClasses = new Set<string>()

  for (const s of all) {
    const resolveNoteRef = makeNoteResolver(s.stem)
    const inlineOpts = { resolveNoteRef, resolveXref, seenPages, usedAnchors }

    const openerLabel = s.label.length
      ? s.label.flatMap((p, idx) => {
          const ins = elementToInlines(p.el, ex.css, { ...inlineOpts, heading: true }).inlines
          return idx > 0 ? ([{ kind: 'text', text: ' ' }, ...ins] as IrInline[]) : ins
        })
      : undefined
    const openerTitle = s.title.length
      ? s.title.flatMap((p, idx) => {
          const ins = elementToInlines(p.el, ex.css, { ...inlineOpts, heading: true }).inlines
          return idx > 0 ? ([{ kind: 'text', text: ' ' }, ...ins] as IrInline[]) : ins
        })
      : undefined

    const irBlocks: IrBlock[] = []
    const consumed = new Set<Block>()

    for (let bi = 0; bi < s.items.length; bi++) {
      const b = s.items[bi]
      if (consumed.has(b)) continue

      if (b.t === 'pb') {
        if (!seenPages.has(b.n)) {
          seenPages.add(b.n)
          irBlocks.push({ id: nextBlockId(), kind: 'pageBreak', label: b.n })
        }
        continue
      }

      if (b.t === 'img') {
        const assetId = registerAssetForSrc(b.src, b.alt)
        if (!assetId) continue
        let caption: IrBlock[] | undefined
        for (let j = bi + 1; j < s.items.length && j < bi + 6; j++) {
          const n = s.items[j]
          if (n.t === 'pb' || (n.t === 'p' && !n.text)) continue
          if (n.t === 'p' && roleOf(n) === 'p' && CAPTION_STYLE.test(`${n.key} ${classOf(n)}`)) {
            consumed.add(n)
            const capRes = elementToInlines(n.el, ex.css, inlineOpts)
            caption = [{ id: nextBlockId(n.el.id || undefined), kind: 'paragraph', variant: 'caption', className: classOf(n), inlines: capRes.inlines }]
          }
          break
        }
        irBlocks.push({
          id: nextBlockId(),
          kind: 'figure',
          assetId,
          ...(caption ? { caption } : {}),
        })
        continue
      }

      if (b.t === 'table') {
        irBlocks.push(domTableToIr(b.el, ex.css, { ...inlineOpts, nextBlockId }))
        continue
      }

      // Paragraph / Heading / List / TOC block
      const r = roleOf(b)
      const cls = classOf(b)
      usedClasses.add(cls)

      // List run
      if (r === 'bullet' || b.list) {
        const listRun: { ordered: boolean; depth: number; start?: number; inlines: IrInline[]; className?: string }[] = []
        while (bi < s.items.length) {
          const item = s.items[bi]
          if (item.t !== 'p' || (roleOf(item) !== 'bullet' && !item.list)) break
          const res = elementToInlines(item.el, ex.css, { ...inlineOpts, stripBullet: !item.list })
          listRun.push({
            ordered: item.list?.ordered ?? false,
            depth: item.list?.depth ?? 0,
            start: item.list?.start,
            inlines: res.inlines,
            className: classOf(item),
          })
          bi++
        }
        bi--
        for (const lst of buildNestedListBlocks(listRun).lists) {
          irBlocks.push({ ...lst, id: nextBlockId() })
        }
        continue
      }

      // TOC run
      if (r === 'toc' || s.type === 'toc') {
        const entries: IrTocEntry[] = []
        while (bi < s.items.length) {
          const item = s.items[bi]
          if (item.t === 'pb') {
            if (!seenPages.has(item.n)) {
              seenPages.add(item.n)
              irBlocks.push({ id: nextBlockId(), kind: 'pageBreak', label: item.n })
            }
            bi++
            continue
          }
          if (item.t !== 'p' || (s.type !== 'toc' && roleOf(item) !== 'toc')) break
          if (!item.text) {
            bi++
            continue
          }
          const pageLabel = tocPageOf(item.el)
          const rawTitle = tocEntryText(item.el)
          const fused = fusedTocPage(item.el)
          const inlines = fused
            ? [{ kind: 'text', text: rawTitle } as IrInline]
            : elementToInlines(item.el, ex.css, { ...inlineOpts, heading: true, stripPageNumber: true }).inlines
          const n = normKey(rawTitle)
          const targetSec = all.find(
            (x) =>
              x !== s &&
              n &&
              (normKey(x.labelText + x.titleText) === n || normKey(x.titleText) === n || normKey(x.nav) === n),
          )
          entries.push({
            level: 1,
            inlines,
            ...(pageLabel ? { pageLabel } : {}),
            ...(targetSec ? { target: { kind: 'section', sectionId: targetSec.stem } } : {}),
            className: classOf(item),
          })
          bi++
        }
        bi--
        if (entries.length) {
          irBlocks.push({ id: nextBlockId(), kind: 'toc', listKind: 'toc', entries })
          continue
        }
      }

      // Subheadings (h2..h5)
      if (r === 'h2' || r === 'h3' || r === 'h4' || r === 'h5') {
        const level = Number(r.slice(1)) as 2 | 3 | 4 | 5
        const res = elementToInlines(b.el, ex.css, { ...inlineOpts, heading: true })
        irBlocks.push({
          id: nextBlockId(b.el.id || undefined),
          kind: 'heading',
          level,
          className: cls,
          inlines: res.inlines,
        })
        continue
      }

      // Regular / blockquote / imprint / title paragraphs
      const d = declsOf(b)
      const res = elementToInlines(b.el, ex.css, inlineOpts)
      if (!res.inlines.length) continue
      const align = d['text-align']
      const validAlign = align === 'left' || align === 'center' || align === 'right' || align === 'justify' ? align : undefined
      const marginLeftPx = px(d['margin-left'])
      const indentPx = px(d['text-indent'])
      const isInset = marginLeftPx > 0 && marginLeftPx + indentPx > 0

      if (isInset && QUOTE_STYLE.test(`${b.key} ${cls}`)) {
        irBlocks.push({
          id: nextBlockId(b.el.id || undefined),
          kind: 'blockquote',
          className: cls,
          insetLeftEm: Math.round((marginLeftPx / 12) * 100) / 100,
          blocks: [{ id: nextBlockId(), kind: 'paragraph', ...(validAlign ? { align: validAlign } : {}), inlines: res.inlines }],
        })
      } else {
        irBlocks.push({
          id: nextBlockId(b.el.id || undefined),
          kind: 'paragraph',
          variant: r === 'imprint' ? 'imprint' : s.type === 'dedication' ? 'dedication' : s.type === 'acknowledgments' ? 'ack' : 'body',
          className: cls,
          ...(validAlign ? { align: validAlign } : {}),
          ...(res.dropcap ? { dropcap: res.dropcap } : {}),
          inlines: res.inlines,
        })
      }
    }

    irSections.push({
      id: s.stem,
      stem: s.stem,
      type: s.type,
      navLabel: s.nav,
      ...(s.parent ? { parentSectionId: s.parent.stem } : {}),
      ...(openerLabel?.length || openerTitle?.length
        ? {
            opener: {
              ...(openerLabel?.length ? { label: openerLabel } : {}),
              ...(openerTitle?.length ? { title: openerTitle } : {}),
              headId: s.headId,
            },
          }
        : {}),
      blocks: irBlocks,
    })
  }

  // Register any unplaced non-dropped ImageChoices so book.assets is complete
  for (const c of input.images) {
    if (c.placement === 'drop' || assetIdBySrc.has(c.src) || !ex.images.has(c.src)) continue
    registerAssetForSrc(c.src, c.alt)
  }

  // Ensure a notes section exists if there are endnotes and no existing notes section
  if (hasEndnotes && !notesSecExisting) {
    irSections.push({
      id: endnotesTargetId,
      stem: endnotesTargetId,
      type: 'notes',
      navLabel: L.notes,
      opener: { title: [{ kind: 'text', text: L.notes }], headId: endnotesTargetId },
      blocks: [],
    })
  }

  for (const asset of Object.values(assets)) {
    if (asset.origin === 'cover') continue
    if (!asset.alt && !asset.decorative) {
      review.push({
        level: 'warn',
        msg: `Picture ${asset.id.replace(/^images\//, '')} needs a description (alt text), or mark it as decorative.`,
      })
    } else if (asset.altSource === 'ai' && !asset.approved && !isPlaceholderAlt(asset.alt)) {
      review.push({
        level: 'warn',
        msg: `Picture ${asset.id.replace(/^images\//, '')} has an AI-drafted description to approve.`,
      })
    }
  }

  return {
    version: 1,
    sourceKind: 'indesign',
    meta,
    assets,
    notes,
    sections: irSections,
    styles: {
      styleSheet: ex.css,
      usedClasses: [...usedClasses],
    },
    review,
    diagnostics: { droppedText },
  }
}
