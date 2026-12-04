// Hybrid structure: the page reader names what each block is, the rules are the backup, code keeps the words (HYBRID_PLAN.md).
// Pure: evidence + detector boxes + the role the rules gave each block → the final role, who decided it, and role ops.
// The ops go through decideBook like any page-reader decision, so the text lock checks every block they touch.
import type { Op, PageDecision } from '../pdf/decision.ts'
import type { PageEvidence, EvidenceBlock } from '../pdf/evidence.ts'
import type { BookRole } from './classes.ts'
import { detLabel, type DetLabel } from './agree.ts'
import { matchPage } from './match.ts'
import type { DetBox } from './protocol.ts'
import type { PdfRole, PLine } from '../pdfepub/analyze.ts'

/** The rules' role for a block. `hard`: backed by more than the font (a heading the printed contents names, a running head the code took off). */
export interface RuleRole {
  role: BookRole
  hard?: boolean
}

export interface HybridRow {
  page: number
  id: string
  rule: BookRole
  ai: DetLabel
  score: number
  final: BookRole
  by: 'ai' | 'rules'
  /** why the side that lost lost; empty when both agree */
  why: string
}

/** Calibrated on ImHeCL (HYBRID_DONE.txt). Below `min` the rules decide; changing a heading needs `strong`. */
export const HYBRID = { min: 0.5, strong: 0.8 }

const HEAD = new Set<BookRole>(['H1', 'H2', 'H3', 'H4', 'H5', 'H6'])
const words = (b: EvidenceBlock) => (b.text ?? '').trim().split(/\s+/).filter(Boolean).length

/** A block that could be a heading: one or two lines, a few words, not a sentence. */
export const headingShaped = (b: EvidenceBlock) =>
  (b.lines ?? 1) <= 2 && words(b) <= 14 && !/[.,;:]["”’)]*$/.test((b.text ?? '').trim())

/** The heading level whose rule-set size is nearest the block's. Never H1: a new chapter is not the page reader's call. */
export function levelFor(size: number | undefined, sizes: Partial<Record<BookRole, number>>): BookRole {
  const cand = (['H2', 'H3'] as BookRole[]).filter((h) => sizes[h])
  if (!cand.length || size === undefined) return 'H3'
  return cand.sort((a, b) => Math.abs(sizes[a]! - size) - Math.abs(sizes[b]! - size))[0]
}

/**
 * One page. Each text block the rules gave a role gets a row. The AI label decides when it is sure enough and the change is one
 * the build can make; otherwise the rules do, and the reason is kept.
 */
export function hybridPage(o: {
  ev: PageEvidence
  boxes: DetBox[]
  tier: 'egret' | 'ppv3'
  rules: Record<string, RuleRole>
  sizes: Partial<Record<BookRole, number>>
  t?: typeof HYBRID
}): { rows: HybridRow[]; ops: Op[] } {
  const t = o.t ?? HYBRID
  const m = new Map(matchPage(o.ev, o.boxes, o.tier).map((x) => [x.id, x]))
  const rows: HybridRow[] = []
  const ops: Op[] = []
  for (const b of o.ev.blocks) {
    const r = o.rules[b.id]
    if (b.kind !== 'text' || !r) continue
    const x = m.get(b.id)
    const ai: DetLabel = x && !x.abstain ? detLabel(x.role) : 'abstain'
    const score = x?.score ?? 0
    const row = (final: BookRole, by: 'ai' | 'rules', why = '') => rows.push({ page: o.ev.page, id: b.id, rule: r.role, ai, score: Math.round(score * 100) / 100, final, by, why })
    const want = wanted(ai, r.role, b, o.ev, o.sizes)
    if (want === r.role || (ai === 'heading' && HEAD.has(r.role))) {
      row(r.role, ai === 'abstain' ? 'rules' : 'ai')
      continue
    }
    const veto =
      ai === 'abstain' ? 'no box' :
      score < t.min ? `score ${score.toFixed(2)} < ${t.min}` :
      r.hard ? 'rules have hard evidence' :
      want === undefined ? 'the build has no form for this label' :
      typeof want === 'string' && want.startsWith('!') ? want.slice(1) :
      (HEAD.has(r.role) || HEAD.has(want as BookRole)) && score < t.strong ? `heading change needs ${t.strong}` :
      ''
    if (veto) {
      row(r.role, 'rules', veto)
      continue
    }
    row(want as BookRole, 'ai', `rules said ${r.role}`)
    ops.push({ op: 'role', id: b.id, role: want as Exclude<BookRole, 'Epigraph' | 'Attribution' | 'Verse'> })
  }
  return { rows, ops }
}

/** What the AI label asks for on this block, in the build's roles. `!reason` when the label does not fit the block. */
function wanted(ai: DetLabel, rule: BookRole, b: EvidenceBlock, ev: PageEvidence, sizes: Partial<Record<BookRole, number>>): BookRole | `!${string}` | undefined {
  const band = (b.bbox[1] + b.bbox[3]) / 2
  switch (ai) {
    case 'abstain':
      return rule
    case 'heading':
      if (rule === 'Artifact') return '!running head or folio'
      return headingShaped(b) ? levelFor(b.size, sizes) : '!not heading-shaped'
    case 'H1':
      return HEAD.has(rule) ? rule : headingShaped(b) ? levelFor(b.size, sizes) : '!not heading-shaped'
    case 'P':
      if (rule === 'H1') return '!a chapter title is structure'
      if (rule === 'Artifact') return '!running head or folio'
      return rule === 'Caption' || HEAD.has(rule) ? 'P' : rule
    case 'Caption':
      return HEAD.has(rule) || rule === 'Artifact' ? '!a heading or furniture is not a caption' : 'Caption'
    case 'Artifact':
      // a running head or folio sits at the top or the foot of the page; body-band text is never dropped on the model's word
      return band < ev.h * 0.1 || band > ev.h * 0.92 ? (rule === 'H1' ? '!a chapter title is structure' : 'Artifact') : '!not in the page margin'
    case 'LI':
    case 'Note':
    case 'TOCI':
    case 'Aside':
    case 'table':
    case 'figure':
      // lists, notes, contents, boxes and tables are built by code from their geometry; the label is recorded against it
      return `!code builds ${ai} from its geometry`
    default:
      return undefined
  }
}

/** Every page: the rows (for the report) and the decisions (for decideBook). */
export function hybridBook(o: {
  evidence: PageEvidence[]
  boxes: Record<number, DetBox[]>
  tier: 'egret' | 'ppv3'
  rules: Record<string, RuleRole>
  t?: typeof HYBRID
}): { rows: HybridRow[]; decisions: PageDecision[] } {
  const sizes = headingSizes(o.evidence, o.rules)
  const rows: HybridRow[] = []
  const decisions: PageDecision[] = []
  for (const ev of o.evidence) {
    const boxes = o.boxes[ev.page]
    if (!boxes) continue
    const r = hybridPage({ ev, boxes, tier: o.tier, rules: o.rules, sizes, t: o.t })
    rows.push(...r.rows)
    if (r.ops.length) decisions.push({ page: ev.page, by: 'ai', ops: r.ops })
  }
  return { rows, decisions }
}

/** The median size of the blocks the rules set at each heading level. */
export function headingSizes(evidence: PageEvidence[], rules: Record<string, RuleRole>): Partial<Record<BookRole, number>> {
  const by = new Map<BookRole, number[]>()
  for (const e of evidence) for (const b of e.blocks) {
    const r = rules[b.id]?.role
    if (r && HEAD.has(r) && b.size) by.set(r, [...(by.get(r) ?? []), b.size])
  }
  return Object.fromEntries([...by].map(([k, v]) => [k, v.sort((a, b) => a - b)[v.length >> 1]]))
}

const OF_PDF: Partial<Record<PdfRole, BookRole>> = { title: 'H1', 'chapter-number': 'H1', subhead: 'H2', subhead2: 'H3', caption: 'Caption', drop: 'Artifact', body: 'P', text: 'P' }

/** The role the rules gave each text block: the role most of its lines have (a contents match on any line is hard evidence). */
export function rulesOfBlocks(blockOf: Map<PLine, string>, roleOf: (l: PLine) => PdfRole): Record<string, RuleRole> {
  const votes = new Map<string, { n: Map<BookRole, number>; hard: boolean }>()
  for (const [l, id] of blockOf) {
    const r = OF_PDF[roleOf(l)]
    if (!r || !l.text.trim()) continue
    const v = votes.get(id) ?? { n: new Map(), hard: false }
    v.n.set(r, (v.n.get(r) ?? 0) + l.text.length)
    v.hard ||= !!l.forced
    votes.set(id, v)
  }
  return Object.fromEntries([...votes].map(([id, v]) => [id, { role: [...v.n].sort((a, b) => b[1] - a[1])[0][0], ...(v.hard ? { hard: true } : {}) }]))
}

/** Counts for the report: blocks, agreed, AI won, rules won by reason. */
export function hybridSummary(rows: HybridRow[]) {
  const disagree = rows.filter((r) => r.why)
  const byWhy = new Map<string, number>()
  for (const r of disagree) if (r.by === 'rules') byWhy.set(r.why.replace(/score [\d.]+ </, 'score <'), (byWhy.get(r.why.replace(/score [\d.]+ </, 'score <')) ?? 0) + 1)
  const change = new Map<string, number>()
  for (const r of rows) if (r.by === 'ai' && r.final !== r.rule) change.set(`${r.rule}→${r.final}`, (change.get(`${r.rule}→${r.final}`) ?? 0) + 1)
  return {
    blocks: rows.length,
    agreed: rows.filter((r) => !r.why && r.ai !== 'abstain').length,
    abstained: rows.filter((r) => r.ai === 'abstain').length,
    aiChanged: rows.filter((r) => r.by === 'ai' && r.final !== r.rule).length,
    rulesKept: disagree.filter((r) => r.by === 'rules' && r.ai !== 'abstain').length,
    changes: Object.fromEntries(change),
    rulesWhy: Object.fromEntries(byWhy),
  }
}
