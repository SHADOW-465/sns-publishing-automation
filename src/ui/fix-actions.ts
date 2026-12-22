// One-click fixes for Step 2. Pure helpers: they change only the text a person asked to fix.
import { SECTION_META, type SectionType } from '../engine/epub/locale.ts'
import { isbn13Valid, type BookMeta } from '../engine/epub/package.ts'
import { zipFiles } from '../engine/indesign/package.ts'
import { bytes, text, type Files } from '../engine/zip.ts'
import type { FixItem } from './fix-items.ts'
import { blocksOf, parseXhtml } from '../engine/editor/blocks.ts'
import type { Align, EditAction } from '../engine/editor/ops.ts'

export type FixAction =
  | { type: 'join-word'; item: FixItem; broken: string }
  | { type: 'strip-soft-hyphen'; item: FixItem }
  | { type: 'set-heading'; item: FixItem; role: string }
  | { type: 'set-section-type'; item: FixItem; sectionType: string }
  | { type: 'set-picture-words'; item: FixItem; text: string }
  | { type: 'mark-decorative'; item: FixItem }
  | { type: 'set-book-detail'; item: FixItem; field: string; value: string }
  | { type: 'set-first-line'; item: FixItem; want: 'indent' | 'flush' }
  | { type: 'set-align'; item: FixItem; value: Align }
  | { type: 'ignore'; item: FixItem }

export const HEADING_CHOICES = ['Book title', 'Chapter title', 'Sub-heading', 'Normal text', 'Decoration (skip)'] as const

export const SECTION_CHOICES: { label: string; value: SectionType }[] = [
  { label: 'Chapter', value: 'chapter' },
  { label: 'Title page', value: 'title' },
  { label: 'Copyright page', value: 'copyright' },
  { label: 'Table of contents', value: 'toc' },
  { label: 'Index', value: 'index' },
  { label: 'Preface', value: 'preface' },
  { label: 'Introduction', value: 'introduction' },
  { label: 'Dedication', value: 'dedication' },
  { label: 'Notes', value: 'notes' },
  { label: 'Bibliography', value: 'bibliography' },
  { label: 'Appendix', value: 'appendix' },
  { label: 'Other', value: 'other' },
]

const FIELD_LABEL: Record<string, string> = {
  isbn: 'E-book ISBN',
  eisbn: 'E-book ISBN',
  title: 'Book title',
  author: 'Author',
  authors: 'Author',
  language: 'Language',
  lang: 'Language',
}

export const bookFieldLabel = (field: string) => FIELD_LABEL[field] ?? 'Book title'

const HEADING_ROLE = {
  indesign: { 'Book title': 'section-title', 'Chapter title': 'chapter-title', 'Sub-heading': 'h2', 'Normal text': 'p', 'Decoration (skip)': 'drop' },
  pdf: { 'Book title': 'title', 'Chapter title': 'title', 'Sub-heading': 'subhead', 'Normal text': 'body', 'Decoration (skip)': 'drop' },
  ua: { 'Book title': 'H1', 'Chapter title': 'H1', 'Sub-heading': 'H2', 'Normal text': 'P', 'Decoration (skip)': 'Artifact' },
} as const

export function headingRoleFor(route: keyof typeof HEADING_ROLE, plain: string): string {
  const table = HEADING_ROLE[route] as Record<string, string>
  return table[plain] ?? plain
}

const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Skip a tag, comment, or CDATA block. `i` points at `<`. */
function skipMarkup(html: string, i: number): number {
  if (html.startsWith('<!--', i)) {
    const end = html.indexOf('-->', i + 4)
    return end < 0 ? html.length : end + 3
  }
  if (html.startsWith('<![CDATA[', i)) {
    const end = html.indexOf(']]>', i + 9)
    return end < 0 ? html.length : end + 3
  }
  let quote = ''
  for (let j = i + 1; j < html.length; j++) {
    const c = html[j]
    if (quote) {
      if (c === quote) quote = ''
      continue
    }
    if (c === '"' || c === "'") quote = c
    else if (c === '>') return j + 1
  }
  return html.length
}

/** Replace inside text nodes only. Tags, comments, and attribute values stay byte for byte. */
function mapText(html: string, fn: (text: string) => string): string {
  let out = ''
  let i = 0
  while (i < html.length) {
    if (html[i] === '<') {
      const j = skipMarkup(html, i)
      out += html.slice(i, j)
      i = j
      continue
    }
    const j = html.indexOf('<', i)
    const end = j < 0 ? html.length : j
    out += fn(html.slice(i, end))
    i = end
  }
  return out
}

/** Join one flagged line-end split (`posses- sion` → `possession`). Real compounds (`well-known`) stay. */
export function joinSplitWordInHtml(html: string, broken: string): { html: string; joined: string; count: number } {
  const m = broken.normalize('NFC').trim().match(/^(\p{L}+)-\s+(\p{L}+)$/u)
  const joined = m ? m[1] + m[2] : broken.replace(/-\s+/u, '')
  if (!m) return { html, joined, count: 0 }
  const re = new RegExp(`${escRe(m[1])}-\\s+${escRe(m[2])}`, 'gu')
  let count = 0
  const next = mapText(html, (chunk) => chunk.replace(re, () => {
    count++
    return joined
  }))
  return { html: next, joined, count }
}

const SOFT = '\u00AD'

/** Strip hidden dashes (U+00AD) from text nodes and count them. */
export function stripSoftHyphensInHtml(html: string): { html: string; removed: number } {
  let removed = 0
  const next = mapText(html, (chunk) => {
    if (!chunk.includes(SOFT)) return chunk
    const n = chunk.split(SOFT).length - 1
    removed += n
    return chunk.split(SOFT).join('')
  })
  return { html: next, removed }
}

/** A new Files map with one XHTML file transformed. The original map and its bytes stay as they were. */
export function patchEpubFiles(files: Files, base: string, file: string, transform: (html: string) => string): Files {
  const next: Files = new Map(files)
  const clean = file.replace(/\\/g, '/').replace(/^\/+/, '')
  const root = base.endsWith('/') ? base : base + '/'
  const key = [...next.keys()].find((k) => k === clean || k === root + clean || k.endsWith('/' + clean))
  if (!key) return next
  const raw = next.get(key)!
  const html = text(raw)
  const updated = transform(html)
  if (updated !== html) next.set(key, bytes(updated))
  return next
}

/** Re-pack a built EPUB. `zipFiles` stores every entry; `mimetype` is placed first so readers still open it. */
export function repackEpub(files: Files): Uint8Array {
  const ordered: Files = new Map([['mimetype', files.get('mimetype') ?? bytes('application/epub+zip')]])
  for (const [name, data] of files) if (name !== 'mimetype') ordered.set(name, data)
  return zipFiles(ordered)
}

/** True when a stylesheet of the book has a rule for this paragraph class (`p.noindent`, `.noindent`). */
export function bookHasClass(files: Files, cls: string): boolean {
  const re = new RegExp(`(^|[\\s,}>+~])(p)?\\.${escRe(cls)}(?![\\w-])[^{]*\\{`, 'm')
  for (const [name, data] of files) if (name.endsWith('.css') && re.test(text(data))) return true
  return false
}

/**
 * The layout edit that gives a paragraph the first line of the print book. A paragraph with the `indent` class gets the
 * book's `noindent` class (or the reverse) when the stylesheet has it, the way a person fixes it by hand in the XHTML.
 */
export function firstLineAction(files: Files, want: 'indent' | 'flush'): Extract<EditAction, { type: 'firstLine' }> {
  const from = want === 'flush' ? 'indent' : 'noindent'
  const to = want === 'flush' ? 'noindent' : 'indent'
  return bookHasClass(files, to) ? { type: 'firstLine', value: want, swap: { from, to } } : { type: 'firstLine', value: want }
}

const ALIGN_SAY: Record<Align, [button: string, done: string]> = {
  center: ['Centre it, as in print', 'The paragraph is now centred, as in print.'],
  left: ['Set it flush left, as in print', 'The paragraph is now flush left, as in print.'],
  right: ['Set it to the right, as in print', 'The paragraph is now on the right, as in print.'],
  justify: ['Justify it, as in print', 'The paragraph is now justified, as in print.'],
}
export const alignButton = (v: Align) => ALIGN_SAY[v][0]

/** The one-click layout fix of a card, as an edit of the editing session: it is replayed after a rebuild and Undo in Edit layout takes it back. */
export function layoutFix(files: Files, a: Extract<FixAction, { type: 'set-first-line' | 'set-align' }>): { edit: EditAction; label: string; note: string } {
  if (a.type === 'set-align') return { edit: { type: 'align', value: a.value }, label: ALIGN_SAY[a.value][0], note: ALIGN_SAY[a.value][1] }
  return a.want === 'flush'
    ? { edit: firstLineAction(files, 'flush'), label: 'Remove first-line indent', note: 'The paragraph now starts at the margin, as in print.' }
    : { edit: firstLineAction(files, 'indent'), label: 'Add first-line indent', note: 'The paragraph now has a first-line indent, as in print.' }
}

/** The page and the block of it whose words start with the quoted bit of a card: where a one-click layout fix goes. */
export function findBlock(files: Files, base: string, file: string, snippet: string): { path: string; block: number } | undefined {
  const start = snippet.replace(/[\s\u00A0]+/g, ' ').replace(/…$/, '').trim()
  if (start.length < 5) return undefined
  const clean = file.replace(/\\/g, '/').replace(/^\/+/, '')
  const root = base.endsWith('/') ? base : base + '/'
  const path = [...files.keys()].find((k) => k === clean || k === root + clean || k.endsWith('/' + clean))
  if (!path) return undefined
  const block = blocksOf(parseXhtml(files.get(path)!)).findIndex((el) => (el.textContent ?? '').replace(/[\s\u00A0]+/g, ' ').trim().startsWith(start))
  return block < 0 ? undefined : { path, block }
}

export function applyHtmlFix(files: Files, base: string, file: string, action: Extract<FixAction, { type: 'join-word' | 'strip-soft-hyphen' }>): { files: Files; changed: boolean; note: string } {
  let note = ''
  let changed = false
  const next = patchEpubFiles(files, base, file, (html) => {
    if (action.type === 'join-word') {
      const r = joinSplitWordInHtml(html, action.broken)
      changed = r.count > 0
      note = r.count ? `Joined to “${r.joined}”.` : 'That split word is not on this page.'
      return r.html
    }
    const r = stripSoftHyphensInHtml(html)
    changed = r.removed > 0
    note = r.removed ? `Removed ${r.removed} hidden dash${r.removed === 1 ? '' : 'es'}.` : 'No hidden dashes on this page.'
    return r.html
  })
  return { files: next, changed, note: note || 'That page is not in this book.' }
}

/** Write a chosen section type onto the built page (`epub:type` only; the words stay). */
export function stampSectionTypes(files: Files, base: string, sections: { file: string }[], types: Record<number, string>): Files {
  let next = files
  for (const [k, value] of Object.entries(types)) {
    const section = sections[Number(k)]
    const meta = SECTION_META[value as SectionType]
    if (!section || !meta) continue
    next = patchEpubFiles(next, base, section.file, (html) => html.replace(
      /(<section\b[^>]*?\b)epub:type="[^"]*"/,
      `$1epub:type="${meta.epubType}"`,
    ))
  }
  return next
}

export function validateEisbnInput(raw: string): { valid: boolean; message?: string } {
  const trimmed = raw.trim()
  if (!trimmed) return { valid: false, message: 'Type the 13-digit e-book ISBN. Hyphens are fine.' }
  if (!isbn13Valid(trimmed)) return { valid: false, message: 'That is not a valid 13-digit ISBN. Check the digits — the last one is the check digit.' }
  return { valid: true }
}

export function bookMetaPatch(field: string, value: string): { ok: true; patch: Partial<BookMeta> } | { ok: false; message: string } {
  if (field === 'isbn' || field === 'eisbn') {
    const v = validateEisbnInput(value)
    if (!v.valid) return { ok: false, message: v.message ?? 'Enter a valid 13-digit e-book ISBN.' }
    return { ok: true, patch: { eisbn: value.trim() } }
  }
  const typed = value.trim()
  if (!typed) return { ok: false, message: 'Type the new text, then press Save.' }
  if (field === 'author' || field === 'authors') return { ok: true, patch: { authors: typed } }
  if (field === 'language' || field === 'lang') return { ok: true, patch: { language: typed } }
  if (field === 'publisher') return { ok: true, patch: { publisher: typed } }
  return { ok: true, patch: { title: typed } }
}

export function samePicture(path: string, src: string): boolean {
  if (!path || !src) return false
  const a = path.split('/').pop()!.toLowerCase()
  const b = src.split('/').pop()!.toLowerCase()
  return a === b || path.endsWith(src) || src.endsWith(path)
}

export function matchStyleKey(item: FixItem, styles: { key: string; samples?: string[]; unsure?: boolean }[]): string | undefined {
  const blob = `${item.title}\n${item.detail}\n${item.preview?.snippet ?? ''}`
  const quoted = [...blob.matchAll(/[“"«]([^”"»]+)[”"»]/g)].map((m) => m[1].trim()).filter(Boolean)
  for (const q of quoted) {
    const hit = styles.find((s) => s.key === q)
    if (hit) return hit.key
  }
  for (const q of quoted) {
    const hit = styles.find((s) => s.samples?.some((sample) => sample && (sample.includes(q) || q.includes(sample))))
    if (hit) return hit.key
  }
  const unsure = styles.filter((s) => s.unsure)
  if (unsure.length === 1) return unsure[0].key
  return undefined
}

export function sectionIndexFor(item: FixItem, sections: { file: string; nav?: string; type?: string }[]): number {
  const file = item.preview?.file ?? ''
  const base = file.split('/').pop() ?? ''
  if (base) {
    const i = sections.findIndex((s) => s.file === file || s.file === base || s.file.endsWith('/' + base))
    if (i >= 0) return i
  }
  const quoted = `${item.detail} ${item.title}`.match(/[“"«]([^”"»]+)[”"»]/)?.[1]?.trim()
  if (quoted) {
    const i = sections.findIndex((s) => {
      const nav = (s.nav ?? '').trim()
      return !!nav && (nav === quoted || nav.includes(quoted) || quoted.includes(nav))
    })
    if (i >= 0) return i
  }
  return sections.findIndex((s) => s.type === 'other')
}
