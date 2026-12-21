import { type PdfBook, type PLine, type PdfRole, type PdfStyleInfo, columnStarts, columnOf, titleCase } from './analyze.ts'
import { extractFootnotes } from './notes.ts'
import { noteRef, noteLabel, figureWrap, longDescHtml } from '../epub/markup.ts'
import { isBoldFont, joinRaisedLines, markSmallCapPhrases, markSmallCapRuns, repairOrdinalHtml, type ImgBox, type FillBox } from '../pdf/layout.ts'
import { decodeFrameMask, detectVectorRegions, type FrameSlices } from '../pdf/decor.ts'

import { imageObject, sampleInkRatio, type Raster } from '../pdf/raster.ts'
import { esc } from '../xml.ts'
import { labelsFor, sectionTypeOf, SECTION_META, type SectionType } from '../epub/locale.ts'
import { packageEpub, type BookMeta, type ReviewItem, type Section, type ImageOut } from '../epub/package.ts'
import { transformImprint, PRINT_RIGHTS, type CopyrightRules, type ImprintPara } from '../epub/imprint.ts'
import { wordsOf, type CheckSource } from '../check/epub.ts'
import { withRealExt } from '../epub/image.ts'
import { pdfBookCss, type PdfTypography } from './css.ts'
import { fontStack, resetFontUse } from '../fonts/substitutes.ts'
import { fontPackage, fontsSection, type FontRow } from '../fonts/embed.ts'
import { bodyAlignment, columnAlignment, fontFamilyOf, lineAlignment } from './align.ts'
import { entriesOf, rowsOf, norm as cnorm, matchContentsSection, type ContentsEntry } from './contents.ts'
import { detectTables, type PdfTable } from '../pdf/tables.ts'
import { resolveAlt, matchSpecPicture, readImageMetadata, isDecorative, isPlaceholderAlt, type SpecPicture, type AltSource, type AltChoice } from '../epub/alt.ts'
import { settings } from '../settings.ts'
import { languageTag } from '../lang.ts'
import { continuesIndexLine, linkIndexLocators, resolvePageLinks } from '../pdfua/indexlinks.ts'
import { centreIn, decideBook, pdfRoleOf, type PageDecision } from '../pdf/decision.ts'
import { hybridBook, hybridSummary, rulesOfBlocks, type HybridRow } from '../ai/hybrid.ts'
import type { DetBox } from '../ai/protocol.ts'
import { canon, leaderOnly, lineBlocks, omissionFor, retargetLeaders, stripDataB, touchedBlocks, verifyAiLock, type BlockLock, type LeaveReason } from '../ai/lock.ts'
import { zipEpub } from '../zip.ts'
import { listCore, looksLikeList } from './lists.ts'
import { frontParas, isTitleLike, paragraphAlign, textColumn } from './frontpage.ts'
import { isLabelLine, mergeLabelSections, mergeOpeners, PART_LABEL } from '../structure/labels.ts'

// =============================================================================================
// Print PDF → EPUB, step 2: rebuild the text flow, pictures and navigation.
// Rules deduced from the Contemporary Ceramics sample (print PDF vs the hand-made EPUB).
// =============================================================================================

export interface PdfBuildInput {
  styles: PdfStyleInfo[]
  meta: BookMeta
  rules: CopyrightRules
  cover?: { name: string; data: Uint8Array }
  /** optional alt text per picture file name (images/pg-53-2.jpg → text): the reviewer's typed text, which wins */
  alt?: Record<string, string>
  /** spec-workbook picture rows, matched to pictures by file name (same layered alt system as InDesign) */
  pictures?: SpecPicture[]
  /** vision-model drafts keyed by picture path. Not typed text: a typed description still wins. */
  ai?: Record<string, { alt: string; longDesc?: string; approved?: boolean; decorative?: boolean }>
  /** reviewer titles for parts that had none, same index as the outline */
  sectionNav?: Record<number, string>
  /** the typed decisions of the page reader or a person (pdf/decision.ts), laid on what this reads */
  decisions?: PageDecision[]
  /** mark every text block's element with data-b and verify it (the block lock on a rules-only build: tests and the command line) */
  lockAll?: boolean
  /** the page reader's boxes per PDF page (numbers only), for the hybrid structure */
  boxes?: { tier: 'egret' | 'ppv3'; pages: Record<number, DetBox[]> }
  /** 'hybrid' (when boxes are given): the page reader names the blocks, the rules back it up. 'rules': rules only. */
  structure?: 'hybrid' | 'rules'
}

export interface PdfBuildResult {
  epub: Uint8Array
  files: Map<string, Uint8Array>
  sections: Section[]
  review: ReviewItem[]
  pictures: { path: string; alt: string; caption: string; decorative: boolean; longDesc: string; source: AltSource; approved: boolean }[]
  /** what the quality check compares the EPUB against */
  source: CheckSource
  /** PDF font → what the e-book uses for it (the "Fonts" section of the report) */
  fonts?: FontRow[]
  /** the report section as Markdown ("" when no font was used) */
  fontsReport?: string
  /** the letters of every text block (ai/lock.ts) when the block lock was on: what a download checks again */
  aiLock?: BlockLock
  lockStats?: { checked: number; matched: number; mismatches: string[]; missing: string[]; leftOut: { reason: LeaveReason; ids: string[] }[] }
  /** the hybrid structure: every block's rule role, AI label and who decided, and the counts (ids and roles only, no text) */
  structure?: { tier: 'egret' | 'ppv3'; rows: HybridRow[]; summary: ReturnType<typeof hybridSummary> }
}

export type Seg = { t: string; b?: boolean; i?: boolean; raw?: boolean }
type Block = { kind: 'p' | 'extract' | 'raw' | 'li' | 'verse'; cls?: string; align?: 'center' | 'right' | 'justify'; insetL?: number; insetR?: number; listKind?: 'bull' | 'ol' | 'outline'; level?: number; html: string; /** the text blocks it is made of (ai/lock.ts), when the page reader touched one of them */ b?: string }
interface PSec {
  type: SectionType
  stem: string
  number?: string
  title: Seg[][]
  /** a smaller line set under the chapter title on the opener ("Definição e abordagens") */
  subtitle?: Seg[][]
  subtitleLines?: PLine[]
  headRole: PdfRole
  blocks: Block[]
  raw: PLine[] // toc / index lines
  firstPage?: number // printed page of the heading
  nav: string
  /** the printed contents, read (contents page of a book with parts and chapters) */
  entries?: ContentsEntry[]
  /** page markers of the later contents pages, by PDF page: each goes before the first entry of its page */
  marks?: Map<number, string>
  /** marker of the page the heading is on, in front of it */
  lead?: string
  parent?: string
  /** CSS class of a repeating decorative ornament placed behind this section's first opener line */
  openerOrnament?: string
  /** PDF page index of the opener ornament, for per-page padding-top calculation */
  openerOrnPage?: number
  /** PDF lines of the section's opener heading, for measuring print alignment */
  headLines?: PLine[]
}
interface Float {
  page: number // pdf page
  html: string
  /** picture on a page without text (chapter/section opener): travels to the next section */
  opener: boolean
  /** where the picture or shaded box sits on the page (its top, or the chart caption's y): it is placed at the paragraph break after that line */
  anchorY?: number
  /** column start of a shaded box on a multi-column page, so it stays in column-then-y reading order */
  anchorCol?: number
  /** the line it sits beside has been read: it goes in at the next paragraph break (before the open paragraph when it was armed near its start) */
  armed?: boolean
  armedPara?: unknown
  armedLines?: number
  /** a shaded box: its bottom edge and width, so a paragraph that starts right under it can be told from one that runs on */
  box?: { y1: number; w: number }
  /** a decision put the picture before this line (null: after the last line of the page); undefined: by its height */
  anchor?: PLine | null
  /** the picture's box and the pieces it was made of, for matching it to a decision */
  pic?: { box: ImgBox; parts: ImgBox[] }
}

/** marks where the first printed contents page ends inside a rendered contents body (removed before the file is written) */
const TOC_PAGE_BREAK = '<!--toc-page-break-->'
const SUSPENDED_WORD = /^(?:and|or|to|nor|und|oder|bzw|sowie|bis|y|o|u|ni|et|ou|e|en|of|mit|ohne|wie|als|de|con|sin|para|por)$/i
const cleanHyphens = (s: string) =>
  s.replace(/\u00AD/g, '').replace(/(\p{L}{2,})[-\u2010\u2011]\s+(\p{Ll}{2,})/gu, (m, a: string, b: string) => (SUSPENDED_WORD.test(b) ? m : a + b))

/** the block lock's mark on an element (ai/lock.ts) */
const dataB = (b?: string) => (b ? ` data-b="${b}"` : '')
/** Add block ids to the first tag of a fragment that was already built. */
const addDataB = (html: string, b?: string): string => {
  if (!b) return html
  const ids = b.split(/\s+/).filter(Boolean)
  const m = html.match(/data-b="([^"]*)"/)
  if (!m) return html.replace(/<(p|h[1-6]|li|td|th|figcaption|div|blockquote)\b/, (t) => `${t}${dataB(ids.join(' '))}`)
  const have = new Set(m[1].split(/\s+/).filter(Boolean))
  const next = m[1].split(/\s+/).filter(Boolean)
  for (const id of ids) if (!have.has(id)) next.push(id)
  return html.replace(/data-b="[^"]*"/, `data-b="${next.join(' ')}"`)
}

/** Two runs of the same style side by side (a line break or a space between them) are one run. Tags only: no character moves. */
export const mergeRuns = (html: string): string => {
  const n = html.replace(/<\/(em|strong)>(\s?)<\1>/g, '$2')
  return n === html ? html : mergeRuns(n)
}
const joinHtml = (parts: Seg[][]) => mergeRuns(parts.map(segHtml).join(' '))

const hasWord = (s: Seg) => /[\p{L}\p{N}]/u.test(s.t)
const sameFace = (a: Seg, b: Seg) => !!a.b === !!b.b && !!a.i === !!b.i
/** A run of marks only ("." or ")") set in a style that the text before it lacks, and that the text after it does not share, is a stray style: it takes the style of the text before it. Characters are untouched. */
function foldMarks(segs: Seg[]): Seg[] {
  return segs.map((s, k) => {
    const prev = segs[k - 1]
    const next = segs[k + 1]
    if (s.raw || !s.t.trim() || hasWord(s) || !prev || prev.raw || !hasWord(prev) || sameFace(s, prev)) return s
    if (!((s.b && !prev.b) || (s.i && !prev.i))) return s
    if (next && !next.raw && sameFace(s, next)) return s
    return { ...s, b: prev.b, i: prev.i }
  })
}

export const segHtml = (segs: Seg[]) => {
  // merge neighbours with the same face, then escape and wrap
  const out: Seg[] = []
  for (const s of foldMarks(segs)) {
    const l = out[out.length - 1]
    if (l && !l.raw && !s.raw && ((!!l.b === !!s.b && !!l.i === !!s.i) || !s.t.trim())) l.t += s.t
    else if (l && !l.raw && !s.raw && !l.t.trim()) out[out.length - 1] = { ...s, t: l.t + s.t }
    else out.push({ ...s })
  }
  // one <strong> per run of bold segments, with the italic ones nested inside it: "(" bold, a bold-italic term and ")" bold
  // are <strong>(<em>term</em>)</strong>, not three <strong>s. Only tags move; every character is written as before.
  const bold = (s: Seg) => !s.raw && !!s.b && !!s.t.trim()
  const piece = (s: Seg) => {
    if (s.raw) return s.t
    const h = autolink(esc(cleanHyphens(s.t)))
    return s.i && s.t.trim() ? `<em>${h}</em>` : h
  }
  let html = ''
  for (let k = 0; k < out.length; k++) {
    if (!bold(out[k])) {
      html += piece(out[k])
      continue
    }
    let run = ''
    for (; k < out.length && bold(out[k]); k++) run += piece(out[k])
    k--
    html += `<strong>${run}</strong>`
  }
  const moveSpace = (h: string): string => {
    const n = h.replace(/ <\/(em|strong)>/g, '</$1> ').replace(/<(em|strong)> /g, ' <$1>')
    return n === h ? h : moveSpace(n)
  }
  return mergeRuns(moveSpace(html)).replace(/\s{2,}/g, ' ').trim()
}

const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>"“”]*[^\s<>"“”.,;:)\]]|[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}/gi
function autolink(escaped: string) {
  return escaped.replace(URL_RE, (m) => `<a href="${m.includes('@') && !m.startsWith('http') ? 'mailto:' + m : m.startsWith('www.') ? 'https://' + m : m}">${m}</a>`)
}

const noteMark = (id: number, label: string) => noteRef(`#fn-${id}`, `fnr-${id}`, esc(label))
const segsOf = (l: PLine, bodyItalic = false): Seg[] => l.replaceWith && canon(l.replaceWith) === canon(l.text) ? [{ t: l.replaceWith }] : l.runs.map((r, ri) => {
  if (r.noteId) return { t: noteMark(r.noteId, r.text.trim()), raw: true }
  const bit = r.text.trim()
  if (bit && r.sup) return { t: `<sup>${esc(bit)}</sup>`, raw: true }
  if (bit && r.sub) return { t: `<sub>${esc(bit)}</sub>`, raw: true }
  if (bit && r.ul) {
    let h = `<span class="ul">${esc(r.text)}</span>`
    if (r.italic !== bodyItalic && r.italic) h = `<em>${h}</em>`
    if (r.bold) h = `<strong>${h}</strong>`
    return { t: h, raw: true }
  }
  // the PDF's own letters; small caps is font-variant only (span.small-caps), never a case change
  if (bit && r.sc) {
    let h = `<span class="small-caps">${esc(r.text)}</span>`
    if (r.italic !== bodyItalic && r.italic) h = `<em>${h}</em>`
    if (r.bold) h = `<strong>${h}</strong>`
    return { t: h, raw: true }
  }
  if (bit && r.scFont && /\p{Ll}/u.test(r.text)) {
    const next = l.runs[ri + 1]
    const splitCap = !!next?.scFont && r.size >= next.size * 1.25 && /(?:^|\s)\p{Ll}$/u.test(r.text) && /^\p{Ll}/u.test(next.text)
    let h = splitCap
      ? `<span class="sc">${esc(r.text.slice(0, -1))}</span><span class="sc-cap">${esc(r.text.slice(-1))}</span>`
      : `<span class="sc">${esc(r.text)}</span>`
    if (r.italic !== bodyItalic && r.italic) h = `<em>${h}</em>`
    if (r.bold) h = `<strong>${h}</strong>`
    return { t: h, raw: true }
  }
  return { t: r.text, b: r.bold, i: r.italic !== bodyItalic ? r.italic : false }
})
const plain = (segs: Seg[]) => segs.filter((s) => !s.raw).map((s) => s.t).join('').replace(/\s+/g, ' ').trim()

/**
 * Picture description for one PDF image, in the same order as the InDesign flow:
 * typed text, then a spec-workbook row, then text stored in the image file, then a decorative rule.
 * A blank typed value is "not typed" (clearing the box restores the layers). A caption is never
 * the description. Width and height are the picture's size on the page, in PDF points. The decorative rule is the one
 * PDF/UA uses (SPEC-PFG-01), with the same ornaments setting.
 */
export function pdfPictureAlt(o: {
  name: string
  typed?: string
  pictures?: SpecPicture[]
  jpeg?: Uint8Array | null
  width: number
  height: number
  caption?: string
  /** the page the picture is printed on and the pictures on it, for the size-relative ornament test */
  page?: { width: number; figures?: { width: number; height: number; caption?: string }[] }
  /** text is drawn inside the picture (a label), so it is not decoration */
  text?: boolean
  /** vision-model draft; `approved` sticks only while this exact draft is the one in use */
  ai?: { alt: string; longDesc?: string; approved?: boolean; decorative?: boolean } | null
}): AltChoice {
  const meta = o.jpeg ? readImageMetadata(o.jpeg) : undefined
  const choice = resolveAlt({
    typed: o.typed?.trim() ? { alt: o.typed } : null,
    spec: matchSpecPicture(o.name, o.pictures ?? []) ?? null,
    file: meta?.alt ? { alt: meta.alt, longDesc: meta.longDesc } : null,
    decorative: settings().uaOrnaments !== 'figure' && !!isDecorative({ name: o.name, width: Math.abs(o.width), height: Math.abs(o.height), caption: o.caption, text: o.text }, o.page),
    ai: o.ai && (o.ai.alt?.trim() || o.ai.decorative) ? { alt: o.ai.alt ?? '', longDesc: o.ai.longDesc, decorative: o.ai.decorative } : null,
    caption: o.caption,
  })
  // resolveAlt always marks an AI draft unapproved. The reviewer approves it; a new draft clears the flag.
  if (choice.source === 'ai' && o.ai?.approved) return { ...choice, approved: true }
  return choice
}

/** Print width of an image as a percentage of the text column width (capped at 100%, never upscaled). */
export function imageWidthPct(imgWidth: number, colWidth: number): number {
  if (!Number.isFinite(imgWidth) || imgWidth <= 0 || !Number.isFinite(colWidth) || colWidth <= 0) return 100
  return Math.min(100, Math.max(5, Math.round((Math.abs(imgWidth) / colWidth) * 100)))
}

function bytesFingerprint(data: Uint8Array): string {
  let h = 2166136261
  const step = Math.max(1, Math.floor(data.length / 512))
  for (let i = 0; i < data.length; i += step) {
    h ^= data[i]
    h = Math.imul(h, 16777619)
  }
  return `${data.length}:${h >>> 0}`
}

export interface OpenerOrnamentAsset {
  path: string
  data: Uint8Array
  cls: string
  heightEm: number
  padTopEm: number
  overlap: number
}

/**
 * Detect decorative ornaments that repeat at the same position (or with the same image bytes)
 * on 2+ chapter/section opener pages. Returns the matched images by PDF page index and the
 * deduplicated assets to place as CSS backgrounds behind the first opener line only.
 */
export function detectOpenerOrnaments(
  pages: { index: number; width: number; height: number; lines: PLine[]; images: ImgBox[] }[],
  roleOf: (l: PLine) => PdfRole,
  _colWidth?: number,
): { byPage: Map<number, { im: ImgBox; asset: OpenerOrnamentAsset; overlap: number; heightEm: number; padTopEm: number; barePadTopEm: number; firstTop: number }>; assets: OpenerOrnamentAsset[] } {
  type Cand = { pageIdx: number; im: ImgBox; firstLine: PLine; firstTop: number; isNum: boolean; overlap: number; heightEm: number; padTopEm: number; barePadTopEm: number; hashKey: string; boxKey: string }
  const cands: Cand[] = []
  for (const page of pages) {
    if (!page.images.length) continue
    const headLines = page.lines.filter((l) => l.y < page.height * 0.5 && (roleOf(l) === 'chapter-number' || roleOf(l) === 'title' || isLabelLine(l.text.trim()) || (roleOf(l) === 'subhead' && !!sectionTypeOf(l.text.trim()))))
    if (!headLines.length) continue
    const firstLine = headLines.reduce((a, b) => (a.y <= b.y ? a : b))
    const firstTop = firstLine.y
    const lineHeight = Math.max(firstLine.size, (firstLine.base ?? firstLine.y + firstLine.size) - firstLine.y)
    const lineSize = Math.max(8, firstLine.size)
    const isNum = roleOf(firstLine) === 'chapter-number'
    for (const im of page.images) {
      if (!im.jpeg) continue
      const w = Math.abs(im.x1 - im.x0)
      const h = Math.abs(im.y1 - im.y0)
      if (w <= 0 || h <= 0) continue
      if (im.y0 >= page.height * 0.5 || w >= page.width * 0.85 || h >= page.height * 0.5) continue
      const overlap = Math.max(0, Math.min(1, (im.y1 - firstTop) / lineHeight))
      const heightEm = Math.max(0.5, Math.min(20, Math.round((h / lineSize) * 100) / 100))
      const rawPad = Math.round(((h - overlap * lineHeight) / lineSize) * 100) / 100
      const minPad = Math.round(Math.max(0, heightEm - 1) * 100) / 100
      const padTopEm = Math.max(minPad, Math.min(heightEm, rawPad))
      const barePadTopEm = heightEm
      const hashKey = `h:${bytesFingerprint(im.jpeg)}`
      const boxKey = `b:${Math.round(im.x0 / 8)}:${Math.round(im.y0 / 8)}:${Math.round(w / 8)}:${Math.round(h / 8)}`
      cands.push({ pageIdx: page.index, im, firstLine, firstTop, isNum, overlap, heightEm, padTopEm, barePadTopEm, hashKey, boxKey })
    }
  }
  const byHash = new Map<string, Cand[]>()
  const byBox = new Map<string, Cand[]>()
  for (const c of cands) {
    ;(byHash.get(c.hashKey) ?? (byHash.set(c.hashKey, []), byHash.get(c.hashKey)!)).push(c)
    ;(byBox.get(c.boxKey) ?? (byBox.set(c.boxKey, []), byBox.get(c.boxKey)!)).push(c)
  }
  const byPage = new Map<number, { im: ImgBox; asset: OpenerOrnamentAsset; overlap: number; heightEm: number; padTopEm: number; barePadTopEm: number; firstTop: number }>()
  const assets: OpenerOrnamentAsset[] = []
  const usedCands = new Set<Cand>()
  const groups = [...byHash.values(), ...byBox.values()].sort((a, b) => b.length - a.length)
  for (const g of groups) {
    const fresh = g.filter((c) => !usedCands.has(c) && !byPage.has(c.pageIdx))
    const distinctPages = new Set(fresh.map((c) => c.pageIdx))
    if (distinctPages.size < 2) continue
    const rep = fresh.find((c) => c.isNum) ?? fresh[0]
    const idx = assets.length
    const cls = idx === 0 ? 'opener-orn' : `opener-orn-${idx + 1}`
    const path = idx === 0 ? 'images/opener-ornament.jpg' : `images/opener-ornament-${idx + 1}.jpg`
    const asset: OpenerOrnamentAsset = { path, data: rep.im.jpeg!, cls, heightEm: rep.heightEm, padTopEm: rep.padTopEm, overlap: rep.overlap }
    assets.push(asset)
    for (const c of fresh) {
      usedCands.add(c)
      byPage.set(c.pageIdx, { im: c.im, asset, overlap: c.overlap, heightEm: c.heightEm, padTopEm: c.padTopEm, barePadTopEm: c.barePadTopEm, firstTop: c.firstTop })
    }
  }
  return { byPage, assets }
}

/**
 * Inline CSS declarations to preserve a print opener label or chapter-number span's font look
 * relative to its title line: font-family (sans-serif/serif), font-weight (bold/normal),
 * letter-spacing from measured character advance, and font-size from cap-height ratio.
 */
export function openerHeadSpanStyle(line: PLine, titleLine: PLine | undefined, isLabel: boolean): string {
  const decls: string[] = []
  const fam = fontFamilyOf([line.font])
  const titleFam = titleLine ? fontFamilyOf([titleLine.font]) : undefined
  if ((isLabel && fam === 'sans-serif') || (titleFam && fam !== titleFam)) {
    decls.push(`font-family:${fontStack(line.font).replace(/"/g, "'")};`) // single quotes: it sits inside a style="…" attribute
  }
  const bold = isBoldFont(line.font) || (line.runs.length > 0 && line.runs.every((r) => r.bold))
  const titleBold = titleLine ? isBoldFont(titleLine.font) || (titleLine.runs.length > 0 && titleLine.runs.every((r) => r.bold)) : false
  if (isLabel) {
    if (bold) decls.push('font-weight:bold;')
  } else if (titleLine && bold !== titleBold) {
    decls.push(`font-weight:${bold ? 'bold' : 'normal'};`)
  }
  const txt = line.text.trim()
  const n = txt.length
  if (n >= 2 && line.size > 0 && line.x1 > line.x0) {
    const allCaps = txt === txt.toLocaleUpperCase() && /\p{Lu}/u.test(txt)
    const normalEm = allCaps ? 0.62 : 0.5
    const measuredEm = (line.x1 - line.x0) / (n * line.size)
    const extra = measuredEm - normalEm
    if (extra >= 0.06) {
      const ls = Math.min(0.5, Math.round(extra * 100) / 100)
      decls.push(`letter-spacing:${ls}em;`)
    }
  }
  // the gap above the title: baseline to baseline in print, less what two stacked lines give by themselves (label descent + title ascent)
  if (isLabel && titleLine && line.size > 0 && titleLine.page === line.page) {
    const extraEm = (titleLine.base - line.base - (0.25 * line.size + 0.95 * titleLine.size)) / line.size
    if (extraEm >= 0.15) decls.push(`margin-bottom:${Math.min(3, Math.round(extraEm * 100) / 100)}em;`)
  }
  if (titleLine && titleLine.size > 0 && line.size > 0) {
    const digitsOnly = !isLabel && /^\d+$/.test(txt)
    if (digitsOnly) {
      const ratio = line.size / titleLine.size
      const pct = Math.max(30, Math.min(180, Math.round(ratio * 100)))
      if (ratio < 0.8 || pct - 100 >= 15) {
        decls.push(`font-size:${pct}%;`)
      }
    } else {
      const capFactor = (f: string) => (fontFamilyOf([f]) === 'sans-serif' ? 0.72 : 0.68)
      const capRatio = (line.size * capFactor(line.font)) / (titleLine.size * capFactor(titleLine.font))
      const pct = Math.max(30, Math.min(180, Math.round(capRatio * 100)))
      const thresh = isLabel ? 8 : 15
      if (Math.abs(pct - 100) >= thresh) {
        decls.push(`font-size:${pct}%;`)
      }
    }
  }
  return decls.join('')
}

/** The <img> for a resolved picture, plus a long-description paragraph when the spec gave one. */
export function pdfImgHtml(name: string, choice: AltChoice, className = '', lang = 'en', maxWidthPct?: number): { img: string; extra: string } {
  const cls = className ? ` class="${className}"` : ''
  const style = maxWidthPct !== undefined && maxWidthPct > 0 && maxWidthPct < 96 ? ` style="max-width:${maxWidthPct}%;height:auto;"` : ''
  const ldId = choice.longDesc ? `ld-${name.replace(/[^\w]+/g, '-')}` : ''
  const img = choice.decorative
    ? `<img alt="" role="presentation"${cls}${style} src="${name}"/>`
    : `<img alt="${esc(choice.alt)}"${ldId ? ` aria-describedby="${ldId}"` : ''}${cls}${style} src="${name}"/>`
  const extra = ldId ? `\n${longDescHtml(ldId, choice.longDesc, lang)}` : ''
  return { img, extra }
}

export async function buildPdfEpub(book: PdfBook, input: PdfBuildInput, raster: Raster): Promise<PdfBuildResult> {
  // the Book_Details sheet's language first, then the language the PDF gives (lang.ts bookLanguage)
  const meta = { ...input.meta, language: languageTag(settings().bookDetails?.language) ?? input.meta.language }
  resetFontUse()
  const L = labelsFor(meta.language)
  const review: ReviewItem[] = []
  // matched footnotes become real notes; the foot lines leave the page text (once, however often the book is rebuilt).
  // Small-cap runs are marked here, on the EPUB lines only. pageLayout keeps every line for the PDF/UA tagger.
  if (!book.footnotes) for (const p of book.pages) {
    p.lines = joinRaisedLines(p.lines)
    if (p.scTokens?.length) markSmallCapRuns(p.lines, p.scTokens)
    if (p.scPhrases?.length) markSmallCapPhrases(p.lines, p.scPhrases)
  }
  let smallCapsRuns = 0
  for (const p of book.pages) for (const l of p.lines) for (const r of l.runs) if (r.sc && r.text.trim()) smallCapsRuns += 1
  const footnotes = (book.footnotes ??= extractFootnotes(book.pages, book.bodySize))
  // hybrid structure (ai/hybrid.ts): the page reader's labels decide each block's role where it is sure, the rules are the backup.
  // A person's decision still wins; the page reader's older advice ops are replaced by these.
  const styleRole = new Map<string, PdfRole>(input.styles.map((s) => [s.key, s.role]))
  const hy = input.boxes && input.structure !== 'rules' && book.evidence
    ? hybridBook({ evidence: book.evidence, boxes: input.boxes.pages, tier: input.boxes.tier, rules: rulesOfBlocks(lineBlocks(book), (l) => l.forced ?? styleRole.get(l.key) ?? 'text') })
    : undefined
  const decisions = hy ? [...(input.decisions ?? []).filter((d) => d.by === 'person'), ...hy.decisions] : input.decisions
  const dec = decideBook(book, decisions)
  // the block lock: the elements made from a block the page reader touched carry data-b, and are checked against the letters read from the PDF
  const lock = book.lock ?? {}
  const aiBlocks = touchedBlocks(decisions, lock)
  const lockOn = !!input.lockAll || aiBlocks.touched.size > 0
  const blockOfLine = lockOn ? lineBlocks(book) : new Map<PLine, string>()
  const areaOf = (b: { bbox: [number, number, number, number] }) => (b.bbox[2] - b.bbox[0]) * (b.bbox[3] - b.bbox[1])
  /** the text block a line belongs to, including a line the build has already taken off the page (a note, a running head) */
  const blockAt = (l: PLine): string | undefined => {
    const hit = blockOfLine.get(l)
    if (hit) return hit
    const ev = book.evidence?.[l.page]
    if (!ev) return undefined
    const x = (l.x0 + l.x1) / 2
    const y = l.y + l.size / 2
    return ev.blocks.filter((b) => b.kind === 'text' && centreIn(x, y, b.bbox, 0.5)).sort((a, b) => areaOf(a) - areaOf(b))[0]?.id
  }
  /** data-b for the lines of one element: every block they belong to, in order; none when a line is in no block (its letters could not be checked) */
  const blockIds = (ls: PLine[] | undefined): string | undefined => {
    if (!lockOn || !ls?.length) return undefined
    const ids: string[] = []
    for (const l of ls) {
      for (const x of [l.dropFrom, l, ...(l.also ?? [])]) {
        if (!x) continue
        const id = blockAt(x)
        if (!id) return undefined
        if (ids[ids.length - 1] !== id) ids.push(id)
      }
    }
    // lines of two blocks taking turns (the columns of a table read row by row): the element cannot be cut back into blocks
    if (new Set(ids).size !== ids.length) return undefined
    return input.lockAll || ids.some((id) => aiBlocks.touched.has(id)) ? ids.join(' ') : undefined
  }
  // why a block was not emitted. A block that is emitted is checked anyway; the reason is kept only when it is not.
  type OmitFlag = { furniture?: 'folio' | 'running-head'; leaderOnly?: boolean; contentsPage?: boolean; printFurniture?: boolean; duplicate?: boolean; titlePicture?: boolean; publisherAd?: boolean; imprintRemoved?: boolean; inFigure?: boolean }
  const omitFlag = new Map<string, OmitFlag>()
  const flag = (id: string | undefined, f: OmitFlag) => {
    if (!lockOn || !id || !lock[id]) return
    omitFlag.set(id, { ...omitFlag.get(id), ...f })
  }
  const flagLines = (ls: Iterable<PLine>, f: Parameters<typeof flag>[1]) => {
    for (const l of ls) flag(blockAt(l), f)
  }
  const linesByBlock = new Map<string, PLine[]>()
  if (lockOn) for (const [l, id] of blockOfLine) {
    const arr = linesByBlock.get(id) ?? []
    arr.push(l)
    linesByBlock.set(id, arr)
  }
  const textOfBlock = (id: string) => (linesByBlock.get(id) ?? []).slice().sort((a, b) => a.y - b.y || a.x0 - b.x0).map((l) => l.text).join(' ')
  const dropped: string[] = [] // text deliberately left out, for the completeness check
  const role = new Map<string, PdfRole>(input.styles.map((s) => [s.key, s.role]))
  const roleOf = (l: PLine): PdfRole => (dec.role.has(l) ? pdfRoleOf(dec.role.get(l)!) : l.forced ?? role.get(l.key) ?? 'text')
  const printNo = (pdfIdx: number) => book.labels?.[pdfIdx] ?? String(book.numbers[pdfIdx])
  // the print's own font names first, then the free fallback and the generic family (fonts/substitutes.ts)
  const stackOf = (ls: PLine[], only?: string) => {
    const n = new Map<string, number>()
    for (const l of ls) if (l.font) n.set(l.font, (n.get(l.font) ?? 0) + l.text.length)
    const f = [...n].sort((a, b) => b[1] - a[1])[0]?.[0]
    if (!f) return only
    const st = fontStack(f)
    return only && !st.endsWith(only) ? only : st
  }
  /** bold only when most of the print lines are bold */
  const weightOf = (ls: PLine[]): 'normal' | 'bold' => (ls.length && ls.filter((l) => l.runs.some((r) => r.bold)).length >= ls.length * 0.5 ? 'bold' : 'normal')
  // the look: settings first (TYP-01…07, HD-11…13); "as the printed page" is read from where the printed lines sit
  const typography = (): PdfTypography => {
    const st = settings()
    const tocPage = book.contents?.pages[0]
    const tocTop = tocPage === undefined ? 0 : Math.max(0, ...book.pages[tocPage].lines.map((l) => l.size))
    const titleLines = book.pages.flatMap((p) => p.lines.filter((l) => roleOf(l) === 'title'))
    const sub1Lines = book.pages.flatMap((p) => p.lines.filter((l) => roleOf(l) === 'subhead'))
    const sub2Lines = book.pages.flatMap((p) => p.lines.filter((l) => roleOf(l) === 'subhead2'))
    // measured vertical margins (extra space beyond one normal line step) for each subhead level across body pages
    const skipPages = new Set<number>([...book.front, ...(book.imprintPage !== undefined ? [book.imprintPage] : []), ...(book.contents?.pages ?? [])])
    const headingMargins = (target: 'subhead' | 'subhead2') => {
      const tops: number[] = []
      const bots: number[] = []
      for (const p of book.pages) {
        if (skipPages.has(p.index)) continue
        const ls = p.lines.filter((l) => l.text.trim() && !l.skip).sort((a, b) => a.y - b.y)
        for (let i = 0; i < ls.length; i++) {
          const l = ls[i]
          if (roleOf(l) !== target) continue
          const overlap = (a: PLine, b: PLine) => Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > 0
          let prev: PLine | undefined
          for (let j = i - 1; j >= 0; j--) if (overlap(ls[j], l)) { prev = ls[j]; break }
          let next: PLine | undefined
          for (let j = i + 1; j < ls.length; j++) if (overlap(ls[j], l)) { next = ls[j]; break }
          if (prev && !(roleOf(prev) === target && l.y - prev.y < Math.max(l.size, prev.size) * 1.6)) {
            const extra = Math.max(0, (l.base - prev.base) - book.lead)
            tops.push(extra / Math.max(1, l.size))
          }
          if (next && !(roleOf(next) === target && next.y - l.y < Math.max(l.size, next.size) * 1.6)) {
            const extra = Math.max(0, (next.base - l.base) - book.lead)
            bots.push(extra / Math.max(1, l.size))
          }
        }
      }
      const med = (xs: number[]) => {
        if (xs.length < 2) return undefined
        const s = xs.slice().sort((a, b) => a - b)
        return s[Math.floor(s.length / 2)]
      }
      const mt = med(tops)
      const mb = med(bots)
      return {
        top: mt !== undefined ? Math.min(3.5, Math.max(0.4, Math.round(mt * 10) / 10)) : undefined,
        bottom: mb !== undefined ? (mb < 0.15 ? 0 : Math.min(2.5, Math.round(mb * 10) / 10)) : undefined,
      }
    }
    const headingWeightOf = (ls: PLine[]): 'normal' | 'bold' | '500' => {
      if (!ls.length) return 'bold'
      if (ls.filter((l) => l.runs.some((r) => r.bold)).length >= ls.length * 0.5) return 'bold'
      if (ls.filter((l) => /(?:^|[-_ ])(?:med|medium)\b/i.test(l.font)).length >= ls.length * 0.5) return '500'
      return 'normal'
    }
    const sub1M = headingMargins('subhead')
    const sub2M = headingMargins('subhead2')
    // stacked chapter opener: chapter number sits on its own line above the chapter title on at least half of opener pages
    let stacked = 0
    let openerPairs = 0
    for (const p of book.pages) {
      const num = p.lines.find((l) => roleOf(l) === 'chapter-number' || (l.y < p.height * 0.45 && /^\d{1,3}\.?$/.test(l.text.trim()) && l.size > book.bodySize * 1.4))
      const tit = p.lines.find((l) => l !== num && roleOf(l) === 'title')
      if (num && tit) {
        openerPairs++
        if (tit.y - num.y > Math.min(num.size, tit.size) * 0.6) stacked++
      }
    }
    const chapterStacked = openerPairs > 0 && stacked >= openerPairs * 0.5
    const titleBold = titleLines.length ? titleLines.filter((l) => l.runs.some((r) => r.bold)).length >= titleLines.length * 0.5 : true
    const titlePageLs = book.titlePage !== undefined ? book.pages[book.titlePage].lines : titleLines
    const titleDemi = !!titlePageLs.length &&
      titlePageLs.filter((l) => /(?:demi|semibold|smbd)/i.test(l.font) && !/(?:^|[-_ ])(?:bold|black|heavy)\b/i.test(l.font)).length >= titlePageLs.length * 0.5
    const avgTitleSize = titleLines.length ? titleLines.reduce((n, l) => n + l.size, 0) / titleLines.length : 0
    const chapterTitleSizePct = avgTitleSize && book.bodySize ? Math.max(140, Math.min(300, Math.round((avgTitleSize / book.bodySize) * 100))) : undefined
    return {
      body: st.bodyAlign === 'print' ? bodyAlignment(book.pages, (l) => roleOf(l) === 'body') : st.bodyAlign,
      bodyFont: (book.bodyKey && stackOf(book.pages.flatMap((p) => p.lines.filter((l) => l.key === book.bodyKey)))) || 'serif',
      titleFont: stackOf(book.titlePage !== undefined ? book.pages[book.titlePage].lines : titleLines),
      ...(titleDemi ? { titleDemi: true } : {}),
      chapterTitle: st.chapterTitleAlign === 'print' ? lineAlignment(book.pages, (l) => roleOf(l) === 'title' || roleOf(l) === 'chapter-number') : st.chapterTitleAlign,
      chapterTitleFont: stackOf(titleLines, st.chapterTitleFont) ?? st.chapterTitleFont,
      chapterTitleWeight: titleBold ? 'bold' : 'normal',
      chapterTitleSizePct,
      chapterStacked,
      contentsHeading: st.contentsHeadingAlign === 'print' ? lineAlignment(book.pages.filter((p) => p.index === tocPage), (l) => l.size === tocTop) : st.contentsHeadingAlign,
      contentsHeadingFont: st.contentsHeadingFont === 'print' ? stackOf(tocPage === undefined ? [] : book.pages[tocPage].lines.filter((l) => l.size === tocTop)) ?? 'serif' : st.contentsHeadingFont,
      subhead: lineAlignment(book.pages, (l) => roleOf(l) === 'subhead'),
      subhead2: lineAlignment(book.pages, (l) => roleOf(l) === 'subhead2'),
      subheadFont: stackOf(sub1Lines),
      subhead2Font: stackOf(sub2Lines),
      subheadWeight: headingWeightOf(sub1Lines),
      subhead2Weight: headingWeightOf(sub2Lines),
      subheadMarginTop: sub1M.top,
      subheadMarginBottom: sub1M.bottom,
      subhead2MarginTop: sub2M.top,
      subhead2MarginBottom: sub2M.bottom,
      copyright: st.copyrightAlign === 'print' ? lineAlignment(book.pages.filter((p) => p.index === book.imprintPage), (l) => !!l.imprint) : st.copyrightAlign,
      extractSizePct: st.extractSizePct,
      chapterClass: st.pdfChapterClass,
      chapterTag: st.markup['chapter-title']?.tag && /^h[1-6]$/.test(st.markup['chapter-title'].tag) ? st.markup['chapter-title'].tag : 'h1',
      chapterActualClass: st.markup['chapter-title']?.class ? st.markup['chapter-title'].class.replace('{style}', st.pdfChapterClass) : st.pdfChapterClass,
      numClass: st.pdfChapterNumClass,
      titleClass: st.pdfChapterTitleClass,
    }
  }
  const typo = typography()
  // the print lines of each kind of block the stylesheet sets apart, gathered while the blocks are drawn: their own fonts go in the CSS
  const fontLines = { boxHead: [] as PLine[], boxSub: [] as PLine[], box: [] as PLine[], table: [] as PLine[] }
  // per-page text column bounds [L, R] for measuring individual paragraph and subhead alignment
  const pageCol = new Map<number, { L: number; R: number }>()
  for (const p of book.pages) {
    const bodyLs = p.lines.filter((l) => roleOf(l) === 'body' || roleOf(l) === 'text')
    const srcLs = bodyLs.length >= 3 ? bodyLs : p.lines
    if (srcLs.length >= 2) pageCol.set(p.index, textColumn(srcLs))
  }
  const blockAlignOf = (ls: PLine[] | undefined, fullWidth = false): 'left' | 'center' | 'right' | 'justify' | undefined => {
    if (!ls?.length) return undefined
    const pg = book.pages[ls[0].page]
    const col = fullWidth && pg?.lines.length
      ? { L: Math.min(...pg.lines.map((x) => x.x0)), R: Math.max(...pg.lines.map((x) => x.x1)) }
      : pageCol.get(ls[0].page)
    if (!col || col.R - col.L < 50) return undefined
    // only measure single-column paragraphs on one page (full-width headings span the page column regardless of col assignment)
    if (ls.some((l) => l.page !== ls[0].page || (!fullWidth && l.col !== ls[0].col))) return undefined
    return paragraphAlign(ls, col.L, col.R, ls[0].size)
  }
  /** a title or half-title page rebuilt as text: lines and images in reading order by y, relative sizes and gaps from print */
  const titleText = (lines: PLine[], mk: string, width: number, art: { y0: number; y1: number; width: number; html: (wPct: number, mtEm: number) => string }[] = []): string[] => {
    const sameRow = (a: PLine, b: PLine) => Math.min(a.y + a.size, b.y + b.size) - Math.max(a.y, b.y) > Math.min(a.size, b.size) * 0.5
    const ls = lines.filter((l) => l.text.trim()).sort((a, b) => (sameRow(a, b) ? a.x0 - b.x0 : a.y - b.y))
    if (!ls.length && !art.length) return []
    // group lines that share a row (e.g. small "WITH" beside large "MATERIA MEDICA") or consecutive lines of the same size
    const groups: { size: number; ls: PLine[] }[] = []
    for (const l of ls) {
      const g = groups[groups.length - 1]
      const prev = g?.ls[g.ls.length - 1]
      if (g && prev && (sameRow(prev, l) || (g.size === Math.round(l.size) && l.y - prev.y < l.size * 2))) {
        g.ls.push(l)
        g.size = Math.max(g.size, Math.round(l.size))
      } else groups.push({ size: Math.round(l.size), ls: [l] })
    }
    const sizes = [...new Set(groups.map((g) => g.size))].sort((a, b) => b - a)
    // measure alignment against the page's actual text column [L, R] (print PDFs often have an asymmetric gutter or bleed offset,
    // so comparing against width / 2 falsely marks centred title pages as left-aligned)
    const L = ls.length ? Math.min(...ls.map((l) => l.x0)) : 0
    const R = ls.length ? Math.max(...ls.map((l) => l.x1)) : width * 0.7
    const span = Math.max(1, R - L)
    const colW = Math.max(width * 0.5, span)
    const cm = (L + R) / 2
    const rowBoxes = groups.flatMap((g) => {
      const rows: { x0: number; x1: number }[] = []
      for (const l of g.ls) {
        const last = rows[rows.length - 1]
        if (last && sameRow(g.ls[g.ls.indexOf(l) - 1], l)) { last.x0 = Math.min(last.x0, l.x0); last.x1 = Math.max(last.x1, l.x1) }
        else rows.push({ x0: l.x0, x1: l.x1 })
      }
      return rows
    })
    const centredPage =
      rowBoxes.length >= 2 &&
      rowBoxes.filter((r) => Math.abs((r.x0 + r.x1) / 2 - cm) <= Math.max(8, span * 0.08)).length >= rowBoxes.length * 0.75 &&
      new Set(rowBoxes.map((r) => Math.round(r.x0 / 6))).size >= 2
    const refMid = centredPage ? cm : width / 2
    const tol = centredPage ? Math.max(8, span * 0.08) : width * 0.04
    const maxSize = Math.max(1, ...groups.map((g) => g.size))
    const baseEm = Math.max(10, book.bodySize)
    const sizeScale = Math.min(100 / baseEm, 320 / maxSize)
    type Item =
      | { kind: 'text'; y0: number; y1: number; g: { size: number; ls: PLine[] } }
      | { kind: 'img'; y0: number; y1: number; width: number; html: (wPct: number, mtEm: number) => string }
    const items: Item[] = [
      ...groups.map((g) => ({ kind: 'text' as const, y0: Math.min(...g.ls.map((l) => l.y)), y1: Math.max(...g.ls.map((l) => l.y + l.size)), g })),
      ...art.map((a) => ({ kind: 'img' as const, y0: a.y0, y1: a.y1, width: a.width, html: a.html })),
    ].sort((a, b) => a.y0 - b.y0)
    // the page marker sits in front of the first element, never inside the heading
    return items.map((item, i) => {
      const gapPt = i === 0 ? baseEm : Math.max(0, item.y0 - items[i - 1].y1)
      const mtEm = i === 0 ? 1 : Math.min(3, Math.max(0.1, Math.round((gapPt / baseEm) * 10) / 10))
      if (item.kind === 'img') {
        const wPct = Math.max(10, Math.min(100, Math.round((item.width / colW) * 100)))
        return (i === 0 ? mk : '') + item.html(wPct, mtEm)
      }
      const g = item.g
      const html = joinLines(g.ls)
      const rank = sizes.indexOf(g.size)
      // set on the middle of the page unless the print sets the lines off it
      const x0 = Math.min(...g.ls.map((l) => l.x0))
      const x1 = Math.max(...g.ls.map((l) => l.x1))
      const off = Math.abs((x0 + x1) / 2 - refMid) > tol
      const al = off && g.ls.every((l) => Math.abs(l.x0 - x0) < 3) ? ' al-left' : off && g.ls.every((l) => Math.abs(l.x1 - x1) < 3) ? ' al-right' : ''
      const fontPct = Math.max(90, Math.min(320, Math.round(g.size * sizeScale)))
      const gFont = stackOf(g.ls)
      const fontDecl = gFont && gFont !== typo.titleFont ? `font-family:${gFont.replace(/"/g, "'")};` : ''
      const st = ` style="${fontDecl}font-size:${fontPct}%;margin-top:${mtEm}em;margin-bottom:0;"`
      const b = dataB(blockIds(g.ls))
      return (i === 0 ? mk : '') + (rank === 0 ? `<h1 class="title_1${al}"${b}${st}>${html}</h1>` : `<p class="${rank === 1 ? 'title-3' : 'title-2'}${al}"${b}${st}>${html}</p>`)
    })
  }
  /** a front page of running text: one <p> per printed paragraph, aligned as the lines sit */
  const frontHtml = (lines: PLine[], mk: string): string[] =>
    frontParas(lines).map((fp, i) => {
      let st = ''
      if (fp.rank) {
        const gFont = stackOf(fp.lines)
        const fontDecl = gFont && gFont !== typo.bodyFont ? `font-family:${gFont.replace(/"/g, "'")};` : ''
        const demi = fp.lines.some((l) => /(?:demi|semibold|smbd)/i.test(l.font)) && !fp.lines.some((l) => /(?:^|[-_ ])(?:bold|black|heavy)\b/i.test(l.font))
        const wDecl = demi ? 'font-weight:500;' : ''
        if (fontDecl || wDecl) st = ` style="${fontDecl}${wDecl}"`
      }
      return `${i === 0 ? mk : ''}<p class="fm-${fp.align}${fp.rank ? ` fm-s${fp.rank}` : ''}"${dataB(blockIds(fp.lines))}${st}>${joinLines(fp.lines)}</p>`
    })
  // a style of 10+ subhead lines that sit only on the contents or front pages (the entries of a contents page) is not a level of the body's headings
  const hideFront = new Set([...(book.contents?.pages ?? []), ...book.front])
  const subheadStyleInBody = book.styles.some((x) => x.role === 'subhead' && book.pages.filter((p) => !hideFront.has(p.index)).reduce((n, p) => n + p.lines.filter((l) => l.key === x.key).length, 0) >= 10)
  const maxSubheadSize = Math.max(0, ...book.pages.filter((p) => !hideFront.has(p.index)).flatMap((p) => p.lines.filter((l) => roleOf(l) === 'subhead').map((l) => l.size)))
  const lead = book.lead
  const step = book.step

  // the width of a full line of body text: a line much shorter than this is a short line (verse, a list), not a wrapped one
  const widths = book.pages.flatMap((p) => p.lines.filter((l) => l.key === book.bodyKey).map((l) => l.x1 - l.x0)).sort((a, b) => a - b)
  const measure = widths[Math.floor(widths.length * 0.95)] ?? Infinity

  // words the book hyphenates mid-line: line-end hyphens in these words are kept
  const hyphenated = new Set<string>()
  for (const p of book.pages) for (const l of p.lines) for (const m of l.text.matchAll(/(\p{L}+)-(\p{L}+)(?!$)/gu)) hyphenated.add(m[0].toLowerCase())
  // every word the book prints whole: "sixteen-|year-old" keeps its hyphen (both halves are words,
  // "sixteenyear" never occurs), "recon-|figura" is joined ("recon" is not a word of the book)
  const known = new Set<string>()
  for (const p of book.pages) for (const l of p.lines) for (const w of l.text.replace(/\p{L}+-$/u, '').match(/\p{L}+/gu) ?? []) known.add(w.toLowerCase())
  const keepHyphen = (a: string, b: string) => {
    const [x, y] = [a.toLowerCase(), b.toLowerCase()]
    return hyphenated.has(`${x}-${y}`) || (known.has(x) && known.has(y) && !known.has(x + y) && x.length > 1 && y.length > 1)
  }

  /** a line ending in an em/en dash runs straight into a word or number on the next line (the print has no space there) */
  const dashJoin = (prev: string, next: Seg[]) => /[–—]$/.test(prev) && /^[\p{L}\p{N}]/u.test(next.find((x) => x.t.trim())?.t.trim() ?? '')

  /** Printed lines of one paragraph as html: a line-end hyphen is joined unless the book writes that word hyphenated. */
  const joinLines = (ls: PLine[]): string => {
    const segs: Seg[] = []
    for (const l of ls) {
      const now = segsOf(l)
      const tail = plain(segs).match(/(\p{L}+)[-‐‑­]$/u)?.[1]
      const head = now.find((x) => x.t.trim())?.t.trim().match(/^\p{Ll}+/u)?.[0]
      if (tail && head) {
        // a line-end hyphen is a break, not a hyphen, unless the book writes the word hyphenated: then it stays, with no space after it
        if (!keepHyphen(tail, head)) {
          const last = [...segs].reverse().find((x) => !x.raw && x.t.trim())!
          last.t = last.t.replace(/[-‐‑­]\s*$/, '')
        }
      } else if (segs.length && !dashJoin(plain(segs), now)) segs.push({ t: ' ' })
      segs.push(...now)
    }
    return segHtml(segs)
  }

  // ---------------------------------------------------------------- pictures & page markers
  const images: ImageOut[] = []
  const pictures: PdfBuildResult['pictures'] = []
  const colWidths = book.pages
    .map((p) => {
      const bs = p.lines.filter((l) => roleOf(l) === 'body')
      if (bs.length < 3) return 0
      const w = Math.max(...bs.map((l) => l.x1)) - Math.min(...bs.map((l) => l.x0))
      return w >= p.width * 0.35 ? w : 0
    })
    .filter((w) => w > 0)
    .sort((a, b) => a - b)
  const bodyColWidth = colWidths.length ? colWidths[Math.floor(colWidths.length / 2)] : (book.pages[0]?.width ?? 480) * 0.72
  const openerOrnaments = detectOpenerOrnaments(book.pages, roleOf, bodyColWidth)
  // Calibrate opener ornament opacity against the rendered PDF page (captures group luminosity SMasks etc.)
  if (book.doc && raster.decode && openerOrnaments.assets.length) {
    for (const asset of openerOrnaments.assets) {
      const entry = [...openerOrnaments.byPage.entries()].find(([, v]) => v.asset === asset)
      if (!entry) continue
      const [pageIdx, info] = entry
      const p = book.pages[pageIdx]
      if (!p) continue
      const { im, firstTop } = info
      const imH = im.y1 - im.y0
      const sampleY1 = Math.min(im.y1, firstTop - 2)
      const sliceH = sampleY1 - im.y0
      if (imH <= 0 || sliceH < Math.max(8, imH * 0.15)) continue
      const frac = Math.min(1, sliceH / imH)
      try {
        const pdfPage = await book.doc.getPage((p.src ?? pageIdx) + 1)
        const vx0 = p.xOrigin ?? 0
        const rect = {
          x0: Math.max(0, im.x0 - vx0),
          y0: Math.max(0, im.y0),
          x1: Math.min(p.width, im.x1 - vx0),
          y1: Math.min(p.height, sampleY1),
        }
        if (rect.x1 - rect.x0 < 8 || rect.y1 - rect.y0 < 8) continue
        const heightPx = Math.max(24, Math.round((rect.y1 - rect.y0) * (120 / 72)))
        const renderedBytes = await raster.page(pdfPage, heightPx, rect, 'png')
        const [rendered, decoded] = await Promise.all([raster.decode(renderedBytes), raster.decode(asset.data)])
        if (!rendered || !decoded) continue
        const ratio = sampleInkRatio(rendered, decoded, frac)
        if (ratio !== undefined) {
          const faded = await raster.image(
            { width: decoded.width, height: decoded.height, kind: 3, data: decoded.data },
            { l: 0, t: 0, r: 1, b: 1 },
            Math.max(decoded.width, decoded.height),
            ratio,
          )
          if (faded) asset.data = faded
        }
      } catch {
        // fall back to the decoded image asset if page rendering is unavailable
      }
    }
  }
  for (const a of openerOrnaments.assets) images.push({ path: a.path, data: a.data })
  // Title and Contents decorative borders (full-page ImageMask, e.g. leafy corner frame): rasterise to a transparent PNG background
  let titleFrame: FrameSlices | null = null
  let tocFramePath: string | undefined
  let tocFrame: FrameSlices | null = null
  const tocOrns = new Map<number, { y0: number; path: string }[]>()
  if (book.contents?.pages.length) {
    for (const tocIdx of book.contents.pages) {
      const tocP = book.pages[tocIdx]
      const mask = tocP?.masks?.[0]
      if (!mask) continue
      let png = mask.png
      let slices = mask.slices ?? null
      if (!png && mask.id && book.doc) {
        try {
          const pdfPage = await book.doc.getPage((tocP.src ?? tocIdx) + 1)
          await pdfPage.getOperatorList()
          const dec = await decodeFrameMask((await imageObject(pdfPage, mask.id)) as Parameters<typeof decodeFrameMask>[0], mask, raster)
          pdfPage.cleanup()
          if (dec) (png = dec.png), (slices = dec.slices)
        } catch {
          // leave contents plain if the mask cannot be decoded
        }
      }
      if (!png) continue
      tocFramePath = 'images/toc-border.png'
      if (slices) {
        // three bands (top art, repeatable side lines, bottom art) so the frame fits any reading-screen height undistorted
        tocFrame = slices
        images.push({ path: 'images/toc-border-top.png', data: slices.top.png })
        images.push({ path: 'images/toc-border-mid.png', data: slices.mid.png })
        images.push({ path: 'images/toc-border-bottom.png', data: slices.bottom.png })
      } else images.push({ path: tocFramePath, data: png })
      break
    }
    if (book.doc) {
      for (const tocIdx of book.contents.pages) {
        const tocP = book.pages[tocIdx]
        const list = (tocP?.ornaments ?? []).filter((o) => o.solo && o.y0 > tocP.height * 0.13 && o.y1 < tocP.height * 0.87 && o.x1 - o.x0 >= 4 && o.y1 - o.y0 >= 4)
        if (!list.length) continue
        const vx0 = tocP.xOrigin ?? 0
        try {
          const pdfPage = await book.doc.getPage((tocP.src ?? tocIdx) + 1)
          const items: { y0: number; path: string }[] = []
          for (const [oi, o] of list.entries()) {
            const pad = 2
            const rect = { x0: Math.max(0, o.x0 - vx0 - pad), y0: Math.max(0, o.y0 - pad), x1: Math.min(tocP.width, o.x1 - vx0 + pad), y1: Math.min(tocP.height, o.y1 + pad) }
            const png = await raster.page(pdfPage, Math.max(48, Math.round((rect.y1 - rect.y0) * 3)), rect, 'png').catch(() => null)
            if (!png) continue
            const path = `images/orn-toc-${tocIdx}${oi ? `-${oi + 1}` : ''}.png`
            images.push({ path, data: png })
            items.push({ y0: o.y0, path })
          }
          pdfPage.cleanup()
          if (items.length) tocOrns.set(tocIdx, items.sort((a, b) => a.y0 - b.y0))
        } catch {
          // leave plain if ornament cannot be rasterised
        }
      }
    }
  }
  const markerDone = new Set<string>()
  let anchorNo = 0 // ids given to subheads the contents links to
  let tableNo = 0
  const marker = (pdfIdx: number) => {
    const n = printNo(pdfIdx)
    if (markerDone.has(n)) return ''
    markerDone.add(n)
    return `<span aria-label="${L.page} ${n}" epub:type="pagebreak" id="page-${n}" role="doc-pagebreak" title="${L.page} ${n}"/>`
  }

  // ---------------------------------------------------------------- sections
  const secs: PSec[] = []
  let cur = null as PSec | null // assigned inside newSec(); the cast stops TS narrowing it to null
  /** nothing but pictures so far (the ornament above a chapter opener): the heading's lines still belong to this section */
  const noText = (s: PSec) => s.blocks.every((b) => b.kind === 'raw' && /^\s*(?:<figure|<p class="image_Container)/.test(b.html))
  const newSec = (type: SectionType, headRole: PdfRole, first?: number): PSec => {
    closePara()
    flushFloats(lastPdf.page - 1, false) // this page's pictures and openers belong to the new section
    const orn = openerOrnaments.byPage.get(lastPdf.page)
    const s: PSec = { type, stem: '', title: [], headRole, blocks: [], raw: [], nav: '', firstPage: first, openerOrnament: orn?.asset.cls, openerOrnPage: orn ? lastPdf.page : undefined }
    // the marker of the page the heading is on goes in front of the heading
    if (pending) (s.lead = pending), (pending = '')
    secs.push(s)
    cur = s
    return s
  }

  // ---------------------------------------------------------------- paragraphs
  type Para = { kind: 'body' | 'extract' | 'text' | 'caption' | 'hang' | 'li' | 'verse'; first: string; segs: Seg[]; last?: PLine; lastPage: number; dropcap?: string; cont?: boolean; /** a hanging-indent entry: flush first line, turnovers set in */ hang?: boolean; /** a further paragraph of a hanging-indent block: set in like its turnovers, first line indented */ hangCont?: boolean; /** blank line above this paragraph in print */ spaceBefore?: boolean; listKind?: 'bull' | 'ol' | 'outline'; level?: number; bx?: number; n?: number; ls?: PLine[] }
  let para: Para | null = null
  let pending = '' // page marker waiting for the next text
  let tableCount = 0
  let floats: Float[] = []
  const lastPdf = { page: 0 }
  const tocLike = (s: PSec | null) => s?.type === 'toc' || s?.type === 'index' || s?.type === 'list'

  let lastExtractBox: { sec: PSec; page: number; L: number; R: number } | undefined
  const byFloatOrder = (a: Float, b: Float) =>
    (a.page - b.page) || ((a.anchorCol ?? 0) - (b.anchorCol ?? 0)) || ((a.anchorY ?? -1) - (b.anchorY ?? -1))
  function closePara() {
    if (!para || !cur) {
      para = null
      return
    }
    const p = para
    para = null
    let html = segHtml(p.segs)
    if (!html) return
    // a page marker at the start stays before the drop cap, so the first word is not split ("I|n this")
    if (p.dropcap) html = html.replace(/^((?:<span[^>]*epub:type="pagebreak"[^>]*\/>)*)/, `$1<span class="dropcap">${esc(p.dropcap)}</span>`)
    const sec = cur
    // every line of a block set in from the margin, together (a quotation in a smaller face): an extract, not a paragraph
    const block = (p.kind === 'text' || p.kind === 'body') && !!p.ls && p.ls.length >= 2 && p.ls.every((x) => Math.abs(x.x0 - p.ls![0].x0) < 2 && x.col === p.ls![0].col) && p.ls[0].x0 - p.ls[0].col >= step * 0.5
    // pictures that waited for a break: the ones that sat beside the first half of this paragraph go in front of it, the rest after it
    const due = floats.filter((f) => dueFloat(f, p.lastPage, true)).sort(byFloatOrder)
    floats = floats.filter((f) => !due.includes(f))
    const early = (f: Float) => f.armedPara === p && (f.armedLines ?? 0) * 2 < (p.n ?? 0)
    for (const f of due.filter(early)) sec.blocks.push({ kind: 'raw', html: f.html })
    if (p.kind === 'extract' || block) {
      let exAlign: 'center' | 'right' | 'justify' | undefined
      let insetL: number | undefined
      let insetR: number | undefined
      if (p.ls?.length) {
        const L = Math.min(...p.ls.map((x) => x.x0))
        const R = Math.max(...p.ls.map((x) => x.x1))
        const pageMeas = blockAlignOf(p.ls)
        if (pageMeas === 'center' || pageMeas === 'right') exAlign = pageMeas
        else if (p.ls.length >= 2 && R - L >= 50) {
          const ownMeas = paragraphAlign(p.ls, L, R, p.ls[0].size)
          if (ownMeas === 'justify') exAlign = 'justify'
        }
        const col = pageCol.get(p.ls[0].page)
        if (col && exAlign !== 'center' && exAlign !== 'right') {
          const emL = Math.round(((L - col.L) / Math.max(1, book.bodySize)) * 10) / 10
          const emR = Math.round(((col.R - R) / Math.max(1, book.bodySize)) * 10) / 10
          if (emL >= 3.5) insetL = Math.min(8, emL)
          if (emR >= 1.5 && emL >= 3.5) insetR = Math.min(6, emR)
        }
        lastExtractBox = {
          sec,
          page: p.ls[p.ls.length - 1].page,
          L,
          R,
        }
      }
      sec.blocks.push({ kind: 'extract', html, cls: p.cont ? 'cont' : 'start', b: blockIds(p.ls), ...(exAlign ? { align: exAlign } : {}), ...(insetL ? { insetL } : {}), ...(insetR ? { insetR } : {}) })
    }
    else if (p.kind === 'li') (sec.blocks.push({ kind: 'li', listKind: p.listKind ?? 'bull', ...(p.level !== undefined ? { level: p.level } : {}), html, b: blockIds(p.ls) }), (lastExtractBox = undefined))
    else if (p.kind === 'verse') {
      lastExtractBox = undefined
      const col = p.ls?.length ? pageCol.get(p.ls[0].page) : undefined
      const centred = !!col && col.R - col.L >= 50 && p.ls!.every((x) => {
        const cm = (col.L + col.R) / 2
        return Math.abs((x.x0 + x.x1) / 2 - cm) <= Math.max(8, x.size) && x.x0 - col.L > x.size * 2 && col.R - x.x1 > x.size * 2
      })
      sec.blocks.push({ kind: 'verse', ...(centred ? { cls: 'al-center' } : {}), html, b: blockIds(p.ls) })
    }
    else {
      const cls =
        p.kind === 'caption' ? 'caption1'
        : p.hangCont ? 'hang-cont'
        : p.kind === 'hang' || p.hang ? 'hang'
        : sec.type === 'dedication' ? 'ded-1'
        : sec.type === 'acknowledgments' ? 'ack1'
        : p.first === 'step' && !p.dropcap ? 'indent' : 'noindent'
      let measured = (p.kind === 'body' || p.kind === 'text' || p.kind === 'caption') ? blockAlignOf(p.ls) : undefined
      // a single-line attribution right under an indented epigraph/extract is flush-right to the extract's right edge
      if (
        measured !== 'right' &&
        lastExtractBox &&
        lastExtractBox.sec === sec &&
        p.ls?.length === 1 &&
        p.ls[0].page === lastExtractBox.page &&
        Math.abs(p.ls[0].x1 - lastExtractBox.R) <= Math.max(8, p.ls[0].size) &&
        p.ls[0].x0 > lastExtractBox.L + p.ls[0].size
      ) {
        measured = 'right'
      }
      lastExtractBox = undefined
      const defaultAlign = cls === 'indent' || cls === 'noindent' ? (typo.body === 'justify' ? 'justify' : 'left') : 'left'
      // override class alignment when print clearly centres or right-aligns a paragraph (epigraphs, attributions, centred notes)
      const alCls = measured && measured !== defaultAlign && (measured === 'center' || measured === 'right') ? ` al-${measured}` : ''
      const spCls = p.spaceBefore ? ' space-before' : ''
      sec.blocks.push({ kind: 'p', cls: cls + alCls + spCls, html, b: blockIds(p.ls) })
    }
    for (const f of due.filter((x) => !early(x))) sec.blocks.push({ kind: 'raw', html: f.html })
  }
  /** a picture is due once the line it sits beside has been read (openers and boxes: at the first break on their page) */
  const dueFloat = (f: Float, upto: number, openers: boolean) =>
    (f.page < upto || (f.page === upto && (openers || !f.opener))) && (f.anchorY === undefined || !!f.armed) && !tocLike(cur)
  function flushFloats(upto: number, openers = true) {
    if (!cur) return
    const emitted: Float[] = []
    const keep: Float[] = []
    for (const f of floats) (dueFloat(f, upto, openers) ? emitted.push(f) : keep.push(f))
    for (const f of emitted.sort(byFloatOrder)) cur.blocks.push({ kind: 'raw', html: f.html })
    floats = keep
  }
  /** the picture or shaded box sits beside this line: it will be placed at the next paragraph break, never inside the sentence being read */
  function armFloats(page: number, y: number, at?: PLine) {
    for (const f of floats) {
      if (f.page !== page || f.anchorY === undefined || f.armed) continue
      const reached =
        f.anchor !== undefined
          ? f.anchor === (at ?? null)
          : f.anchorCol !== undefined && at !== undefined
            ? at.col > f.anchorCol || (at.col === f.anchorCol && f.anchorY <= y)
            : f.anchorY <= y
      if (reached) Object.assign(f, { armed: true, armedPara: para, armedLines: para?.n ?? 0 })
    }
    // no paragraph is open: this is a break already
    if (!para && cur && !tocLike(cur)) {
      const emitted: Float[] = []
      const keep: Float[] = []
      for (const f of floats) (f.armed ? emitted.push(f) : keep.push(f))
      for (const f of emitted.sort(byFloatOrder)) cur.blocks.push({ kind: 'raw', html: f.html })
      floats = keep
    }
  }
  const kindOf = (l: PLine) => {
    const off = l.x0 - l.col
    return off < step * 0.5 ? 'flush' : off < step * 1.5 ? 'step' : off < step * 2.5 ? 'step2' : 'deep'
  }
  const appendLine = (l: PLine, into: Para) => {
    const segs = segsOf(l)
    if (l.dropcap && !into.segs.length) into.dropcap = l.dropcap
    const prevText = plain(into.segs)
    if (into.segs.length) {
      const m = prevText.match(/(\p{L}+)[-\u2010\u2011\u00AD]$/u)
      const next = segs.find((s) => s.t.trim())
      const nextWord = next?.t.trim().match(/^\p{L}+/u)?.[0]
      if (m && nextWord && /^\p{Ll}/u.test(nextWord)) {
        // line-end hyphen: keep it only for words the book writes hyphenated
        if (!keepHyphen(m[1], nextWord)) {
          const last = [...into.segs].reverse().find((s) => !s.raw && s.t.trim())!
          last.t = last.t.replace(/[-\u2010\u2011\u00AD]\s*$/, '')
        }
      } else if (!/\s$/.test(into.segs[into.segs.length - 1].t) && !dashJoin(prevText, segs)) into.segs.push({ t: ' ' })
    }
    if (pending) {
      into.segs.push({ t: pending, raw: true })
      pending = ''
    }
    into.segs.push(...segs)
    into.last = l
    into.lastPage = l.page
    into.n = (into.n ?? 0) + 1
    ;(into.ls ??= []).push(l)
  }

  // ---------------------------------------------------------------- page by page
  const frontSet = new Set(book.front)
  // a chapter subtitle is set in a style that appears only right under chapter titles; a subhead style ("Abschnitt 1.1") also
  // opens sections inside the chapters, so its line under a title stays a subhead
  const openerOnly = new Set<string>()
  const numberedSubs = new Set<string>()
  const SECNUM = /^(?:\p{L}+\s+)?\d{1,3}(?:\.\d{1,3})+\.?(?=\s|$)/u
  {
    const total = new Map<string, number>()
    const under = new Map<string, number>()
    const numbered = new Map<string, number>()
    for (const pg of book.pages) {
      if (frontSet.has(pg.index)) continue
      const ls = [...(pg.lines as PLine[])].filter((l) => l.text.trim()).sort((a, b) => a.y - b.y)
      let chain = false
      ls.forEach((l, j) => {
        const prev = ls[j - 1]
        const pr = prev ? roleOf(prev) : undefined
        // the second line of a wrapped heading ("1.2 Estudo dos sistemas partidários:" / "abordagem genética") is not one more heading
        if (prev && prev.key === l.key && l.y > prev.y && l.y - prev.y < l.size * 1.6) return
        chain = !!prev && (pr === 'title' || pr === 'chapter-number') && l.y - prev.y < Math.max(l.size, prev.size) * 2.2
        total.set(l.key, (total.get(l.key) ?? 0) + 1)
        if (chain) under.set(l.key, (under.get(l.key) ?? 0) + 1)
        else if (SECNUM.test(l.text.trim())) numbered.set(l.key, (numbered.get(l.key) ?? 0) + 1)
      })
    }
    // …or the subheads of that style are numbered ("2.1 …", "Abschnitt 1.1") and the line under the title is not
    for (const [k, n] of total) {
      const u = under.get(k) ?? 0
      if (u >= n * 0.9) openerOnly.add(k)
      else if (u && (numbered.get(k) ?? 0) >= (n - u) * 0.6) numberedSubs.add(k)
    }
  }
  const tocKeep = new Map<number, string>()
  for (const page of book.pages) {
    if (frontSet.has(page.index)) continue
    lastPdf.page = page.index
    // the marker of the previous page was never used (a part or chapter page holds only its heading): it goes in front of that heading
    if (pending && cur) {
      if (!cur.blocks.length && cur.title.length) cur.lead = (cur.lead ?? '') + pending
      else cur.blocks.push({ kind: 'raw', html: pending })
      pending = ''
    }
    // a page with nothing on it (only the slug) has no page marker, as in the hand-made e-books
    if (!page.lines.length && !page.images.length && !page.fills.length) continue
    const numberedToc = (c: NonNullable<typeof book.contents>) => { const es = c.entries.filter((e) => e.kind === 'entry'); return es.length >= 3 && es.filter((e) => /^\d{1,3}[.)]\s+\p{L}/u.test(e.text.trim())).length >= es.length * 0.5 }
    if (book.contents?.pages.includes(page.index) && (book.contents.pages.length >= 2 || book.contents.centred || book.contents.entries.some((e) => e.kind === 'part' || e.kind === 'label' || !!e.numLine || !!e.subLines?.length || sectionTypeOf(e.text) === 'chapter') || numberedToc(book.contents))) {
      // the printed contents, read once (analyze) and rendered from its entries. An edited volume lists
      // "1. Title" rather than "Chapter 1", and "ÍNDICE" may be the body size: it is still the contents.
      const mk = marker(page.index)
      const head = page.index === book.contents.pages[0] ? page.lines.filter((l) => sectionTypeOf(l.text.trim().replace(/\s+/g, ' ')) === 'toc').sort((a, b) => b.size - a.size || a.y - b.y)[0] : undefined
      if (page.index === book.contents.pages[0]) {
        const s = newSec('toc', 'title', book.numbers[page.index])
        if (head) (s.title.push(segsOf(head)), (s.headLines = [head]))
        s.entries = book.contents.entries
        s.lead = mk
        s.marks = new Map()
      } else if (cur?.type === 'toc') cur.marks?.set(page.index, mk)
      // lines the entry reader did not take (a note beside the list) still belong in the book
      const taken = new Set(book.contents.entries.flatMap((e) => [...e.lines, ...(e.subLines ?? []), ...(e.numLine ? [e.numLine] : [])]))
      const rest = page.lines.filter((l) => l !== head && !taken.has(l)).sort((a, b) => a.y - b.y || a.x0 - b.x0)
      const bits = rest.filter((l) => {
        if (roleOf(l) === 'drop') return (flagLines([l], { printFurniture: true }), false)
        if (l.skip) return (flagLines([l], { duplicate: true }), false)
        return !l.imprint
      }).map((l) => `<p${dataB(blockIds([l]))}>${joinLines([l])}</p>`)
      if (bits.length) tocKeep.set(page.index, bits.join('\n'))
      continue
    }
    const lines = page.lines.filter((l) => {
      if (roleOf(l) === 'drop') return (flagLines([l], { printFurniture: true }), false)
      if (l.skip) return (flagLines([l], { duplicate: true }), false)
      return !l.imprint
    })

    // drop caps: a giant first letter spanning several lines belongs to the paragraph's first line
    for (const l of [...lines]) {
      const big = l.runs[0] && l.runs[0].size >= l.size * 2.5 && l.runs[0].text.trim().length <= 2 ? l.runs[0] : null
      const alone = roleOf(l) === 'dropcap' && l.text.trim().length <= 2
      if (!big && !alone) continue
      const letter = (big ?? l.runs[0]).text.trim()
      const right = (big ?? l.runs[0]).x1
      const target = lines
        .filter((t) => t !== l && Math.abs(t.x0 - right) < 8 && t.y >= l.y - lead * 4.5 && t.y <= l.y + lead)
        .sort((a, b) => a.y - b.y)[0] ?? (big ? l : undefined)
      if (!target) continue
      target.dropcap = letter
      if (target !== l) target.dropFrom = l
      if (big) {
        l.runs = l.runs.slice(1)
        if (target !== l) l.x0 = l.runs[0]?.x0 ?? l.x0
        l.text = l.runs.map((r) => r.text).join('')
      } else lines.splice(lines.indexOf(l), 1)
    }

    // boxes: tinted panels holding text (a header bar on top of a panel counts as one box)
    const pageArea = page.width * page.height
    const tints = page.fills.filter((f) => (f.x1 - f.x0) * (f.y1 - f.y0) < pageArea * 0.6 && !/^#f{6}$/i.test(f.color))
    const boxes: { rect: FillBox; head?: FillBox; lines: PLine[] }[] = []
    for (const f of tints.sort((a, b) => (b.x1 - b.x0) * (b.y1 - b.y0) - (a.x1 - a.x0) * (a.y1 - a.y0))) {
      const host = boxes.find((b) => f.x0 >= b.rect.x0 - 2 && f.x1 <= b.rect.x1 + 2 && f.y0 >= b.rect.y0 - 2 && f.y1 <= b.rect.y1 + 2)
      if (host) {
        if (f.y0 - host.rect.y0 < 5 && f.y1 - f.y0 < 40) host.head = f
        continue
      }
      const inside = lines.filter((l) => (l.x0 + l.x1) / 2 > f.x0 && (l.x0 + l.x1) / 2 < f.x1 && l.y + l.size / 2 > f.y0 && l.y + l.size / 2 < f.y1)
      if (!inside.length) continue
      // a panel that carries section headings (dedication, acknowledgements) is decoration, not a box
      if (inside.some((l) => roleOf(l) !== 'body' && roleOf(l) !== 'text' && sectionTypeOf(titleCase(l.text.trim())))) continue
      boxes.push({ rect: f, lines: inside })
    }
    const inBox = new Set(boxes.flatMap((b) => b.lines))

    // captions → pictures
    const CHART_CAP = /^(gr[aá]fica|grafico|gr[aá]fico|figura|cuadro|fig\.|table|graph|chart)\s*\d/i
    // Small text that hugs a picture is its caption even when its style is shared with other text (a caption style that also sets notes
    // or credits is not read as "caption"): directly below the picture, or beside it within its height, smaller than the body text.
    // The lines above and under it (same style, same left edge, set one under the other) belong to it: a caption beside a picture may reach it with its last line only.
    const hugging = new Set<PLine>()
    const shotsOf = page.images.filter((im) => im.jpeg)
    const forcedLines = new Set((dec.captions.get((page.src ?? page.index) + 1) ?? []).flatMap((c) => c.lines.filter((l) => lines.includes(l))))
    const notCap = (l: PLine) => dec.role.has(l) && dec.role.get(l) !== 'Caption'
    const capable = (l: PLine) => !inBox.has(l) && !notCap(l) && l.key !== book.bodyKey && l.size <= book.bodySize * 0.97 && ['text', 'caption'].includes(roleOf(l))
    for (const l of lines) {
      if (!capable(l)) continue
      if (shotsOf.some((im) => (l.y >= im.y1 - 4 && l.y - im.y1 < 24 && l.x0 < im.x1 && l.x1 > im.x0) || (l.y + l.size > im.y0 && l.y < im.y1 + 24 && ((l.x1 <= im.x0 + 4 && im.x0 - l.x1 < 60) || (l.x0 >= im.x1 - 4 && l.x0 - im.x1 < 60))))) hugging.add(l)
    }
    for (let grew = true; grew;) {
      grew = false
      for (const l of lines) {
        if (hugging.has(l) || !capable(l)) continue
        if ([...hugging].some((c) => c.key === l.key && l.y !== c.y && Math.abs(l.y - c.y) <= c.size * 1.8 && Math.abs(l.x0 - c.x0) < 4)) (hugging.add(l), (grew = true))
      }
    }
    const caps = lines.filter((l) => !inBox.has(l) && !forcedLines.has(l) && (roleOf(l) === 'caption' || (!notCap(l) && CHART_CAP.test(l.text.trim())) || hugging.has(l))).sort((a, b) => a.y - b.y || a.x0 - b.x0)
    // the rest of a chart caption ("Grafica 1.4" / "en porcentaje…") is the next short line, not a new paragraph
    for (const c of [...caps]) {
      if (!CHART_CAP.test(c.text.trim()) && roleOf(c) !== 'caption') continue
      for (const l of lines) {
        if (l === c || caps.includes(l) || inBox.has(l) || notCap(l) || forcedLines.has(l)) continue
        const t = l.text.trim()
        const wrapped = /^\p{Ll}/u.test(t)
        if (l.y < c.y - 2 || l.y - (c.y + c.size) > c.size * (wrapped ? 3 : 1.35)) continue
        if (Math.abs(l.x0 - c.x0) > 18) continue
        if (t.length < 8 || t.length > 90 || CHART_CAP.test(t)) continue
        if (t.split(/\s+/).length > 14) continue
        caps.push(l)
      }
    }
    caps.sort((a, b) => a.y - b.y || a.x0 - b.x0)
    const groups: { lines: PLine[]; x0: number; x1: number; y0: number; y1: number }[] = []
    for (const c of caps) {
      const cont = /^\p{Ll}/u.test(c.text.trim())
      const g = !c.marker && groups.find((g) => Math.abs(g.x0 - c.x0) < 14 && c.y - g.y1 < c.size * (cont ? 3 : 1.2) && c.y >= g.y1 - 2)
      if (g) {
        g.lines.push(c)
        g.y1 = c.y + c.size
        g.x1 = Math.max(g.x1, c.x1)
      } else groups.push({ lines: [c], x0: c.x0, x1: c.x1, y0: c.y, y1: c.y + c.size })
    }
    const orn = openerOrnaments.byPage.get(page.index)
    const pics = page.images.filter((im) => im.jpeg && im !== orn?.im).sort((a, b) => (Math.abs(a.y0 - b.y0) < 25 ? a.x0 - b.x0 : a.y0 - b.y0))
    const src = (page.src ?? page.index) + 1
    const partsOf = new Map<ImgBox, ImgBox[]>()
    for (const g of page.half === undefined ? dec.groups.get(src) ?? [] : []) {
      const mine = pics.filter((im) => g.some((b) => centreIn((im.x0 + im.x1) / 2, (im.y0 + im.y1) / 2, b)))
      if (mine.length < 2) continue
      const rect = { x0: Math.min(...mine.map((im) => im.x0)), y0: Math.min(...mine.map((im) => im.y0)), x1: Math.max(...mine.map((im) => im.x1)), y1: Math.max(...mine.map((im) => im.y1)) }
      const px = Math.min(settings().imageMaxPx, Math.max(80, Math.round((rect.y1 - rect.y0) * settings().imageDpi / 72)))
      const jpeg = await raster.page(await book.doc.getPage(src), px, rect).catch(() => null)
      if (!jpeg) {
        dec.refused.push(`page ${src}: figure: the pieces could not be drawn as one picture`)
        continue
      }
      const one: ImgBox = { id: `group-${src}-${partsOf.size + 1}`, ...rect, crop: { l: 0, t: 0, r: 1, b: 1 }, jpeg }
      partsOf.set(one, mine)
      pics.splice(pics.indexOf(mine[0]), 1, one)
      for (const im of mine.slice(1)) pics.splice(pics.indexOf(im), 1)
    }
    const capOf = new Map<ImgBox, (typeof groups)[number]>()
    // a block a decision links to a picture is that picture's caption
    for (const c of dec.captions.get(src) ?? []) {
      const im = pics.find((im) => !capOf.has(im) && (partsOf.get(im) ?? [im]).some((q) => centreIn((q.x0 + q.x1) / 2, (q.y0 + q.y1) / 2, c.box)))
      const ls = c.lines.filter((l) => lines.includes(l)).sort((a, b) => a.y - b.y || a.x0 - b.x0)
      if (im && ls.length) capOf.set(im, { lines: ls, x0: Math.min(...ls.map((l) => l.x0)), x1: Math.max(...ls.map((l) => l.x1)), y0: Math.min(...ls.map((l) => l.y)), y1: Math.max(...ls.map((l) => l.y + l.size)) })
    }
    for (const g of groups) {
      // gap between the caption block and each picture; captions sit below, beside or (last) above
      const scored = pics
        .filter((im) => !capOf.has(im))
        .map((im) => {
          const dx = Math.max(0, im.x0 - g.x1, g.x0 - im.x1)
          const dy = Math.max(0, im.y0 - g.y1, g.y0 - im.y1)
          const chart = CHART_CAP.test(g.lines[0]?.text ?? '')
          return { im, d: Math.hypot(dx, dy) + (g.y1 <= im.y0 + 4 && !chart ? 40 : 0), chart }
        })
        .filter((x) => x.d < (x.chart ? 160 : 90))
        .sort((a, b) => a.d - b.d)
      if (scored[0]) capOf.set(scored[0].im, g)
    }
    const used = new Set([...capOf.values()])
    // ruled grids are tables: their text goes into cells, and the table is placed where its first line stands
    const tables = detectTables(page)
    tableCount += tables.filter((t) => t.lines.length).length
    const inTable = new Set<PLine>(tables.flatMap((t) => t.lines))
    const tableAt = new Map<PLine, PdfTable<PLine>>(tables.map((t) => [[...t.lines].sort((a, b) => a.y - b.y || a.x0 - b.x0)[0], t]))
    const capLines = new Set([...used].flatMap((g) => g.lines))
    // labelled figures: when >=2 non-body text lines lie inside a raster's bbox, bake the bbox (raster + labels + vectors) into the figure and omit those lines from flow
    const inFigureLines = new Set<PLine>()
    for (const im of pics) {
      if (im.x1 - im.x0 < 60 || im.y1 - im.y0 < 60) continue
      if ((im.x1 - im.x0) * (im.y1 - im.y0) > page.width * page.height * 0.75) continue
      const inner = lines.filter((l) => {
        if (capLines.has(l) || inBox.has(l) || inTable.has(l)) return false
        if (roleOf(l) === 'body' && Math.abs(l.size - book.bodySize) < 0.5) return false
        const cx = (l.x0 + l.x1) / 2
        const cy = l.y + l.size / 2
        return cx >= im.x0 - 2 && cx <= im.x1 + 2 && cy >= im.y0 - 2 && cy <= im.y1 + 2
      })
      if (inner.length < 2) continue
      const vx0 = page.xOrigin ?? 0
      const rect = { x0: Math.max(0, im.x0 - vx0 - 4), y0: Math.max(0, im.y0 - 4), x1: Math.min(page.width, im.x1 - vx0 + 4), y1: Math.min(page.height, im.y1 + 4) }
      try {
        const pdfPage = await book.doc.getPage((page.src ?? page.index) + 1)
        const baked = await raster.page(pdfPage, Math.min(settings().imageMaxPx, Math.max(120, Math.round((rect.y1 - rect.y0) * settings().imageDpi / 72))), rect)
        pdfPage.cleanup()
        if (baked) {
          im.jpeg = baked
          for (const l of inner) {
            inFigureLines.add(l)
            dropped.push(l.text)
            for (const r of l.runs) if (r.sc && r.text.trim()) smallCapsRuns = Math.max(0, smallCapsRuns - 1)
          }
          flagLines(inner, { inFigure: true })
        }
      } catch {
        // keep original raster and live text if rasterisation is unavailable
      }
    }
    const flow = lines.filter((l) => !inBox.has(l) && (!inTable.has(l) || tableAt.has(l)) && !capLines.has(l) && !inFigureLines.has(l))
    // standalone ornament glyphs in the body band (e.g. decorative divider between bios or sections): rasterise as decorative img
    const bodyOrns = (page.ornaments ?? []).filter((o) => o.solo && o.y0 > page.height * 0.13 && o.y1 < page.height * 0.87 && o.x1 - o.x0 >= 4 && o.y1 - o.y0 >= 4)
    if (bodyOrns.length) {
      const vx0 = page.xOrigin ?? 0
      try {
        const pdfPage = await book.doc.getPage((page.src ?? page.index) + 1)
        for (const [oi, o] of bodyOrns.entries()) {
          const pad = 2
          const rect = { x0: Math.max(0, o.x0 - vx0 - pad), y0: Math.max(0, o.y0 - pad), x1: Math.min(page.width, o.x1 - vx0 + pad), y1: Math.min(page.height, o.y1 + pad) }
          const png = await raster.page(pdfPage, Math.max(48, Math.round((rect.y1 - rect.y0) * 3)), rect, 'png').catch(() => null)
          if (!png) continue
          const path = `images/orn-${printNo(page.index)}${oi ? `-${oi + 1}` : ''}.png`
          images.push({ path, data: png })
          floats.push({ page: page.index, opener: false, anchorY: o.y0, html: `<p class="ornament"><img alt="" role="presentation" src="${path}"/></p>` })
        }
        pdfPage.cleanup()
      } catch {
        // skip ornament rasterisation if unavailable
      }
    }
    const hasText = flow.length > 0

    // page marker: goes with the first text of the page, or with its first picture/box
    let pageMarker = marker(page.index)
    if (hasText) {
      pending += pageMarker // an earlier page's marker that has not found its text yet stays in front of this one: markers keep their order
      pageMarker = ''
    }
    // a picture on a page with no text at all opens what follows; a picture with its caption is a figure of the text before it
    // (a paragraph that is still open runs on past this page, so the picture is not an opener either)
    const opener = !para && page.lines.every((l) => roleOf(l) === 'caption' && !capLines.has(l))
    if (!hasText && !opener && pageMarker) {
      // a page of pictures in the middle of the text: its marker goes into the text now, in page order, not with a picture that waits for a paragraph break
      const m = pending + pageMarker
      pending = ''
      pageMarker = ''
      if (para) para.segs.push({ t: m, raw: true })
      else if (cur) cur.blocks.push({ kind: 'raw', html: m })
      else pending = m
    }
    const onPage = pics.map((im) => ({ width: im.x1 - im.x0, height: im.y1 - im.y0, caption: capOf.get(im)?.lines.map((l) => l.text).join(' ') }))
    pics.forEach((im, k) => {
      const name = `images/pg-${printNo(page.index)}${pics.length > 1 ? `-${k + 1}` : ''}.jpg`
      images.push({ path: name, data: im.jpeg! })
      const g = capOf.get(im)
      const capSegs: Seg[] = []
      for (const l of g?.lines ?? []) {
        const segs = segsOf(l)
        const tail = plain(capSegs).match(/(\p{L}+)[-\u2010\u2011\u00AD]$/u)?.[1]
        const head = segs.find((s) => s.t.trim())?.t.trim().match(/^\p{Ll}+/u)?.[0]
        if (tail && head) {
          // line-end hyphen in a caption: "smoke-|fired" stays hyphenated, "recon-|figura" is joined
          if (!keepHyphen(tail, head)) {
            const last = [...capSegs].reverse().find((s) => !s.raw && s.t.trim())!
            last.t = last.t.replace(/[-\u2010\u2011\u00AD]\s*$/, '')
          }
        } else if (capSegs.length) capSegs.push({ t: ' ' })
        capSegs.push(...segs)
      }
      const caption = g ? segHtml(capSegs) : ''
      const capText = g ? plain(capSegs) : ''
      const choice = pdfPictureAlt({
        name, typed: input.alt?.[name], pictures: input.pictures, ai: input.ai?.[name], jpeg: im.jpeg, width: im.x1 - im.x0, height: im.y1 - im.y0, caption: capText,
        page: { width: page.width, figures: onPage }, text: page.lines.some((l) => !capLines.has(l) && Math.min(l.x1, im.x1 + 2) - Math.max(l.x0, im.x0 - 2) >= (l.x1 - l.x0) * 0.5 && l.y >= im.y0 - 2 && l.y + l.size <= im.y1 + 2),
      })
      pictures.push({ path: name, alt: choice.alt, caption: capText, decorative: choice.decorative, longDesc: choice.longDesc, source: choice.source, approved: choice.approved })
      const wPct = imageWidthPct(im.x1 - im.x0, bodyColWidth)
      const besideLeft = flow.filter((l) => l.y + l.size > im.y0 && l.y < im.y1 && l.x1 <= im.x0 + 6)
      const besideRight = flow.filter((l) => l.y + l.size > im.y0 && l.y < im.y1 && l.x0 >= im.x1 - 6)
      const sideFloat: 'float-right' | 'float-left' | undefined =
        !opener && im.x1 - im.x0 < bodyColWidth * 0.65
          ? (besideLeft.length >= 2 ? 'float-right' : besideRight.length >= 2 ? 'float-left' : undefined)
          : undefined
      const { img, extra } = pdfImgHtml(name, choice, '', meta.language, sideFloat ? undefined : wPct)
      const f = figureWrap(sideFloat ?? 'img_cont')
      const openFig = sideFloat && wPct ? f.open.replace('<figure ', `<figure style="width:${wPct}%;" `) : f.open
      const chartCap = g ? CHART_CAP.test(g.lines.map((l) => l.text).join(' ')) : false
      const capHtml = caption ? f.caption('caption1', caption).replace(/^(<figcaption|<p)\b/, `$1${dataB(blockIds(g!.lines))}`) : ''
      const sideAnchorY = sideFloat === 'float-right' ? besideLeft[0].y : sideFloat === 'float-left' ? besideRight[0].y : undefined
      floats.push({
        page: page.index,
        opener,
        anchorY: opener ? undefined : sideAnchorY ?? (chartCap && g ? g.y0 : im.y0),
        pic: { box: im, parts: partsOf.get(im) ?? [im] },
        html: `${openFig}\n<p class="image_Container">${k === 0 ? pageMarker : ''}${img}</p>${capHtml ? `\n${capHtml}` : ''}${extra}\n${f.close}`,
      })
    })
    if (pics.length) pageMarker = ''
    if (!boxes.length && pageMarker && cur) (cur.blocks.push({ kind: 'raw', html: pageMarker }), (pageMarker = '')) // blank page

    // reading order: columns left to right, full-width lines (headings) where they fall
    // columns come from body text only (captions and pictures sit anywhere)
    const bodyLines = flow.filter((l) => roleOf(l) === 'body')
    // columns come from body text. A stack of other text beside that column (two short columns over a paragraph, a sidebar)
    // is a column too: left out of the body sample, its lines were read as one stream and the blocks could not be checked.
    let colPool = bodyLines.length > 3 ? [...bodyLines] : flow.filter((l) => roleOf(l) === 'body' || roleOf(l) === 'text')
    if (bodyLines.length > 3) {
      const xs = bodyLines.map((l) => l.x0).sort((a, b) => a - b)
      const bx = xs[xs.length >> 1] ?? 0
      const side = flow.filter((l) => roleOf(l) === 'text' && Math.abs(l.x0 - bx) > 36)
      const clusters: PLine[][] = []
      for (const l of [...side].sort((a, b) => a.x0 - b.x0)) {
        const g = clusters.find((c) => Math.abs(c[0].x0 - l.x0) < 14)
        if (g) g.push(l)
        else clusters.push([l])
      }
      for (const c of clusters) {
        if (c.length < 4) continue
        const y0 = Math.min(...c.map((l) => l.y))
        const y1 = Math.max(...c.map((l) => l.y + l.size))
        const x0 = Math.min(...c.map((l) => l.x0))
        const x1 = Math.max(...c.map((l) => l.x1))
        const beside = bodyLines.filter((l) => l.y + l.size > y0 && l.y < y1)
        const overlaps = beside.some((l) => Math.min(l.x1, x1) - Math.max(l.x0, x0) > 8)
        if (!beside.length || !overlaps) colPool.push(...c)
      }
    }
    const starts = columnStarts(colPool)
    let colStarts = starts.length ? starts : columnStarts(flow)
    // indented outline levels or centred lines start at different x but are not columns unless two lines actually sit side by side
    if (colStarts.length > 1 && !flow.some((a, i) => flow.slice(i + 1).some((c) => Math.abs(a.base - c.base) < Math.min(a.size, c.size) * 0.6 && columnOf(colStarts, a.x0) !== columnOf(colStarts, c.x0)))) {
      colStarts = [Math.min(...colStarts)]
    }
    for (const l of flow) l.col = columnOf(colStarts, l.x0)
    // shaded boxes stay in column-then-y reading order right before their following text
    const orderedBoxes = boxes
      .map((b) => ({ b, col: columnOf(colStarts, b.rect.x0) }))
      .sort((a, b) => a.col - b.col || a.b.rect.y0 - b.b.rect.y0)
    for (const { b, col } of orderedBoxes) {
      floats.push({ page: page.index, opener: false, anchorY: b.rect.y0, anchorCol: colStarts.length > 1 ? col : undefined, box: { y1: b.rect.y1, w: b.rect.x1 - b.rect.x0 }, html: renderBox(b, pageMarker) })
      pageMarker = ''
    }
    // a chapter opener (the label, then the title) sits at the top. Its lines are centred and of different widths, so a
    // column split invented from those widths would read the title before the label. They stay in vertical order.
    // A bare label ("2") counts only above the page's text: a locator line ("34") inside an index column is not a chapter label.
    const textTop = Math.min(...flow.filter((l) => (roleOf(l) === 'body' || roleOf(l) === 'text') && !isLabelLine(l.text.trim())).map((l) => l.y))
    const openerLine = (l: PLine) => l.y < page.height * 0.45 && (roleOf(l) === 'title' || roleOf(l) === 'chapter-number' || (isLabelLine(l.text.trim()) && l.y < textTop))
    const isFull = (l: PLine) => openerLine(l) || colStarts.some((s) => s > l.x0 + 20 && l.x1 > s + 10)
    const fulls = flow.filter(isFull).sort((a, b) => a.y - b.y)
    const ordered: PLine[] = []
    let top = -Infinity
    for (const f of [...fulls, null]) {
      const bottom = f ? f.y : Infinity
      const band = flow.filter((l) => !isFull(l) && l.y >= top && l.y < bottom)
      for (const c of colStarts) ordered.push(...band.filter((l) => l.col === c).sort((a, b) => a.y - b.y))
      if (f) ordered.push(f)
      top = bottom
    }

    // the same text drawn twice on the same spot (a second layer, fake bold) is one line
    for (let i = ordered.length - 1; i > 0; i--) {
      const l = ordered[i]
      if (ordered.slice(0, i).some((p) => p.text.trim() === l.text.trim() && Math.abs(p.y - l.y) < 2 && Math.abs(p.x0 - l.x0) < 2)) (flagLines([l], { duplicate: true }), ordered.splice(i, 1))
    }
    // the order a decision gives: its blocks in turn; what it leaves out follows. A picture is read before the first line after it.
    const decided = dec.order.get(src)
    if (decided) {
      const seq: PLine[] = []
      const wait: Float[] = []
      for (const e of decided) {
        if ('box' in e) {
          wait.push(...floats.filter((f) => f.page === page.index && f.pic && f.anchor === undefined && !wait.includes(f) && f.pic.parts.some((q) => centreIn((q.x0 + q.x1) / 2, (q.y0 + q.y1) / 2, e.box))))
          continue
        }
        const ls = e.lines.filter((l) => ordered.includes(l) && !seq.includes(l))
        if (!ls.length) continue
        for (const f of wait.splice(0)) f.anchor = ls[0]
        seq.push(...ls)
      }
      for (const f of wait) f.anchor = null
      seq.push(...ordered.filter((l) => !seq.includes(l)))
      ordered.splice(0, ordered.length, ...seq)
    }
    // verse: three or more short lines of one style, set one under the other with no paragraph gap, are a poem; its lines keep their breaks
    const verse = new Map<PLine, 'line' | 'stanza'>()
    const listLine = new Set<PLine>()
    const outlineLine = new Map<PLine, number>()
    {
      let run: PLine[] = []
      const endRun = () => {
        const closing = run.filter((x) => /[.!?]$/.test(x.text.trim())).length
        const isItalicCouplet =
          run.length === 2 &&
          closing <= 1 &&
          run[1].y - run[0].y <= lead * 1.45 &&
          run.every((x) => x.runs.length > 0 && x.runs.every((r) => r.italic || !r.text.trim())) &&
          run.every((x) => x.x0 - x.col >= step * 1.5)
        if ((run.length >= 3 && closing < run.length * 0.8) || isItalicCouplet) {
          // stepped outline: short lines whose x0 sit on a regular step grid (>=2 levels, not centred)
          const col = pageCol.get(run[0].page)
          const cm = col ? (col.L + col.R) / 2 : 0
          const centredRun = !!col && run.every((x) => Math.abs((x.x0 + x.x1) / 2 - cm) <= Math.max(8, x.size))
          const xs: number[] = []
          for (const x of run) {
            if (!xs.some((v) => Math.abs(v - x.x0) <= 5)) xs.push(x.x0)
          }
          xs.sort((a, b) => a - b)
          const diffs = xs.slice(1).map((v, k) => v - xs[k])
          const unit = diffs.length ? Math.min(...diffs) : 0
          const regularGrid =
            run.length >= 3 &&
            !centredRun &&
            xs.length >= 2 &&
            unit >= 10 &&
            run.filter((x) => /^[\p{Lu}\d(•▪]/u.test(x.text.trim())).length >= run.length * 0.7 &&
            xs.every((v) => Math.abs(((v - xs[0]) / unit) - Math.round((v - xs[0]) / unit)) <= 0.25)
          if (regularGrid) {
            for (const x of run) outlineLine.set(x, Math.min(6, Math.max(0, Math.round((x.x0 - xs[0]) / unit))))
          } else {
            // a run of names or terms (herbs, ingredients) is a list, not a poem
            const core = run.length >= 3 ? listCore(run) : []
            if (core.length >= 3 && looksLikeList(core)) core.forEach((x) => listLine.add(x))
            else run.forEach((x, j) => verse.set(x, j && x.y - run[j - 1].y > lead * 1.45 ? 'stanza' : 'line'))
          }
        }
        run = []
      }
      let before: PLine | undefined
      for (const x of ordered) {
        const a = run[run.length - 1]
        // the second half of a word broken at the end of the line above ("bur-" / "dens and …") finishes that line, it does not start a new one
        const finishesWord = !!before && before.page === x.page && /\p{L}[-‐‑­]$/u.test(before.text.trim()) && /^\p{Ll}/u.test(x.text.trim())
        before = x
        // text wrapped round a picture is short, but it is prose: a line that ends at a picture or starts after it is not verse
        const roundPicture = page.images.some((im) => x.y + x.size > im.y0 && x.y < im.y1 && (Math.abs(im.x0 - x.x1) < 45 || Math.abs(x.x0 - im.x1) < 45))
        const fits = (roleOf(x) === 'body' || roleOf(x) === 'text') && !tableAt.has(x) && !x.marker && !x.dropcap && !/^[•▪●◦■·]/.test(x.text.trim()) && x.x1 - x.x0 < measure * 0.78 && !roundPicture && !finishesWord
        if (fits && (!a || (a.page === x.page && a.col === x.col && roleOf(a) === roleOf(x) && Math.abs(a.size - x.size) < 0.3 && x.y > a.y && x.y - a.y <= lead * 3))) run.push(x)
        else (endRun(), fits && (run = [x]))
      }
      endRun()
    }
    // ---- feed the lines ----
    for (let i = 0; i < ordered.length; i++) {
      const l = ordered[i]
      armFloats(page.index, l.y, l)
      let r = roleOf(l)
      // a line set mostly in bold or italic in the body size, inside a sentence that runs on, belongs to the paragraph
      const open = para as Para | null
      const pl = open?.kind === 'body' ? open.last : undefined
      const nl = ordered[i + 1]
      if (pl && r !== 'body' && r !== 'caption' && r !== 'title' && pl.page === l.page && pl.col === l.col && Math.abs(l.size - pl.size) <= 0.5 && l.y - pl.y <= lead * 1.45 &&
        !/[.!?…:]["”’»)\]]*$/u.test(pl.text.trim()) && (/^\p{Ll}/u.test(l.text.trim()) || (!!nl && roleOf(nl) === 'body' && Math.abs(nl.size - l.size) <= 0.5 && /^\p{Ll}/u.test(nl.text.trim()))))
        r = 'body'
      // a stray symbol glyph before a title ("=Epilogue") is not part of it
      if ((r === 'title' || r === 'subhead') && /^\s*[=~#*]+(?=\p{L})/u.test(l.text) && l.runs.length) {
        l.text = l.text.replace(/^\s*[=~#*]+/, '')
        const r0 = l.runs.find((x) => x.text.trim())
        if (r0) r0.text = r0.text.replace(/^\s*[=~#*]+/, '')
      }
      const tbl = tableAt.get(l)
      if (tbl) {
        closePara()
        if (!cur) newSec('other', 'title')
        const lead = pending
        pending = ''
        cur!.blocks.push({ kind: 'raw', html: lead + renderTable(tbl) })
        continue
      }
      const text = titleCase(l.text.trim())
      // contents / index pages are rebuilt from their raw lines (chapter numbers there are just text)
      const startsSection = r === 'title' || ((r === 'subhead' || r === 'subhead2') && !!sectionTypeOf(text) && sectionTypeOf(text) !== cur?.type)
      if (tocLike(cur) && cur!.title.length && !startsSection && r !== 'chapter-number') {
        if (pending) (l.mark = pending), (pending = '')
        cur!.raw.push(l)
        continue
      }
      // "CHAPTER 2" set in the subhead face, directly above the chapter title, is the chapter's label. It is not a
      // subhead of the previous chapter (the contents match is what usually marks it chapter-number; this covers the miss).
      const nxt = ordered[i + 1]
      const labelBeforeTitle = (r === 'subhead' || r === 'subhead2' || r === 'text') && isLabelLine(l.text.trim()) && !PART_LABEL.test(l.text.trim())
        && !!nxt && nxt.page === l.page && nxt.y >= l.y - 2 && (roleOf(nxt) === 'title' || roleOf(nxt) === 'chapter-number')
      // a smaller line right under a chapter opener's title, before any text, is the chapter's subtitle, not a new chapter or a subhead
      if ((r === 'title' || r === 'subhead' || r === 'subhead2') && cur && (cur.type === 'chapter' || cur.number !== undefined) && cur.title.length && noText(cur) && !para && !sectionTypeOf(text) && (openerOnly.has(l.key) || (numberedSubs.has(l.key) && !SECNUM.test(l.text.trim())))) {
        const prev = ordered[i - 1]
        if (prev && prev.page === l.page && (roleOf(prev) === 'chapter-number' || roleOf(prev) === 'title' || cur.subtitle?.length) && l.y > prev.y
          && l.y - prev.y < Math.max(l.size, prev.size) * 2.2 && (l.size < prev.size * 0.8 || (!!cur.subtitle?.length && Math.abs(l.size - prev.size) < 0.5)) && !isLabelLine(l.text.trim())) {
          ;(cur.subtitle ??= []).push(segsOf(l))
          ;(cur.subtitleLines ??= []).push(l)
          continue
        }
      }
      // a chapter title set in the same display face as its number ("1." then "Estudo dos sistemas" / "partidários", all 24 pt)
      // is read as chapter-number too: once the opener has its number, a following wording line close below is its title, not a new chapter
      if (r === 'chapter-number' && cur && cur.number !== undefined && noText(cur) && !para && !isLabelLine(l.text.trim())) {
        const prev = ordered[i - 1]
        if (prev && prev.page === l.page && (roleOf(prev) === 'chapter-number' || roleOf(prev) === 'title') && l.y > prev.y && l.y - prev.y < l.size * 2.2) {
          cur.title.push(segsOf(l))
          ;(cur.headLines ??= []).push(l)
          continue
        }
      }
      if (r === 'chapter-number' || labelBeforeTitle) {
        const s = cur && cur.number === undefined && noText(cur) && cur.title.length && cur.firstPage === book.numbers[page.index] ? cur : newSec('chapter', 'title', book.numbers[page.index])
        // "Primera parte" / "Part One" opens a part; anything else ("Capítulo 1", "3") a chapter
        const kind = sectionTypeOf(l.text.trim())
        s.type = kind === 'part' || kind === 'appendix' ? kind : 'chapter'
        s.number = l.text.trim()
        ;(s.headLines ??= []).push(l)
        continue
      }
      if (r === 'title') {
        const prev = ordered[i - 1]
        if (cur && noText(cur) && !para && ((cur.number !== undefined && !cur.title.length) || (prev && roleOf(prev) === 'title' && l.y - prev.y < l.size * 2))) {
          cur.title.push(segsOf(l))
          ;(cur.headLines ??= []).push(l)
          continue
        }
        // a number alone in the title face ("8." above "Uma (re)leitura…") is the chapter's number: it opens a chapter, never a back-matter section
        if (/^(?:\d{1,3}|[ivxlc]{1,6})[.:)]?$/iu.test(l.text.trim())) {
          const s = newSec('chapter', 'title', book.numbers[page.index])
          s.number = l.text.trim()
          ;(s.headLines ??= []).push(l)
          continue
        }
        // a numbered title ("3. Relaciones intergubernamentales…") opens a chapter of an edited volume
        const s = newSec(sectionTypeOf(text) ?? (/^\d{1,3}[.)]\s+\p{L}/u.test(text.trim()) ? 'chapter' : 'other'), 'title', book.numbers[page.index])
        s.title.push(segsOf(l))
        ;(s.headLines ??= []).push(l)
        continue
      }
      if (r === 'subhead' || r === 'subhead2') {
        const t = sectionTypeOf(text)
        const prev = ordered[i - 1]
        const lastBlock = cur?.blocks[cur.blocks.length - 1]
        if (t && t !== 'chapter' && cur?.type !== t) {
          const s = newSec(t, r, book.numbers[page.index])
          s.title.push(segsOf(l))
          ;(s.headLines ??= []).push(l)
          continue
        }
        if (cur && noText(cur) && cur.headRole === r && cur.title.length && prev && roleOf(prev) === r && l.y - prev.y < l.size * 2) {
          cur.title.push(segsOf(l)) // two-line section heading
          ;(cur.headLines ??= []).push(l)
          continue
        }
        closePara()
        // subheads sit one level under the chapter heading (h1, or the chapter-title template's tag); a book with a single subhead style uses one level for it
        const tplTag = cur?.type === 'chapter' ? settings().markup['chapter-title']?.tag : undefined
        const base = tplTag && /^h[1-6]$/.test(tplTag) ? Number(tplTag[1]) : 1
        const h = `h${Math.min(6, base + (r === 'subhead' || !subheadStyleInBody || (maxSubheadSize > 0 && l.size >= maxSubheadSize - 0.5) ? 1 : 2))}`
        if (lastBlock?.kind === 'raw' && lastBlock.html.startsWith(`<${h}`) && prev && roleOf(prev) === r && l.y - prev.y < l.size * 2) {
          lastBlock.html = addDataB(mergeRuns(lastBlock.html.replace(`</${h}>`, ` ${segHtml(segsOf(l))}</${h}>`)), blockIds([l])) // two-line subhead
          continue
        }
        if (!cur) newSec('other', 'title')
        if (pending) (cur!.blocks.push({ kind: 'raw', html: pending }), (pending = ''))
        const shBase = r === 'subhead' ? 'subhead' : 'subhead1'
        const shDef = r === 'subhead' ? (typo.subhead ?? 'left') : (typo.subhead2 ?? typo.subhead ?? 'left')
        const shMeas = blockAlignOf([l])
        const shAl = shMeas && shMeas !== shDef && (shMeas === 'center' || shMeas === 'right' || shMeas === 'left') ? ` al-${shMeas}` : ''
        cur!.blocks.push({ kind: 'raw', html: `<${h} class="${shBase}${shAl}"${dataB(blockIds([l]))}>${segHtml(segsOf(l))}</${h}>` })
        continue
      }
      if (!cur) newSec('other', 'title')
      if (tocLike(cur)) {
        if (pending) (l.mark = pending), (pending = '')
        cur!.raw.push(l)
        continue
      }
      // a stepped outline: nested unbulleted list, one item per line
      if (outlineLine.has(l) && !['toc', 'index', 'list', 'bibliography', 'glossary', 'copyright'].includes(cur!.type)) {
        closePara()
        para = { kind: 'li', listKind: 'outline', level: outlineLine.get(l)!, first: 'flush', segs: [], lastPage: l.page, bx: l.x0 }
        appendLine(l, para)
        continue
      }
      // a list of names or terms: one item a line (unbulleted unless print drew a bullet)
      if (listLine.has(l) && !['toc', 'index', 'list', 'bibliography', 'glossary', 'copyright'].includes(cur!.type)) {
        closePara()
        para = { kind: 'li', listKind: 'outline', level: 0, first: 'flush', segs: [], lastPage: l.page, bx: l.x0 }
        appendLine(l, para)
        continue
      }
      // a poem: the lines of a stanza end in <br/>, a gap of a paragraph starts the next stanza
      if (verse.has(l) && !['toc', 'index', 'list', 'bibliography', 'glossary', 'copyright'].includes(cur!.type)) {
        if (para?.kind === 'verse' && verse.get(l) !== 'stanza') para.segs.push({ t: '<br/>', raw: true })
        else (closePara(), (para = { kind: 'verse', first: 'flush', segs: [], lastPage: l.page }))
        const v: Para = para!
        if (pending) (v.segs.push({ t: pending, raw: true }), (pending = ''))
        v.segs.push(...segsOf(l))
        v.last = l
        v.lastPage = l.page
        ;(v.ls ??= []).push(l)
        continue
      }
      // ---- paragraph logic ----
      const prev: PLine | undefined = (para as Para | null)?.last
      const k = kindOf(l)
      // list items: a bullet or numbered marker starts an item, its wrapped lines are set deeper than the marker; anything else ends the list
      if (r === 'body' && /^[•▪●◦■·]\s*\S/.test(l.text.trim())) {
        closePara()
        para = { kind: 'li', listKind: 'bull', first: k, segs: [], lastPage: l.page, bx: l.x0 }
        appendLine(l, para)
        const first = para.segs.find((x) => !x.raw && x.t.trim())
        if (first) first.t = first.t.replace(/^\s*[•▪●◦■·]\s*/, '')
        continue
      }
      const isParenNum = /^\(\d{1,3}\)\s+\S/.test(l.text.trim())
      const isDotNum = /^\d{1,3}[.)]\s+\S/.test(l.text.trim()) && l.runs.length >= 2 && l.runs[1].x0 - l.runs[0].x1 > l.size * 0.7
      if ((r === 'body' || r === 'text') && (isParenNum || isDotNum) && !['toc', 'index', 'bibliography', 'copyright'].includes(cur!.type)) {
        closePara()
        para = { kind: 'li', listKind: 'ol', first: k, segs: [], lastPage: l.page, bx: l.x0 }
        appendLine(l, para)
        continue
      }
      if (para?.kind === 'li' && (r === 'body' || r === 'text')) {
        if (para.listKind !== 'outline' && prev && prev.page === l.page && prev.col === l.col && l.x0 > (para.bx ?? 0) + 4 && l.y - prev.y < lead * 1.6) {
          appendLine(l, para)
          continue
        }
        closePara()
      }
      const next = ordered.slice(i + 1).find((x) => roleOf(x) === r)
      const nk = next && !/^[•▪●◦■·]\s*\S/.test(next.text.trim()) ? kindOf(next) : 'flush' // a list item is not the second line of an extract
      const sameFlow: boolean = !!prev && prev.page === l.page && prev.col === l.col
      const ornBetween = sameFlow && bodyOrns.some((o) => o.y0 > prev!.y && o.y1 < l.y + l.size)
      const gap = sameFlow && (l.y - prev!.y > lead * 1.45 || ornBetween)
      const kind: Para['kind'] = r === 'caption' ? 'caption' : cur!.type === 'bibliography' ? 'hang' : r === 'body' ? 'body' : 'text'
      let start = !para || gap || (kind === 'caption' && l.marker) || (para.kind !== kind && !(para.kind === 'extract' && (kind === 'body' || kind === 'text')))
      let asExtract = false
      let cont = false
      let hangCont = false
      // a flush-left paragraph ends on a short line that closes a sentence (bios, lists)
      // the right edge of the text here: beside a picture the measure is narrower than the column's widest line, so look at prev and the three lines above it (the line below may already be past the picture)
      const colAll = ordered.filter((x) => x.col === (prev?.col ?? l.col) && roleOf(x) === r)
      const nearPrev = prev ? colAll.filter((x) => x.page === prev.page && x.y <= prev.y && prev.y - x.y <= lead * 3) : []
      const colRight = nearPrev.length ? Math.max(...nearPrev.map((x) => x.x1)) : Math.max(...colAll.map((x) => x.x1))
      const shortEnd = !!prev && prev.x1 - prev.col < (colRight - prev.col) * 0.72 && /[.!?:)’”]$/.test(prev.text.trim()) && /^[\p{Lu}‘“(]/u.test(l.text.trim())
      // inset block (quote/epigraph): smaller than body while inset from left, or inset from both left and right by >=1 em
      const isInsetLine = (x: PLine): boolean => {
        const col = pageCol.get(x.page)
        const cR = col?.R ?? colRight
        const offL = x.x0 - x.col
        if (offL < step * 0.5) return false
        return x.size <= book.bodySize - 0.5 || cR - x.x1 >= x.size
      }
      const sameInsetPair = (a: PLine, b: PLine | undefined): boolean =>
        !!b && isInsetLine(a) && isInsetLine(b) && b.page === a.page && b.y - a.y <= lead * 1.6 &&
        (Math.abs(a.x0 - b.x0) < 2 || (a.x0 > b.x0 && a.x0 - b.x0 <= a.size * 2))
      // epigraph + attribution: split when an all-italic line is followed by a non-italic line in a different size or shifted right
      const prevAllIt = !!prev && prev.runs.length > 0 && prev.runs.every((x) => x.italic || !x.text.trim())
      const curAllIt = l.runs.length > 0 && l.runs.every((x) => x.italic || !x.text.trim())
      if (!start && para && prev && sameFlow && prevAllIt && !curAllIt && (Math.abs(l.size - prev.size) >= 0.6 || l.x0 - prev.x0 > l.size * 2)) start = true
      // the first line of a page under a full-width box, after a paragraph that ended its sentence on the page before: a new paragraph (the box goes between)
      let boxFirst = false
      if (!start && para && prev && prev.page !== l.page && /[.!?…:]["”’»)]*$/u.test(prev.text.trim()) && /^[\p{Lu}“‘"(]/u.test(l.text.trim()) &&
        floats.some((f) => f.page === page.index && f.box && f.box.y1 <= l.y + 2 && f.box.w >= measure * 0.6)) (start = true), (boxFirst = true)
      if (!start && para && shortEnd && (k === 'flush' || para.kind === 'extract') && para.kind !== 'hang') (start = true), (asExtract = para.kind === 'extract'), (cont = para.kind === 'extract')
      else if (!start && para) {
        if (kind === 'hang') start = k === 'flush'
        else if ((para.kind === 'body' || para.kind === 'text') && prev && Math.abs(l.x0 - prev.x0) < 2 && k !== 'flush') {
          // same left edge as the line above: text wrapped around a drop cap or picture, not an indent
        } else if (para.kind === 'body') {
          // a hanging-indent run anywhere (references in a chapter): a flush line, then turnovers set in under it
          // a normal indented first line is followed, on the same page, by a flush line that goes on with its sentence;
          // a turnover by another set-in line, or it closes its entry and the next entry starts flush in a capital
          const url = (x: PLine) => /(?:https?:|www\.|\.(?:com|org|net|edu|gob|gov)\b)\S*$|\S\/$/.test(x.text.trim())
          const ends = (x: PLine) => /[.!?…)\]]["”’»]*$/u.test(x.text.trim()) || url(x)
          const below = ordered.slice(i + 1).find((x) => x.col === l.col && roleOf(x) === r && x.y - l.y > 0 && x.y - l.y <= lead * 1.45)
          const backFlush = !!below && !!prev && Math.abs(below.x0 - prev.x0) < 2 && Math.abs(below.x0 - l.x0) >= 2
          const boldLead = !!para.ls?.[0]?.runs[0]?.bold
          const turnover = para.first === 'flush' && !!prev && sameFlow && prev.x1 - prev.col >= (colRight - prev.col) * (boldLead ? 0.72 : 0.85) && !/[.!?…:]["”’»)\]]*$/u.test(prev.text.trim()) &&
            (!backFlush || (ends(l) && /^[\p{Lu}(“‘"]/u.test(below!.text.trim())))
          const hangBase = para.ls && para.ls.length > 1 ? Math.min(...para.ls.slice(1).map((x) => x.x0)) : l.col + step
          // a new entry never starts in the middle of a word
          if (para.hang && k === 'flush') start = !!prev && (url(prev) || !/\p{L}[-‐\u00AD]$/u.test(prev.text.trim())) && !/^\p{Ll}/u.test(l.text.trim())
          else if (para.hang && !!prev && /[.!?…:]["”’»)\]]*$/u.test(prev.text.trim()) && l.x0 >= hangBase + l.size * 0.75) (start = true), (hangCont = true)
          else if ((k === 'step' || k === 'step2') && (para.hang || turnover)) para.hang = true
          else if (k === 'step' || k === 'step2') {
            start = true
            asExtract = (k === 'step' && nk !== 'flush') || sameInsetPair(l, next)
          }
        } else if (para.kind === 'extract') {
          const exBase = para.ls?.length ? Math.min(...para.ls.map((x) => x.x0)) : l.col
          if (k === 'flush' && !isInsetLine(l)) start = true
          else if (l.x0 >= exBase + l.size * 0.75 && (!prev || /[.!?…:]["”’»)\]]*$/u.test(prev.text.trim()) || k === 'step2')) (start = true), (asExtract = true), (cont = true)
        } else if (para.kind === 'text' && k === 'step') start = true
      } else if (start && (kind === 'body' || kind === 'text')) {
        asExtract = (k === 'step' && nk === 'step') || sameInsetPair(l, next)
      }
      // a decision: the second part of a split starts a block of its own, a merged part goes on with the paragraph, a continued block with the one it continues
      const goesOn = dec.from.get(l)
      if (dec.start.has(l)) start = true
      else if (para && dec.join.has(l)) start = false
      else if (goesOn && para?.ls?.some((x) => goesOn.includes(x))) start = false
      else if (goesOn) dec.refused.push(`page ${src}: continues: the paragraph it goes on from is not open`)
      // never split a paragraph in the middle of a line-end hyphenated word
      if (start && para && prev && /\p{L}[-\u2010\u2011\u00AD]$/u.test(prev.text.trim()) && /^\p{Ll}/u.test(l.text.trim()) && !dec.start.has(l)) {
        start = false
      }
      if (start) {
        const spaceBefore: boolean = !!prev && sameFlow && l.y - prev.y >= lead * 1.8 && (kind === 'body' || kind === 'text' || kind === 'hang')
        closePara()
        // the box that sits above this line goes in before the paragraph that starts under it
        if (boxFirst && cur) {
          const above = floats.filter((f) => f.page === page.index && f.box && f.box.y1 <= l.y + 2)
          for (const f of above) cur.blocks.push({ kind: 'raw', html: f.html })
          floats = floats.filter((f) => !above.includes(f))
        }
        para = { kind: asExtract ? 'extract' : kind, first: k, segs: [], lastPage: l.page, cont, ...(spaceBefore ? { spaceBefore: true } : {}), ...(hangCont ? { hang: true, hangCont: true } : {}) }
      }
      appendLine(l, para!)
    }
    armFloats(page.index, Infinity)
  }
  closePara()
  flushFloats(Infinity)
  // a chapter cut in two at its opener ("CHAPTER 1" | title + body) becomes one chapter
  secs.splice(0, secs.length, ...mergeOpeners(mergeLabelSections(secs, (x) => titleCase(x.title.map(plain).join(' '))), (x) => titleCase(x.title.map(plain).join(' '))).map((x) => x as PSec))
  for (const s of secs as (PSec & { numberAsTitle?: string })[]) if (s.numberAsTitle) (s.title.unshift([{ t: s.numberAsTitle }]), delete s.numberAsTitle)

  // ---------------------------------------------------------------- front matter pages
  const front: PSec[] = []
  let halfDone = false
  let fm = 0
  for (const idx of book.front) {
    if (idx === book.imprintPage) continue // the imprint page becomes the copyright page below
    const p = book.pages[idx]
    const mk = marker(idx)
    if (p.lines.length) {
      // analyze found the half-title (the title alone) and the full title page (the author's name); a PDF with only one of them keeps the old reading
      const known = book.titlePage !== undefined || book.halfTitle !== undefined
      const author = meta.authors && p.lines.some((l) => l.text.toLowerCase().includes(meta.authors.toLowerCase()))
      // with the title page known, another front page (a series page, the publisher's blurb, a second title page) is front matter, not one
      // more "Title page" in the menu
      if (known && book.titlePage !== undefined && idx !== book.titlePage && idx !== book.halfTitle) {
        const stem = fm++ ? `fm${fm - 1}` : 'fm'
        front.push({ type: 'other', stem, title: [], headRole: 'title', blocks: frontHtml(p.lines, mk).map((html) => ({ kind: 'raw' as const, html })), raw: [], nav: L.front })
        continue
      }
      // no title page was found and this page is running text (blurbs, a dedication): kept as the print sets it, not made a title page
      if (!known && !isTitleLike(p.lines)) {
        const stem = fm++ ? `fm${fm - 1}` : 'fm'
        front.push({ type: 'other', stem, title: [], headRole: 'title', blocks: frontHtml(p.lines, mk).map((html) => ({ kind: 'raw' as const, html })), raw: [], nav: L.front })
        continue
      }
      const type: SectionType = known ? (idx === book.halfTitle ? 'halftitle' : 'title') : !halfDone && !author ? 'halftitle' : 'title'
      if (type === 'halftitle') halfDone = true
      // the known title page owns "title". An earlier page that is also typed title (a series page) must not take that
      // stem: both became title.xhtml, the second write dropped the first, and the contents still linked to its anchor.
      const used = new Set(front.map((f) => f.stem))
      let stem: string
      if (type === 'title') {
        if (known && book.titlePage !== undefined && idx !== book.titlePage) used.add('title')
        if (!used.has('title')) stem = 'title'
        else {
          let n = 2
          while (used.has(`title${n}`)) n++
          stem = `title${n}`
        }
      } else {
        const nSame = front.filter((f) => f.type === type).length
        stem = nSame ? `${type}${nSame + 1}` : type
      }
      if (settings().titlePageAs === 'text') {
        // a line set twice at the same spot on a designed page (one copy hidden under a panel, "NÃO-ficção · política") is read once: the copy drawn last, on top
        // (never drop a distinct line elsewhere on the page, such as "WITH" in a subtitle and "with" between two authors)
        const once = (ls: typeof p.lines) => ls.filter((l, i) => {
          const dup = ls.slice(i + 1).some((m) =>
            Math.abs(m.y - l.y) < Math.max(m.size, l.size) * 1.5 &&
            Math.abs(m.x0 - l.x0) < Math.max(m.size, l.size) * 2 &&
            m.text.toLowerCase().replace(/[\s\u00ad\u2010-\u2011-]+/g, '') === l.text.toLowerCase().replace(/[\s\u00ad\u2010-\u2011-]+/g, ''))
          if (dup) flagLines([l], { duplicate: true })
          return !dup
        })
        // the artwork of a designed title page (vector panels, an ornament, publisher logo) sits in reading order by y, sized relative to the text column
        const art: { y0: number; y1: number; width: number; html: (wPct: number, mtEm: number) => string }[] = []
        const pageTextLower = p.lines.map((l) => l.text).join(' ').toLowerCase()
        const pubName = meta.publisher.trim()
        let pubLogoUsed = !pubName || pageTextLower.includes(pubName.toLowerCase())
        let pageFramePath: string | undefined
        for (const [k, im] of p.images.filter((x) => x.jpeg).entries()) {
          const path = `images/${stem}-${k + 1}.jpg`
          images.push({ path, data: im.jpeg! })
          // a full-page botanical/decorative frame on a text title page sits behind the text via CSS background-image
          if (type === 'title' && !pageFramePath && (im.x1 - im.x0) * (im.y1 - im.y0) >= p.width * p.height * 0.65) {
            pageFramePath = path
            pictures.push({ path, alt: '', caption: '', decorative: true, longDesc: '', source: 'spec', approved: true })
            continue
          }
          const isVectorLogo = type === 'title' && im.id.startsWith('vector-') && im.y0 > p.height * 0.5 && !pubLogoUsed
          let choice: AltChoice
          if (isVectorLogo && !input.alt?.[path]) {
            pubLogoUsed = true
            choice = { alt: pubName, decorative: false, longDesc: '', source: 'spec', approved: true }
          } else {
            choice = pdfPictureAlt({
              name: path, typed: input.alt?.[path], pictures: input.pictures, ai: input.ai?.[path], jpeg: im.jpeg, width: im.x1 - im.x0, height: im.y1 - im.y0, page: p,
            })
          }
          pictures.push({ path, alt: choice.alt, caption: '', decorative: choice.decorative, longDesc: choice.longDesc, source: choice.source, approved: choice.approved })
          const { img, extra } = pdfImgHtml(path, choice, '', meta.language)
          const f = figureWrap('img_cont')
          art.push({
            y0: im.y0, y1: im.y1, width: Math.max(1, im.x1 - im.x0),
            html: (wPct, mtEm) => {
              const sizedImg = img.replace('<img ', `<img style="width:${wPct}%;height:auto;" `)
              const styledOpen = f.open.replace('<figure ', `<figure style="margin-top:${mtEm}em;margin-bottom:0;" `)
              return `${styledOpen}\n<p class="image_Container">${sizedImg}</p>${extra}\n${f.close}`
            },
          })
        }
        // Recover meaningful vector artwork on the title page (e.g. publisher logo) as a real <img> at print size/position
        if (type === 'title' && p.drawings?.length && book.doc) {
          const vx0 = p.xOrigin ?? 0
          const regions = detectVectorRegions(
            p.drawings,
            p.lines.map((l) => ({ x0: l.x0, y0: l.y, x1: l.x1, y1: l.y + l.size })),
            p.images,
            p.width,
            p.height,
            { vx0, isTitlePage: true },
          ).filter((r) => r.kind === 'meaningful')
          if (regions.length) {
            const pdfPage = await book.doc.getPage((p.src ?? idx) + 1)
            const pageTextLower = p.lines.map((l) => l.text).join(' ').toLowerCase()
            const pubName = meta.publisher.trim()
            const usePubAlt = !!pubName && !pageTextLower.includes(pubName.toLowerCase())
            for (const [k, reg] of regions.entries()) {
              const pad = 4
              const rect = {
                x0: Math.max(0, reg.x0 - vx0 - pad),
                y0: Math.max(0, reg.y0 - pad),
                x1: Math.min(p.width, reg.x1 - vx0 + pad),
                y1: Math.min(p.height, reg.y1 + pad),
              }
              const png = await raster.page(pdfPage, Math.max(120, Math.round((rect.y1 - rect.y0) * 2.5)), rect, 'png')
              const path = `images/${stem}-logo${k ? `-${k + 1}` : ''}.png`
              images.push({ path, data: png })
              const altText = input.alt?.[path] ?? (usePubAlt && k === 0 ? pubName : '')
              const choice: AltChoice = altText
                ? { alt: altText, decorative: false, longDesc: '', source: input.alt?.[path] ? 'typed' : 'spec', approved: true }
                : pdfPictureAlt({ name: path, typed: input.alt?.[path], pictures: input.pictures, ai: input.ai?.[path], width: reg.x1 - reg.x0, height: reg.y1 - reg.y0, page: p })
              pictures.push({ path, alt: choice.alt, caption: '', decorative: choice.decorative, longDesc: choice.longDesc, source: choice.source, approved: choice.approved })
              const { img, extra } = pdfImgHtml(path, choice, '', meta.language)
              const f = figureWrap('img_cont')
              art.push({
                y0: reg.y0, y1: reg.y1, width: Math.max(1, reg.x1 - reg.x0),
                html: (wPct, mtEm) => {
                  const sizedImg = img.replace('<img ', `<img style="width:${wPct}%;height:auto;" `)
                  const styledOpen = f.open.replace('<figure ', `<figure style="margin-top:${mtEm}em;margin-bottom:0;" `)
                  return `${styledOpen}\n<p class="image_Container">${sizedImg}</p>${extra}\n${f.close}`
                },
              })
            }
            pdfPage.cleanup()
          }
        }
        if (type === 'title' && !pageFramePath && !titleFrame && p.masks?.[0]) {
          const mask = p.masks[0]
          let png = mask.png
          let slices = mask.slices ?? null
          if (!png && mask.id && book.doc) {
            try {
              const pdfPage = await book.doc.getPage((p.src ?? idx) + 1)
              await pdfPage.getOperatorList()
              const dec = await decodeFrameMask((await imageObject(pdfPage, mask.id)) as Parameters<typeof decodeFrameMask>[0], mask, raster)
              pdfPage.cleanup()
              if (dec) (png = dec.png), (slices = dec.slices)
            } catch {
              // leave title plain if mask cannot be decoded
            }
          }
          if (png) {
            if (slices) {
              titleFrame = slices
              images.push({ path: 'images/title-border-top.png', data: slices.top.png })
              images.push({ path: 'images/title-border-mid.png', data: slices.mid.png })
              images.push({ path: 'images/title-border-bottom.png', data: slices.bottom.png })
            } else {
              pageFramePath = 'images/title-border.png'
              images.push({ path: pageFramePath, data: png })
            }
          }
        }
        const titleBlocks = titleText(once(p.lines), mk, p.width, art)
        const wrappedTitle = titleFrame
          ? [`<div class="title-frame">\n${titleBlocks.join('\n')}\n</div>`]
          : pageFramePath
            ? [`<div class="title-frame" style="background-image:url(${pageFramePath});">\n${titleBlocks.join('\n')}\n</div>`]
            : titleBlocks
        front.push({ type, stem, title: [], headRole: 'title', blocks: wrappedTitle.map((html) => ({ kind: 'raw' as const, html })), raw: [], nav: type === 'halftitle' ? L.halftitle : L.title })
        continue
      }
      flagLines(p.lines, { titlePicture: true })
      const page = await book.doc.getPage(idx + 1)
      const jpg = await raster.page(page, 1200)
      page.cleanup()
      const path = `images/${stem}.jpg`
      images.push({ path, data: jpg })
      const alt = p.lines.map((l) => l.text.trim()).join(' ').replace(/\s+/g, ' ')
      front.push({ type, stem, title: [], headRole: 'title', blocks: [{ kind: 'raw', html: `<p class="cover">${mk}<img alt="${esc(alt)}" class="cv" src="${path}"/></p>` }], raw: [], nav: type === 'halftitle' ? L.halftitle : L.title })
    } else {
      const im = [...p.images].filter((x) => x.jpeg).sort((a, b) => (b.x1 - b.x0) * (b.y1 - b.y0) - (a.x1 - a.x0) * (a.y1 - a.y0))[0]
      if (!im) continue
      const path = `images/pg-${printNo(idx)}.jpg`
      images.push({ path, data: im.jpeg! })
      const choice = pdfPictureAlt({
        name: path, typed: input.alt?.[path], pictures: input.pictures, ai: input.ai?.[path], jpeg: im.jpeg, width: im.x1 - im.x0, height: im.y1 - im.y0, page: p,
      })
      pictures.push({ path, alt: choice.alt, caption: '', decorative: choice.decorative, longDesc: choice.longDesc, source: choice.source, approved: choice.approved })
      const { img, extra } = pdfImgHtml(path, choice, 'cv', meta.language)
      const f = figureWrap('img_cont')
      front.push({ type: 'other', stem: fm++ ? `fm${fm - 1}` : 'fm', title: [], headRole: 'title', blocks: [{ kind: 'raw', html: `${f.open}\n<p class="image_Container">${mk}${img}</p>${extra}\n${f.close}` }], raw: [], nav: '' })
    }
  }
  // praise/front-matter pages that split mid-sentence across a page break stay in one file with the paragraph joined
  for (let fi = 1; fi < front.length; ) {
    const a = front[fi - 1]
    const b = front[fi]
    const aLast = a.blocks[a.blocks.length - 1]
    const bFirst = b.blocks[0]
    if (a.type === 'other' && b.type === 'other' && aLast?.kind === 'raw' && bFirst?.kind === 'raw') {
      const am = aLast.html.match(/^(<p class="fm-[^"]*"[^>]*>)([\s\S]+)<\/p>$/)
      const bm = bFirst.html.match(/^((?:<span[^>]*epub:type="pagebreak"[^>]*\/>)*)(<p class="fm-[^"]*"[^>]*>)([\s\S]+)<\/p>$/)
      const aPlain = am ? am[2].replace(/<[^>]+>/g, '').trim() : ''
      const bPlain = bm ? bm[3].replace(/<[^>]+>/g, '').trim() : ''
      if (am && bm && aPlain && !/[.!?…”’")\]]$/.test(aPlain) && /^\p{Ll}/u.test(bPlain)) {
        const dbA = am[1].match(/ data-b="([^"]+)"/)?.[1]
        const dbB = bm[2].match(/ data-b="([^"]+)"/)?.[1]
        const openTag = dbA && dbB ? am[1].replace(/ data-b="[^"]+"/, ` data-b="${dbA} ${dbB}"`) : !dbA && dbB ? am[1].replace(/>$/, ` data-b="${dbB}">`) : am[1]
        aLast.html = `${openTag}${am[2]} ${bm[1]}${bm[3]}</p>`
        a.blocks.push(...b.blocks.slice(1))
        front.splice(fi, 1)
        continue
      }
    }
    fi++
  }

  // ---------------------------------------------------------------- copyright page
  const imprintLines = book.imprintPage !== undefined ? book.pages[book.imprintPage].lines.filter((l) => l.imprint).sort((a, b) => a.y - b.y) : []
  let copyright: PSec | undefined
  if (imprintLines.length) {
    const right = Math.max(...imprintLines.map((l) => l.x1))
    const left = Math.min(...imprintLines.map((l) => l.x0))
    const paras: (ImprintPara & { lines: PLine[] })[] = []
    let prev: PLine | undefined
    let segs: Seg[] = []
    let gapBefore = false
    const col = textColumn(imprintLines)
    let parLines: PLine[] = []
    const flush = () => {
      if (segs.length) paras.push({ html: segHtml(segs), text: plain(segs), gap: gapBefore, align: paragraphAlign(parLines, col.L, col.R, parLines[0]?.size ?? 10) ?? 'left', lines: parLines.slice() })
      segs = []
      parLines = []
    }
    for (const l of imprintLines) {
      // a font without a © glyph map prints it as a lone "c" ("c 2026 A. Author"): the sign is put back
      if (/^\s*[cC]\s+(?:(?:19|20)\d{2}\b|\p{Lu}\p{Ll}+\s+\p{Lu})/u.test(l.text)) {
        const r0 = l.runs.find((r) => r.text.trim())
        if (r0) (r0.text = r0.text.replace(/^(\s*)[cC](?=\s)/, '$1©')), (l.text = l.text.replace(/^(\s*)[cC](?=\s)/, '$1©'))
      }
      const gap = !!prev && l.y - prev.y > (prev.size + 3) * 1.45
      const shortPrev = !!prev && prev.x1 - left < (right - left) * 0.8
      if (!prev || gap || shortPrev) {
        flush()
        gapBefore = gap || !prev
      } else segs.push({ t: ' ' })
      segs.push(...segsOf(l))
      parLines.push(l)
      prev = l
    }
    flush()
    const year = paras.map((p) => p.text).join(' ').match(/\b(19|20)\d{2}\b/)?.[0] ?? String(new Date().getFullYear())
    const res = transformImprint(paras, { eisbn: meta.eisbn, eisbnLabel: meta.language.startsWith('en') ? undefined : L.eisbn, rules: input.rules, author: meta.authors, year, esc })
    for (const r of res.removed) review.push({ level: 'info', msg: `Removed print-only imprint line: "${r}"`, where: 'copyright.xhtml' })
    dropped.push(...res.removed, res.isbnReplaced ?? '', ...res.isbnMerged, ...(input.rules.rightsStatement ? paras.filter((p) => PRINT_RIGHTS.test(p.text)).map((p) => p.text) : []))
    if (res.isbnReplaced) review.push({ level: 'info', msg: `Print ISBN line "${res.isbnReplaced}" replaced by the e-book ISBN.`, where: 'copyright.xhtml' })
    const imprintSrc = new Map<string, PLine[][]>()
    for (const p of paras) {
      const got = imprintSrc.get(p.html) ?? []
      got.push(p.lines)
      imprintSrc.set(p.html, got)
    }
    const imprintKept = new Set<PLine[]>()
    const blockLines: (PLine[] | undefined)[] = []
    copyright = {
      type: 'copyright', stem: 'copyright', title: [], headRole: 'title', raw: [], nav: L.copyright,
      // each paragraph as the print sets it (only where the setting is "as the printed page")
      blocks: res.paras.map((p) => {
        const ls = imprintSrc.get(p.html)?.shift()
        if (ls) imprintKept.add(ls)
        blockLines.push(ls)
        const cls = `${p.cls === 'first' ? 'copyr-top' : p.cls === 'spaced' ? 'copyr2' : 'copyr1'}${p.align && settings().copyrightAlign === 'print' ? ` al-${p.align}` : ''}`
        return { kind: 'p' as const, cls, html: p.html, ...(ls?.length ? { b: blockIds(ls) } : {}) }
      }),
    }
    const impPage = book.pages[book.imprintPage!]
    if (impPage && copyright.blocks.length) {
      const graphics: { y0: number; y1: number; width: number; height: number; data: Uint8Array; ext: string }[] = []
      for (const m of impPage.maskGraphics ?? []) {
        let png = m.png
        if (!png && m.id && book.doc) {
          try {
            const pdfPage = await book.doc.getPage((impPage.src ?? book.imprintPage!) + 1)
            await pdfPage.getOperatorList()
            const dec = await decodeFrameMask((await imageObject(pdfPage, m.id)) as Parameters<typeof decodeFrameMask>[0], m, raster, 400)
            pdfPage.cleanup()
            if (dec) png = dec.png
          } catch {
            // ignore mask decode failures on copyright page
          }
        }
        if (png) graphics.push({ y0: m.y0, y1: m.y1, width: m.x1 - m.x0, height: m.y1 - m.y0, data: png, ext: 'png' })
      }
      for (const im of impPage.images) {
        if (!im.jpeg || (im.x1 - im.x0) * (im.y1 - im.y0) >= impPage.width * impPage.height * 0.5) continue
        graphics.push({ y0: im.y0, y1: im.y1, width: im.x1 - im.x0, height: im.y1 - im.y0, data: im.jpeg, ext: 'jpg' })
      }
      if (graphics.length) {
        const inserts: { idx: number; html: string }[] = []
        for (const [k, g] of graphics.entries()) {
          const path = `images/copyr-${k + 1}.${g.ext}`
          images.push({ path, data: g.data })
          const midY = (g.y0 + g.y1) / 2
          let bestIdx = copyright.blocks.length - 1
          let bestDist = Infinity
          for (let bi = 0; bi < copyright.blocks.length; bi++) {
            const ls = blockLines[bi]
            if (!ls?.length) continue
            const by0 = Math.min(...ls.map((l) => l.y))
            const by1 = Math.max(...ls.map((l) => l.y + l.size))
            if (g.y1 >= by0 - 12 && g.y0 <= by1 + 12) { bestIdx = bi; bestDist = 0; break }
            const d = Math.abs(midY - (by0 + by1) / 2)
            if (d < bestDist) { bestDist = d; bestIdx = bi }
          }
          const nearText = (blockLines[bestIdx]?.map((l) => l.text).join(' ') ?? '').toLowerCase()
          const choice: AltChoice = /\bqr\s*code\b/i.test(nearText) && !input.alt?.[path]
            ? { alt: 'QR code', decorative: false, longDesc: '', source: 'spec', approved: true }
            : pdfPictureAlt({ name: path, typed: input.alt?.[path], pictures: input.pictures, ai: input.ai?.[path], width: g.width, height: g.height, page: impPage })
          pictures.push({ path, alt: choice.alt, caption: '', decorative: choice.decorative, longDesc: choice.longDesc, source: choice.source, approved: choice.approved })
          const { img, extra } = pdfImgHtml(path, choice, '', meta.language)
          inserts.push({ idx: bestIdx, html: `<figure class="float-left copyr-img">\n<p class="image_Container">${img}</p>${extra}\n</figure>` })
        }
        inserts.sort((a, b) => b.idx - a.idx)
        for (const ins of inserts) copyright.blocks.splice(ins.idx, 0, { kind: 'raw', html: ins.html })
      }
    }
    for (const p of paras) if (!imprintKept.has(p.lines)) flagLines(p.lines, { imprintRemoved: true })
    copyright.lead = marker(book.imprintPage!)
    if (book.imprintPage !== undefined && book.imprintPage < book.pages.length - 3) front.push(copyright)
  } else review.push({ level: 'warn', msg: 'No imprint (ISBN / copyright lines) found in the PDF — the EPUB has no copyright page.' })
  const all = [...front, ...secs, ...(copyright && !front.includes(copyright) ? [copyright] : [])]
  // the publisher's own last page (advertising for other titles) is print promotion, not part of the book
  const tail = all[all.length - 1]
  if (tail && tail.type === 'other' && all.length > 4 && all.slice(0, -1).some((x) => x.type === 'about' || x.type === 'bibliography' || x.type === 'index' || x.type === 'glossary')) {
    const said = [...tail.title.map(plain), ...tail.blocks.map((x) => x.html.replace(/<[^>]+>/g, ' ')), ...tail.raw.map((l) => l.text)].join(' ').replace(/\s+/g, ' ').trim()
    if (said.split(' ').length < 90 && /www\.|https?:|@|tel[.:é]|visit[ae]?|m[áa]s informaci[óo]n|more information|newsletter|suscr[ií]b|subscribe|s[íi]guenos|follow us/i.test(said)) {
      all.pop()
      dropped.push(said)
      const takeIds = (b?: string) => { for (const id of (b ?? '').split(/\s+/)) flag(id, { publisherAd: true }) }
      for (const bl of tail.blocks) {
        takeIds(bl.b)
        for (const m of bl.html.matchAll(/data-b="([^"]*)"/g)) takeIds(m[1])
      }
      flagLines([...(tail.headLines ?? []), ...(tail.subtitleLines ?? []), ...tail.raw], { publisherAd: true })
      const adLabels = new Set<string>()
      for (const m of (tail.lead ?? '').matchAll(/id="page-([^"]+)"/g)) adLabels.add(m[1])
      for (const bl of tail.blocks) for (const m of bl.html.matchAll(/id="page-([^"]+)"/g)) adLabels.add(m[1])
      for (let i = 0; i < book.pages.length; i++) if (adLabels.has(printNo(i))) flagLines(book.pages[i].lines, { publisherAd: true })
      review.push({ level: 'info', msg: `Left out the publisher’s last page (“${said.slice(0, 70)}…”): advertising for other titles, not part of the book.` })
    }
  }

  // ---------------------------------------------------------------- names and labels
  let chapterNo = 0
  let lastPart: PSec | undefined
  const counters = new Map<string, number>()
  const sentence = (t: string) => (t ? t.charAt(0).toLocaleUpperCase() + t.slice(1).toLocaleLowerCase() : t)
  for (const s of all) {
    if (s.stem) continue
    if (s.type === 'chapter') s.stem = `chapter${String(++chapterNo).padStart(2, '0')}`
    else {
      const base = s.type === 'other' ? 'sec' : SECTION_META[s.type].file
      const n = (counters.get(base) ?? 0) + 1
      counters.set(base, n)
      s.stem = n > 1 || s.type === 'part' ? `${base}${n}` : base
    }
    // two title lines with the same words ("Love Your Book" painted twice) are one heading
    const seenTitle: typeof s.title = []
    const heads = s.headLines ?? []
    const parallel = heads.length === s.title.length
    const seenHeads: PLine[] = []
    for (let ti = 0; ti < s.title.length; ti++) {
      const segs = s.title[ti]
      const bit = plain(segs)
      const prevBit = seenTitle.length ? plain(seenTitle[seenTitle.length - 1]) : ''
      if (bit.length >= 8 && bit === prevBit) {
        if (parallel) flagLines([heads[ti]], { duplicate: true })
        continue
      }
      seenTitle.push(segs)
      if (parallel) seenHeads.push(heads[ti])
    }
    s.title = seenTitle
    if (parallel) s.headLines = seenHeads
    const sub = s.subtitle?.length ? titleCase(s.subtitle.map(plain).join(' ')).trim() : ''
    // a note mark on the chapter title ("…en Brasil*", the author's note) stays in the heading, not in the menu
    const title = titleCase(s.title.map(plain).join(' ')).replace(/\s*[*†‡]+$/u, '') + (sub ? ` ${sub}` : '')
    // Keep printed number and title with no invented punctuation (no added colons or periods)
    s.nav ||= !s.number ? title : s.type === 'part' ? `${sentence(s.number)} ${title}` : `${s.number.trim()} ${title}`
    if (s.type === 'part') lastPart = s
    else if (s.type === 'chapter' && lastPart) s.parent = `${lastPart.stem}.xhtml`
    else if (s.type !== 'chapter') lastPart = undefined
  }
  for (const [i, nav] of Object.entries(input.sectionNav ?? {})) {
    const t = nav.trim()
    if (t && all[Number(i)]) all[Number(i)].nav = t
  }

  // ---------------------------------------------------------------- render sections
  const sections: Section[] = []
  const pageFile = new Map<string, string>()
  const bodyOf = new Map<PSec, string>()
  let tocFrameUsed = false
  const omittedPages = new Set<string>()
  const skipLeadHeading = (type: SectionType) => !['halftitle', 'title', 'copyright', 'toc', 'list'].includes(type)
  let pdfNoteNo = 0
  // contents and list pages go first: they give ids to the subheads they link to, and a section rendered before them would miss the id
  for (const s of [...all.filter((x) => x.type === 'toc' || x.type === 'list'), ...all.filter((x) => x.type !== 'toc' && x.type !== 'list')]) {
    const meta0 = SECTION_META[s.type]
    const headId = s.type === 'chapter' ? `chap${chapterIndex(s)}` : s.stem
    let heading = ''
    if (s.title.length) {
      const t = joinHtml(s.title)
      // the client's chapter-title template (tag, class, extra attributes) applies to chapter titles, as in the InDesign build
      const tpl = s.type === 'chapter' ? settings().markup['chapter-title'] : undefined
      const h = tpl?.tag && /^h[1-6]$/.test(tpl.tag) ? tpl.tag : 'h1'
      const extra = Object.entries(tpl?.attrs ?? {}).map(([k, v]) => ` ${k}="${esc(v)}"`).join('')
      const own = s.type === 'chapter' ? settings().pdfChapterClass : s.type === 'dedication' ? 'ded-h' : s.type === 'acknowledgments' ? 'ack-h' : s.headRole === 'title' ? 'ch-head' : 'subhead'
      // "{style}" in the template's class is the builder's own class, as the InDesign build puts the style's there
      const headAlign = blockAlignOf(s.headLines, true) ?? (s.type === 'chapter' || s.headRole === 'title' ? typo.chapterTitle : undefined)
      const headAlCls = headAlign && (headAlign === 'center' || headAlign === 'right' || headAlign === 'justify') ? ` al-${headAlign}` : ''
      const ornCls = s.openerOrnament ? ` ${s.openerOrnament}` : ''
      const ornInfo = s.openerOrnPage !== undefined ? openerOrnaments.byPage.get(s.openerOrnPage) : undefined
      const ornSizeDecl = ornInfo && Math.abs(ornInfo.heightEm - ornInfo.asset.heightEm) >= 0.05 ? `background-size:auto ${ornInfo.heightEm}em;` : ''
      const ornPadDecl = ornInfo && Math.abs(ornInfo.padTopEm - ornInfo.asset.padTopEm) >= 0.05 ? `padding-top:${ornInfo.padTopEm}em;` : ''
      const ornStyleDecl = `${ornSizeDecl}${ornPadDecl}`
      const bareOrnDecls = [
        ornInfo && Math.abs(ornInfo.heightEm - ornInfo.asset.heightEm) >= 0.05 ? `background-size:auto ${ornInfo.heightEm}em;` : '',
        ornInfo && Math.abs(ornInfo.barePadTopEm - ornInfo.asset.padTopEm) >= 0.05 ? `padding-top:${ornInfo.barePadTopEm}em;` : '',
      ].join('')
      const bareOrnStyle = bareOrnDecls ? ` style="${bareOrnDecls}"` : ''
      const cls = (tpl?.class ? tpl.class.replace('{style}', own) : own) + headAlCls
      const numCls = settings().pdfChapterNumClass
      const titCls = settings().pdfChapterTitleClass
      // A separate print label line above the title in a different size/font/case (e.g. INTRODUCTION above Immune Nation,
      // PREFACE, FOREWORD, PART I) keeps its own block line and relative print size above the title through any rename.
      let labelHtml: string | undefined
      let labelStyleStr = ''
      // a labelled heading that is not a chapter ("INTRODUCTION" above "Immune Nation") sits in the contents-heading rule: size and face come from the print title line
      let labelHeadStyle = ''
      let restTitleHtml: string | undefined
      if (s.number === undefined && s.title.length >= 2 && s.headLines?.length === s.title.length) {
        const h0 = s.headLines[0]
        const h1 = s.headLines[1]
        const separated = h0.page === h1.page && h1.y - h0.y > Math.min(h0.size, h1.size) * 0.5
        const shortLabel = h0.text.trim().split(/\s+/).length <= 3
        const diffStyle =
          Math.abs(h0.size - h1.size) > Math.max(2, h1.size * 0.15) ||
          h0.font !== h1.font ||
          (h0.text === h0.text.toLocaleUpperCase() && /\p{Ll}/u.test(h1.text))
        if (separated && shortLabel && diffStyle) {
          if (own === 'ch-head' && book.bodySize > 0) labelHeadStyle = ` style="font-size:${Math.round((h1.size / book.bodySize) * 100)}%;font-family:${fontStack(h1.font).replace(/"/g, "'")};"`
          const spanLook = openerHeadSpanStyle(h0, h1, true)
          labelStyleStr = `${spanLook}${ornStyleDecl}`
          const styleAttr = labelStyleStr ? ` style="${labelStyleStr}"` : ''
          labelHtml = `<span class="ch-label${ornCls}"${styleAttr}>${segHtml(s.title[0])}</span>`
          restTitleHtml = `<span class="${titCls}">${joinHtml(s.title.slice(1))}</span>`
        }
      }
      const numLook = s.number !== undefined && s.headLines && s.headLines.length >= 2 && s.headLines[0].font !== s.headLines[1].font
        ? openerHeadSpanStyle(s.headLines[0], s.headLines[1], false)
        : ''
      const numStyleStr = `${numLook}${ornStyleDecl}`
      const numStyleAttr = numStyleStr ? ` style="${numStyleStr}"` : ''
      // split: two plain paragraphs and no chapter id (one correction sheet). The default keeps number and title
      // inside one heading, which is what the Crowood ceramics reference does.
      const hb = (ls?: PLine[]) => dataB(blockIds(ls))
      const headLs = s.headLines
      heading = s.type === 'chapter' && settings().chapterOpener === 'split'
        ? (s.number !== undefined
            ? `<p class="${numCls}${headAlCls}${ornCls}"${hb(headLs?.slice(0, 1))}${numStyleAttr}>${esc(s.number)}</p>\n<p class="${titCls}${headAlCls}"${hb(headLs?.slice(1))}>${t}</p>`
            : labelHtml && restTitleHtml
              ? `<p class="ch-label${headAlCls}${ornCls}"${hb(headLs?.slice(0, 1))}${labelStyleStr ? ` style="${labelStyleStr}"` : ''}>${segHtml(s.title[0])}</p>\n<p class="${titCls}${headAlCls}"${hb(headLs?.slice(1))}>${joinHtml(s.title.slice(1))}</p>`
              : `${s.openerOrnament ? `<p class="opener-orn-bar ${s.openerOrnament}"${bareOrnStyle} aria-hidden="true"></p>\n` : ''}<p class="${titCls}${headAlCls}"${hb(headLs)}>${t}</p>`)
        : s.number !== undefined
          ? `<${h} class="${cls}" id="${headId}"${extra}${hb(headLs)}><span class="${numCls}${ornCls}"${numStyleAttr}>${esc(s.number)}</span> <span class="${titCls}">${t}</span></${h}>`
          : labelHtml && restTitleHtml
            ? `<${h} class="${cls}" id="${headId}"${extra}${hb(headLs)}${labelHeadStyle}>${labelHtml} ${restTitleHtml}</${h}>`
            : `<${h} class="${cls}" id="${headId}"${extra}${hb(headLs)}>${s.openerOrnament ? `<span class="opener-orn-bar ${s.openerOrnament}"${bareOrnStyle} aria-hidden="true"></span>` : ''}${t}</${h}>`
      if (s.subtitle?.length) heading += `\n<p class="ch-subtitle" role="doc-subtitle"${hb(s.subtitleLines)}>${joinHtml(s.subtitle)}</p>`
    }
    // move a chapter/section opener's page marker inside its heading (instead of dropping it) so index links to opener pages resolve
    const dropLead = !!heading && !!s.lead && skipLeadHeading(s.type) && !((meta.profile ?? settings().defaultProfile) === 'standard' && settings().pageAnchorPlace === 'inside')
    if (dropLead && s.lead && heading) heading = heading.replace(/(<\/h[1-6]>|<\/p>)/, `${s.lead}$1`)
    let body = (!dropLead && s.lead ? `${s.lead}\n` : '') + (heading ? `${heading}\n` : '')
    if (s.type === 'toc' || s.type === 'list') body += renderToc(s)
    else if (s.type === 'index') body += renderIndex(s)
    else body += renderBlocks(s.blocks)
    // print has the leafy frame on the first contents page only
    if (s.type === 'toc' && tocFramePath && !tocFrameUsed) {
      tocFrameUsed = true
      const at = body.indexOf(TOC_PAGE_BREAK)
      body = at < 0 ? `<div class="toc-frame">\n${body}\n</div>` : `<div class="toc-frame">\n${body.slice(0, at)}\n</div>\n${body.slice(at)}`
    }
    body = body.replace(`${TOC_PAGE_BREAK}\n`, '').replace(TOC_PAGE_BREAK, '')
    // the notes whose numbers are in this section, at its end
    const here = [...body.matchAll(/id="fnr-(\d+)"/g)].map((m) => footnotes.find((n) => n.id === Number(m[1]))).filter((n) => !!n)
    // NOTE-05: the number shown in the text and in front of the note
    const shown = new Map(here.map((n, i) => [n.id, noteLabel(n.label, ++pdfNoteNo, i + 1)]))
    body = body.replace(/(<a epub:type="noteref" href="#fn-(\d+)"[^>]*>)[^<]*(<\/a>)/g, (m, a, id, c) => (shown.has(Number(id)) ? `${a}${esc(shown.get(Number(id))!)}${c}` : m))
    if (here.length) body += `\n<div class="footnotes">\n${here.map((n) => `<div epub:type="footnote" id="fn-${n.id}" role="doc-footnote">\n<p class="Nota-al-pie"${dataB(blockIds(n.lines as PLine[]))}><a epub:type="backlink" href="#fnr-${n.id}" role="doc-backlink">${esc(shown.get(n.id)!)}</a> ${esc(n.text)}</p>\n</div>`).join('\n')}\n</div>`
    body = repairOrdinalHtml(body)
    bodyOf.set(s, body)
    for (const m of body.matchAll(/id="page-([^"]+)"/g)) pageFile.set(m[1], `${s.stem}.xhtml`)
  }
  function chapterIndex(s: PSec) {
    return all.filter((x) => x.type === 'chapter').indexOf(s) + 1
  }
  for (const s of all) {
    const meta0 = SECTION_META[s.type]
    let body = bodyOf.get(s)!
    // index links: page N → the file that holds that marker. A number with no marker stays text. A range end uses the nearest marker at or after it.
    body = resolvePageLinks(body, pageFile, review as { level: 'error'; msg: string }[])
    const named = s.title.length && !(s.type === 'chapter' && settings().chapterOpener === 'split')
    const label = named ? ` aria-labelledby="${s.type === 'chapter' ? `chap${chapterIndex(s)}` : s.stem}"` : ` aria-label="${esc(s.nav || s.stem)}"`
    sections.push({
      file: `${s.stem}.xhtml`, id: s.stem, type: s.type, nav: s.nav, parent: s.parent, title: s.nav || meta.title,
      body: `<section${label} epub:type="${s.stem.startsWith('fm') ? 'frontmatter' : meta0.epubType}"${meta0.role && !s.stem.startsWith('fm') ? ` role="${meta0.role}"` : ''}>\n${body}\n</section>`,
    })
  }
  // untitled full-page pictures have no navigation entry
  const navSections = sections.map((s) => (s.nav ? s : { ...s, nav: '' }))

  // ---------------------------------------------------------------- cover
  let cover: ImageOut
  if (input.cover) cover = { path: withRealExt('images/cover.jpg', input.cover.data), data: input.cover.data }
  else throw new Error('A cover image is required (JPG or PNG).')

  // ---------------------------------------------------------------- review notes
  // a decorative picture is complete with an empty alt; an unapproved AI draft still needs a person
  const noAlt = pictures.filter((p) => !p.alt && !p.decorative)
  const draft = pictures.filter((p) => p.alt && p.source === 'ai' && !p.approved)
  if (draft.length) review.push({ level: 'warn', msg: `${draft.length} picture(s) have an AI-drafted description to approve before the book is certified.` })
  if (noAlt.length) review.push({ level: settings().altRequired, msg: `${noAlt.length} picture(s) need a description (alt text): ${noAlt.slice(0, 8).map((p) => p.path.replace('images/', '')).join(', ')}${noAlt.length > 8 ? '…' : ''}` })
  const failed = book.pages.flatMap((p) => p.images.filter((i) => !i.jpeg).map(() => printNo(p.index)))
  if (failed.length) review.push({ level: 'warn', msg: `Could not extract ${failed.length} picture(s) (pages ${[...new Set(failed)].join(', ')}): check against the PDF.` })

  const pendingAi = pictures
    .filter((p) => p.source === 'ai' && !p.approved && !!p.alt.trim() && !isPlaceholderAlt(p.alt))
    .map((p) => p.path)
  let ship = meta
  if (pendingAi.length && (meta.certifiedBy.trim() || meta.conformsTo.trim())) {
    review.push({ level: 'error', msg: `${pendingAi.length} AI picture description${pendingAi.length === 1 ? '' : 's'} still need approval, so this book is not marked as certified.` })
    ship = { ...meta, certifiedBy: '', conformsTo: '' }
  }
  for (const r of dec.refused) review.push({ level: 'warn', msg: `A page decision was left out: ${r}.` })
  const printPictures = Math.max(0, book.pages.reduce((n, p) => n + p.images.length, 0) - openerOrnaments.byPage.size)
  const ornNumCls = settings().pdfChapterNumClass
  const ornCss = [
    ...openerOrnaments.assets.map(
      (a) =>
        `span.${ornNumCls}.${a.cls}, span.ch-label.${a.cls}, span.opener-orn-bar.${a.cls}, p.${ornNumCls}.${a.cls}, p.ch-label.${a.cls}, p.opener-orn-bar.${a.cls} { display: block; background-image: url('../${a.path}'); background-repeat: no-repeat; background-position: center top; background-size: auto ${a.heightEm}em; padding-top: ${a.padTopEm}em; }`
    ),
    ...(openerOrnaments.assets.length ? [`.opener-orn-bar { display: block; height: 0; margin: 0; }`] : []),
    ...(titleFrame
      ? [
          `div.title-frame { background-image: url('../images/title-border-top.png'), url('../images/title-border-bottom.png'), url('../images/title-border-mid.png'); background-repeat: no-repeat, no-repeat, repeat-y; background-position: center top, center bottom, center top; background-size: 100% auto, 100% auto, 100% auto; padding: ${((titleFrame.top.height / titleFrame.width) * 75).toFixed(1)}% 9% ${((titleFrame.bottom.height / titleFrame.width) * 75).toFixed(1)}%; }`,
        ]
      : []),
    ...(tocFrame
      ? [
          // padding in % of the width = the band's height at full width, so text starts below the top art as in print
          `.toc-frame { background-image: url('../images/toc-border-top.png'), url('../images/toc-border-bottom.png'), url('../images/toc-border-mid.png'); background-repeat: no-repeat, no-repeat, repeat-y; background-position: center top, center bottom, center top; background-size: 100% auto, 100% auto, 100% auto; padding: ${((tocFrame.top.height / tocFrame.width) * 75).toFixed(1)}% 9% ${((tocFrame.bottom.height / tocFrame.width) * 75).toFixed(1)}%; }`,
        ]
      : tocFramePath
        ? [`.toc-frame { background-image: url('../${tocFramePath}'); background-repeat: no-repeat; background-position: center top; background-size: 100% 100%; padding: 6% 8%; }`]
        : []),
  ].join('\n')
  // the leftover roles take the print's own font too: contents entries (not the heading or page numbers), copyright, captions, index
  const entryLines = (book.contents?.entries ?? []).filter((e) => e.kind === 'entry').flatMap((e) => e.lines).filter((l) => l.text.trim() && !/^(\d{1,4}|[ivxlc]{1,6})$/i.test(l.text.trim()))
  const entryAllLines = (book.contents?.entries ?? []).filter((e) => e.kind === 'entry').flatMap((e) => [...e.lines, ...(e.subLines ?? [])]).filter((l) => l.text.trim() && !/^(\d{1,4}|[ivxlc]{1,6})$/i.test(l.text.trim()))
  const contentsDemi = !!book.contents?.centred && !!entryLines.length &&
    entryLines.filter((l) => /(?:demi|semibold|smbd)/i.test(l.font) && !/(?:^|[-_ ])(?:bold|black|heavy)\b/i.test(l.font)).length >= entryLines.length * 0.5
  const contentsEntryWeight =
    book.contents?.centred && entryAllLines.some((l) => !l.runs.some((r) => r.bold))
      ? 'normal'
      : entryAllLines.length
        ? weightOf(entryAllLines)
        : undefined
  const printFonts: PdfTypography = {
    ...typo,
    contentsEntryFont: stackOf(entryLines),
    contentsEntryWeight,
    ...(contentsDemi ? { contentsDemi: true } : {}),
    copyrightFont: stackOf(book.imprintPage === undefined ? [] : book.pages[book.imprintPage].lines.filter((l) => l.imprint)),
    captionFont: stackOf(book.pages.flatMap((p) => p.lines.filter((l) => roleOf(l) === 'caption'))),
    indexFont: stackOf(all.filter((x) => x.type === 'index').flatMap((x) => x.raw)),
    boxHeadFont: stackOf(fontLines.boxHead),
    boxSubheadFont: stackOf(fontLines.boxSub),
    boxFont: stackOf(fontLines.box),
    tableFont: stackOf(fontLines.table),
    dropcapFont: stackOf(book.pages.flatMap((p) => p.lines.filter((l) => roleOf(l) === 'dropcap'))),
  }
  const fontPkg = await fontPackage()
  const { epub: epubWithMarks, files, sections: planned, renames } = packageEpub({
    fonts: fontPkg.files,
    meta: ship, sections: navSections, cover, images, review,
    usedClasses: new Map(), bodyDecls: {}, css: pdfBookCss(book.brand, boxColours(book), printFonts) + (ornCss ? `\n/* repeating opener ornaments */\n${ornCss}\n` : '') + (fontPkg.css ? `\n/* fonts */\n${fontPkg.css}\n` : ''),
    printPictures,
    printTables: tableCount,
    smallCapsRuns: smallCapsRuns || undefined,
  })
  // the block lock: the letters of each marked element against the letters read from the PDF, then the marks come off the delivered file
  let epub = epubWithMarks
  let lockStats: PdfBuildResult['lockStats']
  if (lockOn) {
    const folioRe = /^(\d{1,4}|[ivxlcdm]{1,7})$/i
    const evs = book.evidence ?? []
    for (let pi = 0; pi < evs.length; pi++) {
      const ev = evs[pi]
      if (!ev) continue
      const page = book.pages.find((p) => (p.src ?? p.index) === pi)
      const figs = ev.blocks.filter((b) => b.kind === 'figure')
      for (const b of ev.blocks) {
        if (b.kind !== 'text' || !lock[b.id] || linesByBlock.get(b.id)?.length) continue
        const hits = (page?.furniture ?? []).filter((l) => blockAt(l) === b.id)
        if (hits.length) {
          flag(b.id, { furniture: hits.every((l) => folioRe.test(l.text.trim())) ? 'folio' : 'running-head' })
          continue
        }
        const cx = (b.bbox[0] + b.bbox[2]) / 2
        const cy = (b.bbox[1] + b.bbox[3]) / 2
        if (figs.some((f) => centreIn(cx, cy, f.bbox, 0.5))) flag(b.id, { inFigure: true })
      }
    }
    const omitted = new Map<string, LeaveReason>()
    for (const [id, f] of omitFlag) {
      const reason = omissionFor(f)
      if (reason) omitted.set(id, reason)
    }
    const base = input.lockAll ? Object.keys(lock) : [...aiBlocks.touched].filter((id) => !aiBlocks.artifact.has(id))
    const expected = base.filter((id) => !omitted.has(id))
    lockStats = verifyAiLock(files, lock, expected, omitted)
    const bad = lockStats.mismatches.length + lockStats.missing.length
    if (bad) review.push({ level: 'error', msg: `VAL-AI: Page reader text lock: ${bad} block${bad === 1 ? '' : 's'} differ (${[...lockStats.mismatches, ...lockStats.missing].slice(0, 8).join(', ')}${bad > 8 ? ', …' : ''}). The letters of the book must not change.` })
    epub = zipEpub(stripDataB(files))
  }
  // source text: every line the analysis kept (running heads and folios are already gone), de-hyphenated
  for (const p of book.pages) for (const l of p.lines) if (roleOf(l) === 'drop') dropped.push(l.text)
  // line-end hyphens are joined like the build joins them: kept in words the book hyphenates mid-line
  const srcText = book.pages
    // drop caps are separate text in the PDF ("T" + "his"): joined back to their word, as in the e-book
    .map((p) => {
      // raised and lowered marks ("+", "2" of H₂O) are set on the line they belong to in the e-book: here they follow the page, so a hyphenated word runs on across them
      const kept = p.lines.filter((l) => roleOf(l) !== 'dropcap')
      const tiny = (l: PLine) => l.size < book.bodySize * 0.8 && l.text.trim().length <= 3
      return [...kept.filter((l) => !tiny(l)), ...kept.filter(tiny)].map((l) => (l.dropcap ?? '') + l.text).join('\n')
    })
    .join('\n')
    .replace(/(\p{L}+)[-‐‑­]\n(\p{Ll}+)/gu, (_, a: string, b: string) => (keepHyphen(a, b) ? `${a}-${b}` : a + b))
  const source: CheckSource = { words: wordsOf(srcText), dropped, printIsbn: book.meta.printIsbn, printPages: book.numbers.map((_, i) => printNo(i)).filter((n, i) => (book.pages[i].lines.length || book.pages[i].images.length) && !omittedPages.has(n)), pendingAi }
  const moved = new Map(renames)
  for (const p of pictures) p.path = moved.get(p.path) ?? p.path
  return { epub, files, sections: planned, review, pictures: pictures.filter((p) => files.has(`OEBPS/${p.path}`)), source, fonts: fontPkg.rows, fontsReport: fontsSection(fontPkg.rows), ...(lockOn ? { aiLock: lock, lockStats } : {}), ...(hy ? { structure: { tier: input.boxes!.tier, rows: hy.rows, summary: hybridSummary(hy.rows) } } : {}) }

  // ================================================================ helpers (need closure state)
  /** A table as the InDesign workflow writes it: colgroup widths that add up to 100%, header row as <thead><th> (Settings can keep plain cells). */
  function renderTable(t: PdfTable<PLine>): string {
    const nC = t.cols.length - 1
    const span = t.cols[nC] - t.cols[0]
    const floor = nC >= 7 ? 3 : 10
    const widths = Array.from({ length: nC }, (_, c) => Math.max(floor, Math.round(((t.cols[c + 1] - t.cols[c]) / span) * 100)))
    for (let over = widths.reduce((a, b) => a + b, 0) - 100; over !== 0; over -= Math.sign(over)) {
      const k = over > 0 ? widths.indexOf(Math.max(...widths)) : widths.indexOf(Math.min(...widths))
      widths[k] -= Math.sign(over)
    }
    const text = joinLines
    const nR = t.rows.length - 1
    const asTh = settings().tableHeaders === 'th'
    const align = columnAlignment(t) // R4b: each column as the printed cells sit, numbers right
    const row = (r: number, head: boolean) =>
      `<tr>\n${t.cells
        .filter((k) => k.r === r)
        .sort((a, b) => a.c - b.c)
        .map((k) => {
          const tag = head && asTh ? 'th' : 'td'
          const cls = [head && !asTh ? 'tbl-h' : '', k.colspan === 1 ? ({ right: 'tbl-r', center: 'tbl-c' } as Record<string, string>)[align[k.c]] ?? '' : ''].filter(Boolean).join(' ')
          const attrs = `${tag === 'th' ? ' scope="col"' : ''}${cls ? ` class="${cls}"` : ''}${k.colspan > 1 ? ` colspan="${k.colspan}"` : ''}${k.rowspan > 1 ? ` rowspan="${k.rowspan}"` : ''}`
          const inner = text(k.lines)
          fontLines.table.push(...k.lines)
          const b = dataB(blockIds(k.lines))
          return inner ? `<${tag}${b}${attrs}>${inner}</${tag}>` : `<${tag}${attrs}/>`
        })
        .join('\n')}\n</tr>`
    const body = Array.from({ length: nR }, (_, r) => r).filter((r) => !(t.head && r === 0 && asTh))
    return [
      `<table class="tbl${t.borderless ? ' tbl-plain' : ''}" id="table${String(++tableNo).padStart(3, '0')}">`,
      `<colgroup>\n${widths.map((w) => `<col style="width:${w}%;"/>`).join('\n')}\n</colgroup>`,
      t.head && asTh ? `<thead>\n${row(0, true)}\n</thead>` : '',
      `<tbody>\n${body.map((r) => row(r, t.head && r === 0)).join('\n')}\n</tbody>`,
      `</table>`,
    ].filter(Boolean).join('\n')
  }

  function renderBlocks(blocks: Block[]): string {
    const out: string[] = []
    for (let i = 0; i < blocks.length; i++) {
      const b = blocks[i]
      if (b.kind === 'li') {
        const lk = b.listKind ?? 'bull'
        // consecutive items of the same list kind (a page marker may sit between two of them) are one list
        const run: Block[] = []
        while (i < blocks.length && ((blocks[i].kind === 'li' && (blocks[i].listKind ?? 'bull') === lk) || (blocks[i].kind === 'raw' && blocks[i].html.startsWith('<span') && blocks[i + 1]?.kind === 'li' && (blocks[i + 1].listKind ?? 'bull') === lk))) {
          run.push(blocks[i++])
        }
        i--
        if (lk === 'outline') {
          let buf = '<ul class="outline">\n'
          let depth = 0
          let openLi = false
          for (const x of run) {
            if (x.kind === 'raw') {
              if (openLi) buf += x.html
              continue
            }
            const lvl = Math.max(0, Math.min(depth + 1, x.level ?? 0))
            if (lvl > depth) {
              if (!openLi) buf += '<li>'
              buf += '\n<ul>\n'
              depth++
              openLi = false
            } else if (lvl < depth) {
              if (openLi) (buf += '</li>\n'), (openLi = false)
              while (depth > lvl) (buf += '</ul>\n</li>\n'), depth--
            } else if (openLi) {
              buf += '</li>\n'
              openLi = false
            }
            const db = dataB(x.b)
            buf += db ? `<li><span${db}>${x.html}</span>` : `<li>${x.html}`
            openLi = true
          }
          if (openLi) buf += '</li>\n'
          while (depth > 0) (buf += '</ul>\n</li>\n'), depth--
          buf += '</ul>'
          out.push(buf)
        } else {
          const items: string[] = []
          for (const x of run) {
            if (x.kind === 'li') items.push(`<li${dataB(x.b)}>${x.html}</li>`)
            else if (items.length) items[items.length - 1] = items[items.length - 1].replace(/<\/li>$/, `${x.html}</li>`)
          }
          const tag = lk === 'ol' ? 'ol class="num"' : 'ul class="bull"'
          const close = lk === 'ol' ? 'ol' : 'ul'
          out.push(`<${tag}>\n${items.join('\n')}\n</${close}>`)
        }
        continue
      }
      if (b.kind === 'verse') {
        // stanzas of one poem: one paragraph per line, last line of each stanza gets verse-end spacing
        const stanzas: string[] = []
        let allCentred = true
        const poemIds: string[] = []
        let poemOk = true
        while (i < blocks.length && (blocks[i].kind === 'verse' || (blocks[i].kind === 'raw' && blocks[i].html.startsWith('<span') && blocks[i + 1]?.kind === 'verse'))) {
          if (blocks[i].kind === 'verse') {
            if (blocks[i].b) poemIds.push(blocks[i].b!)
            else poemOk = false
            const al = blocks[i].cls ? ` ${blocks[i].cls}` : ''
            if (blocks[i].cls !== 'al-center') allCentred = false
            const lines = blocks[i].html.split(/<br\s*\/>/).map((x) => x.trim()).filter(Boolean)
            lines.forEach((ln, idx) => stanzas.push(`<p class="${idx === lines.length - 1 ? 'verse-end' : 'verse'}${al}">${ln}</p>`))
          } else {
            stanzas.push(blocks[i].html)
          }
          i++
        }
        i--
        out.push(`<div class="poem${allCentred ? ' al-center' : ''}"${dataB(poemOk && poemIds.length ? poemIds.join(' ') : undefined)}>\n${stanzas.join('\n')}\n</div>`)
        continue
      }
      if (b.kind !== 'extract') {
        out.push(b.kind === 'raw' ? b.html : `<p class="${b.cls}"${dataB(b.b)}>${b.html}</p>`)
        continue
      }
      // a run of extract paragraphs: extract1 alone, else extractt … extractint0 … extractint
      const run: Block[] = []
      while (i < blocks.length && (blocks[i].kind === 'extract' || (blocks[i].kind === 'raw' && blocks[i + 1]?.kind === 'extract' && blocks[i].html.startsWith('<span')))) run.push(blocks[i++])
      i--
      const paras = run.filter((x) => x.kind === 'extract')
      let k = 0
      const quote: string[] = []
      for (const x of run) {
        if (x.kind === 'raw') {
          quote.push(x.html)
          continue
        }
        const cls = paras.length === 1 ? 'extract1' : k === 0 ? 'extractt' : k === paras.length - 1 ? 'extractint' : 'extractint0'
        k++
        quote.push(`<p class="${cls}${x.align ? ` al-${x.align}` : ''}"${dataB(x.b)}>${x.html}</p>`)
      }
      const exInL = paras.find((x) => x.insetL)?.insetL
      const exInR = paras.find((x) => x.insetR)?.insetR
      const exSt = exInL ? ` style="margin-left:${exInL}em;${exInR ? `margin-right:${exInR}em;` : ''}"` : ''
      out.push(`<blockquote class="extract"${exSt}>\n${quote.join('\n')}\n</blockquote>`)
    }
    return out.join('\n')
  }

  function renderBox(b: { rect: FillBox; head?: FillBox; lines: PLine[] }, lead0: string): string {
    let starts = columnStarts(b.lines)
    // centred lines start at different x but are not columns: columns need two lines side by side on one row
    const sideBySide = (a: PLine, c: PLine) => Math.abs(a.base - c.base) < a.size * 0.6 && columnOf(starts, a.x0) !== columnOf(starts, c.x0)
    if (starts.length > 1 && !b.lines.some((a, i) => b.lines.slice(i + 1).some((c) => sideBySide(a, c)))) starts = [Math.min(...starts)]
    for (const l of b.lines) l.col = columnOf(starts, l.x0)
    const ordered = starts.flatMap((c) => b.lines.filter((l) => l.col === c).sort((x, y) => x.y - y.y))
    const head = ordered.filter((l) => b.head && l.y + l.size / 2 >= b.head.y0 && l.y + l.size / 2 <= b.head.y1)
    const out: string[] = []
    let segs: Seg[] = []
    let parLs: PLine[] = []
    let prev: PLine | undefined
    let subs = 0
    const boxAl = (ls: PLine[]) => {
      const al = ls.length ? paragraphAlign(ls, b.rect.x0, b.rect.x1, ls[0].size) : undefined
      return al === 'center' || al === 'right' ? ` al-${al}` : ''
    }
    const flush = (cls: string) => {
      if (segs.length) out.push(`<p class="${cls}${boxAl(parLs)}"${dataB(blockIds(parLs))}>${segHtml(segs)}</p>`)
      segs = []
      parLs = []
    }
    for (const l of ordered.filter((x) => !head.includes(x))) {
      const r = roleOf(l)
      const bold = l.runs.every((x) => x.bold) && l.text.length < 80
      if (bold || r === 'subhead' || r === 'subhead2') {
        fontLines.boxSub.push(l)
        flush('box-noindent')
        out.push(`<h3 class="${subs++ ? 'box-subhead1' : 'box-subhead'}${boxAl([l])}"${dataB(blockIds([l]))}>${segHtml(segsOf(l))}</h3>`)
        prev = undefined
        continue
      }
      const gap = prev && (prev.col !== l.col || l.y - prev.y > l.size * 1.7)
      if (gap) flush('box-noindent')
      else if (segs.length) segs.push({ t: ' ' })
      segs.push(...segsOf(l))
      parLs.push(l)
      fontLines.box.push(l)
      prev = l
    }
    flush('box-noindent')
    fontLines.boxHead.push(...head)
    const headHtml = head.length ? `<div class="brownbox">\n<h2 class="box-head${boxAl(head)}"${dataB(blockIds(head))}>${segHtml(head.flatMap((l, i) => [...(i ? [{ t: " " }] : []), ...segsOf(l)]))}</h2>\n</div>\n` : ''
    return `${lead0}<aside class="box">\n${headHtml}<div class="brownbox_1">\n${out.join('\n')}\n</div>\n</aside>`
  }

  /** Contents page of a book with parts and chapters, from the entries read in the analysis: every entry linked to its section. */
  function renderEntries(s: PSec, entries: ContentsEntry[]): string {
    const others = all.filter((x) => x !== s && x.type !== 'toc')
    const taken = new Set<PSec>()
    const findSec = (e: ContentsEntry): PSec | undefined =>
      matchContentsSection(e, others, (x) => x.title.map(plain).join(' '), taken, s.type === 'list')
    // an exercise under a chapter label links to the subhead with its wording, in the chapter that holds its page
    const anchor = (e: ContentsEntry): string | undefined => {
      if (e.page === undefined) return undefined
      const holder = [...others].filter((x) => x.firstPage !== undefined && x.firstPage <= e.page!).sort((a, b) => b.firstPage! - a.firstPage!)[0]
      if (!holder) return undefined
      const want = cnorm(e.text)
      for (const b of holder.blocks) {
        const m = b.html.match(/^<(h[23]) class="subhead1?(?: al-\w+)?"((?: data-b="[^"]*"| id="[^"]*")*)>(.*)<\/\1>$/)
        if (b.kind !== 'raw' || !m || cnorm(m[3].replace(/<[^>]+>/g, '')) !== want) continue
        const have = m[2].match(/id="([^"]+)"/)?.[1]
        if (have) return `${holder.stem}.xhtml#${have}`
        const id = `sec${++anchorNo}`
        b.html = b.html.replace(/^<(h[23]) class="([^"]+)"/, `<$1 class="$2" id="${id}"`)
        return `${holder.stem}.xhtml#${id}`
      }
      return undefined
    }
    const entryTitleHtml = (e: ContentsEntry): string => {
      const segs: Seg[] = []
      for (const l of e.lines) {
        const t = l.text.trim()
        if (e.rawPage && (t === e.rawPage || /^[.·…\s]+$/.test(t))) continue
        if (segs.length) segs.push({ t: ' ' })
        segs.push(...segsOf(l))
      }
      if (e.rawPage) {
        const re = new RegExp(`(?:\\s*[.·…]{2,}\\s*|\\s+)${e.rawPage.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`)
        for (let i = segs.length - 1; i >= 0; i--) {
          if (segs[i].raw) continue
          if (re.test(segs[i].t)) {
            segs[i].t = segs[i].t.replace(re, '')
            break
          }
          if (segs[i].t.trim() === e.rawPage) {
            segs[i].t = ''
            break
          }
        }
      }
      // strip dot leaders inside the remaining text
      for (const s0 of segs) if (!s0.raw) s0.t = s0.t.replace(/\s*[.·…_]{2,}\s*/g, ' ')
      return segHtml(segs) || esc(e.text)
    }
    const centred = s.type === 'toc' && !!book.contents?.centred
    const out: string[] = []
    let prevCls = ''
    let broke = false
    let prevEntry: { label: string; kind: ContentsEntry['kind'] } | undefined
    const first = new Map<number, ContentsEntry>()
    for (const e of entries) if (!first.has(e.on)) first.set(e.on, e)
    for (const e of entries) {
      const mk = (first.get(e.on) === e && e.on !== entries[0].on ? (s.marks?.get(e.on) ?? '') : '') + e.lines.map((l) => l.mark ?? '').join('')
      const target = findSec(e)
      if (e.kind === 'label' && !target && s.type !== 'list' && prevEntry?.kind === 'entry' && out.length && !sectionTypeOf(e.text)) {
        const sub = e.lines.map((l) => segHtml(segsOf(l))).join('<br/>') || esc(e.text.trim())
        if (sub && !cnorm(prevEntry.label).includes(cnorm(e.text))) {
          const extra = e.lines.filter((l) => !leaderOnly(l.text) && !(e.rawPage && l.text.trim() === e.rawPage))
          for (const l of e.lines) if (leaderOnly(l.text)) flagLines([l], { leaderOnly: true })
          const extraIds = (blockIds(extra) ?? '').split(/\s+/).filter(Boolean)
          retargetLeaders(lock, (id) => textOfBlock(id), extraIds, e.rawPage)
          out[out.length - 1] = addDataB(out[out.length - 1].replace(/<\/p>$/, `<br/>${sub}</p>`), extraIds.join(' '))
          prevEntry.label = `${prevEntry.label} ${e.text.trim()}`
        }
        if (mk) out[out.length - 1] = `${out[out.length - 1]}\n${mk}`
        continue
      }
      if (target && e.kind !== 'label') taken.add(target)
      let cls: string
      let html: string
      let label = e.text
      if (e.kind === 'part' && target) {
        cls = 'toc_2'
        html = `<a href="${target.stem}.xhtml">${entryTitleHtml(e)}</a>`
      } else if (e.kind === 'label') {
        cls = 'toc_3'
        html = target ? `<a href="${target.stem}.xhtml">${entryTitleHtml(e)}</a>` : esc(e.text)
      } else if (centred) {
        const href = target ? `${target.stem}.xhtml` : anchor(e)
        cls = 'toc_c'
        const numHtml = e.numLine ? `${segHtml(segsOf(e.numLine))}<br/>` : ''
        const titHtml = entryTitleHtml(e)
        const showPages = settings().tocPageNumbers !== 'strip'
        const pgLine = e.lines[e.lines.length - 1]
        const pgRun = pgLine?.runs[pgLine.runs.length - 1]
        const pgInner = showPages && e.rawPage
          ? pgRun?.bold ? `<strong>${esc(e.rawPage)}</strong>` : pgRun?.italic ? `<em>${esc(e.rawPage)}</em>` : esc(e.rawPage)
          : ''
        const pgHtml = pgInner ? `&#160;&#160;<span class="toc_pg">${pgInner}</span>` : ''
        const subHtml = e.subLines?.length ? `<br/>${e.subLines.map((l) => segHtml(segsOf(l))).join('<br/>')}` : ''
        html = (href ? `<a href="${href}">${numHtml}${titHtml}</a>` : `${numHtml}${titHtml}`) + pgHtml + subHtml
        if (!href) review.push({ level: 'warn', msg: `Contents entry "${e.text}" could not be linked to a section.`, where: 'toc.xhtml' })
      } else {
        const href = target ? `${target.stem}.xhtml` : anchor(e)
        cls = target?.type === 'chapter' || (!target && href) ? 'toc_1a' : prevCls === 'toc_1a' ? 'toc_1t' : 'toc_1'
        const numPrefix = e.numLine ? `${segHtml(segsOf(e.numLine))} ` : ''
        const titHtml = entryTitleHtml(e)
        const subHtml = e.subLines?.length ? `<br/>${e.subLines.map((l) => segHtml(segsOf(l))).join('<br/>')}` : ''
        html = (href ? `<a href="${href}">${numPrefix}${titHtml}</a>` : `${numPrefix}${titHtml}`) + subHtml
        if (!href) review.push({ level: 'warn', msg: `Contents entry "${e.text}" could not be linked to a section.`, where: 'toc.xhtml' })
      }
      prevCls = cls
      prevEntry = { label, kind: e.kind }
      const kept = tocKeep.get(e.on)
      if (kept && first.get(e.on) === e) (tocKeep.delete(e.on), out.push(kept))
      const showPage = centred ? settings().tocPageNumbers !== 'strip' : false
      const entryLines = [...(e.numLine ? [e.numLine] : []), ...e.lines, ...(e.subLines ?? [])].filter((l) => {
        if (leaderOnly(l.text)) return (flagLines([l], { leaderOnly: true }), false)
        if (!showPage && e.rawPage && l.text.trim() === e.rawPage) return false
        return true
      })
      const entryIds = (blockIds(entryLines) ?? '').split(/\s+/).filter(Boolean)
      if (!showPage && e.rawPage) {
        for (const l of [...(e.numLine ? [e.numLine] : []), ...e.lines, ...(e.subLines ?? [])]) {
          if (l.text.trim() !== e.rawPage) continue
          const id = blockAt(l)
          if (id && !entryIds.includes(id)) flag(id, { contentsPage: true })
        }
      }
      retargetLeaders(lock, (id) => textOfBlock(id), entryIds, showPage ? undefined : e.rawPage)
      const entryB = dataB(entryIds.join(' ') || undefined)
      // the first printed contents page ends here: the frame (if any) covers only what came before
      const pageBreak = s.type === 'toc' && !broke && e.on !== entries[0].on
      if (pageBreak) {
        for (const [pg, list] of tocOrns) {
          if (pg >= e.on) continue
          while (list.length) out.push(`<p class="ornament"><img alt="" role="presentation" src="${list.shift()!.path}"/></p>`)
        }
        broke = true
      }
      const entryTop = Math.min(...[...(e.numLine ? [e.numLine] : []), ...e.lines].map((l) => l.y))
      const pageOrns = tocOrns.get(e.on)
      const ornPrefix: string[] = []
      while (pageOrns?.length && pageOrns[0].y0 < entryTop) {
        ornPrefix.push(`<p class="ornament"><img alt="" role="presentation" src="${pageOrns.shift()!.path}"/></p>`)
      }
      out.push(`${pageBreak ? TOC_PAGE_BREAK + '\n' : ''}${ornPrefix.length ? ornPrefix.join('\n') + '\n' : ''}${mk ? mk + '\n' : ''}<p class="${cls}"${entryB}>${html}</p>`)
    }
    for (const list of tocOrns.values()) {
      while (list.length) out.push(`<p class="ornament"><img alt="" role="presentation" src="${list.shift()!.path}"/></p>`)
    }
    for (const html of tocKeep.values()) out.push(html)
    tocKeep.clear()
    return out.join('\n')
  }

  function renderToc(s: PSec): string {
    if (s.entries) return renderEntries(s, s.entries)
    if (s.type === 'list' && s.raw.length) {
      // page by page, in reading order
      const pages = [...new Set(s.raw.map((l) => l.page))].sort((a, b) => a - b)
      const entries = pages.flatMap((pg) => entriesOf(rowsOf(s.raw.filter((l) => l.page === pg), book.pages[pg]?.width ?? 400, pg), pg))
      if (entries.length) return renderEntries(s, entries)
    }
    // entries: text + page number on the same baseline (the number is often a separate line)
    const rows: { l: PLine; segs: Seg[]; page?: number; ls: PLine[] }[] = []
    for (const l of [...s.raw].sort((a, b) => a.y - b.y || a.x0 - b.x0)) {
      const num = l.text.trim().match(/^(\d{1,4})$/)
      const row = rows.find((r) => Math.abs(r.l.base - l.base) < 2)
      // a number left of the entry is its chapter number, one on the right is the page number
      if (num && row && l.x0 < row.l.x0) (row.segs = [...segsOf(l), { t: ' ' }, ...row.segs]), (row.l = l), row.ls.unshift(l)
      else if (num && row) (row.page = Number(num[1]), row.ls.push(l))
      else if (row) (row.segs.push({ t: ' ' }, ...segsOf(l)), row.ls.push(l))
      else {
        const m = l.text.match(/\s(\d{1,4})\s*$/)
        rows.push({ l, segs: [...markOf(l), ...segsOf(l)], page: m ? Number(m[1]) : undefined, ls: [l] })
      }
    }
    const out: string[] = []
    for (const r of rows) {
      const text = plain(r.segs).replace(/\s+\d{1,4}$/, '')
      // several sections can start on one page (dedication + acknowledgements): prefer the title match
      const sameTitle = (x: PSec) => titleCase(x.title.map(plain).join(' ')).toLowerCase() === text.replace(/^\d+\s+/, '').toLowerCase()
      const onPage = all.filter((x) => x !== s && r.page !== undefined && x.firstPage === r.page)
      const target = onPage.find(sameTitle) ?? all.find((x) => x !== s && sameTitle(x)) ?? onPage[0]
      const num = text.match(/^(\d{1,3})\s+(.*)$/)
      const mk = r.segs.filter((x) => x.raw).map((x) => x.t).join('')
      const label = mk + (num ? `<span class="space-toc-${num[1].length > 1 ? 11 : 10}">${num[1]}</span> ${esc(num[2])}` : esc(text))
      const rowLines = r.ls.filter((l) => {
        if (r.page !== undefined && l.text.trim() === String(r.page) && l !== r.l) return (flag(blockAt(l), { contentsPage: true }), false)
        return true
      })
      const rowIds = (blockIds(rowLines) ?? '').split(/\s+/).filter(Boolean)
      if (r.page !== undefined) retargetLeaders(lock, (id) => textOfBlock(id), rowIds, String(r.page))
      const rowB = dataB(rowIds.join(' ') || undefined)
      if (!target) {
        review.push({ level: 'warn', msg: `Contents entry "${text}" could not be linked to a section.`, where: 'toc.xhtml' })
        out.push(`<p class="TOC-2"${rowB}>${label}</p>`)
        continue
      }
      if (num && target.type === 'chapter') target.nav = `${num[1]} ${num[2]}`
      else target.nav = text
      out.push(`<p class="TOC-2"${rowB}><a href="${target.stem}.xhtml">${label}</a></p>`)
    }
    return out.join('\n')
  }

  function renderIndex(s: PSec): string {
    type Entry = { level: 1 | 2; text: string; segs: Seg[]; groupStart: boolean; ls: PLine[] }
    const entries: Entry[] = []
    let prev: PLine | undefined
    const LOCATOR_ONLY = /^[\d–—\-,\s]+(?:ff?\.?)?$/
    for (const l of s.raw) {
      const t = l.text.trim()
      const prevEntry = entries[entries.length - 1]
      const prevEndsOpen = !!prevEntry && /[,(–—-]\s*$/.test(prevEntry.text.trim())
      if (prevEntry && (LOCATOR_ONLY.test(t) || continuesIndexLine(t) || (prevEndsOpen && l.x0 - l.col > 3))) {
        // allow merging consecutive blocks (A-A or A-B), never interleaving A-B-A
        const bId = blockAt(l)
        const lastId = blockAt(prevEntry.ls[prevEntry.ls.length - 1])
        const canMerge = !lockOn || !bId || bId === lastId || !prevEntry.ls.some((x) => blockAt(x) === bId)
        if (canMerge) {
          prevEntry.segs.push({ t: ' ' }, ...markOf(l), ...segsOf(l))
          prevEntry.text += ' ' + t
          prevEntry.ls.push(l)
          prev = l
          continue
        }
      }
      const gap = !!prev && prev.col === l.col && l.y - prev.y > lead * 1.45
      entries.push({ level: l.x0 - l.col > 3 ? 2 : 1, text: t, segs: [...markOf(l), ...segsOf(l)], groupStart: gap, ls: [l] })
      prev = l
    }
    return entries
      .map((e) => {
        const cls = e.level === 2 ? 'Index2' : e.groupStart ? 'Index1-t' : 'Index1'
        const bIds = blockIds(e.ls)
        // when a merged entry spans multiple text blocks (e.g. a turnover line from a separate block),
        // wrap each block's lines in its own data-b span so partial multi-line blocks aren't mis-sliced by verifyAiLock
        if (bIds && bIds.includes(' ')) {
          const runs: { id: string | undefined; ls: PLine[] }[] = []
          for (const l of e.ls) {
            const id = blockAt(l)
            const last = runs[runs.length - 1]
            if (last && last.id === id) last.ls.push(l)
            else runs.push({ id, ls: [l] })
          }
          const inner = runs
            .map((r) => {
              const sgs: Seg[] = []
              r.ls.forEach((l, k) => { if (k) sgs.push({ t: ' ' }); sgs.push(...markOf(l), ...segsOf(l)) })
              const h = linkIndexLocators(segHtml(sgs))
              const db = dataB(r.id && (input.lockAll || aiBlocks.touched.has(r.id)) ? r.id : undefined)
              return db ? `<span${db}>${h}</span>` : h
            })
            .join(' ')
          return `<p class="${cls}">${inner}</p>`
        }
        const html = linkIndexLocators(segHtml(e.segs))
        return `<p class="${cls}"${dataB(bIds)}>${html}</p>`
      })
      .join('\n')
  }
}

const markOf = (l: PLine): Seg[] => (l.mark ? [{ t: l.mark, raw: true }] : [])

function boxColours(book: PdfBook) {
  const panels = new Map<string, number>()
  for (const p of book.pages) for (const f of p.fills) if ((f.x1 - f.x0) * (f.y1 - f.y0) < p.width * p.height * 0.6) panels.set(f.color, (panels.get(f.color) ?? 0) + 1)
  const light = [...panels.keys()].filter((c) => [1, 3, 5].every((i) => parseInt(c.slice(i, i + 2), 16) > 225) && !/^#f{6}$/i.test(c))
  return { panel: light.sort((a, b) => panels.get(b)! - panels.get(a)!)[0] ?? '#f5f5f5' }
}
