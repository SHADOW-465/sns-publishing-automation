import { type PdfBook, type PLine, columnStarts, columnOf, titleCase } from '../pdfepub/analyze.ts'
import { sectionTypeOf } from '../epub/locale.ts'
import { isDecorative } from '../epub/alt.ts'
import { detectTables } from '../pdf/tables.ts'
import { LIST_MARK, rowOrder, isItalicFont, isBoldFont, pageTop } from '../pdf/layout.ts'
import type { Box } from './content.ts'
import { splitBulletEntries, type TocSplit } from './tocsplit.ts'
import { centreIn, decideBook, uaRoleOf, type PageDecision } from '../pdf/decision.ts'

export { rowOrder }

// =============================================================================================
// Accessible PDF: the logical structure (tag tree) rebuilt from the page layout.
// Mirrors what the production team produced with Acrobat for the Automation samples:
// Document > Sect (one per H1) > H1–H6, P, L/LI/LBody, Note, Figure (+ caption P), TOC/TOCI.
// =============================================================================================

export const UA_ROLES = ['P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'Caption', 'Note', 'Inline', 'Artifact'] as const
export type UaRole = (typeof UA_ROLES)[number]
export const UA_ROLE_HELP: Record<UaRole, string> = {
  P: 'Paragraph text',
  H1: 'Heading level 1 (starts a section)',
  H2: 'Heading level 2',
  H3: 'Heading level 3',
  H4: 'Heading level 4',
  H5: 'Heading level 5',
  H6: 'Heading level 6',
  Caption: 'Figure / table caption',
  Note: 'Footnote',
  Inline: 'Part of the surrounding line (superscript note numbers, drop caps)',
  Artifact: 'Decoration — not read aloud (running heads, page furniture)',
}

export interface UaStyle {
  key: string
  count: number
  samples: string[]
  role: UaRole
  reason: string
}

export interface SNode {
  id: number
  tag: string
  kids: SNode[]
  lines: PLine[] // content drawn by these lines belongs to this element
  alt?: string
  figure?: Figure
  text?: string // plain text (headings: bookmarks; links)
  /** PDF/UA header scope, set on TH */
  scope?: 'Column' | 'Row'
  rowSpan?: number
  colSpan?: number
  /** PDF/UA structure element ID for table header cells */
  cellId?: string
  /** PDF/UA Headers attribute on TD referencing TH cellIds */
  headers?: string[]
  /** an index entry: its page numbers become links */
  indexEntry?: boolean
  /** a topic of a contents run "A • B • C": the stretches of the lines it is made of (character range of the line's text) */
  span?: { line: PLine; from: number; to: number }[]
  /** an entry of a list of illustrations: the figure number it names ("1.5") and the lines holding that number and the page */
  illus?: { label: string; numLine: PLine; pageLine?: PLine }
}

export interface Figure {
  page: number
  box: Box // PDF user space (y up)
  lines: PLine[] // labels drawn inside the figure
  caption: string
  node?: SNode
  image?: Uint8Array | null // thumbnail for the review screen
  vector: boolean
  /** a mark drawn from many paths (publisher device, FSC) */
  logo?: boolean
  /** a small picture with no caption and no text in it: a chapter ornament, a divider, a dingbat */
  ornament?: boolean
  /** a picture across most of the page with a page of prose over it: the text stays text, only the picture is the Figure (U1) */
  textOver?: boolean
}

/** Default tag roles from the analysed font styles. */
export function inferUaStyles(book: PdfBook): UaStyle[] {
  const heads = book.styles
    // a "Chapter 1" label in display type is part of the chapter heading, never a level of its own
    .filter((s) => ['chapter-number', 'title', 'subhead', 'subhead2'].includes(s.role) && s.role !== 'chapter-number' && !(s.samples.length && s.samples.every((x) => CHAPTER_LABEL.test(x.trim()))))
    .map((s) => ({ s, size: Number(s.key.split(' ').pop()) }))
  // heading levels: heading styles used across the book (3+ pages) ranked by size; display type
  // that only appears on the title pages joins the nearest level
  const pagesOf = new Map<string, Set<number>>()
  for (const p of book.pages) for (const l of p.lines) pagesOf.set(l.key, (pagesOf.get(l.key) ?? new Set()).add(p.index))
  const tiny = (s: { samples: string[] }) => s.samples.every((x) => x.trim().length <= 3)
  const frequent = [...new Set(heads.filter((h) => (pagesOf.get(h.s.key)?.size ?? 0) >= 3 && !tiny(h.s)).map((h) => h.size))].sort((a, b) => b - a)
  const levelOf = (size: number) => {
    const i = frequent.findIndex((f) => size >= f - 0.25)
    return Math.min(6, (i < 0 ? frequent.length : i) + 1)
  }
  const bottomShare = new Map<string, number>()
  for (const p of book.pages)
    for (const l of p.lines) bottomShare.set(l.key, (bottomShare.get(l.key) ?? 0) + (l.y > p.height * 0.6 ? 1 : 0))
  return book.styles.map((s) => {
    const size = Number(s.key.split(' ').pop())
    const r = size / book.bodySize
    let role: UaRole = 'P'
    let reason = 'text'
    if (s.role === 'drop') (role = 'Artifact'), (reason = 'print furniture')
    else if (s.role === 'chapter-number' || s.role === 'dropcap') (role = 'Inline'), (reason = s.role === 'dropcap' ? 'drop cap' : 'chapter number (joins the chapter title)')
    else if (s.samples.length && s.samples.every((x) => CHAPTER_LABEL.test(x.trim()))) (role = 'Inline'), (reason = 'chapter label (joins the chapter title)')
    else if (s.role === 'caption') (role = 'Caption'), (reason = 'small text next to pictures')
    else if (heads.some((h) => h.s === s) && tiny(s)) (role = 'Inline'), (reason = 'bold first letters of a line')
    else if (heads.some((h) => h.s === s)) (role = `H${levelOf(size)}` as UaRole), (reason = `heading style, level by size`)
    else if (r < 0.75 && s.samples.every((x) => x.trim().length <= 3)) (role = 'Inline'), (reason = 'superscript note numbers')
    else if (r < 0.95 && (bottomShare.get(s.key) ?? 0) / s.count > 0.7 && s.samples.some((x) => /^\d{1,3}(\s|$)/.test(x.trim())) && s.samples.some((x) => x.trim().length > 8)) (role = 'Note'), (reason = 'small numbered text at the page bottom')
    if (s.key === book.bodyKey) (role = 'P'), (reason = 'body text')
    return { key: s.key, count: s.count, samples: s.samples, role, reason }
  })
}

// ---------------------------------------------------------------------------------------------

/** The number a caption names ("Figura 1.5. Caption" → "1.5"), the same way a list of illustrations prints it. */
export const figureLabel = (caption: string): string | undefined =>
  caption.match(/^\s*(?:figura|figure|fig\.|abb\.|abbildung|ilustraci[oó]n|gr[aá]fico|plate|l[áa]mina)\s*(\d{1,2}|[ivxlc]{1,4})\s*\.\s*(\d{1,2})/i)?.slice(1, 3).join('.').toUpperCase()

/** "1.5", "I.2", "1. 5": a figure number as a list of illustrations prints it. */
const FIG_NO = /^(\d{1,2}|[IVXLC]{1,4})\s*\.\s*\d{1,2}\.?$/
const isFigListHeading = (t: string) => sectionTypeOf(titleCase(t)) === 'list' && /ilustraci|figur|abbild|illustr|image|plates?|l[áa]min|gr[áa]fic/i.test(t)

const CHAPTER_LABEL = /^(chapter|part|book|kapitel|teil|chapitre|partie|cap[ií]tulo|capitolo|parte)\s+([\divxlc]+|\p{L}+)$/iu
/** An end note whose number is set in the same piece of text as its words: "101. Suetonius, …" */
const NOTE_LEAD = /^(\d{1,3})([.)])\s+\S/
// the list mark of the layout (numbers up to 999) followed by the item text
const BULLET = new RegExp(LIST_MARK.source.replace(/\$$/, '\\s'))

/**
 * The line ends a contents entry. A digit at the end is a page number ("Title 12", or "64" on its own).
 * A roman token is one only when it stands apart from the words: "la" at the end of "El dosel de luz de la" is Spanish.
 */
export function endsTocEntry(l: PLine): boolean {
  const t = l.text.trim()
  if (/^\d{1,4}$/.test(t) || /^[ivxlcdm]{1,7}$/i.test(t)) return true
  const m = t.match(/^(.*?)(?:\s+|\.{2,}\s*)(\d{1,4}|[ivxlcdm]{1,7})$/i)
  if (!m) return false
  const num = m[2]
  if (/^\d+$/.test(num)) return true
  if (/\.{2,}\s*[ivxlcdm]+\s*$/i.test(t)) return true
  const runs = l.runs ?? []
  if (runs.length >= 2) {
    const last = runs[runs.length - 1]
    const prev = runs[runs.length - 2]
    if (last.text.trim().toLowerCase() === num.toLowerCase() && last.x0 - prev.x1 > Math.max(l.size, 1)) return true
  }
  return false
}

export interface Structure {
  tocEntries: SNode[]
  root: SNode
  owner: Map<PLine, SNode>
  figures: Figure[]
  headings: SNode[]
  nodes: SNode[]
  /** pictures the reviewer or the ornaments setting turned into decoration: painted as artifacts on purpose (PFG-007) */
  hidden: Figure[]
  /** contents runs "A • B • C" cut into one TOCI per topic */
  splits: TocSplit[]
  /** decisions left out because they name something this build does not have */
  refused: string[]
  /** why the order of a page (0-based) may be wrong: it was read row by row, held lines were released, a stray was placed (order-risk, pdf/flags.ts) */
  risk: Map<number, string[]>
}

export interface UaOptions {
  /** heading level of a chapter title when the book has a title heading: 2 (default) puts H1 on the title alone */
  chapterLevel?: 1 | 2
  /** vector logos (a mark drawn from many paths): a 'figure' with alt (default, the client tags the FSC mark) or 'artifact' */
  logos?: 'artifact' | 'figure'
  /** heading levels that get a bookmark (1 = top level only) */
  bookmarkLevels?: number
  /** bookmark an appended plates PDF, and what the bookmark says */
  plateBookmark?: boolean
  plateLabel?: string
  /** page numbers in an index become links to those pages */
  indexLinks?: boolean
  /** a note number links to its note and back */
  noteLinks?: boolean
  /** ornaments (small uncaptioned pictures): a 'figure' with a description, or 'artifact' = decoration a screen reader skips */
  ornaments?: 'figure' | 'artifact'
  /** where the Caption element sits: 'after' its Figure as a sibling (default), or 'inside' the Figure */
  captionIn?: 'after' | 'inside'
  /** running heads and folios: 'artifact' (default) or 'keep' them in the reading order */
  runningHeads?: 'artifact' | 'keep'
  /** 'contiguous' (default) never skips a heading level, so a section under a chapter with no subtitle moves up a level; 'consistent' gives every heading style the same level everywhere */
  headingLevels?: 'contiguous' | 'consistent'
  /** link rectangles stacked on the same picture (the hidden layouts of a button): 'topmost' keeps the last one (default), 'all' keeps every one */
  stackedLinks?: 'topmost' | 'all'
  /** what marks a caption in this book (a caption_style directive: "the captions are the italic lines"). Unset, a body-style line within 3 em of a figure is its caption when it is italic or smaller than the body; set, only that signal counts. A figure label always does. */
  captionStyle?: { signal: 'italic' | 'smaller' | 'label'; near: 'figure' }
  /** the typed decisions of the page reader or a person (pdf/decision.ts), laid on what this reads */
  decisions?: PageDecision[]
}

/** The accessible-PDF options a resolved settings object carries (UA-01 … UA-07). */
export const uaOptionsFrom = (s: { uaChapterLevel: number; uaLogos: 'artifact' | 'figure'; uaBookmarkLevels: number; uaPlateBookmark: boolean; uaPlateLabel: string; uaIndexLinks: boolean; uaNoteLinks: boolean; uaOrnaments: 'artifact' | 'figure'; uaCaptionIn: 'after' | 'inside'; uaRunningHeads: 'artifact' | 'keep'; uaHeadingLevels: 'contiguous' | 'consistent'; uaStackedLinks: 'topmost' | 'all' }): UaOptions => ({
  chapterLevel: s.uaChapterLevel === 1 ? 1 : 2,
  logos: s.uaLogos,
  bookmarkLevels: s.uaBookmarkLevels,
  plateBookmark: s.uaPlateBookmark,
  plateLabel: s.uaPlateLabel,
  indexLinks: s.uaIndexLinks,
  noteLinks: s.uaNoteLinks,
  ornaments: s.uaOrnaments,
  captionIn: s.uaCaptionIn,
  runningHeads: s.uaRunningHeads,
  headingLevels: s.uaHeadingLevels,
  stackedLinks: s.uaStackedLinks,
})

export function buildStructure(book: PdfBook, roles: Map<string, UaRole>, figuresByPage: Map<number, Figure[]>, options: UaOptions = {}, tick?: () => void): Structure {
  const chapterLevel = options.chapterLevel ?? 2
  // before anything changes the lines: the decisions are read against the page evidence's blocks
  const dec = decideBook(book, options.decisions)
  let nextId = 0
  const nodes: SNode[] = []
  const mk = (tag: string, lines: PLine[] = []): SNode => {
    const n = { id: nextId++, tag, kids: [], lines }
    nodes.push(n)
    return n
  }
  const root = mk('Document')
  const owner = new Map<PLine, SNode>()
  const headings: SNode[] = []
  const figures: Figure[] = []
  const risk = new Map<number, string[]>()
  const risky = (page: number, why: string) => {
    if (!risk.get(page)?.includes(why)) risk.set(page, [...(risk.get(page) ?? []), why])
  }
  // a role decided for one block of lines, over the role of its style (T10)
  const blockRole = new Map<PLine, UaRole>()
  const roleOf = (l: PLine): UaRole => blockRole.get(l) ?? roles.get(l.key) ?? 'P'
  const front = new Set(book.front)
  // the book title is the heading on the front page with the biggest display type; half titles repeat it as text
  const headSize = (i: number) => Math.max(0, ...book.pages[i].lines.filter((l) => /^H\d$/.test(roles.get(l.key) ?? '')).map((l) => l.size))
  const titlePage = [...front].filter((i) => headSize(i) > 0).sort((a, b) => headSize(b) - headSize(a) || b - a)[0]
  const lead = book.lead
  const step = book.step

  // a list marker is its own text piece: split it off its line, then pair each marker with the text beside it (the Lbl of an LI)
  for (const p of book.pages)
    for (const l of [...p.lines]) {
      if (!l.lead) continue
      const rest = l.text.replace(/^\s*\S+\s*/, '')
      if (!rest.trim()) {
        l.lead = undefined
        continue
      }
      const m = { ...l, text: l.lead.text, x1: l.lead.x1, runs: [{ ...l.runs[0], text: l.lead.text, x0: l.x0, x1: l.lead.x1 }], lead: undefined }
      l.text = rest
      l.runs = [{ ...l.runs[0], text: l.runs[0].text.replace(/^\s*\S+\s*/, ''), x0: l.lead.next }, ...l.runs.slice(1)].filter((r) => r.text)
      l.x0 = l.lead.next
      l.lead = undefined
      p.lines.splice(p.lines.indexOf(l), 0, m)
    }
  const labelOf = new Map<PLine, PLine>()
  for (const p of book.pages)
    for (const m of p.lines) {
      if (!LIST_MARK.test(m.text.trim())) continue
      const body = p.lines.filter((b) => b !== m && b.text.trim().length > 0 && Math.abs(b.base - m.base) < 2 && b.x0 >= m.x1 - 1 && b.x0 - m.x1 < m.size * 5 && !LIST_MARK.test(b.text.trim())).sort((a, b) => a.x0 - b.x0)[0]
      if (body && !labelOf.has(body)) labelOf.set(body, m)
    }
  const labels = new Set(labelOf.values())
  // a heading-style block over 25 words is a paragraph in display type, not a heading. Contents rows (a page number at the end) are not prose.
  for (const p of book.pages) {
    const heads: PLine[][] = []
    for (const l of [...p.lines].sort((a, b) => a.y - b.y || a.x0 - b.x0)) {
      if (!/^H\d$/.test(roleOf(l)) || endsTocEntry(l)) continue
      const b = heads.find((k) => k[k.length - 1].key === l.key && l.y - k[k.length - 1].y < l.size * 2.2 && l.x0 < k[k.length - 1].x1 && l.x1 > k[k.length - 1].x0)
      if (b) b.push(l)
      else heads.push([l])
    }
    for (const b of heads) if (b.map((l) => l.text).join(' ').trim().split(/\s+/).length > 25) for (const l of b) blockRole.set(l, 'P')
  }
  // a decision beats the style's role and the rules above
  for (const [l, r] of dec.role) blockRole.set(l, uaRoleOf(r))

  let sect: SNode = root
  let container: SNode = root // where paragraphs go (Sect, or TOC)
  let para: { node: SNode; last: PLine; kind: 'P' | 'LI' | 'Note'; first?: PLine } | null = null
  let list: SNode | null = null
  let lastLevel = 0
  const levelBefore = new Map<SNode, number>() // the level in force before each heading, for a kicker that takes its title's level
  // text set with hanging indents: their indented lines mostly follow full lines (turnovers),
  // while first-line indents follow the short last line of the paragraph before
  const full = (x: PLine) => x.x1 > Math.max(...book.pages[x.page].lines.filter((y) => y.col === x.col).map((y) => y.x1)) - 6
  const votes = new Map<string, number>()
  for (const p of book.pages) {
    const starts = columnStarts(p.lines)
    const col = new Map(p.lines.map((l) => [l, columnOf(starts, l.x0)]))
    const right = new Map<number, number>()
    for (const [l, c] of col) right.set(c, Math.max(right.get(c) ?? 0, l.x1))
    const ls = [...p.lines].sort((a, b) => col.get(a)! - col.get(b)! || a.y - b.y)
    let inItem = false // inside a bulleted item: its turnovers are a list's, not a hanging-indent page's
    ls.forEach((l, k) => {
      const prev = ls[k - 1]
      const c = col.get(l)!
      if (!prev || col.get(prev) !== c) inItem = false
      if (labelOf.has(l) || labels.has(l) || BULLET.test(l.text.trim())) inItem = true
      else if (l.x0 - c <= step * 0.5) inItem = false
      if (inItem || !prev || col.get(prev) !== c || prev.key !== l.key || l.x0 - c <= step * 0.5) return
      votes.set(`${p.index}|${l.key}`, (votes.get(`${p.index}|${l.key}`) ?? 0) + (prev.x1 > right.get(c)! - 6 || /,$/.test(prev.text.trim()) ? 1 : -1))
    })
  }
  const hanging = new Set([...votes].filter(([, v]) => v >= 3).map(([k]) => k)) // per page: notes and bibliography often share a style
  let itemStart: PLine | undefined // first line of the current list item
  let pendingPrefix: PLine[] = [] // chapter numbers wait for their title
  let editionHold: PLine[] = [] // "Segunda edición" on the title page is read after the title, as its own paragraph
  const EDITION = /\b(edici[oó]n|edition|auflage|ausgabe)\b/i
  const editionCore = /edici[oó]n|edition|auflage|ausgabe/i
  // "E D I C I Ó N  D E L  V I G É S I M O" is one word with tracking, not eight words
  const untrack = (raw: string) => {
    const parts = raw.trim().split(/\s+/)
    if (parts.length >= 6 && parts.filter((p) => [...p].length <= 2).length / parts.length >= 0.6) return parts.join('')
    return raw.trim()
  }
  const editionLine = (l: PLine) => {
    const raw = l.text.trim()
    const flat = untrack(raw)
    if (flat !== raw) return flat.length <= 48 && editionCore.test(flat)
    return raw.length <= 60 && raw.split(/\s+/).length <= 8 && EDITION.test(raw)
  }
  const flushEdition = (into: SNode) => {
    for (const e of editionHold) {
      risky(e.page, 'title-page lines held and read after the title')
      const p = mk('P')
      own(e, p)
      into.kids.push(p)
    }
    editionHold = []
  }
  let floats: SNode[] = []
  let inToc = false
  let inFigList = false // under the heading of a list of illustrations
  let inNotes = false // under the heading of the notes
  let notesLevel = 0
  let lastNote = 0 // number of the last end note seen in the notes section
  let figList: SNode | null = null
  let tocAfter: { sect: SNode; nodes: SNode[]; page: number } | null = null
  const flushToc = () => {
    if (tocAfter) (tocAfter.sect.kids.push(...tocAfter.nodes), risky(tocAfter.page, 'a picture on a contents page held and read after the contents'))
    tocAfter = null
  }
  let inIndex = false
  let indexLevel = 6
  let tocLevel = 1
  let tocLast = -1 // the last page of the contents (or list of illustrations): its heading's page and the pages of rows right after it
  // a page of contents rows: a quarter of its rows (at least two) end in a page number
  const rowsPage = (lines: PLine[]) => {
    const rows: PLine[][] = []
    for (const l of [...lines].sort((a, b) => a.base - b.base)) {
      const row = rows[rows.length - 1]
      if (row && l.base - row[0].base < 2) row.push(l)
      else rows.push([l])
    }
    const ends = rows.filter((r) => endsTocEntry(r.reduce((a, b) => (b.x1 > a.x1 ? b : a)))).length
    return ends >= 2 && ends >= rows.length / 4
  }
  const tocEntries: SNode[] = []

  const own = (l: PLine, n: SNode) => {
    n.lines.push(l)
    owner.set(l, n)
  }
  const closePara = () => {
    para = null
    for (const f of floats) container.kids.push(f)
    floats = []
  }
  const closeList = () => {
    list = null
  }

  for (const page of book.pages) {
    tick?.()
    // the contents ends on the first page past its own pages, heading or not (R2.1): the body text under it is not contents rows
    if ((inToc || inFigList) && page.index > tocLast) {
      closePara()
      closeList()
      flushToc()
      inToc = inFigList = false
      figList = null
      container = sect
    }
    // pictures a decision says are one Figure: the pieces become one figure over their union
    const figs = [...(figuresByPage.get(page.index) ?? [])]
    for (const g of dec.groups.get(page.index + 1) ?? []) {
      const mine = figs.filter((f) => g.some((b) => centreIn((f.box.x0 + f.box.x1) / 2, pageTop(page) - (f.box.y0 + f.box.y1) / 2, b)))
      if (mine.length < 2) continue
      const merged: Figure = {
        ...mine[0], lines: [], caption: '', node: undefined, image: undefined, ornament: undefined,
        box: { x0: Math.min(...mine.map((f) => f.box.x0)), y0: Math.min(...mine.map((f) => f.box.y0)), x1: Math.max(...mine.map((f) => f.box.x1)), y1: Math.max(...mine.map((f) => f.box.y1)) },
        vector: mine.some((f) => f.vector), logo: false, textOver: mine.some((f) => f.textOver),
      }
      figs.splice(figs.indexOf(mine[0]), 1, merged)
      for (const f of mine.slice(1)) figs.splice(figs.indexOf(f), 1)
    }
    const squareBeside = (l: PLine) => page.images.some((im) => {
      const w = im.x1 - im.x0
      const h = im.y1 - im.y0
      if (w < 28 || h < 28 || w > 160 || h > 160 || w / h < 0.75 || w / h > 1.35) return false
      const overlapsY = l.y < im.y1 + 8 && l.y + l.size > im.y0 - 8
      const outsideX = l.x1 < im.x0 - 3 || l.x0 > im.x1 + 3
      return overlapsY && outsideX
    })
    const inFig = (l: PLine) => figs.find((f) => {
      const top = pageTop(page) - f.box.y1
      const bottom = pageTop(page) - f.box.y0
      // a sentence beside a QR is body text, even when the figure box was grown over it
      if (squareBeside(l) || f.textOver) return false
      // a label of a chart may run a little past the edge of the drawing: it belongs to the picture when most of it lies inside (PHD-007)
      const inside = Math.min(l.x1, f.box.x1 + 2) - Math.max(l.x0, f.box.x0 - 2)
      if (inside >= (l.x1 - l.x0) * 0.5 && l.y >= top - 2 && l.y + l.size <= bottom + 2) return true
      // only a chart-sized picture takes labels past its edge; an ornament or a publisher mark beside a title is not one
      if (f.logo || f.ornament || f.box.x1 - f.box.x0 < 90 || f.box.y1 - f.box.y0 < 90) return false
      // a short heading that starts inside the drawing and runs past its edge is still a label (pyramid rows)
      const head = /^H\d$/.test(roleOf(l))
      const t0 = l.text.trim()
      if (head && t0.length <= 48 && t0.split(/\s+/).length <= 6 && !/[.!?]/.test(t0) && !/^(figura|figure|fig\.|gr[aá]fic|cuadro|table|chart)\b/i.test(t0) && l.x0 >= f.box.x0 - 4 && l.x0 <= f.box.x1 + 8 && l.y >= top - 4 && l.y <= bottom + 8) return true
      // pyramid / pie labels sit just outside a drawn chart and were tagged as headings. A caption sentence does not.
      if (!f.vector) return false
      const t = l.text.trim()
      if (t.length > (head ? 48 : 22) || /[.!?]/.test(t) || /^(figura|figure|fig\.|gr[aá]fic|cuadro|table|chart)\b/i.test(t)) return false
      if (!head && t.split(/\s+/).length > 2) return false
      if (head && t.split(/\s+/).length > 6) return false
      const dx = l.x1 < f.box.x0 - 2 ? f.box.x0 - l.x1 : l.x0 > f.box.x1 + 2 ? l.x0 - f.box.x1 : 0
      const dy = l.y + l.size < top - 2 ? top - (l.y + l.size) : l.y > bottom + 2 ? l.y - bottom : 0
      return dx <= 40 && dy <= 40 && dx + dy > 0
    })
    const lines: PLine[] = []
    for (const l of page.lines) {
      const f = inFig(l)
      if (f) {
        f.lines.push(l)
        continue
      }
      if (l.imprint && roleOf(l) === 'Artifact') continue
      if (labels.has(l)) continue // list marker: the Lbl of the item beside it
      if (roleOf(l) !== 'Artifact') lines.push(l)
    }

    // ruled grids become tables. A heading, a note, or a long cell is prose in a box, not a table.
    const tables = detectTables({ width: page.width, height: page.height, lines, rules: page.rules, shades: page.shades }).filter((t) => {
      const filled = t.cells.filter((c) => c.lines.some((l) => l.text.trim() && !/^H\d$/.test(roleOf(l)) && roleOf(l) !== 'Note'))
      if (filled.length < 4) return false
      if (t.cells.some((c) => c.lines.length > 8 || c.lines.some((l) => /^H\d$/.test(roleOf(l)) || roleOf(l) === 'Note'))) return false
      const colsUsed = new Set(filled.map((c) => c.c))
      const rowsUsed = new Set(filled.map((c) => c.r))
      return colsUsed.size >= 2 && rowsUsed.size >= 2
    })
    const tableLineSet = new Set(tables.flatMap((t) => t.lines))
    const TABLE_CAP_LABEL = /^(tab\.|tabelle|table|tabla|cuadro)\s*[\divxlc]/i
    const FIG_CAP_LABEL = /^(abb\.|abbildung|fig\.|figure|figura|ilustraci[oó]n|gr[aá]fic[oa]|plate|map|mapa|l[áa]mina|imagen)\s*[\divxlc]/i
    const tblVDist = (l: PLine, tbl: (typeof tables)[number]) => Math.max(0, tbl.y0 - (l.y + l.size), l.y - tbl.y1)
    const tblHOverlaps = (l: PLine, tbl: (typeof tables)[number]) => l.x1 > tbl.x0 && l.x0 < tbl.x1
    const tableNodes: { y: number; node: SNode }[] = []
    for (let ti = 0; ti < tables.length; ti++) {
      const t = tables[ti]
      const table = mk('Table')

      // Adjacent table caption line/block within 35 pt vertically of [t.y0, t.y1] and overlapping horizontally
      const capSeeds = lines
        .filter(
          (l) =>
            !tableLineSet.has(l) &&
            !/^H\d$/.test(roleOf(l)) &&
            roleOf(l) !== 'Note' &&
            !FIG_CAP_LABEL.test(l.text.trim()) &&
            (TABLE_CAP_LABEL.test(l.text.trim()) || roleOf(l) === 'Caption') &&
            tblVDist(l, t) <= 35 &&
            tblHOverlaps(l, t) &&
            !tables.some((other) => other !== t && tblHOverlaps(l, other) && tblVDist(l, other) < tblVDist(l, t)),
        )
        .sort((a, b) => (TABLE_CAP_LABEL.test(a.text.trim()) ? 0 : 1) - (TABLE_CAP_LABEL.test(b.text.trim()) ? 0 : 1) || tblVDist(a, t) - tblVDist(b, t) || a.y - b.y || a.x0 - b.x0)

      const capLines: PLine[] = []
      if (capSeeds.length) {
        const seed = capSeeds[0]
        const above = seed.y + seed.size <= t.y0 + 2
        const sameSide = (l: PLine) => (above ? l.y + l.size <= t.y0 + 2 : l.y >= t.y1 - 2)
        const sidePool = lines
          .filter(
            (l) =>
              !tableLineSet.has(l) &&
              !/^H\d$/.test(roleOf(l)) &&
              roleOf(l) !== 'Note' &&
              !FIG_CAP_LABEL.test(l.text.trim()) &&
              sameSide(l) &&
              tblHOverlaps(l, t) &&
              (l.key === seed.key || roleOf(l) === 'Caption'),
          )
          .sort((a, b) => a.y - b.y || a.x0 - b.x0)
        const si = sidePool.indexOf(seed)
        if (si >= 0) {
          capLines.push(seed)
          for (let i = si - 1; i >= 0; i--) {
            const cur = sidePool[i]
            const next = capLines[0]
            if (next.y - (cur.y + cur.size) <= Math.max(cur.size, next.size) * 1.8) capLines.unshift(cur)
            else break
          }
          for (let i = si + 1; i < sidePool.length; i++) {
            const cur = sidePool[i]
            const prev = capLines[capLines.length - 1]
            if (cur.y - (prev.y + prev.size) <= Math.max(cur.size, prev.size) * 1.8) capLines.push(cur)
            else break
          }
        }
      }
      if (capLines.length) {
        const cap = mk('Caption')
        for (const l of capLines) {
          own(l, cap)
          tableLineSet.add(l)
        }
        cap.text = capLines.map((l) => l.text.trim()).filter(Boolean).join(' ')
        table.kids.push(cap)
      }

      const colThs: { c: number; colspan: number; id: string }[] = []
      const rowThs: { r: number; rowspan: number; id: string }[] = []
      const bodyTds: { r: number; c: number; rowspan: number; colspan: number; node: SNode }[] = []
      const headRows: SNode[] = []
      const bodyRows: SNode[] = []

      const nR = t.rows.length - 1
      for (let r = 0; r < nR; r++) {
        const tr = mk('TR')
        const rowCells = t.cells.filter((c) => c.r === r).sort((a, b) => a.c - b.c)
        const header = t.head && r === 0
        const hasNonBoldSubsequent = !header && rowCells.some((other) => other.c > 0 && other.lines.some((l) => l.text.trim().length > 0 && (!l.font || !isBoldFont(l.font))))
        for (const cell of rowCells) {
          const isRowHeader =
            !header &&
            cell.c === 0 &&
            cell.lines.some((l) => l.text.trim().length > 0) &&
            cell.lines.every((l) => isBoldFont(l.font)) &&
            hasNonBoldSubsequent
          const isTh = header || isRowHeader
          const td = mk(isTh ? 'TH' : 'TD')
          if (header) {
            const id = `tbl-${page.index}-${ti}-r${r}-c${cell.c}`
            td.scope = 'Column'
            td.cellId = id
            colThs.push({ c: cell.c, colspan: cell.colspan, id })
          } else if (isRowHeader) {
            const id = `tbl-${page.index}-${ti}-r${r}-c0`
            td.scope = 'Row'
            td.cellId = id
            rowThs.push({ r: cell.r, rowspan: cell.rowspan, id })
          } else if (cell.colspan > 1 || cell.rowspan > 1) {
            bodyTds.push({ r: cell.r, c: cell.c, rowspan: cell.rowspan, colspan: cell.colspan, node: td })
          }
          if (cell.rowspan > 1) td.rowSpan = cell.rowspan
          if (cell.colspan > 1) td.colSpan = cell.colspan
          for (const l of cell.lines) own(l, td)
          td.text = cell.lines.map((l) => l.text.trim()).filter(Boolean).join(' ')
          tr.kids.push(td)
        }
        if (tr.kids.length) {
          if (header) headRows.push(tr)
          else bodyRows.push(tr)
        }
      }

      for (const td of bodyTds) {
        const cEnd = td.c + td.colspan - 1
        const rEnd = td.r + td.rowspan - 1
        const ids: string[] = []
        for (const th of colThs) {
          if (th.c <= cEnd && th.c + th.colspan - 1 >= td.c && !ids.includes(th.id)) ids.push(th.id)
        }
        for (const th of rowThs) {
          if (th.r <= rEnd && th.r + th.rowspan - 1 >= td.r && !ids.includes(th.id)) ids.push(th.id)
        }
        if (ids.length) td.node.headers = ids
      }

      if (headRows.length) {
        const thead = mk('THead')
        thead.kids.push(...headRows)
        table.kids.push(thead)
      }
      if (bodyRows.length) {
        const tbody = mk('TBody')
        tbody.kids.push(...bodyRows)
        table.kids.push(tbody)
      }
      if (headRows.length || bodyRows.length) {
        const y = capLines.length ? Math.min(t.y0, ...capLines.map((l) => l.y)) : t.y0
        tableNodes.push({ y, node: table })
      }
    }
    tableNodes.sort((a, b) => a.y - b.y)
    if (tableLineSet.size) {
      const kept = lines.filter((l) => !tableLineSet.has(l))
      lines.length = 0
      lines.push(...kept)
    }
    let tableAt = 0
    const flushTables = (y: number) => {
      while (tableAt < tableNodes.length && tableNodes[tableAt].y <= y + 1) {
        closePara()
        closeList()
        container.kids.push(tableNodes[tableAt].node)
        tableAt++
      }
    }

    // figures and their captions: each caption block (Caption-role text, or a "Figure 3" label line) belongs to the nearest figure
    // beside, above or below it; the pair is read figure first, then caption, pairs in page order (rows top to bottom, left to right)
    const LABEL = /^(abb\.|abbildung|fig\.|figure|figura|ilustraci[oó]n|gr[aá]fic[oa]|tab\.|tabelle|table|tabla|cuadro|plate|map|mapa|lámina|imagen)\s*[\divxlc]/i
    // a page of pictures (plates) has no other text than captions, whatever their font
    const pictured = figs.length > 1 && lines.length <= 30 && figs.every((f) => !f.vector) && figs.reduce((t, f) => t + (f.box.x1 - f.box.x0) * (f.box.y1 - f.box.y0), 0) > page.width * page.height * 0.25
    const box = (f: Figure) => ({ x0: f.box.x0, x1: f.box.x1, top: pageTop(page) - f.box.y1, bottom: pageTop(page) - f.box.y0 })
    // a body-style line within 3 em of a figure, set in italic or smaller than the body, is a caption whatever its style says (T10);
    // a caption_style instruction keeps only the signal it names
    const sig = options.captionStyle?.signal
    const nearFig = (l: PLine) => figs.some((f) => {
      const fb = box(f)
      return Math.max(0, fb.x0 - l.x1, l.x0 - fb.x1) + Math.max(0, fb.top - (l.y + l.size), l.y - fb.bottom) <= l.size * 3
    })
    // ponytail: isItalicFont is case-sensitive and misses "NewBaskervilleStd-Italic"; fixing it there changes the italics of every EPUB route
    const italic = (l: PLine) => isItalicFont(l.font) || /italic|oblique/i.test(l.font)
    // a line a decision has given a role is what it says: a P is no caption by its look, and a block the decision links to a figure is that figure's caption
    const forcedLines = new Set((dec.captions.get(page.index + 1) ?? []).flatMap((c) => c.lines.filter((l) => lines.includes(l))))
    const signal = (l: PLine) => roleOf(l) === 'P' && !dec.role.has(l) && /\p{L}/u.test(l.text) && ((italic(l) && (!sig || sig === 'italic')) || (l.size < book.bodySize * 0.92 && (!sig || sig === 'smaller'))) && nearFig(l)
    const strong = (l: PLine) => roleOf(l) === 'Caption' || (!dec.role.has(l) && (LABEL.test(l.text.trim()) || (pictured && ['P', 'Caption'].includes(roleOf(l)))))
    const seeds = lines.filter((l) => !forcedLines.has(l) && (strong(l) || signal(l))).sort((a, b) => a.y - b.y || a.x0 - b.x0)
    type Blk = { lines: PLine[]; x0: number; x1: number; top: number; bottom: number }
    const blocks: Blk[] = []
    const grow = (b: Blk, l: PLine) => (b.lines.push(l), (b.x0 = Math.min(b.x0, l.x0)), (b.x1 = Math.max(b.x1, l.x1)), (b.bottom = Math.max(b.bottom, l.y + l.size)))
    const under = (k: Blk, l: PLine) => l.x0 < k.x1 + 12 && l.x1 > k.x0 - 12 && l.y - k.bottom < l.size * 1.8 && l.y >= k.top - 2
    for (const l of seeds) {
      const b = blocks.find((k) => under(k, l))
      if (b) grow(b, l)
      else blocks.push({ lines: [l], x0: l.x0, x1: l.x1, top: l.y, bottom: l.y + l.size })
    }
    // a caption runs on in its own style (key and slant): the lines of that style right under it are part of it. Upright body text never is.
    const seeded = new Set(seeds)
    for (const l of lines.filter((x) => !seeded.has(x) && !dec.role.has(x) && !forcedLines.has(x) && (x.key !== book.bodyKey || italic(x)) && ['P', 'Caption'].includes(roleOf(x))).sort((a, b) => a.y - b.y || a.x0 - b.x0)) {
      const b = blocks.find((k) => k.lines.some((x) => x.key === l.key && italic(x) === italic(l)) && under(k, l))
      if (b) grow(b, l)
    }
    const gapOf = (f: Figure, k: Blk) => {
      const fb = box(f)
      return Math.max(0, fb.x0 - k.x1, k.x0 - fb.x1) + Math.max(0, fb.top - k.bottom, k.top - fb.bottom)
    }
    const pairs = figs.flatMap((f) => blocks.map((k) => ({ f, k, d: gapOf(f, k) }))).filter((x) => x.d < 50).sort((a, b) => a.d - b.d)
    const capOf = new Map<Figure, Blk>()
    const usedBlk = new Set<Blk>()
    // a caption a decision links to a figure: that figure's, whatever the look says
    for (const c of dec.captions.get(page.index + 1) ?? []) {
      const f = figs.find((f) => !capOf.has(f) && centreIn((f.box.x0 + f.box.x1) / 2, pageTop(page) - (f.box.y0 + f.box.y1) / 2, c.box))
      const ls = c.lines.filter((l) => lines.includes(l))
      if (!f || !ls.length) continue
      const k: Blk = { lines: ls, x0: Math.min(...ls.map((l) => l.x0)), x1: Math.max(...ls.map((l) => l.x1)), top: Math.min(...ls.map((l) => l.y)), bottom: Math.max(...ls.map((l) => l.y + l.size)) }
      capOf.set(f, k)
      usedBlk.add(k)
    }
    // a caption by its role or label is paired first; a block only the signals found (a source line, a chart's small labels) takes a figure left without one
    const weak = (k: Blk) => !k.lines.some(strong)
    for (const { f, k } of pairs) if (!weak(k) && !capOf.has(f) && !usedBlk.has(k)) (capOf.set(f, k), usedBlk.add(k))
    // a "Figure 3" label line may stand to the side of a chart: match it by height alone
    for (const f of figs) {
      if (capOf.has(f)) continue
      const fb = box(f)
      const k = blocks.filter((x) => !usedBlk.has(x) && LABEL.test(x.lines[0].text.trim()) && Math.max(0, fb.top - x.bottom, x.top - fb.bottom) < 40).sort((p, q) => gapOf(f, p) - gapOf(f, q))[0]
      if (k) (capOf.set(f, k), usedBlk.add(k))
    }
    for (const { f, k } of pairs) if (weak(k) && !capOf.has(f) && !usedBlk.has(k)) (capOf.set(f, k), usedBlk.add(k))
    const figNodes: { f: Figure; nodes: SNode[] }[] = []
    for (const f of figs) {
      const n = mk('Figure')
      n.figure = f
      f.node = n
      const k = capOf.get(f)
      f.caption = k ? k.lines.map((l) => l.text.trim()).join(' ') : ''
      const nodes = [n]
      if (k) {
        const c = mk('Caption') // its own element right after the figure (PFG-003); a client can nest it in the Figure
        for (const l of k.lines) own(l, c)
        c.text = f.caption
        if (options.captionIn === 'inside') n.kids.push(c)
        else nodes.push(c)
      }
      figNodes.push({ f, nodes })
    }
    // a picture with no caption and nothing written in it is an ornament (a chapter break, a divider, a dingbat): the rule the EPUB uses too
    // Exceptions: a publisher logo in the lower half of the title page, or a square QR code adjacent to QR/scan text.
    const QR_TEXT = /\bqr\b|c[óo]digo\s*qr|qr[- ]?code|\b(?:scan|escanee?|escanea|scannen)\b/i
    const isTitleLogo = (f: Figure) => {
      const hasDisplayTitle = page.lines.some((l) => l.size >= book.bodySize * 1.35)
      const sparseTitle = book.pages.length >= 2 && (front.has(page.index) || page.index < 6) && hasDisplayTitle && !figs.some((x) => x.caption) && page.lines.length >= 1 && page.lines.length <= 12 && page.lines.reduce((n, l) => n + l.text.length, 0) < 350
      if (page.index !== titlePage && !sparseTitle) return false
      const fb = box(f)
      const w = fb.x1 - fb.x0
      const h = fb.bottom - fb.top
      return fb.top >= page.height * 0.5 && w >= 24 && h >= 24 && w < h * 6 && h < w * 6
    }
    const isQrFigure = (f: Figure) => {
      const w = f.box.x1 - f.box.x0
      const h = f.box.y1 - f.box.y0
      if (w < 28 || h < 28 || w > 140 || h > 140 || w / h < 0.75 || w / h > 1.35) return false
      const fb = box(f)
      return page.lines.some((l) => QR_TEXT.test(l.text) && l.y <= fb.bottom + 80 && l.y + l.size >= fb.top - 80)
    }
    const onPage = figs.map((f) => ({ width: f.box.x1 - f.box.x0, height: f.box.y1 - f.box.y0, caption: f.caption, text: f.lines.length > 0, logo: f.logo }))
    figs.forEach((f, i) => (f.ornament = !isTitleLogo(f) && !isQrFigure(f) && !!isDecorative(onPage[i], { width: page.width, figures: onPage })))
    // reading order of the pairs: XY-cut, columns before rows (a grid of plates is read down its left column first, as the production team does)
    type Cell = { item: (typeof figNodes)[number]; x0: number; x1: number; top: number; bottom: number }
    const cells: Cell[] = figNodes.map((item) => {
      const fb = box(item.f)
      const k = capOf.get(item.f)
      return { item, x0: Math.min(fb.x0, k?.x0 ?? fb.x0), x1: Math.max(fb.x1, k?.x1 ?? fb.x1), top: Math.min(fb.top, k?.top ?? fb.top), bottom: Math.max(fb.bottom, k?.bottom ?? fb.bottom) }
    })
    const cut = (cs: Cell[], lo: 'x0' | 'top', hi: 'x1' | 'bottom'): Cell[][] | null => {
      const sorted = [...cs].sort((a, b) => a[lo] - b[lo])
      let reach = sorted[0][hi]
      for (let i = 1; i < sorted.length; i++) {
        if (sorted[i][lo] > reach + 2) return [sorted.slice(0, i), ...(cut(sorted.slice(i), lo, hi) ?? [sorted.slice(i)])]
        reach = Math.max(reach, sorted[i][hi])
      }
      return null
    }
    const xy = (cs: Cell[]): Cell[] => {
      if (cs.length < 2) return cs
      const cols = cut(cs, 'x0', 'x1')
      if (cols) return cols.flatMap(xy)
      const rows = cut(cs, 'top', 'bottom')
      if (rows) return rows.flatMap(xy)
      return [...cs].sort((a, b) => a.top - b.top || a.x0 - b.x0)
    }
    const cellOrder = xy(cells)
    figNodes.splice(0, figNodes.length, ...cellOrder.map((c) => c.item))
    for (const { f } of figNodes) figures.push(f)
    const taken = new Set([...capOf.values()].flatMap((k) => k.lines))
    if (taken.size) lines.splice(0, lines.length, ...lines.filter((l) => !taken.has(l)))

    // reading order: body columns left to right, full-width lines where they fall
    const body = lines.filter((l) => roleOf(l) === 'P')
    const starts = columnStarts(body.length > 3 ? body : lines)
    for (const l of lines) l.col = columnOf(starts, l.x0)
    // a heading centred over the columns (an index title) reads before the columns under it, not as part of one of them
    const spans = (l: PLine) => /^H\d$/.test(roleOf(l)) && starts.length > 1 && !starts.some((s) => Math.abs(s - l.x0) < 12) && (l.x0 + l.x1) / 2 > starts[0] + (starts[1] - starts[0]) / 2
    const isFull = (l: PLine) => spans(l) || starts.some((s) => s > l.x0 + 20 && l.x1 > s + 10)
    const fulls = lines.filter(isFull).sort((a, b) => a.y - b.y)
    const ordered: PLine[] = []
    // contents pages are rows (number · title · page), not columns
    // a list of illustrations: rows of figure number, caption and page, read row by row like a contents page (PLS-002)
    const figNo = (l: PLine) => FIG_NO.test(l.text.trim()) && l.x0 < page.width * 0.4
    const listPage = (inFigList || lines.some((l) => /^H\d$/.test(roleOf(l)) && isFigListHeading(l.text.trim()))) && lines.filter(figNo).length >= 3
    const tocPage = inToc || listPage || lines.some((l) => /^H\d$/.test(roleOf(l)) && sectionTypeOf(titleCase(l.text.trim())) === 'toc')
    if (tocPage) (ordered.push(...rowOrder(lines)), risky(page.index, listPage ? 'list of illustrations read row by row' : 'contents read row by row'))
    // pictures with their captions are read where they stand: a picture across the columns splits them like a full-width line,
    // any other picture goes before the first line below its top that sits over it
    const wide = (c: Cell) => starts.filter((s) => s > c.x0 - 20 && s < c.x1 - 20).length >= 2
    const seps = [...fulls.map((line) => ({ y: line.y, line, cell: undefined as Cell | undefined })), ...(tocPage ? [] : cellOrder.filter(wide).map((cell) => ({ y: cell.top, line: undefined as PLine | undefined, cell })))].sort((a, b) => a.y - b.y)
    const before = new Map<PLine, Cell[]>()
    let carry: Cell[] = []
    const put = (ls: PLine[]) => {
      if (ls.length && carry.length) (before.set(ls[0], carry), (carry = []))
      ordered.push(...ls)
    }
    let top = -Infinity
    for (const f of tocPage ? [] : [...seps, null]) {
      const bottom = f ? f.y : Infinity
      const band = lines.filter((l) => !isFull(l) && l.y >= top && l.y < bottom)
      for (const c of starts) put(band.filter((l) => l.col === c).sort((a, b) => a.y - b.y))
      if (f?.line) put([f.line])
      else if (f?.cell) carry.push(f.cell)
      top = bottom
    }
    const tail = carry
    for (const c of cellOrder) {
      if (!tocPage && wide(c)) continue
      const at = ordered.find((l) => l.y >= c.top - 2 && l.x0 < c.x1 && l.x1 > c.x0)
      if (at) before.set(at, [...(before.get(at) ?? []), c])
      else tail.push(c)
    }
    // the order a decision gives: its blocks and pictures in turn, a picture before the first line read after it. What it leaves out follows.
    const decided = dec.order.get(page.index + 1)
    if (decided) {
      const seq: PLine[] = []
      const placed = new Set<Cell>()
      before.clear()
      let wait: Cell[] = []
      for (const e of decided) {
        if ('box' in e) {
          const c = cellOrder.find((c) => !placed.has(c) && centreIn((box(c.item.f).x0 + box(c.item.f).x1) / 2, (box(c.item.f).top + box(c.item.f).bottom) / 2, e.box))
          if (c) (placed.add(c), wait.push(c))
          continue
        }
        const ls = e.lines.filter((l) => ordered.includes(l) && !seq.includes(l))
        if (!ls.length) continue
        if (wait.length) (before.set(ls[0], wait), (wait = []))
        seq.push(...ls)
      }
      seq.push(...ordered.filter((l) => !seq.includes(l)))
      ordered.splice(0, ordered.length, ...seq)
      tail.splice(0, tail.length, ...wait, ...cellOrder.filter((c) => !placed.has(c)))
    }
    const emit = (cs: Cell[]) => {
      // a picture inside a sentence (page foot, top of the next page) follows the paragraph: the P stays whole
      if (para?.kind === 'P' && container.tag !== 'TOC' && !/[.!?…:]["”’»)\]]*$/u.test(para.last.text.trim())) return void floats.push(...cs.flatMap((c) => c.item.nodes))
      closePara()
      closeList()
      // a contents list holds only entries: a picture on its page (an ornament under the last entry) follows the list (PRO-008)
      if (container.tag === 'TOC') (tocAfter ??= { sect, nodes: [], page: page.index }).nodes.push(...cs.flatMap((c) => c.item.nodes))
      else for (const c of cs) container.kids.push(...c.item.nodes)
    }

    for (let i = 0; i < ordered.length; i++) {
      const l = ordered[i]
      flushTables(l.y)
      // an end note whose number is not a text piece of its own ("101. Suetonius, …", set in one run): the number is split off as the label of its item,
      // when it is the next number of the run (a wrapped line that starts with a number is not an item). The writer cuts the operator after the number.
      if (inNotes && !labelOf.has(l) && !labels.has(l) && roleOf(l) === 'P') {
        const m = l.text.trim().match(NOTE_LEAD)
        const num = m ? m[1] + m[2] : ''
        if (m && (Number(m[1]) === lastNote + 1 || Number(m[1]) === 1) && l.runs[0]?.text.trim().startsWith(num)) {
          // the words start where the lines that wrap under them start; else about a digit width per figure
          const nx = ordered[i + 1]
          const wrapX = nx && nx.page === l.page && nx.key === l.key && nx.col === l.col && nx.x0 > l.x0 + 8 && nx.x0 < l.x0 + l.size * 5 && !NOTE_LEAD.test(nx.text.trim()) ? nx.x0 : 0
          const next = Math.min(l.x1, wrapX || l.x0 + l.size * (0.5 * m[1].length + 0.55))
          const mark: PLine = { ...l, text: num, x1: Math.min(next - 1, l.x0 + l.size * (0.5 * m[1].length + 0.28)), runs: [{ ...l.runs[0], text: num, x0: l.x0, x1: Math.min(next - 1, l.x0 + l.size * (0.5 * m[1].length + 0.28)) }], lead: undefined }
          l.text = l.text.replace(/^\s*\S+\s*/, '')
          l.runs = [{ ...l.runs[0], text: l.runs[0].text.replace(/^\s*\S+\s*/, ''), x0: next }, ...l.runs.slice(1)].filter((r) => r.text)
          l.x0 = next
          page.lines.splice(page.lines.indexOf(l), 0, mark)
          labelOf.set(l, mark)
          labels.add(mark)
        }
      }
      if (inNotes && labelOf.has(l) && /^\d/.test(labelOf.get(l)!.text.trim())) lastNote = parseInt(labelOf.get(l)!.text.trim(), 10)
      // the edition line was above a display title: read it once the title is done, before the body
      if (editionHold.length && !editionLine(l) && l.size <= book.bodySize * 1.25 && container.kids.some((k) => k.lines.some((x) => x.page === l.page && x.size > book.bodySize * 1.25))) flushEdition(container)
      if (before.has(l)) emit(before.get(l)!)
      const text = l.text.trim()
      // an edition line on the title page is not the title and is not the first thing read
      if (editionLine(l) && (front.has(l.page) || l.page === titlePage || l.page === book.pages[0]?.index)) {
        closePara()
        if (!headings.some((h) => h.lines[0]?.page === l.page)) {
          editionHold.push(l)
          continue
        }
        const ep = mk('P')
        own(l, ep)
        container.kids.push(ep)
        continue
      }
      // title pages: the title is the heading; subtitle and author lines in display type are text
      const lastH = headings[headings.length - 1]
      const prevL = ordered[i - 1]
      // the wrapped last word of a chapter name in the notes ("PLEYADIANAS") stays in that heading (PHD-006)
      if (inNotes && lastH && prevL && owner.get(prevL) === lastH && l.key === prevL.key && l.page === prevL.page && l.y - prevL.y < Math.max(l.size, prevL.size) * 2.2 && text.length >= 3 && text === text.toUpperCase() && /\p{Lu}/u.test(text) && !/^\d/.test(text)) {
        own(l, lastH)
        lastH.text += ' ' + text
        continue
      }
      // a line that starts in lower case right under a body line is the rest of that paragraph, whatever its style says (PHD-005)
      const continues = /^H\d$/.test(roleOf(l)) && /^\p{Ll}/u.test(text) && !!prevL && prevL.page === l.page && roleOf(prevL) === 'P' && l.y - prevL.y < lead * 1.6 && !inToc
      const r = continues ? 'P' : /^H\d$/.test(roleOf(l)) && front.has(l.page) && (l.page !== titlePage || lastH?.lines[0]?.page === l.page) && !(prevL && roleOf(prevL) === roleOf(l) && owner.get(prevL) === lastH && l.y - prevL.y < l.size * 2.2) ? 'P' : roleOf(l)
      if (r === 'Inline') {
        if ((/^\d{1,3}$/.test(text) && l.size > book.bodySize * 2) || CHAPTER_LABEL.test(text)) pendingPrefix.push(l) // chapter number / label
        continue // attached to its neighbour line afterwards
      }
      // H1 is the book title alone: chapters and subheads move down by chapterLevel - 1 once a title heading exists
      const hasTitle = headings.some((h) => front.has(h.lines[0].page))
      // inside the notes, a line of capitals that is followed by a numbered note is the name of a chapter: a heading one level down (PHD-006)
      const noteHead = inNotes && r === 'P' && text.length >= 8 && text === text.toUpperCase() && /\p{Lu}{3}/u.test(text) && !/^\d/.test(text) && /\s/.test(text) && l.size >= book.bodySize * 0.95 && ((!!ordered[i + 1] && ordered[i + 1].key === l.key && ordered[i + 1].text.trim() === ordered[i + 1].text.trim().toUpperCase() && ordered[i + 1].y - l.y < l.size * 2.2) || /^\d{1,3}[.)]/.test((ordered[i + 1]?.text ?? '').trim()) || (!!ordered[i + 1] && labelOf.has(ordered[i + 1])))
      const lvl = noteHead ? Math.min(6, notesLevel + 1) : /^H\d$/.test(r) ? Math.min(6, Number(r[1]) + (hasTitle && !front.has(l.page) ? chapterLevel - 1 : 0)) : 0
      // in the contents, a heading-styled line deeper than the contents heading is an entry, unless it is a chapter heading with no page number on its row
      // or the row under it (R2.1)
      const rowEnds = (x: PLine) => lines.some((y) => Math.abs(y.base - x.base) < 2 && endsTocEntry(y))
      const under = lines.find((y) => y !== l && y.key === l.key && y.y > l.y && y.y - l.y < l.size * 2.2)
      const tocEntry = inToc && lvl > tocLevel && (lvl > chapterLevel || rowEnds(l) || (!!under && rowEnds(under)))
      if (lvl && !tocEntry) {
        closePara()
        closeList()
        let level = lvl
        const prev = ordered[i - 1]
        const last = headings[headings.length - 1]
        // multi-line heading: same style, directly below
        if (last && prev && roleOf(prev) === r && owner.get(prev) === last && l.y - prev.y < l.size * 2.2) {
          own(l, last)
          last.text += ' ' + text
          continue
        }
        flushToc()
        // a kicker set above the title ("INTRODUCCIÓN DE BARBARA", "UNO") gets the title's level and goes into the title's section (PHD-002)
        const kicker = !!last && !!prev && owner.get(prev) === last && prev.page === l.page && last.lines.every((x) => x.page === l.page) && Number(last.tag[1]) > lvl && prev.size <= l.size && l.y - prev.y < Math.max(l.size, prev.size) * 3.5
        // never skip a level, unless the client wants each style to keep its own level wherever it occurs (PHD-008)
        const before = kicker ? levelBefore.get(last!) ?? 0 : lastLevel
        level = options.headingLevels === 'consistent' ? lvl : Math.min(level, before + 1)
        lastLevel = level
        let opened = false
        if (kicker) {
          risky(l.page, 'a kicker moved into the section of the title under it')
          last!.tag = `H${level}`
          const at = sect.kids.indexOf(last!)
          if (at >= 0) sect.kids.splice(at, 1)
          if (level === 1 || (hasTitle && level === chapterLevel)) {
            sect = mk('Sect')
            root.kids.push(sect)
            opened = true
          }
          sect.kids.push(last!)
          container = sect
        }
        const h = mk(`H${level}`)
        levelBefore.set(h, before)
        for (const p of pendingPrefix) own(p, h), risky(p.page, 'a chapter number held and read with its title')
        own(l, h)
        h.text = [...pendingPrefix.map((p) => p.text.trim()), text].join(' ')
        pendingPrefix = []
        headings.push(h)
        if (!opened && (level === 1 || (hasTitle && level === chapterLevel))) {
          sect = mk('Sect')
          root.kids.push(sect)
        }
        inToc = sectionTypeOf(titleCase(text)) === 'toc'
        inFigList = isFigListHeading(text)
        if (inToc || inFigList) for (tocLast = l.page; tocLast + 1 < book.pages.length && rowsPage(book.pages[tocLast + 1].lines); ) tocLast++
        figList = null
        if (sectionTypeOf(titleCase(text)) === 'notes') (inNotes = true), (notesLevel = level), (lastNote = 0)
        else if (inNotes && level <= notesLevel) inNotes = false
        if (sectionTypeOf(titleCase(text)) === 'index') (inIndex = true), (indexLevel = level)
        else if (level <= indexLevel) inIndex = false
        tocLevel = level
        container = sect
        sect.kids.push(h)
        if (editionHold.length && (level === 1 || h.tag === 'H1')) flushEdition(sect)
        if (inToc) {
          container = mk('TOC')
          sect.kids.push(container)
        }
        continue
      }
      if (r === 'Caption') {
        closePara()
        const c = mk('P')
        own(l, c)
        container.kids.push(c)
        continue
      }
      if (listPage && (figNo(l) || figList)) {
        // one LI per illustration: the number is its Lbl, the caption and the page number its LBody
        const rowEnd = (x: PLine) => x.x0 > page.width * 0.6 && /^\d{1,4}$/.test(x.text.trim())
        if (figNo(l)) {
          if (!figList) {
            figList = mk('L')
            container.kids.push(figList)
          }
          const li = mk('LI')
          const lbl = mk('Lbl')
          own(l, lbl)
          lbl.text = l.text.trim()
          const lb = mk('LBody')
          li.kids.push(lbl, lb)
          li.illus = { label: l.text.replace(/\s+/g, '').toUpperCase().replace(/\.$/, ''), numLine: l }
          figList.kids.push(li)
          para = { node: lb, last: l, kind: 'LI', first: l }
        } else if (para?.kind === 'LI') {
          const li = figList!.kids[figList!.kids.length - 1]
          own(l, para.node)
          if (rowEnd(l) && li.illus) li.illus.pageLine = l
          para.last = l
        } else {
          const p = mk('P')
          own(l, p)
          container.kids.push(p)
        }
        continue
      }
      if (inToc) {
        // one TOCI per entry; an entry ends with its page number
        const cur = para as { node: SNode; last: PLine } | null
        // ponytail: page numbers are assumed right-aligned; ragged "Title 12" TOCs would merge entries
        const right = Math.max(...book.pages[cur?.last.page ?? l.page].lines.map((x) => x.x1))
        // a run of bulleted topics (set in its own style) ends where the style changes: the next line is the next entry, not part of the run
        // the bullet run ends when its own style changes (the next chapter title), not when it differs from the first line of the entry
        const bulletKey = [...(cur?.node.lines ?? [])].reverse().find((x) => x.text.includes('•'))?.key
        const run = !!bulletKey && bulletKey !== l.key
        const pageNumber = !!cur && /^\d{1,4}$|^[ivxlcdm]{1,7}$/i.test(cur.last.text.trim())
        if (!cur || run || (endsTocEntry(cur.last) && (pageNumber || cur.last.x1 > right - 12))) {
          const t = mk('TOCI')
          container.kids.push(t)
          tocEntries.push(t)
          para = { node: t, last: l, kind: 'P' }
        }
        own(l, para!.node)
        para!.last = l
        continue
      }
      if (r === 'Note') {
        const cur = para as { node: SNode; last: PLine; kind: string } | null
        const starts = /^\d{1,3}(\s|$)|^[*†‡]/.test(text)
        // the footnote number is its own line to the left of the text, and the text may be ordered first
        const label = /^\d{1,3}$/.test(text) && cur?.kind === 'Note' && Math.abs(l.base - cur.last.base) < 2
        if (cur?.kind === 'Note' && (!starts || label)) {
          if (label) cur.node.lines.unshift(l)
          else cur.node.lines.push(l)
          owner.set(l, cur.node)
          if (!label) cur.last = l
          continue
        }
        const n = mk('Note')
        own(l, n)
        // footnotes sit at the page bottom: they follow the paragraph they interrupt
        if (para && para.kind !== 'Note') floats.push(n)
        else container.kids.push(n)
        para = { node: n, last: l, kind: 'Note' }
        continue
      }
      // a sentence beside a small square picture (a QR code) is its own paragraph
      const besideSquare = (x: PLine): string | undefined => {
        for (const im of page.images) {
          const w = im.x1 - im.x0
          const h = im.y1 - im.y0
          if (w < 28 || h < 28 || w > 140 || h > 140 || w / h < 0.75 || w / h > 1.35) continue
          const overlapsY = x.y < im.y1 + 8 && x.y + x.size > im.y0 - 8
          const outsideX = x.x1 < im.x0 - 3 || x.x0 > im.x1 + 3
          if (overlapsY && outsideX && x.text.trim().length > 12) return `i${im.x0.toFixed(0)}`
        }
        for (const f of figs) {
          const w = f.box.x1 - f.box.x0
          const h = f.box.y1 - f.box.y0
          if (w < 28 || h < 28 || w > 140 || h > 140 || w / h < 0.75 || w / h > 1.35) continue
          const top = pageTop(page) - f.box.y1
          const bottom = pageTop(page) - f.box.y0
          const overlapsY = x.y < bottom + 8 && x.y + x.size > top - 8
          const outsideX = x.x1 < f.box.x0 - 3 || x.x0 > f.box.x1 + 3
          if (overlapsY && outsideX && x.text.trim().length > 12) return `f${f.box.x0.toFixed(0)}`
        }
        return undefined
      }
      // ---- paragraphs and list items ----
      const prev = para?.kind !== 'Note' ? para?.last : undefined
      const off = l.x0 - l.col
      const sameFlow = prev && prev.page === l.page && prev.col === l.col
      const gap = sameFlow && l.y - prev!.y > Math.max(lead, (prev!.size * lead) / book.bodySize) * 1.45 // larger type has its own, wider line spacing
      // a dash that wraps to the start of a line (or page) is prose: the line before is full and mid-sentence
      const hasBodyText = labelOf.has(l) ? text.length > 0 : text.replace(BULLET, '').trim().length > 0
      const bullet = (labelOf.has(l) || BULLET.test(text)) && hasBodyText && !(prev && para?.kind === 'P' && full(prev) && !/[.:;!?]$/.test(prev.text.trim()))
      const indented = off > step * 0.5
      const prevShort = prev && /[.!?:)’”]$/.test(prev.text.trim()) && prev.x1 - prev.col < (Math.max(...ordered.filter((x) => x.col === prev.col).map((x) => x.x1)) - prev.col) * 0.72
      // centred text (title pages, imprints): only vertical space separates paragraphs
      const mid = (x: PLine) => (x.x0 + x.x1) / 2
      const centred = !!prev && sameFlow && Math.abs(mid(l) - mid(prev)) < 4 && Math.abs(l.x0 - prev.x0) > 3
      let start = !para || para.kind === 'Note' || gap || bullet || (indented && !(para.kind === 'LI' && Math.abs(l.x0 - para.last.x0) < 3)) || (!!prevShort && /^[\p{Lu}‘“(]/u.test(text))
      if (prev && Math.abs(l.x0 - prev.x0) < 2 && !bullet && !gap && !prevShort && para?.kind === 'P') start = false // wrapped text keeps its paragraph
      const hereSq = besideSquare(l)
      const prevSq = prev ? besideSquare(prev) : undefined
      if (hereSq && hereSq !== prevSq) start = true
      if (prevSq && hereSq !== prevSq) start = true
      if (centred && para?.kind === 'P' && !bullet && l.size === prev!.size) start = l.y - prev!.y > prev!.size * 1.9
      // hanging indents (bibliographies): a flush line starts the entry, indented lines continue it
      // (a flush line after a full line that stops mid-sentence is a wrapped line, not a new entry: a cover note beside a hanging list)
      if (hanging.has(`${l.page}|${l.key}`) && para?.kind === 'P' && !bullet) start = gap || (!indented && !(prev && full(prev) && /(?:[\p{Ll}\-‐‑­,;]|(?<![.!?…])["'“”‘’«»()[\]])$/u.test(prev.text.trim()))) // goes on after a lowercase word, hyphen, comma, semicolon, or a quote/paren that does not close a sentence
      // an index: every entry is a paragraph. A flush line starts one; an indented line continues the entry before it until that
      // entry ends in a number or a colon, and then it starts a sub-entry
      if (inIndex && para?.kind === 'P' && !bullet && para.last) start = l.x0 - l.col < 4 || /[\d.:;]$/.test(para.last.text.trim())
      if (para?.kind === 'LI' && para.first && !bullet && !gap && l.x0 > para.first.x0 + 2 && sameFlow) start = false // hanging indent of a list item
      // a sentence beside a QR stays its own paragraph; a hanging indent must not pull it into the line above
      if (hereSq && hereSq !== prevSq) start = true
      if (prevSq && hereSq !== prevSq) start = true
      // a decision: a block that goes on with one before it joins that paragraph; the second part of a split starts its own, a merged part goes on
      const goesOn = dec.from.get(l)
      const into = goesOn && owner.get(goesOn[goesOn.length - 1])
      if (goesOn && into?.tag === 'P') {
        closeList()
        own(l, into)
        para = { node: into, last: l, kind: 'P' }
        continue
      }
      if (goesOn) dec.refused.push(`page ${l.page + 1}: continues: the block it goes on from is not a paragraph`)
      if (dec.start.has(l)) start = true
      else if (dec.join.has(l) && para && para.kind !== 'Note' && !bullet) start = false
      if (!start) {
        own(l, para!.node)
        para!.last = l
        continue
      }
      if (!text || (LIST_MARK.test(text) && !labelOf.has(l))) continue
      const wasList = para?.kind === 'LI'
      const itemFirst = para?.kind === 'LI' ? (para.first ?? itemStart) : undefined
      closePara()
      if (bullet) {
        if (!list || !wasList) {
          list = mk('L')
          container.kids.push(list)
        }
        const li = mk('LI')
        if (labelOf.has(l)) {
          const lbl = mk('Lbl')
          own(labelOf.get(l)!, lbl)
          lbl.text = labelOf.get(l)!.text.trim()
          li.kids.push(lbl)
        }
        const lb = mk('LBody')
        li.kids.push(lb)
        list.kids.push(li)
        own(l, lb)
        para = { node: lb, last: l, kind: 'LI', first: l }
        itemStart = l
      } else if (wasList && list && itemFirst && l.x0 > itemFirst.x0 + step * 1.5) {
        // indented continuation paragraph inside a list item
        const lb = mk('LBody')
        own(l, lb)
        para = { node: lb, last: l, kind: 'LI' }
        list.kids[list.kids.length - 1].kids.push(lb)
      } else {
        closeList()
        const p = mk('P')
        if (inIndex) p.indexEntry = true
        own(l, p)
        container.kids.push(p)
        para = { node: p, last: l, kind: 'P', first: l }
      }
    }
    flushTables(Infinity)
    if (tail.length) emit(tail)
    // held nodes are read by the next page at the latest (R2.3), not at the next heading or the end of the book
    if (editionHold.length && (headings.some((h) => h.lines[0]?.page === page.index) || editionHold[0].page < page.index)) flushEdition(sect)
    if (tocAfter && tocAfter.page < page.index) {
      closePara()
      closeList()
      flushToc()
      // the contents runs on past the picture: its later rows are a list of their own after it
      if (container.tag === 'TOC') sect.kids.push((container = mk('TOC')))
    }
  }
  closePara()
  if (editionHold.length) flushEdition(container)
  flushToc()

  // inline pieces (superscript note numbers, drop caps) belong to the line they sit on
  for (const page of book.pages)
    for (const l of page.lines) {
      if (owner.has(l) || roleOf(l) === 'Artifact' || figures.some((f) => f.lines.includes(l)) || !l.text.trim()) continue
      // stray pieces join the closest tagged line on their page (superscripts, drop caps, placeholders)
      const near = page.lines
        .filter((x) => owner.has(x) && x !== l)
        .sort((a, b) => Math.abs(a.base - l.base) + Math.abs(a.x0 - l.x0) / 10 - (Math.abs(b.base - l.base) + Math.abs(b.x0 - l.x0) / 10))[0]
      if (near) own(l, owner.get(near)!)
      else {
        // nothing tagged on its page: read next to the nearest tagged line on the pages around it (R2.3), not at the end of the book
        const p = mk('P')
        own(l, p)
        risky(page.index, 'a stray line read beside a line on another page')
        const parent = new Map<SNode, SNode>()
        const order = new Map<SNode, number>()
        const walk = (n: SNode) => (order.set(n, order.size), n.kids.forEach((k) => (parent.set(k, n), walk(k))))
        walk(root)
        const by = book.pages.filter((q) => q.lines.some((x) => x !== l && owner.has(x))).sort((a, b) => Math.abs(a.index - page.index) - Math.abs(b.index - page.index) || a.index - b.index)[0]
        const after = !!by && by.index < page.index
        const nodesOn = by ? by.lines.flatMap((x) => (owner.has(x) && order.has(owner.get(x)!) ? [owner.get(x)!] : [])).sort((a, b) => order.get(a)! - order.get(b)!) : []
        // the block that holds the anchor line (a paragraph, a list, a table): the new paragraph goes beside it, not inside it
        let block = after ? nodesOn[nodesOn.length - 1] : nodesOn[0]
        while (block && parent.has(block) && !/^(Document|Sect|Div)$/.test(parent.get(block)!.tag)) block = parent.get(block)!
        const into = block && parent.get(block)
        if (into) into.kids.splice(into.kids.indexOf(block) + (after ? 1 : 0), 0, p)
        else root.kids.push(p)
      }
    }
  // empty sections/containers are dropped by the writer
  const st: Structure = { root, owner, figures, headings, nodes, tocEntries, hidden: [], splits: [], risk, refused: dec.refused }
  st.splits = splitBulletEntries(st)
  return st
}

export interface ListItem {
  n: number
  body: SNode
  ls: PLine[]
  text: string
}

/** The numbered list of pictures ("Images", "Illustrations") and the pictures that follow it, each matched to its entry by caption where it can. */
export function imageList(st: Structure, book: PdfBook): { heading: SNode; items: ListItem[]; figures: Figure[]; byN: Map<number, Figure> } | undefined {
  const cn = (t: string) => t.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/[^a-z0-9]+/g, '').slice(0, 40)
  for (const heading of st.headings) {
    if (!/^(images|illustrations|plates|list of (images|illustrations|plates|figures))$/i.test((heading.text ?? '').trim()) || !heading.lines.length) continue
    // read the entries off the pages: a line starting "12." begins one, the lines after it (up to the next entry) finish it
    const first = heading.lines[0].page
    const items: ListItem[] = []
    let open: ListItem | undefined
    scan: for (let pi = first; pi < Math.min(book.pages.length, first + 4); pi++) {
      // top to bottom, the number before its text on the same line: sorting by column first would put every number before every text line
      for (const l of rowOrder(book.pages[pi].lines)) {
        const node = st.owner.get(l)
        if (node && /^H\d$/.test(node.tag) && node !== heading) break scan
        if (!node || node === heading) continue
        const t = l.text.trim()
        const n = Number(t.match(/^(\d{1,3})[.)](\s|$)/)?.[1])
        if (n) {
          open = { n, body: node.tag === 'LBody' || node.tag === 'P' ? node : node, ls: [l], text: t.replace(/^\d{1,3}[.)]\s*/, '') }
          items.push(open)
        } else if (open && open.ls.length < 6 && open.ls[open.ls.length - 1].page === l.page && Math.abs(l.x0 - open.ls[0].x0) < 40 && l.y - open.ls[open.ls.length - 1].y < l.size * 2.2 && !/^(front|back) cover/i.test(t)) {
          open.ls.push(l)
          open.text += ' ' + t
        }
      }
    }
    const figures = st.figures.filter((f) => f.page > first && f.node)
    const byN = new Map<number, Figure>()
    for (const it of items) {
      const k = cn(it.text)
      const f = k.length >= 15 ? figures.find((x) => (x.caption ? cn(x.caption).startsWith(k) || k.startsWith(cn(x.caption)) : false) && ![...byN.values()].includes(x)) : undefined
      if (f) byN.set(it.n, f)
    }
    return { heading, items, figures, byN }
  }
  return undefined
}
