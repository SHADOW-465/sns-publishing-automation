import { type Files, bytes, zipEpub } from '../zip.ts'
import { esc, xhtmlDoc } from '../xml.ts'
import { type Decls } from '../indesign/css.ts'
import { labelsFor, type Labels, type SectionType } from './locale.ts'
import { buildCss, formatCss } from './css.ts'
import { mediaType } from './image.ts'
import { validateEpub } from './validate.ts'
import { settings, htmlLangAttrs, STD_DEFAULTS, DEFAULT_SETTINGS, type StdOptions, type HouseSettings } from '../settings.ts'
import { languageTag } from '../lang.ts'
import { applyBookDetails, type PlanResult } from '../spec/bookdetails.ts'
import { postBuildGuards, bookDetailsGuards, pictureGuards, figureGuards, noteRefGuards, indexRangeGuards, tableGuards, scriptGuards, altGuards, imageSpecGuards, pageMarkGuards, smallCapsGuards, linkGuards } from '../check/guards.ts'
import { prepareEpubImages, rewriteImagePaths } from './image-spec.ts'
import { plausibleAuthor } from './names.ts'

export interface BookMeta {
  title: string
  subtitle: string
  authors: string // comma separated
  publisher: string
  language: string
  eisbn: string // as printed, hyphens allowed
  printIsbn: string
  rights: string
  certifiedBy: string
  conformsTo: string
  /** the series this book belongs to, and its number in it */
  series?: string
  seriesPosition?: string
  /** publication date (CCYY-MM-DD), not the build date; left out of the package when unknown */
  published?: string
  /** the blurb; left out of the package when unknown */
  description?: string
  /** accessible = full EPUB accessibility (roles, page list, metadata); standard = clean EPUB 3 for the stores */
  profile?: 'accessible' | 'standard'
}

const PARTICLES = new Set(['von', 'van', 'de', 'der', 'den', 'del', 'della', 'di', 'da', 'du', 'la', 'le', 'el', 'al', 'bin', 'ibn', 'zu', 'zur', 'zum', 'ter', 'ten', 'dos', 'das', 'do', 'y', 'af', 'av'])
/** "Anna Writer" → "Writer, Anna" for sorting (last word is the surname); "Alexander von Humboldt" → "Humboldt, Alexander von".
 *  A name with a comma or a single word is left alone. */
export const fileAs = (name: string): string | undefined => {
  const w = name.trim().split(/\s+/)
  if (w.length < 2 || name.includes(',')) return undefined
  let k = w.length - 1 // the surname starts at the last word, or at the run of particles in front of it
  while (k > 1 && PARTICLES.has(w[k - 1].toLowerCase())) k--
  const given = w.slice(0, k).join(' ')
  const particles = w.slice(k).findIndex((x) => !PARTICLES.has(x.toLowerCase()))
  const lead = w.slice(k, k + Math.max(0, particles))
  return `${w.slice(k + lead.length).join(' ')}, ${[given, ...lead].join(' ')}`
}

/** Right-to-left scripts: the book reads from the right. */
export const isRtl = (lang: string) => /^(ar|he|iw|fa|ur|yi|ps|sd|ug|dv)(-|_|$)/i.test(lang)

/**
 * Standard EPUB (the client's "Standard vs Accessible tag differences" sheet): the same book in plain markup.
 * Each transformation is a rule the client can switch (Settings / Spec step, STD-01…STD-12); the defaults are the sheet:
 * headings are classed paragraphs, bold and italic are <b> and <i>, a figure is a <div> with a caption paragraph,
 * lists are paragraphs with their bullet or number typed in, quotes are <div class="top">, tables have bare rows,
 * notes carry no roles, page numbers are <a id="Page_1"/>, and the section / language wrappers and all ARIA go.
 */
/** the id of the anchor for a printed page (STD-14): the pattern with the page number in it */
export const pageAnchorId = (n: string, pattern: string = DEFAULT_SETTINGS.pageAnchorId) => pattern.replace('{n}', n)

export function toStandard(body: string, L: Pick<Labels, 'imageAlt' | 'decorativeAlt'> = { imageAlt: 'image', decorativeAlt: 'decorative' }, o: StdOptions & Partial<Pick<HouseSettings, 'altDecorative' | 'pageAnchorId' | 'pageAnchorPlace'>> = STD_DEFAULTS): string {
  const anchor = (n: string) => pageAnchorId(n, o.pageAnchorId)
  let out = body
  // page markers
  if (o.stdPageMarks !== 'keep')
    out = out.replace(/<(span|div)\b([^>]*?)(?:\/>|>\s*<\/\1>)/g, (m, _t, attrs: string) => {
      if (!/epub:type="pagebreak"/.test(attrs)) return m
      const id = attrs.match(/\bid="page-([^"]+)"/)?.[1]
      return id && o.stdPageMarks === 'anchor' ? `<a id="${anchor(id)}"/>` : ''
    })
  // links to a printed page (an index, a list of illustrations) follow the marker: to its new name, or to the file when there is none
  if (o.stdPageMarks !== 'keep')
    out = out.replace(/href="([^"#]*)#page-([^"]+)"/g, (_m, file: string, id: string) => (o.stdPageMarks === 'anchor' ? `href="${file}#${anchor(id)}"` : `href="${file}"`))
  // the anchor sits as the first thing inside the block that starts the page, not on a line of its own in front of it (STD-15)
  if (o.stdPageMarks === 'anchor' && o.pageAnchorPlace === 'inside')
    for (let pass = 0; pass < 3; pass++) out = out.replace(/(<a id="[^"]+"\/>)\s*<(p|h[1-6]|li|div|figure)\b([^>]*)>/g, '<$2$3>$1')
  // wrappers: sections, the language div, footnote boxes (the first paragraph keeps the box's id so note links still land)
  if (o.stdWrappers === 'none') {
    out = out.replace(/<\/?section\b[^>]*>\n?/g, '')
    out = out.replace(/<div\b[^>]*\bxml:lang="[^"]*"[^>]*>\n?([\s\S]*?)\n?<\/div>/g, '$1')
  }
  if (o.stdNotes === 'plain')
    out = out.replace(/<div\b([^>]*epub:type="footnote"[^>]*)>\n?([\s\S]*?)\n?<\/div>/g, (_m, attrs: string, inner: string) => {
      const id = attrs.match(/\bid="([^"]+)"/)?.[1]
      return id ? inner.replace(/<p\b/, `<p id="${id}"`) : inner
    })
  if (o.stdHeadings === 'paragraph') out = out.replace(/<h([1-6])\b([^>]*)>/g, '<p$2>').replace(/<\/h[1-6]>/g, '</p>')
  if (o.stdQuotes === 'div-top') out = out.replace(/<blockquote\b[^>]*>/g, '<div class="top">').replace(/<\/blockquote>/g, '</div>')
  if (o.stdFigures === 'div') {
    out = out.replace(/<figure\b([^>]*)>/g, '<div$1>').replace(/<\/figure>/g, '</div>')
    out = out.replace(/(<div class="fig_group">\s*)(<img\b[^>]*\/>)/g, '$1<p class="image_Container">$2</p>') // the picture sits in its own paragraph
    out = out.replace(/<figcaption\b[^>]*>\s*(<p\b[\s\S]*?<\/p>)\s*<\/figcaption>/g, '$1')
    out = out.replace(/<figcaption\b([^>]*)>/g, '<p$1>').replace(/<\/figcaption>/g, '</p>')
  }
  // tables: bare rows, header cells as plain cells (class tbl-h keeps them bold)
  if (o.stdTables === 'bare') {
    out = out.replace(/<\/?(?:thead|tbody|tfoot)\b[^>]*>\n?/g, '')
    out = out.replace(/<th\b([^>]*)>/g, (_m, attrs: string) => {
      attrs = attrs.replace(/\s+scope="[^"]*"/, '')
      return /\bclass="/.test(attrs) ? `<td${attrs.replace(/class="([^"]*)"/, 'class="$1 tbl-h"')}>` : `<td class="tbl-h"${attrs}>`
    }).replace(/<\/th>/g, '</td>')
  }
  // pictures: the default description, as the language sheet gives it
  if (o.stdAlt === 'generic')
    out = out.replace(/<img\b([^>]*?)\/>/g, (m, attrs: string) => {
      if (/class="(?:cv|w1)"/.test(attrs)) return m
      const alt = /\balt="([^"]*)"/.exec(attrs)
      // only a picture marked as decoration is decorative; one nobody has described yet is still a picture (the review says so)
      const word = /role="presentation"/.test(attrs) ? (o.altDecorative === 'word' ? L.decorativeAlt : '') : L.imageAlt
      return `<img${alt ? attrs.replace(/\balt="[^"]*"/, `alt="${word}"`) : ` alt="${word}"${attrs}`}/>`
    })
  if (o.stdLists === 'typed') out = listsAsParagraphs(out)
  if (o.stdEmphasis === 'bi') out = bAndI(out, 'bi')
  else if (o.stdEmphasis === 'semantic') out = bAndI(out, 'semantic')
  // the accessibility layer: ARIA, roles, epub:type (notes keep theirs when the client wants note pop-ups)
  const keepNote = (tag: string) => o.stdNotes === 'roles' && /epub:type="(?:noteref|footnote|backlink|endnotes?)"|role="doc-(?:noteref|footnote|backlink|endnotes?)"/.test(tag)
  out = out.replace(/<[a-z][^<>]*>/g, (tag) => (keepNote(tag) || o.stdPageMarks === 'keep' && /epub:type="pagebreak"/.test(tag) ? tag : tag.replace(/\s(?:role|aria-[a-z]+|epub:type)="[^"]*"/g, '')))
  return out
}

/** `<span class="italic">` / `bold` (alone or together) → <i> / <b> (bi) or <em> / <strong> (semantic); other spans stay.
 *  The bi form also turns <em> / <strong> into <i> / <b>, so one form is used throughout. */
function bAndI(html: string, form: 'bi' | 'semantic'): string {
  const tags = form === 'bi' ? { italic: 'i', bold: 'b' } : { italic: 'em', bold: 'strong' }
  const stack: string[] = []
  const out = html.replace(/<span\b([^>]*)>|<\/span>/g, (m, attrs?: string) => {
    if (attrs === undefined) return stack.pop() ?? m
    const cls = attrs.match(/^\s*class="([^"]*)"\s*$/)?.[1]?.split(/\s+/).filter(Boolean)
    if (cls?.length && cls.every((c) => c === 'bold' || c === 'italic')) {
      const open = [cls.includes('bold') ? tags.bold : '', cls.includes('italic') ? tags.italic : ''].filter(Boolean)
      stack.push(open.reverse().map((t) => `</${t}>`).join(''))
      return open.reverse().map((t) => `<${t}>`).join('')
    }
    stack.push('</span>')
    return m
  })
  return form === 'bi' ? out.replace(/<(\/?)em\b/g, '<$1i').replace(/<(\/?)strong\b/g, '<$1b') : out.replace(/<(\/?)i>/g, '<$1em>').replace(/<(\/?)b>/g, '<$1strong>')
}

/** `<ul><li>` / `<ol><li>` → `<p class="bull">• …</p>` / `<p class="num">1. …</p>` (nested lists get "bull2", "bull3"…). */
function listsAsParagraphs(html: string): string {
  const stack: { ordered: boolean; n: number }[] = []
  let open = false // a <p> of the current item is open
  const closeP = () => (open ? ((open = false), '</p>\n') : '')
  return html.replace(/<(ul|ol)\b([^>]*)>\n?|<\/(?:ul|ol)>\n?|<li\b[^>]*>|<\/li>\n?/g, (m, kind?: string, attrs?: string) => {
    if (kind) {
      const start = Number(attrs?.match(/\bstart="(\d+)"/)?.[1] ?? 1)
      const pre = closeP() // text before a nested list ends its item's paragraph
      stack.push({ ordered: kind === 'ol', n: start - 1 })
      return pre
    }
    if (m.startsWith('</ul') || m.startsWith('</ol')) {
      stack.pop()
      return closeP()
    }
    if (m.startsWith('</li')) return closeP()
    const top = stack[stack.length - 1]
    if (!top) return m
    top.n++
    open = true
    const depth = stack.length
    return `<p class="${top.ordered ? 'num' : 'bull'}${depth > 1 ? depth : ''}">${top.ordered ? `${top.n}. ` : '• '}`
  })
}

/** Standard EPUB stylesheet: headings are paragraphs now, so their rules select `p`; lists and header cells keep their look. */
export function standardCss(css: string, o: StdOptions = STD_DEFAULTS): string {
  const lists = 'p.bull, p.num { margin: 0 0 0 1.5em; text-indent: -1em; }\np.bull2, p.num2 { margin: 0 0 0 3em; text-indent: -1em; }\np.bull3, p.num3 { margin: 0 0 0 4.5em; text-indent: -1em; }\n'
  const cells = 'td.tbl-h { font-weight: bold; }\n'
  return (
    (o.stdHeadings === 'paragraph' ? css.replace(/(^|[,\s])h[1-6](?=\.)/gm, '$1p') : css) +
    '\n/* standard e-book: lists and header cells are plain paragraphs and cells */\n' + (o.stdLists === 'typed' ? lists : '') + (o.stdTables === 'bare' ? cells : '')
  )
}

export interface Section {
  file: string
  id: string
  type: SectionType
  nav: string
  title: string
  parent?: string
  /** the menu level the client's Book_Details row gives (1 = top, 2 = under the entry above; 0 = no entry). Unset: the book decides. */
  navLevel?: number
  body: string
}

const pageFrag = /^(?:page-|Page_)\d+$/
const idsIn = (body: string) => new Set([...body.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]))

/** Two sections must not share a manifest id or a file name. The later one becomes title2 / title2.xhtml.
 *  A link to an anchor that moves with that file is pointed at the new name. */
function uniqueSectionIds(sections: Section[]): Section[] {
  const usedId = new Set<string>()
  const usedFile = new Set<string>()
  const out: Section[] = []
  for (const s of sections) {
    let { id, file, body } = s
    if (usedId.has(id) || usedFile.has(file)) {
      const idBase = id.replace(/\d+$/, '') || 'section'
      const dot = file.lastIndexOf('.')
      const stem = (dot < 0 ? file : file.slice(0, dot)).replace(/\d+$/, '') || 'section'
      const ext = dot < 0 ? '' : file.slice(dot)
      let n = 2
      while (usedId.has(`${idBase}${n}`) || usedFile.has(`${stem}${n}${ext}`)) n++
      const nextFile = `${stem}${n}${ext}`
      const here = idsIn(body)
      const from = file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const rewrite = (html: string) => html.replace(new RegExp(`href="${from}#([^"]+)"`, 'g'), (full, frag: string) => (here.has(frag) ? `href="${nextFile}#${frag}"` : full))
      for (const prev of out) prev.body = rewrite(prev.body)
      body = rewrite(body)
      id = `${idBase}${n}`
      file = nextFile
    }
    usedId.add(id)
    usedFile.add(file)
    out.push({ ...s, id, file, body })
  }
  return out
}

/** A link to a printed-page anchor that is not in the target file is retargeted, or left as a file link / plain text. */
function dropMissingPageAnchors(sections: Section[]): void {
  const ids = new Map(sections.map((s) => [s.file, idsIn(s.body)]))
  const owner = new Map<string, string>()
  for (const [file, set] of ids) for (const id of set) if (pageFrag.test(id) && !owner.has(id)) owner.set(id, file)
  for (const s of sections) {
    s.body = s.body.replace(/<a\b([^>]*?)href="([^"]+)"([^>]*)>([\s\S]*?)<\/a>/g, (m, pre: string, href: string, post: string, inner: string) => {
      const hash = href.indexOf('#')
      if (hash < 0) return m
      const frag = href.slice(hash + 1)
      if (!pageFrag.test(frag)) return m
      const rel = href.slice(0, hash)
      const target = rel.split('/').pop() || s.file
      if (ids.get(target)?.has(frag)) return m
      const who = owner.get(frag)
      if (who) return `<a${pre}href="${who === s.file ? `#${frag}` : `${who}#${frag}`}"${post}>${inner}</a>`
      return rel ? `<a${pre}href="${rel}"${post}>${inner}</a>` : inner
    })
  }
}

export interface ReviewItem {
  level: 'error' | 'warn' | 'info'
  msg: string
  where?: string
  /** a book-level sanity check that failed (design §3.2): shown as a banner above the review list */
  kind?: 'cross-check'
}

export interface ImageOut {
  path: string
  data: Uint8Array
}

const FRONT: SectionType[] = ['halftitle', 'title', 'copyright', 'dedication', 'epigraph', 'toc', 'list']
// NFKC first: a fullwidth or compatibility digit (９７８) counts as the ASCII one; every dash and space look-alike is dropped with the rest
export const isbnDigits = (s: string) => s.normalize('NFKC').replace(/[^\dXx]/g, '').toUpperCase()

export function isbn13Valid(s: string): boolean {
  const d = isbnDigits(s)
  if (!/^\d{13}$/.test(d)) return false
  const sum = [...d.slice(0, 12)].reduce((a, c, i) => a + Number(c) * (i % 2 ? 3 : 1), 0)
  return (10 - (sum % 10)) % 10 === Number(d[12])
}


/** Book identifier: the e-book ISBN when it is a valid ISBN-13, otherwise a urn:uuid derived from the title
 *  (never a real-looking ISBN borrowed from another book). */
export function bookUid(meta: { eisbn?: string; title?: string }): string {
  if (meta.eisbn && isbn13Valid(meta.eisbn)) return 'urn:isbn:' + isbnDigits(meta.eisbn)
  let h1 = 0x811c9dc5, h2 = 0x9e3779b9
  for (const ch of (meta.title || 'untitled').normalize('NFC')) { const c = ch.codePointAt(0)!; h1 = Math.imul(h1 ^ c, 16777619) >>> 0; h2 = Math.imul(h2 ^ c, 2246822519) >>> 0 }
  const hex = (h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0')).repeat(2)
  return `urn:uuid:${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

/** Download name: ISBN digits when valid, otherwise NO-ISBN_<title-slug>. */
export function epubFileName(meta: { eisbn?: string; title?: string }): string {
  if (meta.eisbn && isbn13Valid(meta.eisbn)) return isbnDigits(meta.eisbn) + '.epub'
  const slug = (meta.title || 'book').replace(/ß/g, 'ss').replace(/ẞ/g, 'SS').replace(/[Ææ]/g, (c) => (c === 'Æ' ? 'AE' : 'ae')).replace(/[Øø]/g, (c) => (c === 'Ø' ? 'O' : 'o')).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'book'
  return 'NO-ISBN_' + slug + '.epub'
}

export function packageEpub(p: {
  meta: BookMeta
  sections: Section[]
  cover: ImageOut
  images: ImageOut[]
  usedClasses: Map<string, { tag: string; decls: Decls }>
  bodyDecls: Decls
  review: ReviewItem[]
  /** ready-made stylesheet (PDF pipeline); otherwise generated from InDesign styles */
  css?: string
  /** pictures in the print PDF: the e-book must hold as many (IMG-011) */
  printPictures?: number
  /** ruled tables in the print PDF: the e-book must hold as many (TBL-001) */
  printTables?: number
  /** printed pages the source has, when this build is what places the markers (STD-08) */
  printPageCount?: number
  /** small-caps runs in the source (TXT-007) */
  smallCapsRuns?: number
  /** font files for OEBPS/fonts/ (fonts/embed.ts): listed in the manifest with their media type */
  fonts?: { path: string; data: Uint8Array; mime: string }[]
  /** sections already hold clean Standard EPUB 3 XHTML (e.g. rendered from IrBook), skipping toStandard() */
  preRenderedStandard?: boolean
}): { epub: Uint8Array; files: Files; sections: Section[]; renames: [string, string][] } {
  const { review } = p
  // FIL-001 / SEM-001: the client's Book_Details file (a book-layer setting) names the files and gives each its epub:type and role
  const details = settings().bookDetails
  const plan: PlanResult | undefined = details && applyBookDetails(p.sections, details, settings().bookDetailsNav)
  const planned = plan?.sections ?? p.sections
  // notes written while the sections still had the build's names (a picture with no description, a dropped line) must name the file the reader gets
  if (plan) {
    const was = new Map(plan.renamed)
    for (const item of review) if (item.where && was.has(item.where)) item.where = was.get(item.where)!
  }
  // PKG-001..005: what the page did not give comes from the workbook
  const meta0 = details ? { ...p.meta, title: p.meta.title || details.title, authors: p.meta.authors || details.author, publisher: p.meta.publisher || details.publisher, eisbn: p.meta.eisbn || details.eisbn, language: languageTag(details.language) ?? p.meta.language } : p.meta
  // an empty title is invalid EPUB (RSC-005): fall back to the first titled section and ask the reviewer to type the real one
  // the title page's first line is the book's title far more often than the first section's name ("Créditos")
  const firstLine = (body: string) => {
    for (const m of body.matchAll(/<(h1|h2|p)\b[^>]*>([\s\S]*?)<\/\1>/g)) {
      const t = m[2].replace(/<[^>]+>/g, ' ').replace(/&nbsp;|\s+/g, ' ').trim()
      if (t && t.length <= 120 && /\p{L}{3}/u.test(t) && !/©|isbn|copyright/i.test(t)) return t
    }
    return ''
  }
  const titlePageLine = ['title', 'halftitle'].map((t) => planned.find((x) => x.type === t)).map((x) => (x ? firstLine(x.body) : '')).find(Boolean)
  // the cataloguing record on the copyright page names it outright ("Título: Dinámicas… / coordinadores")
  const catalogued = [...planned.filter((x) => x.type === 'copyright'), ...planned.slice(0, Math.max(0, planned.findIndex((x) => x.type === 'chapter' || x.type === 'introduction'))).filter((x) => x.type !== 'copyright')].map((x) => x.body.replace(/<[^>]+>/g, ' ').match(/\b(?:T[íi]tulo|Title|Titel|Titre|Titolo)\s*:\s*([^/\n]{3,200}?)\s*(?:\/|\.\s|$)/))[0]?.[1]?.replace(/\s+/g, ' ').trim()
  const fallbackTitle = meta0.title.trim() ? '' : catalogued || titlePageLine || (planned.find((x) => (x.nav || x.title || '').trim())?.nav || planned.find((x) => (x.title || '').trim())?.title || 'Untitled').trim()
  const meta = fallbackTitle ? { ...meta0, title: fallbackTitle } : meta0
  if (fallbackTitle && catalogued) review.push({ level: 'warn', msg: `The title “${fallbackTitle}” was taken from the cataloguing record on the copyright page: check it in Book details.` })
  else if (fallbackTitle) review.push({ level: 'error', msg: `The book has no title. “${fallbackTitle}” was used for now: type the real title in Book details.` })
  const sectionsIn0 = fallbackTitle ? planned.map((x) => (x.title?.trim() ? x : { ...x, title: x.nav || fallbackTitle })) : planned
  const prepared = prepareEpubImages(p.cover, p.images)
  // RSC-020: a web address typed with spaces ("facebook.com/Mr Luyen homestay ") is trimmed and its spaces encoded
  const cleanHrefs = (b: string) => b.replace(/href="(https?:[^"]*)"/g, (_, u: string) => `href="${u.trim().replace(/ /g, '%20')}"`)
  const sectionsIn = uniqueSectionIds(sectionsIn0.map((s) => ({ ...s, body: cleanHrefs(rewriteImagePaths(s.body, prepared.renames)) })))
  const standard = (meta.profile ?? settings().defaultProfile) === 'standard'
  const rtl = isRtl(meta.language)
  const L = labelsFor(meta.language)
  const sections = standard && !p.preRenderedStandard
    ? sectionsIn.map((x) => ({ ...x, body: toStandard(x.body, L, settings()) }))
    : sectionsIn.map((x) => ({ ...x }))
  dropMissingPageAnchors(sections)
  const pageTarget = (n: string) => (standard ? pageAnchorId(n, settings().pageAnchorId) : `page-${n}`)
  const writtenIds = new Map(sections.map((s) => [s.file, idsIn(s.body)]))
  const [anchorPre, anchorPost] = settings().pageAnchorId.split('{n}')
  const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const targetRe = anchorPre !== undefined && anchorPost !== undefined
    ? new RegExp(`id="${escRe(anchorPre)}([^"]+)${escRe(anchorPost)}"`, 'g')
    : null
  const extractPageMarkers = (s: Section) => {
    if (!(standard && p.preRenderedStandard)) {
      return [...s.body.matchAll(/id="page-([^"]+)"/g)].map((m) => ({ n: m[1], file: s.file }))
    }
    const seen = new Set<string>()
    const matches: { index: number; n: string }[] = []
    for (const m of s.body.matchAll(/id="page-([^"]+)"/g)) matches.push({ index: m.index ?? 0, n: m[1] })
    if (targetRe && settings().pageAnchorId !== 'page-{n}') {
      for (const m of s.body.matchAll(targetRe)) matches.push({ index: m.index ?? 0, n: m[1] })
    }
    matches.sort((a, b) => a.index - b.index)
    return matches
      .filter((m) => !seen.has(m.n) && (seen.add(m.n), true))
      .map((m) => ({ n: m.n, file: s.file }))
  }
  const pageList = sectionsIn.flatMap(extractPageMarkers).filter((pg) => {
    const ids = writtenIds.get(pg.file)
    return !!ids && (ids.has(pageTarget(pg.n)) || ids.has(`page-${pg.n}`))
  })
  const lang = meta.language
  const files: Files = new Map()
  const put = (path: string, s: string) => files.set(path, bytes(s))
  const title = meta.subtitle ? `${meta.title}. ${meta.subtitle}` : meta.title
  const authors = meta.authors.split(/\s*[,;]\s*/).filter(Boolean)

  if (!meta.title.trim()) review.push({ level: 'error', msg: 'The book has no title.' })
  if (!authors.length) review.push({ level: 'warn', msg: 'No author is set.' })
  if (!meta.publisher.trim()) review.push({ level: 'warn', msg: 'No publisher is set (it is left out of the package).' })
  const eisbn = meta.eisbn.trim()
  if (!eisbn) review.push({ level: 'error', msg: 'E-book ISBN is missing.' })
  else if (!isbn13Valid(eisbn)) review.push({ level: 'error', msg: `E-book ISBN "${eisbn}" is not a valid 13-digit ISBN.` })
  if (meta.printIsbn && !isbn13Valid(meta.printIsbn)) review.push({ level: 'warn', msg: `Print ISBN "${meta.printIsbn}" is not a valid ISBN-13.` })

  // standard: no language on the page (it is in the package); the title of every page is the book's
  const langAttrs = (standard && settings().stdPageLang === 'none' ? '' : htmlLangAttrs(lang)) + (rtl ? ' dir="rtl"' : '')
  const docTitle = (t: string) => (standard && settings().stdTitle === 'book' ? title : standard && settings().stdTitle === 'main' ? meta.title : t)
  const doc = (t: string, body: string) => xhtmlDoc(langAttrs, docTitle(t), 'css/style.css', body, standard)
  // ---- content documents ----
  // the cover's description names the title and the author; with no author a person can be named (a printing line is not one) it is only "Cover of <title>"
  const nameable = authors.filter(plausibleAuthor)
  const coverAlt = nameable.length && nameable.length === authors.length && title.trim()
    ? L.coverAlt({ title, authors: nameable.join(', '), publisher: meta.publisher })
    : lang.startsWith('en') ? `Cover of ${title.trim() || 'the book'}` : `${L.cover}${title.trim() ? `: ${title.trim()}` : ''}`
  // house style: the content of every page sits in <div xml:lang="…"> inside its section
  const langDiv = (body: string) =>
    !settings().langWrapper || (standard && settings().stdWrappers === 'none') || /^\s*(?:<section\b[^>]*>\s*)?<div\b[^>]*\bxml:lang=/.test(body) ? body :
    /^<section[^>]*>/.test(body) && body.trimEnd().endsWith('</section>')
      ? body.replace(/^(<section[^>]*>)/, `$1\n<div xml:lang="${lang}">`).replace(/<\/section>\s*$/, '</div>\n</section>')
      : `<div xml:lang="${lang}">\n${body}\n</div>`
  const coverP = `<p class="cover"><img alt="${esc(coverAlt)}" class="cv" id="cimg"${standard ? '' : ' role="doc-cover"'} src="${prepared.cover.path}"/></p>`
  put('OEBPS/cover.xhtml', doc(L.coverTitle, standard && settings().stdWrappers === 'none' ? coverP : `<section${standard ? '' : ` aria-label="${esc(L.coverTitle)}"`} epub:type="cover">\n${langDiv(coverP)}\n</section>`))
  for (const s of sections) put(`OEBPS/${s.file}`, doc(s.title, langDiv(s.body)))
  const extra = settings().extraCss.trim()
  put('OEBPS/css/style.css', (standard ? (c: string) => standardCss(c, settings()) : (c: string) => c)(formatCss(p.css ?? buildCss(p.usedClasses, p.bodyDecls))) + (extra ? `\n/* house additions (Settings) */\n${extra}\n` : ''))
  files.set(`OEBPS/${prepared.cover.path}`, prepared.cover.data)
  for (const im of prepared.images) files.set(`OEBPS/${im.path}`, im.data)
  for (const f of p.fonts ?? []) files.set(`OEBPS/${f.path}`, f.data)

  // ---- navigation: nav.xhtml (EPUB 3) and toc.ncx (EPUB 2 readers) ----
  type Entry = { label: string; href: string; kids: Entry[] }
  const tree: Entry[] = [{ label: L.coverTitle, href: 'cover.xhtml#cimg', kids: [] }]
  const byFile = new Map<string, Entry>()
  const level = new Map<string, number>()
  const { navFront, navDepth } = settings()
  // NAV-06: which front and back matter has a menu entry; NAV-05: how deep the menu goes
  const listed = (s: Section) => navFront === 'all' || s.type === 'chapter' || s.type === 'part' || (navFront === 'named' && !['halftitle', 'title', 'copyright', 'toc'].includes(s.type))
  // (NAV-001) the rows of the client's Book_Details give each file its menu level: the sheet decides, not NAV-05/06
  const planStack: { level: number; e: Entry }[] = []
  for (const s of sections) {
    if (s.navLevel !== undefined) {
      if (!s.navLevel || !(s.nav || s.title)) continue
      while (planStack.length && planStack[planStack.length - 1].level >= s.navLevel) planStack.pop()
      const up = planStack[planStack.length - 1]?.e
      level.set(s.file, planStack.length + 1)
      if (planStack.length + 1 > navDepth) continue
      const e: Entry = { label: s.nav || s.title, href: s.file, kids: [] }
      byFile.set(s.file, e)
      ;(up ? up.kids : tree).push(e)
      planStack.push({ level: s.navLevel, e })
      continue
    }
    // an untitled page (dedication, epigraph, full-page picture) is listed under its generic name, so every file is reachable
    const label = s.nav || s.title
    if (!label) continue
    const depth = (s.parent && level.get(s.parent) ? level.get(s.parent)! : 0) + 1
    level.set(s.file, depth)
    if (!listed(s) || depth > navDepth) continue
    const e: Entry = { label, href: s.file, kids: [] }
    byFile.set(s.file, e)
    ;(s.parent && byFile.get(s.parent) ? byFile.get(s.parent)!.kids : tree).push(e)
  }
  const depthOf = (es: Entry[]): number => 1 + Math.max(0, ...es.map((e) => depthOf(e.kids)))
  const ol = (es: Entry[]): string =>
    `<ol class="nav">\n${es.map((e) => `<li><a href="${e.href}">${esc(e.label)}</a>${e.kids.length ? '\n' + ol(e.kids) : ''}</li>`).join('\n')}\n</ol>`
  const tocSec = sections.find((s) => s.type === 'toc')
  const EXTRA_LANDMARKS: [SectionType, string][] = [['list', 'loi'], ['bibliography', 'bibliography'], ['notes', 'endnotes'], ['index', 'index'], ['acknowledgments', 'acknowledgments']]
  const LOI = /abbildung|illustra|figures|bildverzeichnis/i
  const titleSec = sections.find((s) => s.type === 'title')
  const bodyStart = sections.find((s) => !FRONT.includes(s.type) && !(s.type === 'other' && s.file.startsWith('fm'))) ?? sections[0]
  // every list has a heading that names it. EPUBCheck 5.4 rejects aria-labelledby on <nav> (NAV-04), so by default the
  // wrapping section carries the name of the page and each <nav> is named by its own heading
  const onNav = settings().navLabelOn === 'nav'
  const named = (id: string) => (onNav ? `aria-labelledby="${id}" ` : '')
  put('OEBPS/nav.xhtml', doc(L.navTitle, standard ? `<nav epub:type="toc" id="toc">\n${ol(tree)}\n</nav>` : [
    `<section${onNav ? '' : ' aria-labelledby="toc01"'} epub:type="frontmatter">`,
    settings().langWrapper ? `<div xml:lang="${lang}">` : '',
    `<nav ${named('toc01')}epub:type="toc" id="toc"${standard ? '' : ' role="doc-toc"'}>`,
    `<h1 id="toc01">${esc(L.navTitle)}</h1>`,
    ol(tree),
    `</nav>`,
    pageList.length && (!standard || settings().stdPageMarks === 'anchor')
      ? `<nav ${named('pagelist01')}epub:type="page-list" hidden=""${standard ? '' : ' role="doc-pagelist"'}>\n<h2 id="pagelist01">${esc(L.pageList)}</h2>\n<ol class="nav">\n${pageList.map((pg) => `<li><a href="${pg.file}#${pageTarget(pg.n)}">${esc(pg.n)}</a></li>`).join('\n')}\n</ol>\n</nav>`
      : '',
    `<nav ${named('landmarks01')}epub:type="landmarks" hidden="" role="navigation">`,
    `<h2 id="landmarks01">${esc(L.landmarks)}</h2>`,
    `<ol class="nav">`,
    `<li><a epub:type="cover" href="cover.xhtml">${esc(L.coverTitle)}</a></li>`,
    titleSec ? `<li><a epub:type="titlepage" href="${titleSec.file}">${esc(L.title)}</a></li>` : '',
    tocSec ? `<li><a epub:type="toc" href="${tocSec.file}">${esc(tocSec.nav || L.navTitle)}</a></li>` : '',
    bodyStart ? `<li><a epub:type="bodymatter" href="${bodyStart.file}">${esc(L.startReading)}</a></li>` : '',
    // the other landmarks, when the book has them: list of illustrations, bibliography, notes, index, acknowledgments
    ...EXTRA_LANDMARKS.flatMap(([type, epubType]) => {
      const sec = sections.find((s) => s.type === type && s.nav && (type !== 'list' || LOI.test(s.nav)))
      return sec ? [`<li><a epub:type="${epubType}" href="${sec.file}">${esc(sec.nav)}</a></li>`] : []
    }),
    `</ol>`,
    `</nav>`,
    settings().langWrapper ? `</div>` : '',
    `</section>`,
  ].filter(Boolean).join('\n')))

  let play = 0
  const navPoints = (es: Entry[]): string =>
    es.map((e) => {
      const n = ++play
      return `<navPoint id="navPoint${n}" playOrder="${n}"><navLabel><text>${esc(e.label)}</text></navLabel><content src="${e.href}"/>${e.kids.length ? '\n' + navPoints(e.kids) + '\n' : ''}</navPoint>`
    }).join('\n')
  const navMap = navPoints(tree)
  const maxPage = Math.max(0, ...pageList.map((x) => Number(x.n)).filter((n) => !isNaN(n)))
  put('OEBPS/toc.ncx', `<?xml version="1.0" encoding="utf-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1" xml:lang="${lang}">
<head>
<meta name="dtb:uid" content="${bookUid(meta)}"/>
<meta name="dtb:depth" content="${depthOf(tree)}"/>
<meta name="dtb:totalPageCount" content="${maxPage}"/>
<meta name="dtb:maxPageNumber" content="${maxPage}"/>
</head>
<docTitle><text>${esc(title)}</text></docTitle>
${authors.map((a) => `<docAuthor><text>${esc(a)}</text></docAuthor>`).join('\n')}
<navMap>
${navMap}
</navMap>
${pageList.length ? `<pageList>\n<navLabel><text>${esc(L.pageList)}</text></navLabel>\n${pageList.map((pg) => `<pageTarget id="pt-${esc(pg.n)}" type="${/^\d+$/.test(pg.n) ? 'normal' : 'front'}" value="${esc(pg.n)}" playOrder="${++play}"><navLabel><text>${esc(pg.n)}</text></navLabel><content src="${pg.file}#${esc(pageTarget(pg.n))}"/></pageTarget>`).join('\n')}\n</pageList>` : ''}
</ncx>
`)

  // ---- package document ----
  const now = new Date()
  const modified = now.toISOString().replace(/\.\d+Z$/, 'Z')
  const allImgs = [prepared.cover, ...prepared.images]
  const html = sections.map((s) => s.body).join('\n')
  const features = ['tableOfContents', 'readingOrder', 'structuralNavigation', 'displayTransformability', 'ARIA']
  if (pageList.length) features.push('pageNavigation')
  if (/<img alt="[^"]+"/.test(html) || coverAlt) features.push('alternativeText')
  if (/doc-noteref/.test(html)) features.push('annotations')
  if (/<th[\s>]/.test(html)) features.push('tableHeaders') // only when tables really have header cells
  if (/<math[\s>]/.test(html)) features.push('MathML')
  if (sections.some((s) => s.type === 'index')) features.push('index')
  const imgTags = html.match(/<img\b[^>]*>/g) ?? []
  const hasPictures = imgTags.length > 0
  const allDescribed = imgTags.every((t) => /\balt="[^"]+"/.test(t) || (/\balt=""/.test(t) && /role="presentation"/.test(t)))
  const a11yMeta = [
    ...features.map((f) => `<meta property="schema:accessibilityFeature">${f}</meta>`),
    '<meta property="schema:accessibilityHazard">noFlashingHazard</meta>',
    '<meta property="schema:accessibilityHazard">noMotionSimulationHazard</meta>',
    '<meta property="schema:accessibilityHazard">noSoundHazard</meta>',
    `<meta property="schema:accessibilitySummary">${esc(L.a11ySummary)}</meta>`,
    '<meta property="schema:accessMode">textual</meta>',
    ...(hasPictures ? ['<meta property="schema:accessMode">visual</meta>'] : []),
    // claimed only when every picture that is not decorative has a description
    ...(allDescribed ? ['<meta property="schema:accessModeSufficient">textual</meta>', ...(hasPictures ? ['<meta property="schema:accessModeSufficient">textual,visual</meta>'] : [])] : []),
    meta.conformsTo ? `<meta property="dcterms:conformsTo">${esc(meta.conformsTo)}</meta>` : '',
    meta.certifiedBy ? `<meta property="a11y:certifiedBy">${esc(meta.certifiedBy)}</meta>` : '',
  ].filter(Boolean).join('\n')
  const tdm = settings().tdmReservation === 'reserved'
  const copyrightYear = meta.rights.match(/\b(1[5-9]\d\d|20\d\d)\b/)?.[1] ?? ''
  const unique = new Map<string, ImageOut>()
  for (const im of allImgs) unique.set(im.path, im)
  const manifest = [
    `<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>`,
    `<item id="style" href="css/style.css" media-type="text/css"/>`,
    `<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>`,
    `<item id="cover" href="cover.xhtml" media-type="application/xhtml+xml"/>`,
    ...sections.map((s) => {
      // content that needs a declaration in the package (EPUBCheck OPF-014)
      const props = [/<math[\s>]/.test(s.body) && 'mathml', /<svg[\s>]/.test(s.body) && 'svg', /<script[\s>]/.test(s.body) && 'scripted', /(src|href)="https?:\/\/[^"]*\.(jpe?g|png|gif|mp3|mp4|css)"/.test(s.body) && 'remote-resources'].filter(Boolean).join(' ')
      return `<item id="${s.id}" href="${s.file}" media-type="application/xhtml+xml"${props ? ` properties="${props}"` : ''}/>`
    }),
    ...[...unique.values()].map((im, i) =>
      im === prepared.cover
        ? `<item id="cover-image" href="${im.path}" media-type="${mediaType(im.path)}" properties="cover-image"/>`
        : `<item id="img${i}" href="${im.path}" media-type="${mediaType(im.path)}"/>`),
    ...(p.fonts ?? []).map((f, i) => `<item id="font${i}" href="${f.path}" media-type="${f.mime}"/>`),
  ]
  put('OEBPS/content.opf', `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="pub-id" xml:lang="${lang}"${tdm ? ' prefix="tdm: http://www.w3.org/ns/tdmrep#"' : ''}>
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
<dc:identifier id="pub-id">${bookUid(meta)}</dc:identifier>
<dc:title id="pub-title">${esc(meta.subtitle.trim() ? meta.title : title)}</dc:title>
${meta.subtitle.trim() ? `<meta refines="#pub-title" property="title-type">main</meta>
<dc:title id="pub-subtitle">${esc(meta.subtitle.trim())}</dc:title>
<meta refines="#pub-subtitle" property="title-type">subtitle</meta>
<meta refines="#pub-subtitle" property="display-seq">2</meta>` : ''}
<dc:language>${esc(lang)}</dc:language>
${authors.map((a, i) => `<dc:creator id="author${i + 1}">${esc(a)}</dc:creator>\n<meta refines="#author${i + 1}" property="role" scheme="marc:relators">aut</meta>${fileAs(a) ? `\n<meta refines="#author${i + 1}" property="file-as">${esc(fileAs(a)!)}</meta>` : ''}`).join('\n')}
${meta.publisher.trim() ? `<dc:publisher>${esc(meta.publisher.trim())}</dc:publisher>` : ''}
${meta.rights ? `<dc:rights>${esc(meta.rights)}</dc:rights>` : ''}
${meta.description?.trim() ? `<dc:description>${esc(meta.description.trim())}</dc:description>` : ''}
${meta.published?.trim() ? `<dc:date>${esc(meta.published.trim())}</dc:date>` : ''}
${meta.printIsbn ? `<dc:source id="src-id">urn:isbn:${isbnDigits(meta.printIsbn)}</dc:source>${!standard && pageList.length ? `\n<meta property="pageBreakSource">urn:isbn:${isbnDigits(meta.printIsbn)}</meta>` : ''}` : ''}
<meta property="dcterms:modified">${modified}</meta>
${meta.series?.trim() ? `<meta property="belongs-to-collection" id="series">${esc(meta.series.trim())}</meta>
<meta refines="#series" property="collection-type">series</meta>${meta.seriesPosition?.trim() ? `
<meta refines="#series" property="group-position">${esc(meta.seriesPosition.trim())}</meta>` : ''}` : ''}
${copyrightYear ? `<meta property="dcterms:dateCopyrighted">${copyrightYear}</meta>` : ''}
${tdm ? '<meta property="tdm:reservation">1</meta>' : ''}
${standard ? '' : a11yMeta}
<meta name="cover" content="cover-image"/>
</metadata>
<manifest>
${manifest.join('\n')}
</manifest>
<spine toc="ncx"${rtl ? ' page-progression-direction="rtl"' : ''}>
<itemref idref="cover"${settings().coverLinear ? '' : ' linear="no"'}/>
${sections.map((s) => `<itemref idref="${s.id}"/>`).join('\n')}
</spine>
${settings().writeGuide ? `<guide>
<reference type="cover" title="${esc(L.coverTitle)}" href="cover.xhtml"/>
<reference type="toc" title="${esc(tocSec?.nav || L.navTitle)}" href="${tocSec?.file ?? 'nav.xhtml'}"/>
</guide>` : ''}
</package>
`.replace(/\n{2,}/g, '\n'))

  put('META-INF/container.xml', `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
<rootfiles>
<rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
</rootfiles>
</container>
`)
  put('META-INF/com.apple.ibooks.display-options.xml', `<?xml version="1.0" encoding="UTF-8"?>
<display_options>
<platform name="*">
<option name="specified-fonts">true</option>
</platform>
</display_options>
`)

  review.push(...validateEpub(files).filter((x) => !(standard && x.msg === "Document has no heading."))) // a standard EPUB has paragraphs, not heading elements
  for (const msg of postBuildGuards(files)) review.push({ level: 'warn', msg })
  review.push(...pictureGuards(files, p.printPictures))
  review.push(...figureGuards(files))
  review.push(...noteRefGuards(files, settings().markup.noteref?.wrap))
  review.push(...indexRangeGuards(files))
  review.push(...tableGuards(files, p.printTables))
  review.push(...scriptGuards(files))
  review.push(...pageMarkGuards(files, p.printPageCount))
  review.push(...smallCapsGuards(files, p.smallCapsRuns))
  review.push(...linkGuards(files))
  review.push(...altGuards(files))
  review.push(...imageSpecGuards(files))
  if (details && plan) {
    review.push(...bookDetailsGuards(files, details, settings().bookDetailsNav))
    const name = (f: { row: number; file: string; title: string }) => `Book_Details row ${f.row} (${f.file ? `“${f.file}”` : 'no file name'}${f.title ? `, “${f.title}”` : ''})`
    if (plan.renamed.length) review.push({ level: 'info', msg: `FIL-001: ${plan.renamed.length} file${plan.renamed.length === 1 ? '' : 's'} named as in Book_Details: ${plan.renamed.slice(0, 6).map(([a, b]) => `${a} → ${b}`).join(', ')}${plan.renamed.length > 6 ? ', …' : ''}.` })
    for (const c of plan.clashes) review.push({ level: 'warn', msg: `FIL-001: ${name(c.row)} wants the name ${c.row.file}, but another file of the book already has it, so this file keeps its own name.` })
    for (const f of plan.unmatched) if (!f.file || files.has(`OEBPS/${f.file}`)) review.push({ level: f.epubType === 'chapter' ? 'error' : 'warn', msg: `FIL-001: ${name(f)} matched no part of the book (no title or start page agrees).` })
    if (plan.unplanned.length) review.push({ level: 'warn', msg: `FIL-001: ${plan.unplanned.length} part${plan.unplanned.length === 1 ? '' : 's'} of the book ${plan.unplanned.length === 1 ? 'is' : 'are'} not in Book_Details and ${plan.unplanned.length === 1 ? 'keeps the build’s name' : 'keep the build’s names'}: ${plan.unplanned.slice(0, 6).map((s) => s.file).join(', ')}.` })
  }
  return { epub: zipEpub(files), files, sections: planned, renames: prepared.renames }
}
