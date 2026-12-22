// Flat problem list for Step 2. Read-only: titles change, book text does not.
import type { ExportGate, GateIssue } from '../engine/check/exportgate.ts'
import { qcKey, type QcHeadingKey, type QcItem, type QcSection, type Resolution } from '../engine/review/qc.ts'
import { plainCard } from './plain-cards.ts'
import { plainLocation, splitTechCode } from './plain-words.ts'
import { targetId } from './needs.ts'

export type FixKind = 'join-word' | 'strip-soft-hyphen' | 'heading' | 'section-type' | 'picture-words' | 'book-detail' | 'accept-guess' | 'first-line' | 'align' | 'layout' | 'info-only'

export interface FixItem {
  id: string
  /** survives a rebuild (see qcKey); what a resolution is stored under */
  key: string
  /** exactly this finding, words and numbers included: what "Keep as is" is stored under. `id` is a position and moves after an edit; `key` masks the words, so it would hide the neighbours too. A finding that changes comes back to be looked at. */
  keepKey: string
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
  /** facts nobody can act on in this list (a check that cannot run here): shown folded, never counted, never holding the final book */
  info: FixItem[]
  /** what a person chose to keep as it is: out of the count, named in the check report */
  kept: FixItem[]
  /** findings the page reader closed: not in `items` or `counts`, listed so each can be undone */
  decided: { item: FixItem; resolution: Resolution }[]
  status: 'green' | 'amber' | 'red'
  headline: string
}

const PICTURE = /missing alt|no description|no alt attribute/i
const SECTION = /unknown kind of section|\bsection:/i
const BOOK = /\bISBN\b|\btitle\b|\bauthor\b|\blanguage\b/i
/** "Page 65: “…” has a first-line indent in the e-book (class indent) but starts at the margin in print." */
const FIRST_LINE = /^Page\s+\S+:\s+[“"].+[”"]\s+(has a first-line indent|starts indented|starts at the margin)\s+in the e-book\s+\(class\s+[^)]*\)\s+but\s+(has a first-line indent|starts indented|starts at the margin)\s+in print/i
/** "Page 65: “…” is justified in the e-book but centred in print." */
const ALIGN = /^Page\s+\S+:\s+[“"].+[”"]\s+is\s+[a-z -]+?\s+in the e-book but\s+(flush left|justified|centred|right-aligned)\s+in print/i
const ALIGN_VALUE: Record<string, 'left' | 'justify' | 'center' | 'right'> = { 'flush left': 'left', justified: 'justify', centred: 'center', 'right-aligned': 'right' }
/** any other difference from the printed page: changed by hand in Edit layout */
const PRINT_LOOK = /^Page\s+\S+:\s+[“"].+[”"].+\sin print\.?$/i
/** Facts, not tasks. A short list on purpose: a finding that is not named here stays on the to-do list. */
const FACT = /^(?:EPUBCheck did not run here|The accessibility check did not run here|No accessibility conformance statement|schema:accessModeSufficient is omitted)/i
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
  const align = msg.match(ALIGN)
  if (align) return { fixKind: 'align', payload: { value: ALIGN_VALUE[align[1].toLowerCase()] } }
  if (PRINT_LOOK.test(msg)) return { fixKind: 'layout' }
  if (item.kind === 'Line-end hyphens left in the text' || /line-end hyphen/i.test(msg)) {
    const broken = quoted(msg)
    return broken ? { fixKind: 'join-word', payload: { broken } } : { fixKind: 'join-word' }
  }
  if (item.kind === 'Hyphens: kept in one place, joined in another') {
    const broken = quoted(msg)
    if (broken) return { fixKind: 'join-word', payload: { broken, everywhere: true } }
  }
  if (item.kind === 'Soft hyphens' || /soft hyphen/i.test(msg)) return { fixKind: 'strip-soft-hyphen' }
  if (/pageBreakSource/.test(msg)) return { fixKind: 'book-detail', payload: { field: 'printIsbn' } }
  if (/dc:publisher/.test(msg)) return { fixKind: 'book-detail', payload: { field: 'publisher' } }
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
    keepKey: [item.file ?? '', item.page ?? '', item.msg.replace(/\s+/g, ' ').trim()].join('|'),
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
  if (red > 0) return `${red} problem${red === 1 ? '' : 's'} to fix first${amber > 0 ? `, then ${amber} to check` : ''}.`
  if (amber > 0) return `Almost ready — ${amber} quick thing${amber === 1 ? '' : 's'} to look at.`
  return 'All clear! Ready to download.'
}

/** Every open finding as one list: red first, then amber. Picture-word gaps stay out when the client writes them. */
export function buildFixItems(input: {
  sections: QcSection[]
  bookSections?: { file: string; nav?: string; type?: string }[]
  clientWritesAlt?: boolean
  /** findings a person kept as they are, by keepKey */
  ignoredIds?: Set<string>
  /** findings closed by the page reader, by qcKey */
  resolved?: Map<string, Resolution>
}): FixListResult {
  const ignored = input.ignoredIds
  const items: FixItem[] = []
  const info: FixItem[] = []
  const kept: FixItem[] = []
  const place = (item: FixItem) => void (item.severity === 'amber' && FACT.test(item.tech?.raw ?? '') ? info : items).push(item)
  const decided: FixListResult['decided'] = []
  let hiddenAltCount = 0
  // the same tables are reported once per chapter and once as a total: the ones that name the chapter are enough
  const tablesNamed = input.sections.some((s) => s.items.some((i) => /: a table has no header cells$/.test(i.msg)))
  for (const section of input.sections) {
    for (const raw of section.items) {
      if (tablesNamed && /^A table has no header cells \(th\)/.test(raw.msg)) continue
      const item = toItem(raw, input.bookSections)
      if (ignored?.has(item.keepKey)) {
        kept.push(item)
        continue
      }
      if (input.clientWritesAlt && item.fixKind === 'picture-words') {
        hiddenAltCount++
        continue
      }
      const resolution = input.resolved?.get(item.key)
      if (resolution) {
        decided.push({ item, resolution })
        continue
      }
      place(item)
    }
    for (const [i, msg] of (section.notRun ?? []).entries()) {
      const id = `not-run:${section.key}:${i}`
      place(toItem({ id, level: 'warn', heading: section.key, kind: 'Check did not run', msg, source: 'Review' }, input.bookSections))
    }
  }
  items.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'red' ? -1 : 1))
  const red = items.filter((i) => i.severity === 'red').length
  const amber = items.length - red
  const status = red > 0 ? 'red' : amber > 0 ? 'amber' : 'green'
  return { items, info, kept, hiddenAltCount, counts: { red, amber }, decided, status, headline: headline(red, amber) }
}

const sameMsg = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase()

/**
 * The download verdict, read from the Step 2 list, so both steps show the same problems and the same number.
 * A must-fix of the download check that the list does not show (or that was kept) is put back: the list can never make a broken file final.
 */
export function listGate(gate: ExportGate, list: Pick<FixListResult, 'items'>): ExportGate {
  const issue = (i: FixItem): GateIssue => ({ source: i.tech?.source ?? '', msg: i.tech?.raw ?? i.title, ...(i.where ? { where: i.where } : {}) })
  const red = list.items.filter((i) => i.severity === 'red')
  const shown = new Set(red.map((i) => sameMsg(i.tech?.raw ?? '')))
  const fixes = [...red.map(issue), ...gate.fixes.filter((f) => !shown.has(sameMsg(f.msg)))]
  return { ...gate, fixes, checks: list.items.filter((i) => i.severity === 'amber').map(issue), blocked: fixes.length > 0 }
}
