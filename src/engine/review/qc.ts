// The Review page's data: every finding the tool already produces (quality check, conversion notes, EPUBCheck, accessibility,
// "left unsure" decisions) plus the small detectors in qc-detect.ts, sorted under the seven headings a QC checker works through.
// Only items that need action are kept; a heading with none is a pass. Pure and read-only: nothing here touches book text.
import type { Files } from '../zip.ts'
import type { CheckReport } from '../check/epub.ts'
import { extraReview } from '../check/counts.ts'
import type { ReviewItem } from '../epub/package.ts'
import type { ValidatorResult } from '../check/gate.ts'
import type { ExportGate } from '../check/exportgate.ts'
import type { DecisionNote } from './decisions.ts'
import { detectQc, type QcHeadingKey, type QcItem } from './qc-detect.ts'
import { sha256 } from '../ai/sha256.ts'

export type { QcItem, QcHeadingKey }

/** How a check was closed by the page reader: what it decided, from which sources, how sure, and the rule that applied. */
export interface Resolution {
  how: 'ai'
  role: string
  sources: string[]
  p: number
  /** the blocks it decided, as page.block ids (no text) */
  blocks: string[]
  rule: string
}

/**
 * A key for a finding that survives a rebuild. Ids (`f12`) are positions in this build's list; this is what the finding is about:
 * its rule, kind, file, page and message with the quoted words and the numbers masked (as the templates are counted).
 */
export function qcKey(i: Pick<QcItem, 'rule' | 'kind' | 'file' | 'page' | 'msg'>): string {
  const msg = i.msg.replace(/[“"«][^”"»]*[”"»]/g, '"…"').replace(/\d+/g, 'N')
  return sha256([i.rule ?? '', i.kind ?? '', i.file ?? '', i.page ?? '', msg].join('\u001f'))
}

export const QC_HEADINGS: { key: QcHeadingKey; title: string; checks: string }[] = [
  { key: 'text', title: 'Text & characters', checks: 'missing or repeated text, hyphens, soft hyphens, small caps' },
  { key: 'formatting', title: 'Formatting', checks: 'italic, bold, bold-italic, layout against the print book' },
  { key: 'structure', title: 'Structure', checks: 'headings, tables, sections, language' },
  { key: 'order', title: 'Reading order', checks: 'the spine, the menu order, page numbers in sequence' },
  { key: 'navigation', title: 'Navigation', checks: 'contents, page list, page IDs, index links, footnote links' },
  { key: 'images', title: 'Images', checks: 'missing pictures, alt text, colour mode, size' },
  { key: 'metadata', title: 'Metadata & validation', checks: 'book details, accessibility metadata, EPUBCheck, accessibility check' },
]

export interface QcSection {
  key: QcHeadingKey
  title: string
  checks: string
  items: QcItem[]
  errors: number
  warnings: number
  /** validators that did not run: they need action too, but are not items in the book */
  notRun: string[]
}

/** Which heading a finding belongs to, and the sub-group it is listed under. First match wins. */
const ROUTES: { re: RegExp; heading: QcHeadingKey; kind: string; rule?: string }[] = [
  { re: /No cover image is declared|print edition they come from|dc:source|pageBreakSource/i, heading: 'metadata', kind: 'Book details and package' },
  { re: /Broken link|points to an anchor|Empty web link|\bLink [“"]/i, heading: 'navigation', kind: 'Links that do not work' },
  { re: /TOC entry|Contents entry|contents entries (?:show|do)|menu entr|navigation entr|table of contents|navigation (?:document|menu)|landmark|page list/i, heading: 'navigation', kind: 'Contents and menu', rule: 'NAV-008' },
  { re: /Sections with a heading that are missing from the navigation/i, heading: 'navigation', kind: 'Contents and menu', rule: 'NAV-001' },
  { re: /\bNAV-\d+|\bPGM-\d+|\bIDX-\d+|\bSEM-005|page marker|page number|printed page|note (?:call|link)|footnote|endnote|index/i, heading: 'navigation', kind: 'Pages, notes and links' },
  { re: /spine|reading order|backwards|DOC-012/i, heading: 'order', kind: 'Order of the parts' },
  { re: /\bIMG-\d+|picture|image|alt\b|alt text|description|cover is only|decorative|caption/i, heading: 'images', kind: 'Pictures' },
  { re: /\bTBL-\d+|table|column widths/i, heading: 'structure', kind: 'Tables' },
  { re: /heading|\bHD-\d+|\bSEM-\d+|language on the page|no landmarks|section|aria|role/i, heading: 'structure', kind: 'Headings and sections' },
  { re: /\bTXT-007|small.?caps|alignment|indent|Page \S+:|print book|\bTYP-\d+|font|CSS|class/i, heading: 'formatting', kind: 'Layout and style' },
  { re: /\bTXT-\d+|words?\b|paragraph|repeated|duplicated|text missing|hyphen|characters/i, heading: 'text', kind: 'Missing or repeated text' },
  { re: /ISBN|title|author|creator|publisher|metadata|dc:|dcterms|identifier|package|manifest|OPF|mimetype|XML|conformance|cover image/i, heading: 'metadata', kind: 'Book details and package' },
]

const GROUP_HEADING: Record<string, QcHeadingKey> = { valid: 'metadata', a11y: 'structure', content: 'text', look: 'formatting', details: 'metadata' }

const PDF_ROUTES: { re: RegExp; heading: QcHeadingKey; kind: string; rule?: string }[] = [
  { re: /\bPFG-\d+|missing alt|alt text|alt\b|\bfigure\b|picture|image|decorative|caption/i, heading: 'images', kind: 'Pictures' },
  { re: /\bPRO-\d+|reading order|unmatched text|untagged/i, heading: 'order', kind: 'Reading order' },
  { re: /\bPHD-\d+|\bPLS-\d+|\bPAR-\d+|heading|\blist\b|\btable\b|section|structure|tag tree/i, heading: 'structure', kind: 'Headings and structure' },
  { re: /\bPLK-\d+|\bPTC-\d+|\bPNT-\d+|bookmark|\blink\b|footnote|endnote|index|contents|page number|page label/i, heading: 'navigation', kind: 'Bookmarks, links and pages' },
  { re: /PDF\/UA|Matterhorn|\/Lang\b|language|metadata|catalog|XMP|ISBN|title|author|identifier/i, heading: 'metadata', kind: 'PDF/UA metadata and validation' },
]

const ruleOf = (msg: string) => msg.match(/\b([A-Z]{2,4}-\d{3})\b/)?.[1]

export interface QcInput {
  files: Files
  /** content folder inside the package: 'OEBPS/' for our books */
  base?: string
  report: CheckReport
  review?: ReviewItem[]
  /** EPUBCheck: undefined = not asked yet, null = could not run */
  ec?: ValidatorResult | null
  a11y?: (ValidatorResult & { by: string }) | null
  /** decisions still unsure when the file is made */
  left?: DecisionNote[]
  /** the download check: what only it found joins the list, so Step 2 and Step 3 show the same problems and the same number */
  gate?: Pick<ExportGate, 'fixes' | 'checks'>
}

/** Finds the file, the page marker and the picture an old-style finding is about, from its `where` and its words. */
function locator(files: Files, base: string) {
  const names = new Map<string, string>()
  let pics: Map<string, { file: string; anchor?: string; page?: string }> | undefined
  let pages: Map<string, { file: string; anchor: string }> | undefined
  const scan = () => {
    pics = new Map()
    pages = new Map()
    for (const [p, d] of files) {
      if (!p.endsWith('.xhtml')) continue
      const file = p.startsWith(base) ? p.slice(base.length) : p
      names.set(p.split('/').pop()!, file)
      const html = new TextDecoder().decode(d)
      for (const m of html.matchAll(/\bid="(?:page-|Page_|pg_)([^"]+)"/g)) if (!pages.has(m[1])) pages.set(m[1], { file, anchor: m[0].slice(4, -1) })
      for (const m of html.matchAll(/<img\b[^>]*\bsrc="([^"]+)"/g)) {
        const k = base0(m[1])
        if (pics.has(k)) continue
        const before = [...html.slice(0, m.index ?? 0).matchAll(/\bid="((?:page-|Page_|pg_)([^"]+))"/g)].pop()
        pics.set(k, { file, anchor: before?.[1], page: before?.[2] })
      }
    }
  }
  return (msg: string, where?: string): Pick<QcItem, 'file' | 'anchor' | 'page'> => {
    if (!pics) scan()
    const named = [where, ...(msg.match(/[\w.-]+\.x?html?\b/g) ?? [])].filter(Boolean).map((w) => base0(w!)).find((n) => names.has(n))
    if (named) {
      const page = msg.match(/\bpage (?:marker )?[“"]?([\dIVXLCivxlc]+)\b/i)?.[1]
      const home = page ? pages!.get(page) : undefined
      return home && home.file === names.get(named) ? { file: home.file, anchor: home.anchor, page } : { file: names.get(named) }
    }
    const pic = msg.match(/[\w.-]+\.(?:jpe?g|png|gif|svg|webp)\b/i)?.[0]
    if (pic && pics!.has(pic)) return pics!.get(pic)!
    const page = msg.match(/\b[Pp]age (?:marker )?[“"]?([\dIVXLCivxlc]+)\b/)?.[1]
    const home = page ? pages!.get(page) : undefined
    return home ? { file: home.file, anchor: home.anchor, page } : {}
  }
}
const base0 = (p: string) => p.split('/').pop() ?? p
const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase()
const COVER_MISSING_RE = /\bno cover\b/i
const GREY_PLACEHOLDER_RE = /is missing or only indesign['’]s grey placeholder|grey placeholder/i
const PIC_NAME_RE = /\b[\w.-]+\.(?:jpe?g|png|gif|svg|webp)\b/i

function formatLeftMsg(d: DecisionNote): string {
  const item = d.item.replace(/\s+/g, ' ').trim()
  const w = d.where?.replace(/\s+/g, ' ').trim() ?? ''
  const includeWhere = !!w && !item.toLowerCase().includes(w.toLowerCase())
  return `${item}${includeWhere ? ` (${w})` : ''}: still unsure, kept as the tool guessed.`
}

function leftCovered(d: DecisionNote, existing: QcItem[]): boolean {
  const item = norm(d.item)
  if (!item) return true
  const stem = item.replace(/…$/, '').trim()
  const isCover = COVER_MISSING_RE.test(item)
  const isGrey = GREY_PLACEHOLDER_RE.test(item)
  const pic = d.item.match(PIC_NAME_RE)?.[0]?.toLowerCase() ?? d.where?.match(PIC_NAME_RE)?.[0]?.toLowerCase()
  for (const e of existing) {
    const em = norm(e.msg)
    if (em === item) return true
    if (stem.length >= 20 && (em.includes(stem) || (em.length >= 20 && stem.includes(em)))) return true
    if (isCover && COVER_MISSING_RE.test(em)) return true
    if (isGrey && e.level === 'error' && GREY_PLACEHOLDER_RE.test(em)) {
      const epic = e.msg.match(PIC_NAME_RE)?.[0]?.toLowerCase()
      if (!pic || !epic || pic === epic) return true
    }
  }
  return false
}

/** Every item that needs action, under its heading. */
export function buildQc(input: QcInput): QcSection[] {
  const bs = input.base ?? 'OEBPS/'
  const where = locator(input.files, bs)
  const items: QcItem[] = []
  const seen = new Set<string>()
  let n = 0
  const push = (level: 'error' | 'warn', msg: string, source: string, w?: string, groupId?: string) => {
    const clean = msg.replace(/\s+/g, ' ').trim()
    const key = norm(clean)
    if (!clean || seen.has(key)) return
    seen.add(key)
    const route = ROUTES.find((r) => r.re.test(clean))
    items.push({
      id: `f${n++}`,
      level,
      heading: route?.heading ?? GROUP_HEADING[groupId ?? ''] ?? 'metadata',
      kind: route?.kind ?? source,
      rule: ruleOf(clean) ?? route?.rule,
      msg: clean,
      source,
      ...where(clean, w),
    })
  }
  for (const g of input.report.groups) for (const f of g.findings) if (f.level !== 'pass') push(f.level, f.msg, g.title, f.where, g.id)
  for (const r of extraReview(input.report, input.review ?? [])) push(r.level === 'error' ? 'error' : 'warn', r.msg, 'Conversion', r.where)
  if (input.ec) for (const m of input.ec.errors) push('error', m, 'EPUBCheck', undefined, 'valid')
  if (input.ec) for (const m of input.ec.warnings) push('warn', m, 'EPUBCheck', undefined, 'valid')
  if (input.a11y) for (const m of input.a11y.errors) push('error', m, input.a11y.by, undefined, 'a11y')
  for (const g of input.gate?.fixes ?? []) push('error', g.msg, g.source, g.where)
  for (const g of input.gate?.checks ?? []) push('warn', g.msg, g.source, g.where)
  const baseItems = items.slice()
  for (const d of input.left ?? []) {
    if (leftCovered(d, baseItems)) continue
    const heading: QcHeadingKey = /^Pictures/.test(d.step) ? 'images' : /^Book details/.test(d.step) ? 'metadata' : /^Structure/.test(d.step) ? 'structure' : 'text'
    const msg = formatLeftMsg(d)
    const key = norm(msg)
    if (!seen.has(key)) { seen.add(key); items.push({ id: `f${n++}`, level: 'warn', heading, kind: 'Left unsure', msg, source: d.step, ...where(d.item, d.where) }) }
  }
  items.push(...detectQc(input.files, bs))

  const notRun: Record<string, string[]> = {}
  if (input.ec === null) (notRun.metadata ??= []).push('EPUBCheck did not run here. Run it before delivery.')
  if (input.a11y === null) (notRun.metadata ??= []).push('The accessibility check did not run here. Run Ace by DAISY before certification.')

  const rank = (i: QcItem) => (i.level === 'error' ? 0 : 1)
  return QC_HEADINGS.map((h) => {
    const mine = items.filter((i) => i.heading === h.key).sort((a, b) => rank(a) - rank(b))
    return { ...h, items: mine, errors: mine.filter((i) => i.level === 'error').length, warnings: mine.filter((i) => i.level === 'warn').length, notRun: notRun[h.key] ?? [] }
  })
}

/** Accessible PDF (PDF/UA) findings sorted under the same seven QC headings. */
export function buildPdfQc(input: { review: ReviewItem[]; left?: DecisionNote[]; gate?: Pick<ExportGate, 'fixes' | 'checks'> }): QcSection[] {
  const items: QcItem[] = []
  const seen = new Set<string>()
  let n = 0
  const fromGate = (level: 'error' | 'warn', list: ExportGate['fixes'] = []): ReviewItem[] => list.map((g) => ({ level, msg: g.msg, ...(g.where ? { where: g.where } : {}) }))
  for (const r of [...input.review, ...fromGate('error', input.gate?.fixes), ...fromGate('warn', input.gate?.checks)]) {
    if (r.level === 'info') continue
    const clean = r.msg.replace(/\s+/g, ' ').trim()
    const key = norm(clean)
    if (!clean || seen.has(key)) continue
    seen.add(key)
    const route = PDF_ROUTES.find((x) => x.re.test(clean)) ?? ROUTES.find((x) => x.re.test(clean))
    const page = r.where?.match(/\bpage\s+([\dIVXLCivxlc]+)\b/i)?.[1] ?? clean.match(/\bpage\s+([\dIVXLCivxlc]+)\b/i)?.[1]
    items.push({
      id: `f${n++}`,
      level: r.level === 'error' ? 'error' : 'warn',
      heading: route?.heading ?? 'metadata',
      kind: route?.kind ?? 'PDF/UA',
      rule: ruleOf(clean) ?? route?.rule,
      msg: clean,
      source: r.where ? `PDF/UA · ${r.where}` : 'PDF/UA',
      page,
    })
  }
  const baseItems = items.slice()
  for (const d of input.left ?? []) {
    if (leftCovered(d, baseItems)) continue
    const heading: QcHeadingKey = /^Pictures/.test(d.step) ? 'images' : /^Book details/.test(d.step) ? 'metadata' : /^Structure|^Text styles/.test(d.step) ? 'structure' : 'text'
    const msg = formatLeftMsg(d)
    const key = norm(msg)
    if (!seen.has(key)) {
      seen.add(key)
      items.push({ id: `f${n++}`, level: 'warn', heading, kind: 'Left unsure', msg, source: d.step })
    }
  }
  const rank = (i: QcItem) => (i.level === 'error' ? 0 : 1)
  return QC_HEADINGS.map((h) => {
    const mine = items.filter((i) => i.heading === h.key).sort((a, b) => rank(a) - rank(b))
    return { ...h, items: mine, errors: mine.filter((i) => i.level === 'error').length, warnings: mine.filter((i) => i.level === 'warn').length, notRun: [] }
  })
}

/** The line a heading leads with: its pass state or the count that needs action. */
export function stateOf(s: QcSection): { tone: 'good' | 'meh' | 'bad'; label: string } {
  const open = s.items.length + s.notRun.length
  if (!open) return { tone: 'good', label: 'Passed' }
  if (s.errors) return { tone: 'bad', label: `${s.errors} to fix${s.warnings ? `, ${s.warnings} to check` : ''}` }
  return { tone: 'meh', label: `${s.warnings || s.notRun.length} to check` }
}
