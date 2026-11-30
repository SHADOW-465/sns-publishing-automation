import { type Block, type Export, type Profile, type Role, type StyleInfo, ROLES, readExport, inferProfile, cssClassName, tocEntryText, fusedTocPage } from './read.ts'
import { inlineHtml, inlineText, tocPageOf, type InlineCtx } from './inline.ts'
import { px, em, isOverride, type Decls } from './css.ts'
import { houseDecls, cellDecls, ruleOf, FIXED_CLASSES } from '../epub/css.ts'
import { type Files } from '../zip.ts'
import { esc, classesOf, textOf, tag, pageBreakOf, epubType } from '../xml.ts'
import { labelsFor, sectionTypeOf, SECTION_META, type Labels, type SectionType } from '../epub/locale.ts'
import { packageEpub, type BookMeta, type Section, type ReviewItem, type ImageOut } from '../epub/package.ts'
import { imageSize, withRealExt } from '../epub/image.ts'
import {
  settleAlt, classifyGivenAlt, readImageMetadata, decorativeReason, matchSpecPicture, isPlaceholderAlt,
  type AltMemory, type AltSource, type SpecPicture,
} from '../epub/alt.ts'
import { crossChecks } from '../structure/score.ts'
import { isLabelLine, PART_LABEL } from '../structure/labels.ts'
import { noteRef, noteLabel, figureWrap, longDescHtml } from '../epub/markup.ts'
import { indesignNotes } from './notes.ts'
import { type NoteFinding } from '../structure/notes.ts'
import { placeEvidence, decidePlacement, candidatePages, type PlaceEvidence, type PicturePlacement } from './placement.ts'
import { fillMissingPages } from '../pdf/fill-pages.ts'
import { insertAtMarker } from '../epub/insert.ts'
import { PRINT_ONLY, ISBN_LINE, formatLike, normaliseIsbnChars } from '../epub/imprint.ts'
import { settings, isHousePrintOnly, variantProps, type StyleRule } from '../settings.ts'
import { languageTag } from '../lang.ts'
import { wordsOf, type CheckSource } from '../check/epub.ts'
import { detectMeta, bodyStart, splitPages, classifyFront } from './front.ts'
import type { PrintPage } from '../pdf/pages.ts'
import { pairPictures, type PdfPicture, type Render } from './pdfpictures.ts'
import type { DecisionNote } from '../review/decisions.ts'

// =============================================================================================
// InDesign EPUB export  →  house-style accessible EPUB 3
// Rules deduced by diffing the InDesign export against the hand-finished reference EPUB
// (Automation/Indesin-to-EPUB-Automation): see README.md in this app for the full list.
// =============================================================================================

export interface ImageChoice {
  src: string // path inside the export
  placement: 'inline' | 'logo' | 'drop'
  alt: string
  /** longer text for a chart or map; linked from the picture with aria-describedby */
  longDesc: string
  /** purely decorative: empty alt on purpose (screen readers skip it) */
  decorative: boolean
  /** where the description came from */
  source: AltSource
  /** an AI draft is not finished until a person approves it */
  approved: boolean
  /** the reviewer typed or unticked this picture; their choice is kept */
  userSet: boolean
  /** the caption that follows the picture in the export */
  caption: string
  /** a little of the text beside the picture, for an AI draft */
  nearby: string
  layers: AltMemory
  spec: SpecPicture | null
  width: number
  height: number
}

export interface Analysis {
  ex: Export
  styles: StyleInfo[]
  meta: BookMeta
  /** where each detected book detail was found, shown next to the field */
  sources: Partial<Record<keyof BookMeta, string>>
  images: ImageChoice[]
  review: ReviewItem[]
  /** the kinds of notes the book has, each reference matched to its note (design §3.4) */
  notes: NoteFinding[]
  /** pictures counted in the print PDF, once it was read for them (IMG-011) */
  printPictures?: number
  /** where each picture came from once the Links folder and the print PDF were used: 'links', 'pdf' (its own picture file), 'page' (drawn from the PDF page) */
  pictureFrom: Map<string, 'links' | 'pdf' | 'page'>
  /** pictures the tool drew from a page, or could not replace: for the review notes, with file name and page */
  pictureNotes: DecisionNote[]
}

export interface BuildInput {
  styles: StyleInfo[]
  meta: BookMeta
  images: ImageChoice[]
  cover?: { name: string; data: Uint8Array }
  /** pages read from the print PDF: used to restore page markers InDesign left out */
  printPages?: PrintPage[]
  /** reviewer corrections: section index (reading order) → section type */
  sectionTypes?: Record<number, SectionType>
  /** reviewer titles for parts that had none, same index as the outline */
  sectionNav?: Record<number, string>
}

export interface BuildResult {
  epub: Uint8Array
  files: Files
  sections: Section[]
  review: ReviewItem[]
  /** what the quality check compares the EPUB against */
  source: CheckSource
  /** per picture: where it went and which signal placed it, with its confidence (design §3.5) */
  pictures: PicturePlacement[]
}

type PBlock = Extract<Block, { t: 'p' }>

// ---------------------------------------------------------------------------------------------
// Step 1: analyse — everything the reviewer needs to confirm before the EPUB is generated
// ---------------------------------------------------------------------------------------------

/** Styles of the export that a client's styleMap names: a style name or a regular expression over it. These decide before any guess. */
function styleMapProfile(ex: Export): Profile {
  const out: Profile = {}
  if (!Object.keys(settings().styleMap).length) return out
  for (const k of new Set(ex.blocks.flatMap((b) => (b.t === 'p' ? [b.key] : [])))) {
    const r = styleRuleFor(k)
    if (r) out[k] = { role: r.role as Role, outClass: r.class ?? '' }
  }
  return out
}

/** The styleMap rule for a style name. A rule naming the style exactly beats a pattern, and of those the last wins: the
 *  layers resolve in order (house, client, series, book), so "remember for this book" overrides the client's rule. */
export function styleRuleFor(key: string): StyleRule | undefined {
  const rules = Object.values(settings().styleMap).filter((x) => !x.text && (ROLES as readonly string[]).includes(x.role))
  // a plain style name (what "remember" saves) names that style only; a match is a pattern when it has regex syntax ("^ihv(\d)$")
  const hits = (x: StyleRule) => { try { return /[\^$*+?()[\]{}|\\]/.test(x.match) && new RegExp(x.match, 'i').test(key) } catch { return false } }
  return rules.findLast((x) => x.match === key) ?? rules.find((x) => x.match && hits(x))
}

/** Where each picture of the export belongs (the cover placeholder is replaced by the uploaded cover). */
function imageChoices(ex: Export, publisher: string, pictures: SpecPicture[]): ImageChoice[] {
  const lastText = ex.blocks.findLastIndex((b) => b.t === 'p' && !!b.text)
  const images: ImageChoice[] = []
  for (const [src, data] of ex.images) {
    // an empty picture is skipped; bytes missing from the package are the same case (reading .length threw)
    if (src === ex.coverImage || !data?.length) continue
    const { width, height } = imageSize(data)
    const at = ex.blocks.findIndex((b) => b.t === 'img' && b.src === src)
    const given = at < 0 ? '' : (ex.blocks[at] as { alt: string }).alt // alt text set in InDesign's object export options
    const around = textAround(ex.blocks, at)
    const fromFile = readImageMetadata(data)
    const fromExport = classifyGivenAlt(given)
    // a wide, short mark is the publisher logo — but not a hairline rule
    const logo = width > 0 && height >= 24 && width / height > 2.5 && width < 1200
    const placement = logo ? 'logo' : at < 0 || at > lastText ? 'drop' : 'inline'
    const fileAlt = logo
      ? `${labelsFor(ex.lang).logoAlt}: ${publisher}`
      : [fromFile?.alt, fromExport.kind === 'file' ? fromExport.text : ''].find((t) => !!t?.trim()) ?? ''
    const choice: ImageChoice = {
      src, width, height, placement, caption: around.caption, nearby: around.nearby,
      alt: '', longDesc: fromFile?.longDesc ?? '', decorative: false, source: 'file', approved: true, userSet: false,
      layers: {
        fileAlt,
        fileLong: fromFile?.longDesc ?? '',
        decorativeHint: !logo && !!decorativeReason({ name: src, width, height }),
        aiAlt: !logo && fromExport.kind === 'ai' ? fromExport.text : '',
        aiLong: '',
      },
      spec: matchSpecPicture(src, pictures) ?? null,
    }
    images.push(settleAlt(choice))
  }
  return images
}

/**
 * The package lacks pictures the export refers to: take them from the print PDF (IMG-009). Returns what could not be placed.
 * What order cannot place is looked for by its page and the text around it (`printPages`); a box with no picture file that
 * fits is drawn from the page with `render`. Whatever is still InDesign's grey placeholder is an error and a review note.
 */
export async function usePdfPictures(
  a: Analysis, pics: PdfPicture[], pictures: SpecPicture[] = [],
  o: { printPages?: PrintPage[]; render?: Render; onRender?: (done: number, total: number) => void } = {},
): Promise<string[]> {
  a.printPictures = pics.filter((p) => !p.full && p.data.length).length
  const { paired, render, all, late, unmatched: none } = pairPictures(a.ex, pics, { printPages: o.printPages, keep: new Set(a.ex.links.used.keys()) })
  const drawn = render.length && o.render ? await o.render(render, o.onRender) : new Map<string, Uint8Array>()
  for (const [src, data] of paired) (a.ex.images.set(src, data), a.pictureFrom.set(src, 'pdf'))
  for (const [src, data] of drawn) (a.ex.images.set(src, data), a.pictureFrom.set(src, 'page'))
  const name = (s: string) => s.split('/').pop() ?? s
  const pageOf = (s: string) => (a.ex.blocks.find((b) => b.t === 'img' && b.src === s) as { page: string } | undefined)?.page ?? ''
  const pagePdf = new Map(render.map((j) => [j.src, j.page]))
  if (paired.size || drawn.size) {
    a.images = imageChoices(a.ex, a.meta.publisher, pictures)
    if (paired.size) a.review.push({ level: 'info', msg: all ? `All ${paired.size} pictures taken from the print PDF at its own resolution (the client asks for pictures from the PDF, not from InDesign).` : `${paired.size} picture(s) were missing from the InDesign package or were InDesign's grey placeholder, or smaller than in the PDF; taken from the print PDF.` })
  }
  if (drawn.size) {
    a.review.push({ level: 'warn', msg: `${drawn.size} picture(s) have no picture file in the print PDF that fits (a map or chart drawn as vectors, or a picture cut by its frame); the page was drawn at ${settings().imageDpi} dpi where the picture stands. Check them: anything printed on top of the picture is in it (${[...drawn.keys()].slice(0, 3).map(name).join(', ')}).` })
    for (const src of drawn.keys())
      a.pictureNotes.push({ step: 'Pictures', item: `${name(src)} was not in the InDesign package`, chosen: `Drawn from print page ${pagePdf.get(src) || pageOf(src) || '?'} of the PDF at ${settings().imageDpi} dpi, because the PDF holds no picture file that fits. Check it: text printed over the picture is in it.`, how: 'guess', where: `picture file ${name(src)}, printed page ${pagePdf.get(src) || pageOf(src) || '?'}` })
  }
  for (const [src, page] of late)
    if (paired.has(src)) a.pictureNotes.push({ step: 'Pictures', item: `${name(src)} was found by its page, not by its place in the book`, chosen: `Took the picture printed on page ${page || '?'} of the PDF, near where the book puts it. Check that it is the right one.`, how: 'guess', where: `picture file ${name(src)}, printed page ${page || '?'}` })
  // what was missing before this step and is neither paired nor drawn (a picture taken from the PDF is not tested for being a placeholder again)
  const unmatched = [...none, ...render.filter((j) => !drawn.has(j.src)).map((j) => j.src)]
  for (const src of unmatched) {
    const page = pageOf(src)
    a.review.push({ level: 'error', msg: `${name(src)} is missing or only InDesign's grey placeholder, and could not be found in the print PDF. Where InDesign gave a grey placeholder, that placeholder is still in the EPUB: replace it by hand.`, where: `picture file ${name(src)}${page ? `, printed page ${page}` : ''}` })
    a.pictureNotes.push({ step: 'Pictures', item: `${name(src)} is missing or only InDesign's grey placeholder`, chosen: 'Not found in the print PDF either. The placeholder (or nothing) is in the EPUB: replace it by hand.', how: 'left', where: `picture file ${name(src)}${page ? `, printed page ${page}` : ''}` })
  }
  return unmatched
}

export type StageFn = (label: string) => void

function finishAnalysis(ex: Export, styles: StyleInfo[], pictures: SpecPicture[]): Analysis {
  const role = new Map(styles.map((s) => [s.key, s.role]))
  const review: ReviewItem[] = []

  const fm = detectMeta(ex, (b) => role.get(b.key) ?? 'p')
  const meta: BookMeta = {
    title: fm.title,
    subtitle: fm.subtitle,
    authors: fm.author,
    publisher: fm.publisher,
    language: languageTag(settings().bookDetails?.language) ?? ex.lang,
    eisbn: fm.eisbn,
    printIsbn: fm.printIsbn,
    rights: fm.rights,
    certifiedBy: '',
    conformsTo: '',
  }
  for (const [k, label] of [['title', 'Title'], ['author', 'Author'], ['publisher', 'Publisher']] as const) {
    const v = k === 'author' ? fm.author : fm[k]
    if (!v) review.push({ level: 'warn', msg: `${label} could not be found in the book — type it in under Book details.` })
    else if (/check/.test(fm.source[k])) review.push({ level: 'warn', msg: `${label} “${v}” was taken from the ${fm.source[k]}.` })
  }

  const images = imageChoices(ex, fm.publisher, pictures)
  if (!ex.footnotes.size && ex.blocks.some((b) => b.t === 'p' && b.el.querySelector('a[href*="footnote"]')))
    review.push({ level: 'warn', msg: 'Footnote references found but no footnote text — check the InDesign export options.' })
  const sources = { title: fm.source.title, subtitle: fm.source.subtitle, authors: fm.source.author, publisher: fm.source.publisher, printIsbn: fm.printIsbn ? 'copyright page' : '' }
  const notes = indesignNotes(ex, (b) => role.get(b.key) ?? 'p')
  const pictureFrom = new Map<string, 'links' | 'pdf' | 'page'>([...ex.links.used.keys()].map((k) => [k, 'links']))
  const pictureNotes: DecisionNote[] = []
  if (ex.links.used.size) review.push({ level: 'info', msg: `${ex.links.used.size} picture(s) taken from the Links folder of the InDesign package (the originals, long side at most ${settings().imageMaxPx} px, RGB JPEG).` })
  for (const [src, link] of ex.links.unreadable) {
    const name = src.split('/').pop() ?? src
    review.push({ level: 'warn', msg: `${name}: its original ${link.split('/').pop()} is in the Links folder, but this tool cannot read that file type (TIFF, PSD, AI, EPS). The picture comes from the print PDF.`, where: `picture file ${name}` })
  }
  return { ex, styles, meta, sources, images, review, notes, pictureFrom, pictureNotes }
}

/** Read the export, decide styles, then the front matter. `onStage` fires before each step (the caller can paint between them). */
export function analyze(files: Files, saved: Profile = {}, pictures: SpecPicture[] = [], onStage?: StageFn): Analysis {
  onStage?.('Reading the export')
  const ex = readExport(files)
  onStage?.('Deciding styles')
  const styles = inferProfile(ex, { ...saved, ...styleMapProfile(ex) })
  onStage?.('Front matter and pictures')
  return finishAnalysis(ex, styles, pictures)
}

const tick = () => new Promise((r) => setTimeout(r, 0))

/** Same as analyze, yielding between stages so a status line can paint while a long book is read. */
export async function analyzeSteps(files: Files, saved: Profile = {}, pictures: SpecPicture[] = [], onStage: StageFn = () => {}): Promise<Analysis> {
  onStage('Reading the export')
  await tick()
  const ex = readExport(files)
  onStage('Deciding styles')
  await tick()
  const styles = inferProfile(ex, { ...saved, ...styleMapProfile(ex) })
  onStage('Front matter and pictures')
  await tick()
  return finishAnalysis(ex, styles, pictures)
}

/** The caption after a picture, and a little of the text before it. */
function textAround(blocks: Block[], at: number): { caption: string; nearby: string } {
  if (at < 0) return { caption: '', nearby: '' }
  let caption = ''
  for (let j = at + 1; j < blocks.length && j < at + 8; j++) {
    const n = blocks[j]
    if (n.t === 'pb') continue
    if (n.t === 'img') break
    if (n.t !== 'p' || !n.text.trim()) continue
    if (n.text.length > 500) break
    caption = n.text.replace(/\s+/g, ' ').trim()
    break
  }
  let nearby = ''
  for (let j = at - 1; j >= 0 && at - j < 8; j--) {
    const n = blocks[j]
    if (n.t === 'p' && n.text.trim()) {
      nearby = n.text.replace(/\s+/g, ' ').trim().slice(0, 280)
      break
    }
  }
  return { caption, nearby }
}

/** A picture caption style (German BU / Bildunterschrift, Spanish pie / leyenda, or a name that says caption). */
/** styles whose lines are short on purpose: never joined to the next paragraph */
const NO_JOIN_STYLE = /verse|vers[oi]|poe[mst]|poesia|quote|cita|extract|epigra|dialog|toc|contents|[ií]ndice|index|caption|credit|cr[eé]dito|note|nota|t[ií]tul|title|head|ladillo|list|bullet|vi[ñn]eta/i
/** the second paragraph goes on with the first: the first is a real line of prose that stops mid-sentence (or mid-word, at a hyphen), the second starts in lowercase */
export const continuesSentence = (a: string, b: string): boolean => {
  const x = a.trim()
  const y = b.trim()
  return x.length > 25 && !!y && !/[.!?:;…”’»)\]"]$/.test(x) && /^[(“‘"'«]?\p{Ll}/u.test(y)
}
/** What goes between two joined pieces, from their raw source text: ' ' (a space), '' (nothing: one word broken
 *  with no hyphen or at a soft hyphen; a real hyphen is kept as typed) or 'unhyphenate' (drop the line-end hyphen:
 *  the book spells the word whole elsewhere). `words` counts each lowercase word in the book. */
export const joinGlue = (a: string, b: string, words: Map<string, number>): ' ' | '' | 'unhyphenate' => {
  const l = a.match(/([\p{L}\p{M}]+)([-‐­]?)$/u)
  const r = b.match(/^[\p{L}\p{M}]+/u)
  if (!l || !r) return ' ' // the source has its space, or punctuation meets
  const n = (w: string) => words.get(w.toLowerCase()) ?? 0
  if (l[2] === '­') return ''
  if (l[2]) return n(l[1] + r[0]) > 0 ? 'unhyphenate' : ''
  // ponytail: a fragment is a word if the book has it somewhere else; two such words that never occur run together keep the space
  return n(l[1]) > 1 && n(r[0]) > 1 && n(l[1] + r[0]) === 0 ? ' ' : ''
}
const CAPTION_STYLE = /(?:^|[\s_-])(?:captions?\d*|bildunterschrift|bildlegende|figcaption|leyenda|bu|pie)(?:$|[\s_-])/i

/** Alt text written into the e-book. Decorative pictures are empty on purpose. A missing description stays empty: the word "Bild" is not a description.
 *  The caption, when the next paragraph is a caption style, is a figcaption inside the figure (FIG-001, FIG-003). */
function pictureHtml(c: ImageChoice, name: string, longId: string, lang: string, caption?: { cls: string; inner: string }): string {
  const described = longId ? ` aria-describedby="${longId}"` : ''
  const long = longId ? longDescHtml(longId, c.longDesc, lang) : ''
  const f = figureWrap('fig_group')
  const tag = settings().markup.figure?.tag === 'div' ? 'div' : 'figure'
  const cap = caption ? (tag === 'figure' ? `<figcaption><p class="${esc(caption.cls)}">${caption.inner}</p></figcaption>` : `<p class="${esc(caption.cls)}">${caption.inner}</p>`) : ''
  if (c.decorative) return `${f.open}<img alt="" role="presentation" src="${name}"/>${cap}${f.close}`
  const alt = c.alt.trim() && !isPlaceholderAlt(c.alt) ? c.alt.trim() : ''
  return `${f.open}<img alt="${esc(alt)}"${described} src="${name}"/>${long}${cap}${f.close}`
}

export const norm = (s: string) =>
  s.replace(/\u00AD/g, '').toLocaleLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]+/gu, '')

// ---------------------------------------------------------------------------------------------
// Step 2: build
// ---------------------------------------------------------------------------------------------

interface Sec {
  type: SectionType
  stem: string
  headId: string
  label: PBlock[]
  title: PBlock[]
  items: Block[]
  labelText: string
  titleText: string
  nav: string
  parent?: Sec
  firstPage?: string
}

/** The element a section's own heading is written as: h2 for a chapter typed as a paragraph (house style), h1 for a part or
 *  a chapter the export already marked <h1>, or the client's template (HD-07). */
function sectionHeadTag(s: Sec): string {
  const first = s.title[0] ?? s.label[0]
  if (!first) return ''
  const srcTag = tag(first.el)
  const tpl = s.type === 'chapter' ? settings().markup['chapter-title'] : s.type === 'part' ? settings().markup['part-title'] : undefined
  const want = tpl?.tag ?? (s.type === 'chapter' && settings().chapterTag === 'h2' ? 'h2' : undefined)
  return want && /^h[1-6]$/.test(want) ? want : s.type === 'part' || srcTag === 'h1' ? 'h1' : 'h2'
}

/** The class a client's content rule gives a paragraph: its text matches, its style is only an override, and it has the shape the rule asks for. */
export function contentClass(b: { key: string; text: string }, d: Decls): string | undefined {
  if (!isOverride(b.key)) return undefined
  for (const r of Object.values(settings().styleMap)) {
    if (!r.text || !r.class) continue
    let hit = false
    try { hit = new RegExp(r.text, 'iu').test(b.text.trim()) } catch { /* a bad pattern matches nothing */ }
    const hang = px(d['text-indent']) < 0
    const left = px(d['margin-left'])
    if (hit && (r.layout !== 'block' || (!hang && left > 0)) && (r.layout !== 'hanging' || (hang && left > 0)) && left >= (r.minInset ?? 0)) return r.class
  }
}

/** The client's styleMap decides the role and class of the styles it names, whenever the spec was opened (after the analysis, in the app).
 *  A style the person changed on the Structure step (it differs from what the analysis gave) keeps the person's choice. */
function withStyleMap<T extends { key: string; role: string; outClass: string }>(styles: T[], analysed: T[]): T[] {
  if (!Object.keys(settings().styleMap).length) return styles
  const was = new Map(analysed.map((s) => [s.key, s]))
  return styles.map((s) => {
    const w = was.get(s.key)
    if (w && (w.role !== s.role || w.outClass !== s.outClass)) return s
    const r = styleRuleFor(s.key)
    return r ? { ...s, role: r.role, outClass: r.class || s.outClass } : s
  })
}

export function build(a: Analysis, rawInput: BuildInput): BuildResult {
  const input = { ...rawInput, styles: withStyleMap(rawInput.styles, a.styles) }
  const { ex } = a
  const { meta } = input
  const L = labelsFor(meta.language)
  const review: ReviewItem[] = [...a.review]
  const dropped: string[] = [] // text deliberately left out, for the completeness check
  const prof = new Map(input.styles.map((s) => [s.key, s]))
  const roleOf = (b: PBlock): Role => prof.get(b.key)?.role ?? 'p'
  const classOf = (b: PBlock) => (roleOf(b) === 'p' && contentClass(b, declsOf(b))) || (prof.get(b.key)?.outClass ?? 'noindent')
  const kindOf = (b: PBlock) => (/^h[1-6]$/.test(tag(b.el)) ? tag(b.el) : 'p')
  const declsOf = (b: PBlock): Decls => ex.css.decls(kindOf(b), b.classes)
  // a style's own definition, without the one-off overrides of a particular paragraph: the epigraph's
  // "align right" must not become the alignment of every paragraph in that style
  const styleDeclsOf = (b: PBlock): Decls => {
    const named = b.classes.filter((c) => !isOverride(c))
    return named.length ? ex.css.decls('p', named) : declsOf(b)
  }
  // the body text style (the most used paragraph style): sizes and lengths are measured against it
  const bodyKey = [...input.styles].filter((x) => x.role === 'p').sort((x, y) => y.count - x.count)[0]?.key
  const bodyDecls = ex.css.decls('p', ex.blocks.find((b): b is PBlock => b.t === 'p' && b.key === bodyKey)?.classes ?? [])

  // ---- 2a. split the block stream into sections --------------------------------------------
  const opening: Block[] = []
  const imprint: PBlock[] = []
  const secs: Sec[] = []
  let cur = null as Sec | null // assigned inside newSec(); the cast stops TS narrowing it to null
  let seenChapter = false
  // page markers after the last line of text are back-cover / blank pages: not in the e-book
  const lastText = ex.blocks.findLastIndex((b) => b.t === 'p' && !!b.text)
  const blocks = ex.blocks.filter((b, i) => i <= lastText || b.t !== 'pb')
  // everything before the first chapter / known section is front matter, sorted by content in 2b
  const start = bodyStart(blocks, roleOf)
  // a short subheading opens its own section only when the contents lists it (back matter).
  // An in-chapter "Notes" heading is not a contents entry and stays with its chapter, so its notes stay linked.
  const tocNames = new Set(blocks.flatMap((b) => (b.t === 'p' && b.text && roleOf(b) === 'toc' ? [norm(tocEntryText(b.el))] : [])))
  // the contents may shorten a heading ("Autor" for "Der Autor")
  // a subheading text that recurs (every chapter of an edited volume ends with "Conclusiones") never opens a section:
  // the book's own one is set in a chapter-title style
  const subheadUses = new Map<string, PBlock[]>()
  for (const b of blocks) if (b.t === 'p' && b.text && /^h[2-5]$/.test(roleOf(b))) subheadUses.set(norm(b.text), [...(subheadUses.get(norm(b.text)) ?? []), b])
  const lastUse = (b: PBlock) => { const u = subheadUses.get(norm(b.text)); return !u || u.length < 2 }
  const listed = (text: string) => {
    const x = norm(text)
    if (!x || tocNames.has(x)) return tocNames.has(x)
    for (const n of tocNames) if (n.length >= 4 && x.endsWith(n) && x.length - n.length <= 6) return true
    return false
  }
  for (const b of blocks.slice(0, start)) {
    if (b.t === 'p' && !b.text) {
      for (const el of Array.from(b.el.querySelectorAll('*'))) {
        const n = pageBreakOf(el)
        if (n !== null) opening.push({ t: 'pb', n })
      }
    } else if (b.t !== 'p' || roleOf(b) !== 'drop') opening.push(b)
    else dropped.push(b.text)
  }
  const newSec = (type: SectionType): Sec => {
    const s: Sec = { type, stem: '', headId: '', label: [], title: [], items: [], labelText: '', titleText: '', nav: '' }
    // page markers right before a heading belong to the new section
    const prev = cur ? cur.items : opening
    const moved: Block[] = []
    // a section holding only its heading (a part page) keeps the marker of its own page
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
      // empty paragraph: keep only page markers hidden inside it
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
    // a stray symbol glyph before a heading ("=Epilogue": a dingbat from another font) is not part of the title
    if (/^(chapter-title|chapter-label|section-title)$/.test(r) && /^[=~#*]+(?=\p{L})/u.test(b.text)) {
      const walker = (el: Node): boolean => {
        for (const c of Array.from(el.childNodes)) {
          if (c.nodeType === 3 && (c.textContent ?? '').trim()) {
            c.textContent = (c.textContent ?? '').replace(/^\s*[=~#*]+/, '')
            if (!c.textContent && c.parentNode && c.parentNode !== b.el && !(c.parentNode.textContent ?? '').trim()) c.parentNode.parentNode?.removeChild(c.parentNode)
            return true
          }
          if (c.nodeType === 1 && walker(c)) return true
        }
        return false
      }
      walker(b.el)
      b.text = b.text.replace(/^[=~#*]+/, '')
    }
    if (r === 'drop') {
      dropped.push(b.text)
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
    // a label line alone ("CHAPTER 1", "Part II", "ACT ONE") whose title is set in a heading style of its own
    // (section-title, h2…): the title joins the label, so label, title and body stay ONE file
    const takeTitleHeading = (s: Sec) => {
      if (s.title.length) return
      let j = i + 1
      while (j < blocks.length && blocks[j].t === 'p' && !(blocks[j] as PBlock).text) j++
      const n = blocks[j]
      if (!n || n.t !== 'p' || !n.text || n.text.length > 160 || isLabelLine(n.text)) return
      if (!/^(section-title|h[2-5]|chapter-title|part-title)$/.test(roleOf(n))) return
      i = j
      s.title.push(n)
    }
    // a contents line typed in the book ("Introduction<tab>10", "Chapter 1<tab>Normandy<tab>12") stays in the contents page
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
      // "Índice", "Prólogo", "Agradecimientos" set in the chapter-title style are not chapters
      const t = sectionTypeOf(b.text)
      const s = newSec(t && t !== 'chapter' ? t : 'chapter')
      s.title.push(b)
      takeFollowing('chapter-title', s.title)
      seenChapter = true
    } else if ((r === 'section-title' && !(cur?.type === 'chapter' && !sectionTypeOf(b.text))) || ((r === 'h2' || r === 'h3' || r === 'h4' || r === 'h5') && sectionTypeOf(b.text) && b.text.length <= 80 && listed(b.text) && lastUse(b) && !(cur?.type === 'chapter' && secs.some((x) => x.title.some((t) => norm(t.text) === norm(b.text)))))) {
      // (an edited volume repeats "Introducción" as a subheading in every chapter: only the book's own, listed once, opens a section)
      // a subheading style is also used for "Notes", "Bibliography", "The author": those open their own section
      const s = newSec(sectionTypeOf(b.text) ?? 'other')
      s.title.push(b)
      if (s.type === 'other') review.push({ level: 'warn', msg: `Section "${b.text}" has an unknown type — exported as generic ${seenChapter ? 'back' : 'front'} matter.`, where: b.text })
    } else (cur ? cur.items : opening).push(b)
  }

  // ---- 2a'. a run of chapter titles with (almost) nothing under them is a set of page tabs the layout placed
  // apart from the text they label (the export lists those frames after the story): keep their pictures and
  // captions in the section before, rather than a row of empty chapter files
  {
    const words = (x: Sec) => x.items.reduce((n, b) => n + (b.t === 'p' && b.text ? b.text.split(/\s+/).filter(Boolean).length : 0), 0)
    const tiny = (x: Sec) => x.type === 'chapter' && !x.label.length && words(x) < 30
    for (let i = 1; i < secs.length; i++) {
      let j = i
      while (j < secs.length && tiny(secs[j])) j++
      if (j - i >= 3) {
        const run = secs.splice(i, j - i)
        for (const r of run) secs[i - 1].items.push(...r.items)
        review.push({ level: 'warn', msg: `${run.length} chapter titles had no text under them (${run.map((r) => r.titleText || r.title.map((t) => t.text).join(' ')).join(', ')}) — treated as page tabs; their pictures stay in the section before. Check the reading order against the print PDF.` })
      }
    }
  }

  // ---- 2a-region. a region opener of a guidebook ("Il Vietnam del Nord": a map, a few lines, then the long
  // chapters of that region) is a part divider, not a chapter of its own
  {
    const words = (x: Sec) => x.items.reduce((n, b) => n + (b.t === 'p' && b.text ? b.text.split(/\s+/).filter(Boolean).length : 0), 0)
    const head = (x: Sec) => x.title.map((t) => t.text).join(' ')
    if (secs.filter((x) => x.type === 'chapter').length >= 8 && !secs.some((x) => x.type === 'part'))
      for (let i = 0; i + 1 < secs.length; i++) {
        const x = secs[i]
        if (x.type === 'chapter' && !x.label.length && words(x) < 250 && secs[i + 1].type === 'chapter' && words(secs[i + 1]) >= 1000 && /\b(nord|sud|centrale?|north|south|central|norte|sur|centro|norden|s[üu]den)\b/i.test(head(x))) {
          x.type = 'part'
          review.push({ level: 'warn', msg: `"${head(x)}" opens a region and is exported as a part divider, not a chapter.` })
        }
      }
  }

  // ---- 2a-subregion. under the region parts of a guidebook, a few dozen words that only name the next
  // place ("Hai Phong e Cat Ba") are the opening of the section that follows, not a chapter of their own.
  {
    const words = (x: Sec) => x.items.reduce((n, b) => n + (b.t === 'p' && b.text ? b.text.split(/\s+/).filter(Boolean).length : 0), 0)
    if (secs.filter((x) => x.type === 'part').length >= 2 && secs.filter((x) => x.type === 'chapter').length >= 6) {
      const sub = input.styles.find((s) => s.role === 'h2' || s.role === 'h3')?.key
      const regionWord = /\b(nord|sud|centrale?|north|south|central|norte|sur|centro|norden|s[üu]den)\b/i
      for (let i = 0; i < secs.length - 1; ) {
        const x = secs[i]
        const nx = secs[i + 1]
        const title = x.title.map((t) => t.text).join(' ')
        const opener = x.type === 'chapter' && !x.label.length && words(x) > 0 && words(x) < 120 && !sectionTypeOf(title) && !regionWord.test(title)
        if (!opener) { i++; continue }
        const heads = x.title.filter((b): b is PBlock => b.t === 'p')
        if (sub) for (const h of heads) h.key = sub
        // a chain of short openers ("Hai Phong", then "Nam Dinh") collapses into the next real chapter
        if (nx.type === 'chapter' && words(nx) > 0) {
          const n = words(x)
          nx.items.unshift(...heads, ...x.items)
          secs.splice(i, 1)
          review.push({ level: 'info', msg: `"${title}" is a short place opener (${n} words) and stays inside the next section.` })
          continue
        }
        // the opener sits on the last page of a region, and the next section is the following part
        const prev = i > 0 ? secs[i - 1] : undefined
        if ((nx.type === 'part' || nx.type !== 'chapter') && prev?.type === 'chapter') {
          const n = words(x)
          prev.items.push(...heads, ...x.items)
          secs.splice(i, 1)
          review.push({ level: 'info', msg: `"${title}" is a short place opener (${n} words) and stays inside the previous section.` })
          continue
        }
        i++
      }
    }
  }

  // ---- 2a''. a short unlabelled "chapter" before the contents page (an author's name in the chapter style on the
  // title pages) is a front page, not a chapter
  {
    const words = (x: Sec) => x.items.reduce((n, b) => n + (b.t === 'p' && b.text ? b.text.split(/\s+/).filter(Boolean).length : 0), 0)
    const tocAt = secs.findIndex((x) => x.type === 'toc')
    for (let i = tocAt - 1; i >= 0; i--) {
      const x = secs[i]
      if ((x.type === 'chapter' || x.type === 'other') && !x.label.length && words(x) < 30 && !sectionTypeOf(x.title.map((t) => t.text).join(' '))) {
        secs.splice(i, 1)
        opening.push(...x.title, ...x.items)
      }
    }
  }

  // ---- 2b. front pages by content: half-title, title page, copyright, dedication, epigraph ----
  const mk = (type: SectionType, items: Block[]): Sec => ({ type, stem: '', headId: '', label: [], title: [], items, labelText: '', titleText: '', nav: '' })
  const front: Sec[] = []
  for (const fp of classifyFront(splitPages(opening), roleOf, meta.title)) {
    const type: SectionType = fp.kind
    const last = front[front.length - 1]
    if (last && last.type === type && type !== 'other') last.items.push(...fp.blocks)
    else front.push(mk(type, fp.blocks))
  }
  // headings of known kinds that sat among the front pages keep their own section
  for (const f of front) {
    if (f.type !== 'other' && f.type !== 'toc') continue
    const h = f.items.find((x): x is PBlock => x.t === 'p' && !!x.text && (roleOf(x) === 'section-title' || (f.type === 'toc' && sectionTypeOf(x.text) === 'toc')))
    if (h) {
      f.title.push(h)
      f.items = f.items.filter((x) => x !== h)
      if (f.type === 'other') f.type = sectionTypeOf(h.text) ?? 'other'
    }
  }
  // imprint lines printed elsewhere in the book (often on the last page) join the copyright page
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
  if (!cp) review.push({ level: 'warn', msg: 'No imprint / copyright text found — the EPUB has no copyright page.' })
  const all = [...front, ...secs]
  for (const [i, t] of Object.entries(input.sectionTypes ?? {})) if (all[Number(i)]) all[Number(i)].type = t

  // Safety net (Req 4): no chapters but >3 'other' bm sections => level 'error' review item, never silent
  const numChapters = all.filter((s) => s.type === 'chapter').length
  const numOtherBm = all.filter((s) => s.type === 'other' && all.indexOf(s) >= (all.findIndex((x) => x.type === 'chapter') >= 0 ? all.findIndex((x) => x.type === 'chapter') : 0)).length
  if (numChapters === 0 && numOtherBm > 3) {
    review.push({
      level: 'error',
      msg: `No chapters found, but ${numOtherBm} unrecognised sections were exported as back matter — check heading and chapter styles.`,
    })
  }

  // ---- 2c. names, ids, navigation labels -----------------------------------------------------
  const counters = new Map<string, number>()
  let chapterNo = 0
  let lastPart: Sec | undefined
  for (const s of all) {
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
      s.stem = s.type === 'other'
        ? `${all.indexOf(s) < all.findIndex((x) => x.type === 'chapter') ? `fm${String(n).padStart(2, '0')}` : `bm${n}`}`
        : s.type === 'copyright' && meta.publisher?.toLowerCase().includes('gradiva')
          ? (n > 1 ? `copy${n}` : 'copy')
          : n > 1 ? `${m.file}${n}` : m.file
      s.headId = s.stem
    }
    const say = (b: PBlock) => inlineText(b.el, ex.css, meta.language)
    s.labelText = s.label.map(say).join(' ')
    s.titleText = s.title.map(say).join(' ')
    s.nav =
      s.type === 'part' && s.labelText
        ? `${sentence(s.labelText)}: ${s.titleText}`
        : s.labelText && s.titleText
          ? `${s.labelText}${/[.:]$/.test(s.labelText) ? '' : '.'} ${s.titleText}`
          : s.labelText || s.titleText
    if (s.type === 'part') lastPart = s
    else if (s.type === 'chapter' && lastPart) s.parent = lastPart
    else if (s.type !== 'chapter') lastPart = undefined
    s.firstPage = s.items.find((x) => x.t === 'pb')?.t === 'pb' ? (s.items.find((x) => x.t === 'pb') as { n: string }).n : undefined
  }
  const setNav = (type: SectionType, label: string) => all.filter((s) => s.type === type).forEach((s) => (s.nav ||= label))
  setNav('halftitle', L.halftitle)
  setNav('title', L.title)
  setNav('copyright', L.copyright)
  for (const [i, nav] of Object.entries(input.sectionNav ?? {})) {
    const t = nav.trim()
    if (t && all[Number(i)]) all[Number(i)].nav = t
  }

  // ---- 2d. link table-of-contents style sections -------------------------------------------
  const headingIds = new Map<PBlock, string>()
  // rebuilt entries, each with the paragraph it came from (page markers stay between the entries)
  const tocHtml = new Map<Sec, { html: string; src: PBlock }[]>()
  // the chapters the printed contents lists, with the page it prints and the page the chapter really starts on (cross-check)
  const tocChapters: { title: string; printed?: string; first?: string }[] = []
  let tocSeen = false
  const showPages = settings().tocPageNumbers === 'show'
  // chapter → its first heading, when the printed contents lists that heading right under the chapter (a subtitle)
  const subtitles = new Map<Sec, string>()
  const printedTogether = new Set<Sec>() // the contents page prints title and subtitle as one line: the menu does too
  let secNo = 0
  const repaired: string[] = []
  // h2 is an exact match only. A fuzzy "same page" match on h2 turned exercise lines into chapter entries.
  const subheads = all.flatMap((s) =>
    s.items.filter((b): b is PBlock => b.t === 'p' && /^h[2-5]$/.test(roleOf(b))).map((b) => ({ b, s })),
  )
  const headings = subheads.filter((x) => /^h[345]$/.test(roleOf(x.b)))
  for (const s of all) {
    const entries = s.items.filter((b): b is PBlock => b.t === 'p')
    const tocLines = entries.filter((b) => b.text && roleOf(b) === 'toc')
    const tocShare = tocLines.length / Math.max(1, entries.filter((b) => b.text).length)
    // a list of credits is not a contents page; a list whose lines are contents entries (an exercise list) is
    const tocLike = s.type === 'toc' || (s.type === 'list' && tocShare >= 0.5) || (entries.length > 2 && tocShare >= 0.5)
    if (!tocLike) continue
    const out: { html: string; src: PBlock }[] = []
    if (s.type === 'toc') tocSeen = true
    // Contents entries whose printed page numbers are glued to the end of the title with no tab or span ("\tIntroduction4", "\t1. The Home6")
    const GLUED_PG = /^(.*?[\p{L}\p{P}])\s*(\d{1,3})$/u
    const gluedNums = entries.map((e) => {
      if (tocPageOf(e.el)) return undefined
      const m = tocEntryText(e.el).match(GLUED_PG)
      return m ? Number(m[2]) : undefined
    })
    const definedGlued = gluedNums.filter((x): x is number => x !== undefined)
    const nonEmptyEntries = entries.filter((e) => e.text.trim())
    const gluedNonDec = definedGlued.length >= 2 && definedGlued.filter((n, idx) => idx === 0 || n >= definedGlued[idx - 1]).length >= Math.ceil(definedGlued.length * 0.7)
    const useGlued = s.type === 'toc' && nonEmptyEntries.length > 0 && definedGlued.length * 2 >= nonEmptyEntries.length && gluedNonDec
    let lastTarget: Sec | undefined
    let prose = false
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i]
      let raw = tocEntryText(e.el)
      let page = tocPageOf(e.el)
      let strippedGlued = false
      if (!page && useGlued) {
        const m = raw.match(GLUED_PG)
        const nFull = norm(raw)
        const exactFull = all.some((x) => x !== s && nFull && (norm(x.labelText + x.titleText) === nFull || norm(x.titleText) === nFull || norm(x.nav) === nFull))
        if (m && !exactFull) {
          raw = m[1].trim()
          page = m[2]
          strippedGlued = true
        }
      }
      // (NAV-02) the printed number stays beside the entry, outside the link, for the CSS to set at the right edge
      const pg = showPages && page ? `<span class="toc_pg">${esc(page)}</span>` : ''
      const n = norm(raw)
      const ctx = inlineCtx(ex, meta.language, L, () => '', () => '')
      const html = fusedTocPage(e.el) || strippedGlued ? esc(raw) : inlineHtml(e.el, ctx, { heading: true, stripPageNumber: true })
      // "Autor" in the contents is the section "Der Autor": the same words, with a short article in front
      const sameTitle = (t: string) => {
        const x = norm(t)
        return !!x && (x === n || (n.length >= 4 && x.endsWith(n) && x.length - n.length <= 6))
      }
      // running prose set in the same frame after the contents (a foreword and its signature) is not an entry
      if (!page && (raw.split(/\s+/).length > 20 || (prose && raw.split(/\s+/).length <= 3))) {
        prose = true
        out.push({ html: `<p>${html}</p>`, src: e })
        continue
      }
      let target = all.find((x) => x !== s && n && (norm(x.labelText + x.titleText) === n || norm(x.titleText) === n || norm(x.nav) === n || sameTitle(x.nav) || sameTitle(x.titleText)))
      // one contents line "1. Title: subtitle 15" for a chapter whose title and subtitle are two headings: the chapter, and its subtitle
      if (!target && n) {
        const firstHead = (x: Sec) => x.items.find((b): b is PBlock => b.t === 'p' && !!b.text)
        const both = all.find((x) => {
          const h = x !== s && x.type === 'chapter' ? firstHead(x) : undefined
          return !!h && /^h[2-5]$/.test(roleOf(h)) && (norm(x.labelText + x.titleText + h.text) === n || norm(x.titleText + h.text) === n)
        })
        if (both) {
          target = both
          printedTogether.add(both)
          const h = firstHead(both)!
          subtitles.set(both, raw.slice(raw.toLocaleLowerCase().lastIndexOf(h.text.trim().slice(0, 4).toLocaleLowerCase())).trim() || h.text)
        }
      }
      const labelOnly = !target && all.find((x) => x !== s && x.labelText && norm(x.labelText) === n)
      if (labelOnly && labelOnly.type === 'part') {
        // "Primera parte" + next entry "Identifica tu…" → one linked entry
        const next = entries[i + 1]
        if (next && norm(next.text) === norm(labelOnly.titleText)) i++
        out.push({ html: `<p class="toc_2"><a href="${labelOnly.stem}.xhtml">${headingInner(labelOnly, 'toc_2a')}</a></p>`, src: e })
        continue
      }
      // a line that only continues the previous entry's title ("…débil / de Sheinbaum 175") is not an entry
      if (!target && lastTarget && n && norm(lastTarget.titleText).endsWith(n) && n !== norm(lastTarget.titleText)) {
        dropped.push(e.text)
        continue
      }
      if (target) {
        lastTarget = target
        if (s.type === 'toc' && target.type === 'chapter') tocChapters.push({ title: target.nav, printed: page, first: target.firstPage })
        // chapter entries are toc_1a; front and back matter (Conclusión, Apéndice, Glosario) toc_1, as in print (V3 row 18)
        // the first plain entry after a run of chapters has space above it (toc_1t)
        const cls = target.type === 'part' ? 'toc_2' : target.type === 'chapter' ? 'toc_1a' : /class="toc_1a"/.test(out[out.length - 1]?.html ?? '') ? 'toc_1t' : 'toc_1'
        out.push({ html: `<p class="${cls}"><a href="${target.stem}.xhtml">${target.type === 'part' ? headingInner(target, 'toc_2a') : html}</a>${target.type === 'part' ? '' : pg}</p>`, src: e })
        continue
      }
      if (labelOnly) {
        lastTarget = labelOnly
        // the export lost the chapter title ("2." only): rebuild the entry from the chapter heading
        if (s.type === 'toc' && labelOnly.titleText && !n.replace(norm(labelOnly.labelText), '')) {
          out.push({ html: `<p class="toc_1a"><a href="${labelOnly.stem}.xhtml">${esc(labelOnly.nav)}</a>${pg}</p>`, src: e })
          repaired.push(labelOnly.nav)
        } else out.push({ html: `<p class="toc_3"><a href="${labelOnly.stem}.xhtml">${html}</a></p>`, src: e })
        continue
      }
      const h = subheads.find((x) => norm(x.b.text) === n || sameTitle(x.b.text)) ?? headings.find((x) => page && x.b.page === page && (norm(x.b.text).includes(n) || n.includes(norm(x.b.text))))
      if (h) {
        if (!headingIds.has(h.b)) headingIds.set(h.b, `sec${++secNo}`)
        // a heading that opens the chapter just listed is that chapter's subtitle
        const subtitle = lastTarget?.type === 'chapter' && h.s === lastTarget && lastTarget.items.find((x) => x.t === 'p' && !!x.text) === h.b
        if (subtitle) subtitles.set(lastTarget!, raw) // as the contents page prints it (a hyphen the heading lost stays)
        out.push({ html: `<p class="${subtitle ? 'toc_1s' : 'toc_1a'}"><a href="${h.s.stem}.xhtml#${headingIds.get(h.b)}">${html}</a>${pg}</p>`, src: e })
        continue
      }
      const byPage = page && all.find((x) => x.firstPage === page)
      if (byPage && byPage === lastTarget) continue
      if (byPage) {
        out.push({ html: `<p class="toc_1"><a href="${byPage.stem}.xhtml">${html}</a>${pg}</p>`, src: e })
        review.push({ level: 'warn', msg: `TOC entry "${e.text}" linked by page number only (text did not match a heading).`, where: s.stem })
        continue
      }
      out.push({ html: `<p class="toc_1">${html}${pg}</p>`, src: e })
      review.push({ level: 'error', msg: `TOC entry "${e.text}" could not be linked to any section.`, where: s.stem })
    }
    tocHtml.set(s, out)
    if (repaired.length) review.push({ level: 'info', msg: `Contents: ${repaired.length} entr${repaired.length === 1 ? 'y' : 'ies'} had lost their chapter title in the InDesign export and were rebuilt from the chapter headings (${repaired.slice(0, 3).join('; ')}${repaired.length > 3 ? '…' : ''}).`, where: s.stem })
    // every chapter and part should be reachable from the printed contents
    const linked = new Set([...out.map((x) => x.html).join('\n').matchAll(/href="([^"#]+)\.xhtml/g)].map((m) => m[1]))
    const missing = all.filter((x) => (x.type === 'chapter' || x.type === 'part') && !linked.has(x.stem))
    if (s.type === 'toc' && missing.length) review.push({ level: 'warn', msg: `Contents page does not list: ${missing.map((x) => x.nav).slice(0, 5).join('; ')}${missing.length > 5 ? '…' : ''}. They are still in the navigation menu.`, where: s.stem })
  }

  // book-level sanity checks: a chapter of a few lines, one section that is most of the book, an overlong copyright page
  const wordCount = (s: Sec) => s.items.reduce((n, b) => n + (b.t === 'p' ? b.text.split(/\s+/).filter(Boolean).length : 0), 0)
  const chapterLinks = [...tocChapters]
  for (const m of crossChecks(all.map((s) => ({ type: s.type, nav: s.nav, words: wordCount(s) })), tocSeen ? chapterLinks : undefined)) review.push({ level: 'warn', msg: m, kind: 'cross-check' })

  // (NAV-03) "Natur" + its listed subtitle → "Natur: Ackerland, Grünfläche, Urban Gardening" in the menu and the <title>
  {
    for (const [sec, sub] of subtitles) {
      if (!settings().navSubtitle && !printedTogether.has(sec)) continue
      if (input.sectionNav?.[all.indexOf(sec)]?.trim()) continue
      if (sec.nav && sub) sec.nav = `${sec.nav}${/[.:!?]$/.test(sec.nav) ? '' : ':'} ${sub}`
    }
  }

  // ---- 2e. render every section ---------------------------------------------------------------
  const seenPages = new Set<string>()
  const idFile = new Map<string, string>()
  const usedClasses = new Map<string, { tag: string; decls: Decls }>()
  const variants = new Map<string, string>() // "p.Style|rule" → variant class name
  const alignTally = new Map<string, Map<string, number>>() // how the source aligns each style's paragraphs
  const imgOut: ImageOut[] = []
  const lostPics: string[] = [] // pictures the export refers to that the package does not hold
  const imgChoice = new Map(input.images.map((i) => [i.src, i]))
  const imgName = (src: string) => withRealExt('images/' + src.split('/').pop()!.toLowerCase().replace(/[^a-z0-9._-]+/g, '_'), ex.images.get(src) ?? new Uint8Array())
  let linkedNotes = 0
  let fnNo = 0
  const fnSeen = new Map<string, string>()
  // end notes are collected on the book's notes page when the book has one (Anmerkungen);
  // a book whose hand-finished EPUB keeps them under each chapter (no notes section) stays that way
  const collectEndnotes = settings().noteSpot === 'book-end' || (settings().noteSpot === 'auto' && all.some((x) => x.type === 'notes'))
  const endnoteList: { n: string; marker: string; file: string; li: Element }[] = []
  const notesStem = all.find((x) => x.type === 'notes')?.stem ?? SECTION_META.notes.file
  const notesFile = `${notesStem}.xhtml`
  const logos = input.images.filter((i) => i.placement === 'logo')
  // Pictures dumped far from the page they illustrate. The caption is held out of the HTML
  // until page markers exist, then inserted after that page's marker. `token` marks the old spot.
  const moveImg = new Map<Block, string>()
  const moveCap = new Set<PBlock>()
  // per picture, every signal that says where it belongs (design §3.5); decided once the page markers exist
  const placeEv = new Map<string, PlaceEvidence[]>()
  const addEv = (src: string, e: PlaceEvidence) => placeEv.set(src, [...(placeEv.get(src) ?? []), e])
  const candidates = (c: ImageChoice) => candidatePages(`${c.caption} ${c.nearby}`, input.printPages ?? [])
  for (const sec of all) for (const b of sec.items) {
    if (b.t !== 'img' || imgChoice.get(b.src)?.placement !== 'inline') continue
    if (b.frame === 'flow') addEv(b.src, placeEvidence('anchor', 'anchored in the text flow', b.page || undefined))
    else if (b.page) addEv(b.src, placeEvidence('layout-page', `its layout frame is on printed page ${b.page}`, b.page))
  }
  const parked: { target: string; home: string; html: string; token: string; src: string }[] = []
  const movedSrc = new Set<string>()
  const leftSrc = new Set<string>()
  const onNotes = new Set<string>()
  let parkNo = 0
  let longNo = 0

  // InDesign often dumps pictures, with their captions, far from the page they illustrate.
  // A caption that sits between pictures (or just before a heading) and matches one printed
  // page is moved there with its picture. A picture already on that page, or an uncertain
  // match, stays where the export put it.
  if (input.printPages?.length) {
    const squash = (s: string) => s.toLocaleLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\s+/g, ' ').trim()
    const printed = input.printPages.filter((p) => p.text && !p.blank).map((p) => ({ n: p.n, text: squash(p.text) }))
    const reserved = new Set([meta.title, meta.subtitle, meta.authors, meta.publisher].map(squash).filter((s) => s.length >= 4))
    for (const sec of all) {
      if (sec.type === 'halftitle' || sec.type === 'title' || sec.type === 'copyright' || sec.type === 'toc') continue
      for (let i = 0; i < sec.items.length; i++) {
        const b = sec.items[i]
        if (b.t !== 'img' || imgChoice.get(b.src)?.placement !== 'inline') continue
        let cap = -1
        for (let j = i + 1; j < sec.items.length; j++) {
          const n = sec.items[j]
          if (n.t === 'img') break
          if (n.t === 'pb' || (n.t === 'p' && !n.text)) continue
          if (n.t !== 'p') break
          const r = roleOf(n)
          if ((r !== 'p' && r !== 'bullet') || sectionTypeOf(n.text) || reserved.has(squash(n.text)) || n.text.length > 1800) break
          cap = j
          break
        }
        if (cap < 0) continue
        const caption = sec.items[cap] as PBlock
        let followedByFigure = false
        let followedByHeading = false
        for (let k = cap + 1; k < sec.items.length; k++) {
          const n = sec.items[k]
          if (n.t === 'pb' || (n.t === 'p' && !n.text)) continue
          if (n.t === 'img') followedByFigure = true
          else if (n.t === 'p' && ((roleOf(n) !== 'p' && roleOf(n) !== 'bullet') || sectionTypeOf(n.text))) followedByHeading = true
          break
        }
        // the last picture of a dumped run has nothing after its caption; the one before it is a picture
        let precededByFigure = false
        for (let k = i - 1; k >= 0 && !precededByFigure; k--) {
          const n = sec.items[k]
          if (n.t === 'pb' || (n.t === 'p' && !n.text)) continue
          if (n.t === 'img') precededByFigure = true
          else if (n.t === 'p') {
            for (let k2 = k - 1; k2 >= 0; k2--) {
              const p = sec.items[k2]
              if (p.t === 'pb' || (p.t === 'p' && !p.text)) continue
              if (p.t === 'img') precededByFigure = true
              break
            }
          }
          break
        }
        if (!followedByFigure && !followedByHeading && !precededByFigure) continue
        const key = squash(caption.text).slice(0, 60)
        if (key.length < 24) continue
        let hits = printed.filter((p) => p.text.includes(key))
        if (hits.length > 1) {
          const longer = squash(caption.text).slice(0, 120)
          hits = printed.filter((p) => p.text.includes(longer))
        }
        if (hits.length !== 1) continue
        const target = hits[0].n
        const htmlPage = Number(b.page)
        const printN = Number(target)
        if (!Number.isFinite(htmlPage) || !Number.isFinite(printN)) continue
        // within a few pages the picture stays where the export put it, and the caption only confirms that page
        if (Math.abs(printN - htmlPage) < 5) {
          addEv(b.src, placeEvidence('caption-pdf', `its caption is on printed page ${target}`, b.page))
          continue
        }
        addEv(b.src, placeEvidence('caption-pdf', `its caption is on printed page ${target}`, target))
        moveImg.set(b, target)
        moveCap.add(caption)
      }
    }
  }

  // numbered heading series ("Hábito 1: …" … "Hábito 12: …") look alike: when part of a series is set
  // in small caps and the rest is not (a style mix-up in InDesign), the whole series gets small caps
  const seriesCaps = new Set<PBlock>()
  {
    const series = new Map<string, PBlock[]>()
    for (const s of all) for (const b of s.items) {
      if (b.t !== 'p' || !/^h[2-5]$/.test(roleOf(b))) continue
      const k = b.text.match(/^(\p{L}+)\s+\d+\s*[:.]/u)?.[1]?.toLocaleLowerCase()
      if (k) series.set(k, [...(series.get(k) ?? []), b])
    }
    for (const bs of series.values()) {
      const caps = bs.filter((b) => ex.css.paragraphFace(b.classes).smallCaps)
      if (settings().seriesSmallCaps && bs.length >= 3 && caps.length && caps.length < bs.length) for (const b of bs) if (!caps.includes(b)) seriesCaps.add(b)
    }
    if (seriesCaps.size) review.push({ level: 'info', msg: `${seriesCaps.size} heading(s) of a numbered series set in small caps like the rest of their series (e.g. “${[...seriesCaps][0].text}”).` })
  }

  // ---- how each class looks: what most of its paragraphs look like in the source -------------
  // A style's CSS is the look most of its paragraphs share (InDesign styles are often overridden
  // everywhere); a paragraph that differs in a way that matters (Settings → variantOn) gets a class
  // of its own — one class per element ("Texto_1", never "Texto Texto_1": client feedback V3).
  const lookTally = new Map<string, Map<string, { d: Decls; n: number }>>()
  const tallyLook = (key: string, d: Decls, look: string) => {
    const t = lookTally.get(key) ?? new Map<string, { d: Decls; n: number }>()
    const e = t.get(look) ?? { d, n: 0 }
    e.n++
    t.set(look, e)
    lookTally.set(key, t)
  }
  const majority = (key: string): Decls | undefined => [...(lookTally.get(key)?.values() ?? [])].sort((x, y) => y.n - x.n)[0]?.d
  const paraLook = (tg: string, d: Decls) => ruleOf('x', houseDecls(tg, d, bodyDecls))
  // a subheading is always below its chapter's heading: with chapter titles written h2, a style decided as h2 is written h3,
  // h3 as h4 and so on, so the client's SUB-CAPITULO is never at the level of its CAPITULO (no level is skipped either)
  const chapterLevel = Math.max(0, ...all.filter((x) => x.type === 'chapter').map((x) => Number(sectionHeadTag(x).slice(1)) || 0))
  const subLevels = all.flatMap((x) => x.items).filter((b): b is PBlock => b.t === 'p' && /^h[2-5]$/.test(roleOf(b))).map((b) => Number(roleOf(b).slice(1)))
  const subShift = chapterLevel && subLevels.length ? Math.max(0, chapterLevel + 1 - Math.min(...subLevels)) : 0
  if (subShift) review.push({ level: 'info', msg: `Subheadings are written one level below the chapter titles (h${chapterLevel}): ${[...new Set(subLevels)].sort().map((n) => `h${n} → h${Math.min(6, n + subShift)}`).join(', ')}.` })
  const subTag = (r: Role) => `h${Math.min(6, Number(r.slice(1)) + subShift)}`
  const tagOf = (r: Role) => (r === 'h2' || r === 'h3' || r === 'h4' || r === 'h5' ? subTag(r) : 'p')
  const cellsOfTable = (t: Element) => Array.from(t.querySelectorAll('tr')).flatMap((tr) => Array.from(tr.children).filter((c) => /^t[dh]$/.test(tag(c))))
  const cellInfo = (c: Element) => {
    const named = classesOf(c).filter((x) => !isOverride(x))
    const p = c.querySelector('p')
    return { cls: cssClassName(named[0] ?? 'cell'), d: cellDecls(ex.css.decls('td', classesOf(c)), p ? ex.css.decls('p', classesOf(p)) : {}) }
  }
  for (const s of all) {
    if (s.type === 'halftitle' || s.type === 'title' || s.type === 'copyright' || tocHtml.has(s)) continue
    for (const b of s.items) {
      if (b.t === 'table') for (const c of cellsOfTable(b.el)) {
        const { cls, d } = cellInfo(c)
        tallyLook(`td.${cls}`, d, ruleOf('x', d))
      }
      if (b.t !== 'p' || !b.text) continue
      const r = roleOf(b)
      if (r !== 'p' && r !== 'h2' && r !== 'h3' && r !== 'h4' && r !== 'h5') continue
      tallyLook(`${tagOf(r)}.${classOf(b)}`, declsOf(b), paraLook(tagOf(r), declsOf(b)))
    }
  }
  const allClasses = new Set(input.styles.map((x) => x.outClass))
  /** "Texto" → "Texto1", "Ladillo-2" → "Ladillo-2_1" (as the reference: "No-Table-Style1") */
  const variantName = (cls: string, n: number) => {
    const name = /\d$/.test(cls) ? `${cls}_${n}` : `${cls}${n}`
    return allClasses.has(name) ? `${cls}_v${n}` : name
  }

  const omittedPages = new Set<string>()
  const skipLeadHeading = (type: SectionType) => !['halftitle', 'title', 'copyright', 'toc', 'list'].includes(type)
  const sections: Section[] = []
  let words: Map<string, number> | undefined
  const bookWords = () => {
    if (words) return words
    words = new Map()
    for (const s of all) for (const b of s.items) if (b.t === 'p') for (const w of b.text.toLowerCase().match(/[\p{L}\p{M}]+/gu) ?? []) words.set(w, (words.get(w) ?? 0) + 1)
    return words
  }
  for (const s of all) {
    const file = `${s.stem}.xhtml`
    const notes: string[] = []
    let secNo = 0 // notes in this section, for NOTE-05 per chapter
    const ctx = inlineCtx(
      ex, meta.language, L,
      (n) => {
        if (seenPages.has(n)) return ''
        seenPages.add(n)
        return pageSpan(n, L)
      },
      (id) => {
        const li = ex.footnotes.get(id)
        if (!li) {
          review.push({ level: 'error', msg: `Footnote "${id}" is referenced but its text is missing.`, where: file })
          return ''
        }
        fnNo++
        const marker = noteLabel(footnoteMarker(li), fnNo, ++secNo)
        if (collectEndnotes && (settings().noteSpot === 'book-end' || ex.endnotes?.has(id))) {
          const n = String(fnNo)
          fnSeen.set(id, n)
          endnoteList.push({ n, marker, file, li })
          return noteRef(`${notesFile}#fn-${n}`, `fn_${n}`, esc(marker))
        }
        const num = String(fnNo).padStart(2, '0')
        fnSeen.set(id, num)
        notes.push(renderFootnote(li, num, marker, ex, meta.language, L))
        return noteRef(`#fn-${num}`, `fn_${num}`, esc(marker))
      },
    )
    const use = (tg: string, cls: string, d: Decls) => {
      if (!usedClasses.has(`${tg}.${cls}`)) usedClasses.set(`${tg}.${cls}`, { tag: tg, decls: d })
    }
    /** class of an element: its style, or a class of its own when its overrides change the look in a way that matters */
    const classFor = (tg: string, cls: string, base: Decls, full: Decls, props: Set<string> | 'all', declsFor: (d: Decls) => Decls): string => {
      use(tg, cls, base)
      if (settings().styleVariants === 'ignore') return cls
      const hb = declsFor(base)
      const hf = declsFor(full)
      const keys = props === 'all' ? [...new Set([...Object.keys(hb), ...Object.keys(hf)])] : [...props]
      if (keys.every((k) => hb[k] === hf[k])) return cls
      const vkey = `${tg}.${cls}|${keys.map((k) => `${k}:${hf[k] ?? ''}`).join(';')}`
      let name = variants.get(vkey)
      if (!name) {
        name = variantName(cls, [...variants.keys()].filter((k) => k.startsWith(`${tg}.${cls}|`)).length + 1)
        variants.set(vkey, name)
      }
      use(tg, name, full)
      return name
    }
    const classAttr = (tg: string, b: PBlock, cls: string): string => {
      const full = declsOf(b)
      const t = alignTally.get(`${tg}.${cls}`) ?? new Map<string, number>()
      t.set(full['text-align'] ?? '', (t.get(full['text-align'] ?? '') ?? 0) + 1)
      alignTally.set(`${tg}.${cls}`, t)
      return classFor(tg, cls, majority(`${tg}.${cls}`) ?? styleDeclsOf(b), full, variantProps(), (d) => houseDecls(tg, d, bodyDecls))
    }
    /** a numbered subhead ("1: Deseas…") whose number hangs in the margin (span.list): a class of its own with a 1.5em left margin */
    const hangClass = (tg: string, b: PBlock, cls: string): string => {
      const key = `${tg}.${cls}|hang`
      let name = variants.get(key)
      if (!name) {
        name = variantName(cls, [...variants.keys()].filter((k) => k.startsWith(`${tg}.${cls}|`)).length + 1)
        variants.set(key, name)
      }
      use(tg, name, { ...styleDeclsOf(b), 'margin-left': '17px', 'text-indent': '0' })
      return name
    }
    const cellClass = (c: Element): string => {
      const { cls, d } = cellInfo(c)
      return classFor('td', cls, majority(`td.${cls}`) ?? d, d, 'all', (x) => x)
    }
    let body = ''
    const consumed = new Set<Block>()
    const meta0 = SECTION_META[s.type]
    const heading = renderHeading(s, ctx, classOf, styleDeclsOf, use, bodyDecls)
    const items: Item[] = []
    // a body paragraph broken by a stray return or an unthreaded frame: the next piece joins it (the copyright page's rule, for chapters)
    const markerItems = new Set<Item>()
    let lastBody: { item: Item; text: string; raw: string } | undefined
    const joinSec = !['index', 'toc', 'list', 'bibliography', 'notes', 'glossary'].includes(s.type)
    const isFront = s.type === 'halftitle' || s.type === 'title' || s.type === 'copyright'
    // end-of-chapter notes: a "Notes" subheading followed by numbered paragraphs
    let inNotes = false
    const verse = settings().verseLines ? verseLines(s.items) : new Map<PBlock, string>()
    let hold: { target: string; figure: string; src: string } | undefined
    const releaseHold = () => {
      if (!hold) return
      items.push({ kind: 'other', html: hold.figure })
      hold = undefined
    }
    for (let bi = 0; bi < (isFront || tocHtml.has(s) ? 0 : s.items.length); bi++) {
      const b = s.items[bi]
      if (consumed.has(b)) continue
      if (b.t === 'pb') {
        const m: Item = { kind: 'other', html: ctx.pageMarker(b.n) }
        markerItems.add(m)
        items.push(m)
        continue
      }
      if (b.t === 'img') {
        const c = imgChoice.get(b.src)
        if (!c && b.src !== ex.coverImage && !lostPics.includes(b.src)) lostPics.push(b.src)
        if (!c || c.placement !== 'inline') continue
        const name = imgName(b.src)
        imgOut.push({ path: name, data: ex.images.get(b.src)! })
        const filled = !!c.alt.trim() && !isPlaceholderAlt(c.alt)
        if (!filled && !c.decorative) review.push({ level: settings().altRequired, msg: `Picture ${name.replace('images/', '')} needs a description (alt text), or mark it as decorative.`, where: file })
        const longId = filled && !c.decorative && c.longDesc.trim() ? `longdesc-${longNo++}` : ''
        if (longId) use('p', 'longdesc', { 'font-size': '0.9em', 'margin-top': '0.4em', 'text-indent': '0' })
        let cap: { cls: string; inner: string } | undefined
        for (let j = bi + 1; j < s.items.length && j < bi + 6; j++) {
          const n = s.items[j]
          if (n.t === 'pb' || (n.t === 'p' && !n.text)) continue
          if (n.t === 'p' && roleOf(n) === 'p' && CAPTION_STYLE.test(`${n.key} ${classOf(n)}`)) {
            consumed.add(n)
            cap = { cls: classAttr('p', n, classOf(n)), inner: inlineHtml(n.el, ctx) }
          }
          break
        }
        const figure = pictureHtml(c, name, longId, meta.language, cap)
        const target = moveImg.get(b)
        if (target && cap) {
          releaseHold()
          const token = `figpark${parkNo++}`
          parked.push({ target, home: file, html: figure, token, src: b.src })
          items.push({ kind: 'other', html: `<!--${token}-->` })
        } else if (target) {
          releaseHold()
          hold = { target, figure, src: b.src }
        } else {
          releaseHold()
          items.push({ kind: 'other', html: figure })
        }
        continue
      }
      if (b.t === 'table') {
        releaseHold()
        items.push({ kind: 'other', html: renderTable(b.el, ctx, ex, cellClass) })
        continue
      }
      for (const el of Array.from(b.el.querySelectorAll('[id]'))) idFile.set(el.id, file)
      if (b.el.id) idFile.set(b.el.id, file)
      if (b.text && !(hold && moveCap.has(b))) releaseHold()
      const r = roleOf(b)
      const cls = classOf(b)
      if (r === 'bullet' || b.list) {
        use('li', 'bull', {})
        items.push({ kind: 'li', list: b.list ?? { ordered: false, depth: 0 }, html: inlineHtml(b.el, ctx, { stripBullet: !b.list }) })
      } else if (r === 'h2' || r === 'h3' || r === 'h4' || r === 'h5') {
        const hang = /^\d{1,3}\s*[:.)]\s/.test(b.text) && !px(declsOf(b)['margin-left']) // "1: Deseas tener tiempo…": the number hangs in the margin
        const tg = subTag(r)
        const ca = hang ? hangClass(tg, b, cls) : classAttr(tg, b, cls)
        const id = headingIds.get(b)
        inNotes = sectionTypeOf(b.text) === 'notes'
        const sc = seriesCaps.has(b) ? { base: { ...ex.css.paragraphFace(b.classes), smallCaps: true } } : {}
        const inner = inlineHtml(b.el, ctx, { heading: true, ...sc })
        items.push({ kind: inNotes ? 'note' : 'other', html: `<${tg} class="${ca}"${id ? ` id="${id}"` : ''}>${hang ? inner.replace(/^(\d{1,3}\s*[:.)])\s*/, '<span class="list">$1</span> ') : inner}</${tg}>` })
      } else {
        const d = declsOf(b)
        const vc = verse.get(b)
        if (vc) use('p', vc, {})
        const ca = vc ?? classAttr('p', b, cls)
        // a whole block set in from the margin (exercises, extracts) — not just a first-line indent
        const inset = px(d['margin-left']) > 0 && px(d['margin-left']) + px(d['text-indent']) > 0
        const note = inNotes ? b.text.match(/^(\d{1,3})(?!\d)/)?.[1] : undefined
        const html = `<p class="${ca}">${inlineHtml(b.el, ctx, { stripPageNumber: r === 'toc' })}</p>`
        const joinable = joinSec && r === 'p' && !b.list && !vc && !inNotes && !inset && !CAPTION_STYLE.test(`${b.key} ${cls}`) && !NO_JOIN_STYLE.test(`${b.key} ${cls}`) && !(hold && moveCap.has(b))
        const at = lastBody ? items.indexOf(lastBody.item) : -1
        if (joinable && lastBody && at >= 0 && items.slice(at + 1).every((x) => markerItems.has(x)) && continuesSentence(lastBody.text, b.text)) {
          // the page markers in between move inside the paragraph, where the page turns; a word broken at a hyphen is kept as typed
          const marks = items.splice(at + 1).map((x) => x.html).join('')
          // the second piece is the html already made (rendering it again would count its notes twice and lose their ids)
          const raw = b.el.textContent ?? ''
          const glue = joinGlue(lastBody.raw, raw, bookWords())
          const head = glue === 'unhyphenate' ? lastBody.item.html.replace(/[-‐](?=(?:<\/[^>]+>)*<\/p>$)/, '') : lastBody.item.html
          lastBody.item.html = head.replace(/<\/p>$/, `${glue === ' ' ? ' ' : ''}${marks}${html.replace(/^<p\b[^>]*>/, '')}`)
          lastBody.text += (glue === ' ' ? ' ' : '') + b.text
          lastBody.raw = raw
          continue
        }
        lastBody = undefined
        if (hold && moveCap.has(b)) {
          const token = `figpark${parkNo++}`
          parked.push({ target: hold.target, home: file, html: `${hold.figure}\n${html}`, token, src: hold.src })
          items.push({ kind: 'other', html: `<!--${token}-->` })
          hold = undefined
        } else {
          const item: Item = { kind: inNotes ? 'note' : inset && !vc ? 'inset' : 'other', note, html }
          items.push(item)
          if (joinable) lastBody = { item, text: b.text, raw: b.el.textContent ?? '' }
        }
      }
    }
    releaseHold()
    linkedNotes += linkNotes(items, s.headId || s.stem)
    if (tocHtml.has(s)) {
      // the rebuilt linked entries in source order, each page marker where its printed page starts
      // (client feedback V3: markers of the contents pages were all piled up above the heading)
      const entries = tocHtml.get(s)!
      const parts: string[] = []
      let headed = !heading
      const mark = (n: string) => {
        const m = ctx.pageMarker(n)
        if (m) parts.push(m)
      }
      for (const b of s.items) {
        if (b.t === 'pb') {
          mark(b.n)
          continue
        }
        if (b.t !== 'p') continue
        if (!headed) (parts.push(heading), (headed = true))
        for (const el of Array.from(b.el.querySelectorAll('[id]'))) idFile.set(el.id, file)
        const inner = innerMarkers(b.el)
        inner.before.forEach(mark)
        parts.push(...entries.filter((x) => x.src === b).map((x) => x.html))
        inner.after.forEach(mark)
      }
      if (!headed) parts.push(heading)
      body += parts.join('\n')
    } else if (isFront) {
      body += renderFront(s, ctx, meta, logos, imgName, imgOut, ex, L, review, declsOf, dropped, use, (input.printPages ?? []).find((p) => p.n === s.firstPage))
    } else {
      // page markers just before a chapter/front-body first heading go inside it, at its start:
      // the page is kept, and nothing stands between the section and its heading
      let k = 0
      const lead: string[] = []
      while (k < items.length && items[k].html.startsWith('<span') && items[k].kind === 'other') lead.push(items[k++].html)
      const into = lead.length > 0 && !!heading && skipLeadHeading(s.type) && /<h[1-6]\b[^>]*>/.test(heading)
      body += (into ? heading.replace(/<h[1-6]\b[^>]*>/, (t) => t + lead.join('')) : lead.map((x) => x + '\n').join('') + heading) + '\n' + groupItems(items.slice(k))
    }
    if (notes.length) body += `\n<div class="footnotes">\n${settings().footnoteRule === 'none' ? '' : '<hr class="footline"/>\n'}${notes.join('\n')}\n</div>`
    const name = s.nav || (s.type === 'dedication' ? L.dedication : s.type === 'epigraph' ? L.epigraph : L.front)
    const lbl = s.headId && heading ? ` aria-labelledby="${s.headId}"` : ` aria-label="${esc(name)}"`
    const etype = s.type === 'other' && s.stem.startsWith('fm') ? 'frontmatter' : meta0.epubType
    const sectionHtml = `<section${lbl} epub:type="${etype}"${meta0.role ? ` role="${meta0.role}"` : ''}>\n${body}\n</section>`
    sections.push({ file, id: s.stem, type: s.type, nav: s.nav, parent: s.parent ? `${s.parent.stem}.xhtml` : undefined, body: sectionHtml, title: s.nav || name })
  }
  if (endnoteList.length) {
    // numbered notes in reading order, each with a link back to the line it belongs to
    const html = `<div class="endnotes">\n${endnoteList.map((e) => renderFootnote(e.li, e.n, e.marker, ex, meta.language, L, { file: e.file, cls: 'Nota-final' })).join('\n')}\n</div>`
    const page = sections.find((x) => x.type === 'notes')
    if (page) page.body = page.body.replace(/\n?<\/section>\s*$/, () => `\n${html}\n</section>`)
    else
      sections.push({
        file: notesFile, id: notesStem, type: 'notes', nav: L.notes, title: L.notes,
        body: `<section aria-labelledby="${notesStem}" epub:type="endnotes" role="doc-endnotes">\n<h2 id="${notesStem}" role="heading" aria-level="2">${esc(L.notes)}</h2>\n${html}\n</section>`,
      })
  }
  // a picture still on the notes page was dumped there by the export and no caption led to its printed page
  for (const page of sections.filter((x) => x.type === 'notes'))
    for (const m of page.body.matchAll(/<(?:figure|div)\b[^>]*><img[^>]*src="images\/([^"]+)"/g))
      (onNotes.add(m[1]), review.push({ level: 'warn', msg: `Picture ${m[1]} is still on the notes page: the export put it there and no caption tells which printed page it belongs to. Move it to its chapter.`, where: page.file }))
  if (lostPics.length)
    review.push({ level: 'error', msg: `IMG-011: ${lostPics.length} picture${lostPics.length === 1 ? ' is' : 's are'} not in the InDesign package (for example ${lostPics[0].split('/').pop()}) and not taken from the print PDF, so ${lostPics.length === 1 ? 'it is' : 'they are'} missing from the e-book. Upload the print PDF to take them from there.` })
  const placedNames = new Set(imgOut.map((i) => i.path))
  const placedImages = new Set(imgOut.map((i) => i.path))
  for (const c of input.images) {
    if (c.placement === 'logo') continue
    const name = imgName(c.src)
    if (placedImages.has(name)) continue
    placedImages.add(name)
    review.push({ level: 'info', msg: `Left out picture ${name.replace('images/', '')}: it was not placed on a page.` })
  }

  const fillPages = (input.printPages ?? []).filter((p) => !omittedPages.has(p.n))
  const gaps = fillMissingPages(sections, fillPages, (n) => pageSpan(n, L))
  if (gaps.added.length) review.push({ level: 'info', msg: `Added page markers missing from the InDesign export, placed from the print PDF: ${gaps.added.join(', ')}.` })
  if (gaps.removed.length) review.push({ level: 'info', msg: `Removed page markers of blank printed pages: ${gaps.removed.join(', ')}.` })
  // captions were held out so they could not steal a page-start match; put each picture
  // just after the marker of the printed page that contains its caption
  if (parked.length) {
    const byPage = new Map<string, typeof parked>()
    for (const item of parked) {
      const list = byPage.get(item.target) ?? []
      list.push(item)
      byPage.set(item.target, list)
    }
    let moved = 0
    const leftPages: string[] = []
    let left = 0
    for (const [n, group] of byPage) {
      const chunk = group.map((g) => g.html).join('\n')
      // where the printed page starts; a page the export left without a marker is closed off just before the next marked page
      const findMarker = (page: string | number) => {
        const mk = `id="page-${page}"`
        const d = sections.find((x) => x.body.includes(mk))
        return d ? { d, re: new RegExp(`<span[^>]*${mk}[^>]*/>`) } : undefined
      }
      let hit = findMarker(n)
      let side: 'before' | 'after' = 'after'
      for (let k = 1; !hit && k <= 3 && /^\d+$/.test(n); k++) (hit = findMarker(Number(n) + k)), (side = 'before')
      // never inside a paragraph: the picture goes at the edge of the paragraph the marker sits in
      const placed = hit && insertAtMarker(hit.d.body, hit.re, chunk, side)
      if (hit && placed) {
        const dest = hit.d
        dest.body = placed
        for (const item of group) {
          for (const m of item.html.matchAll(/\sid="([^"]+)"/g)) if (!m[1].startsWith('page-')) idFile.set(m[1], dest.file)
          const home = sections.find((s) => s.file === item.home)
          if (home) home.body = home.body.replace(`<!--${item.token}-->`, () => '')
        }
        moved += group.length
        for (const item of group) movedSrc.add(item.src)
      } else {
        for (const item of group) {
          const home = sections.find((s) => s.file === item.home)
          if (!home) continue
          if (home.body.includes(`<!--${item.token}-->`)) home.body = home.body.replace(`<!--${item.token}-->`, () => item.html)
          else home.body = home.body.replace(/<\/section>\s*$/, () => `${item.html}\n</section>`)
        }
        left += group.length
        leftPages.push(n)
        for (const item of group) leftSrc.add(item.src)
      }
    }
    if (moved) review.push({ level: 'info', msg: `Moved ${moved} picture(s) to the printed page that contains their caption.` })
    if (left) review.push({ level: 'info', msg: `Left ${left} picture(s) where the export put them: printed page ${leftPages.join(', ')} has no page marker in reading order.` })
  }
  if (gaps.missing.length)
    review.push({ level: 'warn', msg: `No page marker for page(s) ${gaps.missing.join(', ')}${input.printPages?.length ? ' (could not be located in the print PDF)' : ' — upload the print PDF to place them automatically'}.` })
  // the placement of every picture: the strongest signal that holds, and how sure it makes us (design §3.5)
  const pictures: PicturePlacement[] = input.images.filter((c) => c.placement !== 'logo').map((c) => {
    const name = imgName(c.src)
    const cands = candidates(c)
    if (!placedNames.has(name)) {
      const inStream = ex.blocks.some((b) => b.t === 'img' && b.src === c.src)
      const p = decidePlacement(c.src, name, [], false, cands, inStream ? 'it comes after the last text of the book, so it is left out' : 'it is not in the reading order of the export, so it is left out')
      return inStream ? { ...p, signal: 'layout-page' as const, confidence: 0.7, action: 'listed' as const } : p
    }
    const own = (placeEv.get(c.src) ?? []).filter((e) => !(leftSrc.has(c.src) && e.signal === 'caption-pdf'))
    const p = decidePlacement(c.src, name, own, movedSrc.has(c.src), cands, leftSrc.has(c.src) ? 'its caption names a printed page that has no page marker in reading order, so it stays where the export put it' : '')
    return onNotes.has(name.replace('images/', ''))
      ? { ...p, confidence: 0.3, action: 'blocked' as const, candidates: cands, note: 'the export put it on the notes page and no caption tells which printed page it belongs to' }
      : p
  })
  // cross references (InDesign hyperlinks to text anchors) → the file that now holds the anchor
  for (const sec of sections) {
    sec.body = sec.body.replace(/\n{2,}/g, '\n') // the places pictures were moved from leave empty lines
    sec.body = sec.body.replace(/href="xref:([^"]*)"/g, (_, id: string) => {
      const f = idFile.get(id)
      if (!f) review.push({ level: 'warn', msg: `Internal link to "${id}" points nowhere; link removed.`, where: sec.file })
      return `href="${f ?? sec.file}"`
    })
  }
  // self-check: a style must look the way most of its paragraphs look in the source
  for (const [key, t] of alignTally) {
    if (FIXED_CLASSES.has(key)) continue // the house stylesheet fixes these looks
    const total = [...t.values()].reduce((a, b) => a + b, 0)
    const [maj, n] = [...t].sort((a, b) => b[1] - a[1])[0]
    const set = usedClasses.get(key)?.decls['text-align'] ?? ''
    if (total >= 3 && n / total > 0.5 && set !== maj)
      review.push({ level: 'error', msg: `Style ${key} is set to “${set || 'default'}” alignment, but ${n} of ${total} of its paragraphs are “${maj || 'default'}” in the source.` })
  }
  if (linkedNotes) review.push({ level: 'info', msg: `Linked ${linkedNotes} note number(s) in the text to their notes and back.` })
  if (fnSeen.size < ex.footnotes.size)
    review.push({ level: 'warn', msg: `${ex.footnotes.size - fnSeen.size} footnote(s) are never referenced in the text and were dropped.` })

  // cover
  let cover: ImageOut
  if (input.cover) cover = { path: withRealExt('images/cover.jpg', input.cover.data), data: input.cover.data }
  else if (ex.coverImage && ex.images.get(ex.coverImage)) {
    cover = { path: withRealExt('images/cover.jpg', ex.images.get(ex.coverImage)!), data: ex.images.get(ex.coverImage)! }
    review.push({ level: 'error', msg: 'No cover uploaded — used the cover image from the InDesign export. InDesign often exports a blank placeholder: check it.' })
  } else throw new Error('A cover image is required.')

  const pendingAi = input.images
    .filter((i) => i.placement !== 'drop' && i.source === 'ai' && !i.approved && !!i.alt.trim() && !isPlaceholderAlt(i.alt))
    .map((i) => imgName(i.src))
  let ship = meta
  // (PKG-005) the publisher is the one the client's Book_Details names, unless a person typed another one under Book details;
  // the page's own wording stays in the copyright line
  const bdPublisher = settings().bookDetails?.publisher?.trim()
  if (bdPublisher && meta.publisher.trim() === a.meta.publisher.trim() && norm(meta.publisher) !== norm(bdPublisher)) {
    review.push({ level: 'info', msg: `PKG-005: the publisher is “${bdPublisher}”, as Book_Details gives it${meta.publisher.trim() ? ` (the book's pages say “${meta.publisher.trim()}”; the copyright line keeps the printed wording)` : ''}.` })
    ship = { ...ship, publisher: bdPublisher }
  }
  if (pendingAi.length && (meta.certifiedBy.trim() || meta.conformsTo.trim())) {
    review.push({ level: 'error', msg: `${pendingAi.length} AI picture description${pendingAi.length === 1 ? '' : 's'} still need approval, so this book is not marked as certified.` })
    ship = { ...meta, certifiedBy: '', conformsTo: '' }
  }
  const { epub, files, sections: planned } = packageEpub({
    meta: ship, sections, cover, images: imgOut, usedClasses,
    bodyDecls,
    review,
    printPictures: a.printPictures,
  })
  // pages that held only the imprint moved to the copyright page: they keep no marker of their own
  const sq = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
  const firstLine = imprint[0] ? sq(imprint[0].text).slice(0, 40) : ''
  const movedPages = new Set((input.printPages ?? []).filter((p) => firstLine && sq(p.text).includes(firstLine)).map((p) => p.n))
  // the source text the e-book must contain: every paragraph, table cell and footnote of the export
  const srcText = [
    ...ex.blocks.map((b) => (b.t === 'p' ? b.text : b.t === 'table' ? Array.from(b.el.querySelectorAll('td, th')).map(textOf).join(' ') : '')),
    ...[...fnSeen.keys()].map((id) => textOf(ex.footnotes.get(id))),
  ]
  const source: CheckSource = { words: srcText.flatMap(wordsOf), dropped, printIsbn: meta.printIsbn, printPages: input.printPages?.filter((p) => !p.blank && !p.bare && !movedPages.has(p.n) && !omittedPages.has(p.n)).map((p) => p.n), printLayout: input.printPages, pendingAi }
  return { epub, files, sections: planned, review, source, pictures }
}

// ---------------------------------------------------------------------------------------------
// rendering helpers
// ---------------------------------------------------------------------------------------------

function inlineCtx(ex: Export, lang: string, _L: Labels, pageMarker: (n: string) => string, noteRef: (id: string) => string): InlineCtx {
  return { css: ex.css, lang, pageMarker, noteRef }
}

export const pageSpan = (n: string, L: Labels) =>
  `<span aria-label="${L.page} ${esc(n)}" epub:type="pagebreak" id="page-${esc(n)}" role="doc-pagebreak" title="${L.page} ${esc(n)}"/>`

const sentence = (s: string) => {
  const t = s.toLocaleLowerCase()
  return t.charAt(0).toLocaleUpperCase() + t.slice(1)
}

function headingInner(s: Sec, titleClass: string): string {
  // used for linked TOC entries of parts: "PRIMERA PARTE <span class="toc_2a">Title</span>"
  const lbl = s.label.map((b) => b.text).join(' ')
  return `${esc(lbl.toLocaleUpperCase())} <span class="${titleClass}">${esc(s.titleText)}</span>`
}

function renderHeading(
  s: Sec, ctx: InlineCtx, classOf: (b: PBlock) => string, declsOf: (b: PBlock) => Decls,
  use: (tg: string, cls: string, d: Decls) => void, bodyDecls: Decls,
): string {
  if (!s.label.length && !s.title.length) return ''
  // a chapter the export already marked <h1> stays h1; a chapter typed as a paragraph stays h2 (house style)
  // (HD-07) a chapter title is always a heading: h2, whatever the export typed it as
  // the client's template for this kind of heading (chapter-title, part-title): tag, class, extra attributes
  const tpl = s.type === 'chapter' ? settings().markup['chapter-title'] : s.type === 'part' ? settings().markup['part-title'] : undefined
  const h = sectionHeadTag(s)
  const html = (bs: PBlock[]) => bs.map((b) => inlineHtml(b.el, ctx, { heading: true })).join(' ')
  const extra = Object.entries(tpl?.attrs ?? {}).map(([k, v]) => ` ${k}="${esc(v)}"`).join('')
  const partClass = (own: string) => (s.type === 'part' && tpl?.class ? tpl.class.replace('{style}', own) : own)
  if (s.label.length && s.title.length) {
    const lc = partClass(classOf(s.label[0]))
    const tc = classOf(s.title[0])
    const ld = declsOf(s.label[0])
    const td = declsOf(s.title[0])
    // the heading carries the space below the title; the title span keeps the print gap above it (at least a little) and adds none below
    use(h, lc, { ...ld, 'margin-bottom': td['margin-bottom'] ?? ld['margin-bottom'] ?? '0' })
    const gap = Math.max(px(ld['margin-bottom']), px(td['margin-top']), 8)
    // the title span sits inside the heading: its size is relative to the label's, not to the body text
    use('span', tc, { ...td, 'font-size': `${(em(td['font-size']) / em(ld['font-size'])) * em(bodyDecls['font-size'] || '1em')}em`, 'margin-top': `${gap}px`, 'margin-bottom': '0' })
    return `<${h} class="${lc}" id="${s.headId}"${settings().roleHeading ? ` role="heading" aria-level="${h.slice(1)}"` : ''}${extra}>${html(s.label)} <span class="${tc}">${html(s.title)}</span></${h}>`
  }
  const only = s.label.length ? s.label : s.title
  // (HD-08) a chapter with only a title, no "Chapter 1" label above it, takes the client's class chapter-b
  const wantClass = settings().markup['chapter-title']?.class ?? (settings().chapterHeadingClass === 'chapter-b' ? 'chapter-b' : '')
  const c = s.type === 'chapter' && !s.label.length && wantClass ? wantClass.replace('{style}', classOf(only[0])) : partClass(classOf(only[0]))
  use(h, c, declsOf(only[0]))
  return `<${h} class="${c}" id="${s.headId}"${settings().roleHeading ? ` role="heading" aria-level="${h.slice(1)}"` : ''}${extra}>${html(only)}</${h}>`
}

/** Page markers inside a paragraph: before any of its text (the page starts with it) or after. */
function innerMarkers(el: Element): { before: string[]; after: string[] } {
  const out = { before: [] as string[], after: [] as string[] }
  let seen = false
  const walk = (n: Node) => {
    for (const c of Array.from(n.childNodes)) {
      if (c.nodeType === 3) seen ||= !!(c.textContent ?? '').trim()
      else if (c.nodeType === 1) {
        const pb = pageBreakOf(c as Element)
        if (pb !== null) (seen ? out.after : out.before).push(pb)
        else walk(c)
      }
    }
  }
  walk(el)
  return out
}

type Item = { kind: 'li' | 'inset' | 'note' | 'other'; html: string; note?: string; list?: { ordered: boolean; depth: number; start?: number } }

/** A quotation broken into short lines (a mantra, a poem: "«Mi poder… se elevan," / "…disfraces!»."):
 *  set as verse — extract1 per line, extract2 on the last line (space after the block). */
function verseLines(items: Block[]): Map<PBlock, string> {
  const out = new Map<PBlock, string>()
  const ps = items.filter((b): b is PBlock => b.t === 'p' && !!b.text)
  const open = (t: string) => (t.match(/[«“]/g) ?? []).length - (t.match(/[»”]/g) ?? []).length
  for (let i = 0; i < ps.length; i++) {
    if (!/^[«“]/.test(ps[i].text) || open(ps[i].text) <= 0 || ps[i].text.length > 80) continue
    let depth = open(ps[i].text)
    let j = i
    while (depth > 0 && j + 1 < ps.length && j - i < 12 && ps[j + 1].text.length <= 80) depth += open(ps[++j].text)
    if (depth !== 0 || j === i) continue
    for (let k = i; k <= j; k++) out.set(ps[k], k === j ? 'extract2' : 'extract1')
    i = j
  }
  return out
}

/** Note numbers in the text (<sup>3</sup>) ↔ numbered notes under the "Notes" subheading: links both ways. */
function linkNotes(items: Item[], key: string): number {
  const nums = new Set(items.filter((x) => x.note).map((x) => x.note!))
  if (!nums.size) return 0
  const refd = new Set<string>()
  const SUP = /<sup>(?:<span[^>]*>)?\s*(\d{1,3})\s*(?:<\/span>)?<\/sup>/g
  for (const it of items) {
    if (it.kind === 'note') continue
    it.html = it.html.replace(SUP, (m, n: string) => {
      if (!nums.has(n)) return m
      const first = !refd.has(n)
      refd.add(n)
      return noteRef(`#${key}-n${n}`, first ? `${key}-r${n}` : '', String(n))
    })
  }
  for (const it of items) {
    if (!it.note) continue
    const n = it.note
    // page markers in front of the number stay; a <sup> or <span> around the number ("<b>1.</b>") goes with it, and one
    // that holds more than the number is opened again after it, so the paragraph stays well-formed
    it.html = it.html.replace(/^<p([^>]*)>((?:\s*<span\b[^>]*\/>)*)\s*(<sup>)?(<span\b(?![^>]*\/>)[^>]*>)?\s*(\d{1,3})[\s.]*(<\/span>)?[\s.]*(<\/sup>)?[\s.]*/,
      (_, attrs: string, marks: string, sup?: string, span?: string, _n?: string, spanEnd?: string, supEnd?: string) =>
        `<p${attrs} epub:type="endnote" id="${key}-n${n}">${marks.trim()}${refd.has(n) ? `<a epub:type="backlink" href="#${key}-r${n}" role="doc-backlink">${n}</a>` : n} ${sup && !supEnd ? sup : ''}${span && !spanEnd ? span : ''}`)
  }
  return refd.size
}

/** consecutive list items → <ul>, indented blocks → <blockquote>, notes → <section role="doc-endnotes"> */
function groupItems(items: Item[]): string {
  const out: string[] = []
  for (let i = 0; i < items.length; ) {
    const k = items[i].kind
    if (k === 'other') {
      out.push(items[i++].html)
      continue
    }
    const run: string[] = []
    const rows: Item[] = []
    while (i < items.length) {
      const it = items[i]
      const isMarker = it.kind === 'other' && it.html.startsWith('<span') && items[i + 1]?.kind === k
      if (it.kind !== k && !isMarker) break
      if (k === 'li') {
        if (isMarker) rows[rows.length - 1] = { ...rows[rows.length - 1], html: rows[rows.length - 1].html + it.html } // page marker inside a list: keep in the item before it
        else rows.push(it)
      } else run.push(it.html)
      i++
    }
    out.push(
      k === 'li'
        ? renderList(rows)
        : k === 'note'
          ? `<section epub:type="endnotes" role="doc-endnotes">\n${run.join('\n')}\n</section>`
          : `<blockquote>\n${run.join('\n')}\n</blockquote>`, // the Standard EPUB writes it as <div class="top">
    )
  }
  return out.join('\n')
}

function footnoteMarker(li: Element): string {
  const a = li.querySelector('a')
  const m = (a?.textContent ?? '').trim()
  return /^\*+$/.test(m) || !m ? '*' : m
}

function renderFootnote(li: Element, num: string, marker: string, ex: Export, lang: string, L: Labels, onPage?: { file: string; cls: string }): string {
  // page markers inside a note stay where the note list sits, not beside the reference
  const ctx = inlineCtx(ex, lang, L, () => '', () => '')
  const ps = Array.from(li.querySelectorAll('p')).length ? Array.from(li.querySelectorAll('p')) : [li]
  const paras = ps.map((p, i) => {
    const clone = p.cloneNode(true) as Element
    for (const a of Array.from(clone.querySelectorAll('a'))) {
      if (a.getAttribute('role') === 'doc-backlink' || classesOf(a).includes('_idFootnoteAnchor') || epubType(a) === 'backlink') a.remove()
    }
    const back = i === 0 ? `<a epub:type="backlink" href="${onPage?.file ?? ''}#fn_${num}" role="doc-backlink">${esc(marker)}</a> ` : ''
    return `<p class="${onPage?.cls ?? 'Nota-al-pie'}">${back}${inlineHtml(clone, ctx)}</p>`
  })
  return `<div epub:type="footnote" id="fn-${num}" role="doc-footnote">\n${paras.join('\n')}\n</div>`
}

/** Column widths in %, summing to exactly 100: from the widths InDesign exported for the columns,
 *  or estimated from the text in them. Narrow columns ("Sí", "No") get at least 10%. */
export function columnWidths(raw: number[]): number[] {
  const n = raw.length
  if (!n) return []
  const total = raw.reduce((a, b) => a + b, 0) || n
  const pct = raw.map((x) => ((total === n && !raw.some(Boolean) ? 1 : x) / total) * 100)
  const min = Math.min(10, 100 / n)
  let debt = 0
  for (let i = 0; i < n; i++) if (pct[i] < min) (debt += min - pct[i], (pct[i] = min))
  while (debt > 1e-9) {
    const wide = pct.map((w, i) => [w, i]).filter(([w]) => w > min).sort((x, y) => y[0] - x[0])
    if (!wide.length) break
    const take = Math.min(debt, wide[0][0] - min)
    pct[wide[0][1]] -= take
    debt -= take
  }
  // round to whole percents, handing the remainder to the largest fractions
  const floor = pct.map(Math.floor)
  let rest = 100 - floor.reduce((a, b) => a + b, 0)
  for (const i of pct.map((w, i) => [w - Math.floor(w), i]).sort((x, y) => y[0] - x[0]).map(([, i]) => i)) {
    if (rest <= 0) break
    floor[i]++
    rest--
  }
  return floor
}

function renderTable(el: Element, ctx: InlineCtx, ex: Export, cellClass: (c: Element) => string): string {
  const rows = Array.from(el.querySelectorAll('tr'))
  const cellsOf = (tr: Element) => Array.from(tr.children).filter((c) => /^t[dh]$/.test(tag(c)))
  const ncol = Math.max(0, ...rows.map((r) => cellsOf(r).reduce((n, c) => n + Number(c.getAttribute('colspan') ?? 1), 0)))
  // widths InDesign exported for the columns (<col class="_idGenTableRowColumn-N"> + CSS width)
  const cols = Array.from(el.querySelectorAll('col'))
  const given = cols.map((c) => px(ex.css.decls('col', classesOf(c))['width'] ?? c.getAttribute('width') ?? ''))
  let raw: number[]
  if (cols.length === ncol && given.every((w) => w > 0)) raw = given
  else {
    raw = new Array(ncol).fill(4)
    rows.forEach((r) => cellsOf(r).forEach((c, i) => (raw[i] = Math.max(raw[i] ?? 4, Math.min(60, textOf(c).length)))))
  }
  const widths = columnWidths(raw)
  const isHead = (tr: Element) =>
    cellsOf(tr).every((c) => {
      const d = ex.css.decls('td', classesOf(c))
      const p = c.querySelector('p')
      return !!d['background-color'] || tag(c) === 'th' || (p ? /cabecer|head|titul/i.test(p.getAttribute('class') ?? '') || ex.css.paragraphFace(classesOf(p)).bold : false)
    })
  // Settings → tableHeaders: 'th' marks the header row for screen readers; 'reference' writes every
  // cell as <td> with its cell style, as the hand-finished EPUB does (client feedback V3)
  const headRows = settings().tableHeaders === 'th' && rows.length > 1 && isHead(rows[0]) ? 1 : 0
  const cell = (c: Element, th: boolean) => {
    const span = ['colspan', 'rowspan'].map((a) => (c.getAttribute(a) ? ` ${a}="${c.getAttribute(a)}"` : '')).join('')
    const ps = Array.from(c.querySelectorAll('p'))
    const inner = ps.length ? ps.map((p) => inlineHtml(p, ctx)).join('<br/>') : inlineHtml(c, ctx)
    const cls = ` class="${cellClass(c)}"`
    return th ? `<th${cls} scope="col"${span}>${inner}</th>` : `<td${cls}${span}>${inner}</td>`
  }
  const tr = (r: Element, th: boolean) => `<tr>\n${cellsOf(r).map((c) => cell(c, th)).join('\n')}\n</tr>`
  const cls = cssClassName(classesOf(el).find((c) => !isOverride(c)) ?? classesOf(el)[0] ?? 'table')
  return [
    `<table class="${cls}"${el.id ? ` id="${el.id}"` : ''}>`,
    `<colgroup>\n${widths.map((w) => `<col style="width:${w}%;"/>`).join('\n')}\n</colgroup>`,
    headRows ? `<thead>\n${tr(rows[0], true)}\n</thead>` : '',
    `<tbody>\n${rows.slice(headRows).map((r) => tr(r, false)).join('\n')}\n</tbody>`,
    `</table>`,
  ].filter(Boolean).join('\n')
}

function renderFront(
  s: Sec, ctx: InlineCtx, meta: BookMeta, logos: ImageChoice[], imgName: (s: string) => string, imgOut: ImageOut[],
  ex: Export, L: Labels, review: ReviewItem[], declsOf: (b: PBlock) => Decls, dropped: string[],
  use: (tg: string, cls: string, d: Decls) => void, printPage?: PrintPage,
): string {
  const out: string[] = []
  const eq = (a: string, b: string) => !!b && norm(a) === norm(b)
  const authors = meta.authors.split(/\s*[,;&]\s*|\s+y\s+|\s+and\s+/).filter(Boolean)
  let isbnDone = false
  let first = true
  // the e-ISBN is written with the same hyphenation as the print ISBN it replaces
  const eisbnN = normaliseIsbnChars(meta.eisbn)
  const eisbnShown = /[ -]/.test(eisbnN) || !meta.printIsbn ? eisbnN : formatLike(eisbnN, meta.printIsbn)
  // copyright page: print lines broken mid-sentence become one paragraph again
  // ("…en el ámbito de las ideas y el conocimiento," + "promueve la libre expresión…")
  const items: Block[] = []
  const joined = new Map<PBlock, PBlock[]>()
  let prev: PBlock | undefined
  for (const b of s.items) {
    const cont =
      s.type === 'copyright' && b.t === 'p' && prev && b.text &&
      !/[.!?…»”")\]]$/.test(prev.text) && !/^(https?:|www\.|\S+@\S+$|[\w-]+(\.[\w-]+)+(\/\S*)?$)/i.test(b.text) &&
      !ISBN_LINE.test(b.text) && !ISBN_LINE.test(prev.text) && !b.text.includes('©') &&
      (/^[\p{Ll}(]/u.test(b.text) || /[,;:–-]$/.test(prev.text))
    if (cont && prev) {
      joined.get(prev)!.push(b)
      prev.text += ' ' + b.text
      continue
    }
    if (b.t === 'p') {
      prev = { ...b }
      joined.set(prev, [b])
      items.push(prev)
    } else items.push(b)
  }
  const html = (b: PBlock) => (joined.get(b) ?? [b]).map((x) => inlineHtml(x.el, ctx)).join(' ')
  /** house class of a title-page line, or a variant of it ("title-3-rs": right-aligned, sans) when the export set the line so */
  const titleLook = (b: PBlock, tg: string, base: string): string => {
    const align = declsOf(b)['text-align']
    const a = align === 'right' ? 'r' : align === 'left' ? 'l' : ''
    const sans = isSansLine(b, ex, declsOf) ? 's' : ''
    if (!a && !sans) return base
    const name = `${base}-${a}${sans}`
    use(tg, name, { '@house': base, ...(a ? { 'text-align': align } : {}), ...(sans ? { 'font-family': 'sans-serif' } : {}) })
    return name
  }
  // FM-02 rebuilt: the house order (author, title, subtitle, other lines, publisher) in the house classes; a line the page lacks comes from Book details
  const rebuilt = s.type === 'title' && settings().titleOrder === 'rebuilt'
  const isAuthor = (t: string) => eq(t, meta.authors) || authors.some((a) => eq(t, a))
  const rank = (t: string) => (isAuthor(t) ? 0 : eq(t, meta.title) ? 1 : eq(t, meta.subtitle) ? 2 : meta.publisher && eq(t, meta.publisher) ? 4 : 3)
  const buckets: string[][] = [[], [], [], [], []]
  const copyParas = s.type === 'copyright' ? items.filter((b): b is PBlock => b.t === 'p' && !!b.text) : []
  const copyCenter =
    s.type === 'copyright' &&
    (settings().copyrightAlign === 'center' ||
      (settings().copyrightAlign === 'print' &&
        copyParas.length > 0 &&
        copyParas.filter((b) => declsOf(b)['text-align'] === 'center').length * 2 >= copyParas.length))
  const copyCls = (base: 'copy_top' | 'copy1' | 'copy_t') => {
    if (!copyCenter) return base
    const c = `${base}-c`
    use('p', c, { '@house': base, 'text-align': 'center', ...(base === 'copy_t' ? { 'margin-left': '0' } : {}) })
    return c
  }
  const hasSmallCapsIsbn = copyParas.some((b) => ISBN_LINE.test(b.text) && (/\bisbn\b/.test(b.text) || /small-caps/i.test(html(b))))
  const eisbnHtml = hasSmallCapsIsbn ? `<span class="small-caps">ISBN</span> ${esc(eisbnShown)}` : `${esc(L.eisbn)}: ${esc(eisbnShown)}`
  const titleLines = (): Block[] => {
    if (s.type !== 'title' || settings().titleOrder !== 'print') return s.items
    const ordered = inPrintOrder(s.items, printPage)
    if (ordered !== s.items) return ordered
    // No print PDF or could not match all lines: if InDesign dumped the author after the publisher (or at the bottom), fall back to house order (author, title, subtitle, other, publisher)
    const ps = s.items.filter((b): b is PBlock => b.t === 'p' && !!b.text)
    const autIdx = ps.findIndex((b) => isAuthor(b.text))
    const pubIdx = ps.findIndex((b) => meta.publisher && eq(b.text, meta.publisher))
    if (autIdx < 0 || (pubIdx >= 0 ? autIdx < pubIdx : autIdx < ps.length - 1)) return s.items
    const sorted = [...ps].sort((a, b) => rank(a.text) - rank(b.text))
    let k = 0
    return s.items.map((b) => (b.t === 'p' && b.text ? sorted[k++] : b))
  }
  const lines = s.type === 'copyright' ? items : titleLines()
  for (const b of lines) {
    if (b.t === 'pb') {
      out.push(ctx.pageMarker(b.n))
      continue
    }
    if (b.t !== 'p') continue
    if (s.type === 'halftitle') {
      out.push(`<h1 class="title">${inlineHtml(b.el, ctx, { heading: true })}</h1>`)
      continue
    }
    if (s.type === 'title') {
      // the title page keeps the look of the printed one: its order (above), the alignment the export gave each line, sans or serif
      const inner = inlineHtml(b.el, ctx, { heading: true })
      if (rebuilt) {
        const r = rank(b.text)
        buckets[r].push(r === 0 ? `<p aria-label="${esc(L.authorWord)}" class="title-3">${inner}</p>` : r === 1 ? `<h1 aria-label="${esc(L.titleWord)}" class="title_1">${inner}</h1>` : r === 2 ? `<p class="title-4">${inner}</p>` : r === 4 ? `<p aria-label="${esc(L.publisherWord)}" class="title-2">${inner}</p>` : `<p class="title-2">${inner}</p>`)
        continue
      }
      if (eq(b.text, meta.title)) out.push(`<h1 aria-label="${esc(L.titleWord)}" class="${titleLook(b, 'h1', 'title_1')}">${inner}</h1>`)
      else if (authors.some((a) => eq(b.text, a))) out.push(`<p aria-label="${esc(L.authorWord)}" class="${titleLook(b, 'p', 'title-3')}">${inner}</p>`)
      else if (meta.publisher && eq(b.text, meta.publisher)) out.push(`<p aria-label="${esc(L.publisherWord)}" class="${titleLook(b, 'p', 'title-2')}">${inner}</p>`)
      else if (eq(b.text, meta.subtitle)) out.push(`<p class="${titleLook(b, 'p', 'title-4')}">${inner}</p>`)
      else out.push(`<p class="${titleLook(b, 'p', 'title-2')}">${inner}</p>`)
      continue
    }
    // copyright page
    if (PRINT_ONLY.test(b.text) || isHousePrintOnly(b.text)) {
      review.push({ level: 'info', msg: `Removed print-only imprint line: "${b.text}"`, where: 'copyright.xhtml' })
      dropped.push(b.text)
      continue
    }
    const cls = copyCls(first ? 'copy_top' : px(declsOf(b)['margin-left']) > 0 ? 'copy_t' : 'copy1')
    first = false
    if (ISBN_LINE.test(b.text)) {
      const isEbookLine = /\b(?:e-?book|e-?isbn|digital|electronic|epub)\b/i.test(b.text)
      if (!isbnDone && meta.eisbn) {
        out.push(`<p class="${cls}">${eisbnHtml}</p>`)
        review.push({ level: 'info', msg: `Print ISBN line "${b.text}" replaced by the e-book ISBN.`, where: 'copyright.xhtml' })
        dropped.push(b.text)
        isbnDone = true
      } else if (!isbnDone && isEbookLine) {
        const rendered = html(b).replace(/\bisbn\b/i, (m) => (m === 'isbn' || hasSmallCapsIsbn ? '<span class="small-caps">ISBN</span>' : m))
        out.push(`<p class="${cls}">${rendered}</p>`)
        isbnDone = true
      } else {
        dropped.push(b.text)
      }
      continue
    }
    out.push(`<p class="${cls}">${html(b)}</p>`)
  }
  if (s.type === 'copyright' && !isbnDone && meta.eisbn) out.push(`<p class="${copyCls('copy1')}">${eisbnHtml}</p>`)
  if (rebuilt) {
    if (!buckets[0].length && meta.authors) buckets[0].push(`<p aria-label="${esc(L.authorWord)}" class="title-3">${esc(meta.authors)}</p>`)
    if (!buckets[1].length && meta.title) buckets[1].push(`<h1 aria-label="${esc(L.titleWord)}" class="title_1">${esc(meta.title)}</h1>`)
    if (!buckets[2].length && meta.subtitle) buckets[2].push(`<p class="title-4">${esc(meta.subtitle)}</p>`)
    if (!buckets[4].length && meta.publisher) buckets[4].push(`<p aria-label="${esc(L.publisherWord)}" class="title-2">${esc(meta.publisher)}</p>`)
    out.push(...buckets.flat())
  }
  if (s.type === 'title') {
    if (!out.some((h) => h.includes('class="title_1'))) review.push({ level: 'warn', msg: `Title page: no line matches the book title "${meta.title}", so no <h1> was set.`, where: 'title.xhtml' })
    for (const l of logos) {
      const name = imgName(l.src)
      imgOut.push({ path: name, data: ex.images.get(l.src)! })
      out.push(`<p class="tit_img"><img alt="${esc(l.alt)}" class="w1" src="${name}"/></p>`)
    }
  }
  if (s.type === 'halftitle' && !out.some((h) => h.startsWith('<h1'))) out.push(`<h1 class="title">${esc(meta.title)}</h1>`)
  return out.join('\n')
}

/**
 * Title-page lines in the order they are printed, top to bottom, when the print PDF is there.
 * InDesign exports text frames in the order they were made, not where they sit on the page ("the author is at the bottom").
 * Only used when every line is found on the printed page; otherwise the export's order stays.
 */
export function inPrintOrder(items: Block[], page?: PrintPage): Block[] {
  if (!page?.lines?.length) return items
  const lines = page.lines.map((l) => norm(l.text))
  const ps = items.filter((b): b is PBlock => b.t === 'p' && !!b.text)
  const at = ps.map((b) => {
    const t = norm(b.text)
    const direct = lines.findIndex((l) => l.length >= 2 && (t.startsWith(l) || l.startsWith(t)))
    if (direct >= 0) return direct
    return lines.findIndex((l, i) => i + 1 < lines.length && l.length >= 2 && (t.startsWith(l + lines[i + 1]) || (l + lines[i + 1]).startsWith(t)))
  })
  if (ps.length < 2 || at.some((i) => i < 0) || new Set(at).size !== at.length) return items
  const sorted = ps.map((b, i) => ({ b, i: at[i] })).sort((x, y) => x.i - y.i).map((x) => x.b)
  let k = 0
  return items.map((b) => (b.t === 'p' && b.text ? sorted[k++] : b))
}

const SERIFISH = /garamond|times|minion|georgia|palatino|bembo|caslon|baskerville|didot|bodoni|cambria|book|roman/i
const SANSISH = /sans|avenir|helvetica|arial|futura|gill|myriad|frutiger|univers|verdana/i

/** Is the title-page line set in a sans-serif face? The font of its spans (or paragraph); a face with no generic fallback
 *  that differs from the paragraph's own and is not a known serif name is a display sans, as title pages usually use. */
function isSansLine(b: PBlock, ex: Export, declsOf: (b: PBlock) => Decls): boolean {
  const own = declsOf(b)['font-family'] ?? ''
  const span = Array.from(b.el.querySelectorAll('span[class]')).map((c) => ex.css.decls('span', classesOf(c))['font-family']).find(Boolean) ?? ''
  const fam = span || own
  if (/serif/i.test(fam) && !/sans-serif/i.test(fam)) return false
  if (SANSISH.test(fam)) return true
  if (!fam || fam === own || SERIFISH.test(fam)) return false
  return true
}

/** List items (with their depth and kind) → <ul class="bull"> / <ol class="num">, nested where the source nests. */
function renderList(rows: Item[]): string {
  const tagOf = (o: boolean) => (o ? 'ol' : 'ul')
  const open = (o: boolean, start?: number) => `<${tagOf(o)} class="${o ? 'num' : 'bull'}"${o && start ? ` start="${start}"` : ''}>\n`
  const levels: boolean[] = [] // kind of each open list, outermost first
  let html = ''
  for (const it of rows) {
    const d = Math.min(it.list?.depth ?? 0, levels.length)
    const o = it.list?.ordered ?? false
    if (!levels.length) (html += open(o, it.list?.start)), levels.push(o)
    else if (d > levels.length - 1) (html += '\n' + open(o, it.list?.start)), levels.push(o) // nested inside the item still open
    else {
      html += '</li>\n'
      while (levels.length - 1 > d) html += `</${tagOf(levels.pop()!)}>\n</li>\n`
      if (levels[d] !== o) (html += `</${tagOf(levels[d])}>\n${open(o, it.list?.start)}`), (levels[d] = o)
    }
    html += `<li>${it.html}`
  }
  html += '</li>\n'
  while (levels.length) html += `</${tagOf(levels.pop()!)}>` + (levels.length ? '\n</li>\n' : '')
  return html
}
