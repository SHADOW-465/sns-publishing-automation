// Flat problem list for Step 2. Read-only: titles change, book text does not.
import { qcKey, type QcHeadingKey, type QcItem, type QcSection, type Resolution } from '../engine/review/qc.ts'
import { plainCard } from './plain-cards.ts'
import { plainLocation, splitTechCode } from './plain-words.ts'
import { targetId } from './needs.ts'

export type FixKind = 'join-word' | 'strip-soft-hyphen' | 'heading' | 'section-type' | 'picture-words' | 'book-detail' | 'accept-guess' | 'first-line' | 'info-only'

export interface FixItem {
  id: string
  /** survives a rebuild (see qcKey); what a resolution is stored under */
  key: string
  severity: 'red' | 'amber'
  headingKey: QcHeadingKey
  title: string
  detail: string
  where: string
  fixKind: FixKind
  payload?: Record<string, unknown>
  preview?: { file?: string; anchor?: string; page?: string; snippet?: string; imgSrc?: string; box?: { x0: number; y0: number; x1: number; y1: number } }
  tech?: { rule?: string; file?: string; css?: string; source: string; raw: string }
}

export interface FixListResult {
  items: FixItem[]
  hiddenAltCount: number
  counts: { red: number; amber: number }
  /** findings the page reader closed: not in `items` or `counts`, listed so each can be undone */
  decided: { item: FixItem; resolution: Resolution }[]
  status: 'green' | 'amber' | 'red'
  headline: string
}

const PICTURE = /missing alt|no description|no alt attribute/i
const SECTION = /unknown kind of section|\bsection:/i
const BOOK = /\bISBN\b|\btitle\b|\bauthor\b|\blanguage\b/i
/** "Page 65: “…” has a first-line indent in the e-book (class indent) but starts at the margin in print." */
const FIRST_LINE = /^Page\s+\S+:\s+[“"].+[”"]\s+(has a first-line indent|starts at the margin)\s+in the e-book\s+\(class\s+[^)]*\)\s+but\s+(has a first-line indent|starts at the margin)\s+in print/i
/** "Style “Bullet” (135×) is read as: …" — an unsure style, decided in Structure › Check these first */
const UNSURE_STYLE = /^Style\s+[“"]([^”"]+)[”"]\s+\(\d+×\)\s+is read as:/i

function quoted(msg: string): string | undefined {
  return msg.match(/[“"«]([^”"»]+)[”"»]/)?.[1].replace(/\s+/g, ' ').trim()
}

function imageOf(msg: string): string | undefined {
  return msg.match(/[\w./-]+\.(?:jpe?g|png|gif|svg|webp)\b/i)?.[0]
}

/** What a person can do about this finding, plus the bit a one-click fix needs. */
function infer(item: QcItem): { fixKind: FixKind; payload?: Record<string, unknown> } {
  const msg = item.msg
  const blob = `${item.kind}\n${item.id}\n${msg}`
  const style = msg.match(UNSURE_STYLE)?.[1]
  // the choice itself lives in Structure › Check these first: the card takes the person there
  if (style) return { fixKind: 'accept-guess', payload: { target: targetId(`style:${style}`) } }
  if (item.kind === 'Left unsure' || /\bleft unsure\b|\bstill unsure\b/i.test(msg)) return { fixKind: 'accept-guess' }
  const indent = msg.match(FIRST_LINE)
  if (indent) return { fixKind: 'first-line', payload: { want: /margin/i.test(indent[2]) ? 'flush' : 'indent' } }
  if (item.kind === 'Line-end hyphens left in the text' || /line-end hyphen/i.test(msg)) {
    const broken = quoted(msg)
    return broken ? { fixKind: 'join-word', payload: { broken } } : { fixKind: 'join-word' }
  }
  if (item.kind === 'Soft hyphens' || /soft hyphen/i.test(msg)) return { fixKind: 'strip-soft-hyphen' }
  if (PICTURE.test(blob)) {
    const src = imageOf(msg)
    return src ? { fixKind: 'picture-words', payload: { src } } : { fixKind: 'picture-words' }
  }
  if (SECTION.test(blob)) return { fixKind: 'section-type' }
  if (/\bheading\b|\bstyle:/i.test(blob)) return { fixKind: 'heading' }
  if (BOOK.test(blob)) {
    const field = /\bISBN\b/i.test(blob) ? 'isbn' : /\bauthor\b/i.test(blob) ? 'author' : /\blanguage\b/i.test(blob) ? 'language' : 'title'
    return { fixKind: 'book-detail', payload: { field } }
  }
  return { fixKind: 'info-only' }
}

function toItem(item: QcItem, bookSections?: { file: string; nav?: string; type?: string }[]): FixItem {
  const { fixKind, payload } = infer(item)
  const card = plainCard(item.msg, item.rule)
  const split = splitTechCode(item.msg)
  // an unsure style names its style first; the example of its text is what the page highlight needs
  const snippet = item.msg.match(/for example\s+[“"]([^”"]+)[”"]/i)?.[1].replace(/\s+/g, ' ').trim() ?? quoted(item.msg)
  const imgSrc = imageOf(item.msg)
  const preview: NonNullable<FixItem['preview']> = {}
  if (item.file) preview.file = item.file
  if (item.anchor) preview.anchor = item.anchor
  if (item.page) preview.page = item.page
  if (snippet) preview.snippet = snippet
  if (imgSrc) preview.imgSrc = imgSrc
  const tech: NonNullable<FixItem['tech']> = { source: item.source, raw: item.msg }
  const rule = item.rule || card.code || split.code
  if (rule) tech.rule = rule
  if (item.file) tech.file = item.file
  if (card.css) tech.css = card.css
  return {
    id: item.id,
    key: qcKey(item),
    severity: item.level === 'error' ? 'red' : 'amber',
    headingKey: item.heading,
    title: card.title,
    detail: card.body && card.body !== card.title ? card.body : card.title,
    where: plainLocation(item.file, item.page, bookSections),
    fixKind,
    ...(payload ? { payload } : {}),
    ...(Object.keys(preview).length ? { preview } : {}),
    tech,
  }
}

function headline(red: number, amber: number): string {
  if (red > 0) return `${red} problem${red === 1 ? '' : 's'} to fix first.`
  if (amber > 0) return `Almost ready — ${amber} quick thing${amber === 1 ? '' : 's'} to look at.`
  return 'All clear! Ready to download.'
}

/** Every open finding as one list: red first, then amber. Picture-word gaps stay out when the client writes them. */
export function buildFixItems(input: {
  sections: QcSection[]
  bookSections?: { file: string; nav?: string; type?: string }[]
  clientWritesAlt?: boolean
  ignoredIds?: Set<string>
  /** findings closed by the page reader, by qcKey */
  resolved?: Map<string, Resolution>
}): FixListResult {
  const ignored = input.ignoredIds
  const items: FixItem[] = []
  const decided: FixListResult['decided'] = []
  let hiddenAltCount = 0
  for (const section of input.sections) {
    for (const raw of section.items) {
      if (ignored?.has(raw.id)) continue
      const item = toItem(raw, input.bookSections)
      if (input.clientWritesAlt && item.fixKind === 'picture-words') {
        hiddenAltCount++
        continue
      }
      const resolution = input.resolved?.get(item.key)
      if (resolution) {
        decided.push({ item, resolution })
        continue
      }
      items.push(item)
    }
    for (const [i, msg] of (section.notRun ?? []).entries()) {
      const id = `not-run:${section.key}:${i}`
      if (ignored?.has(id)) continue
      items.push(toItem({ id, level: 'warn', heading: section.key, kind: 'Check did not run', msg, source: 'Review' }, input.bookSections))
    }
  }
  items.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'red' ? -1 : 1))
  const red = items.filter((i) => i.severity === 'red').length
  const amber = items.length - red
  const status = red > 0 ? 'red' : amber > 0 ? 'amber' : 'green'
  return { items, hiddenAltCount, counts: { red, amber }, decided, status, headline: headline(red, amber) }
}
