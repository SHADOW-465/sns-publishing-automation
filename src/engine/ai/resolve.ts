// Agreed blocks become page-reader ops and closed checks. Words are not an input and not an output.
import type { DecisionRole, Op, PageDecision } from '../pdf/decision.ts'
import type { PageEvidence } from '../pdf/evidence.ts'
import type { DecisionNote } from '../review/decisions.ts'
import { qcKey, type Resolution } from '../review/qc.ts'
import { agree, detLabel } from './agree.ts'
import type { BookRole } from './classes.ts'
import { matchPage, type BlockMatch } from './match.ts'
import type { DetBox } from './protocol.ts'

export interface OpenItem {
  blocks: string[]
  rule: string
  kind: string
  file: string
  page?: string
  msg: string
}

export interface ResolveResult {
  decision: PageDecision
  resolutions: { key: string; resolution: Resolution }[]
  notes: DecisionNote[]
}

const asDecision = (role: BookRole): DecisionRole =>
  role === 'Epigraph' || role === 'Attribution' || role === 'Verse' ? 'P' : role

function ebookClass(role: BookRole, look?: 'hang', lines?: number): string {
  if (role === 'Epigraph') return 'epigraph'
  if (role === 'Attribution') return 'attribution'
  if (role === 'Verse') return 'verse'
  if (role === 'BlockQuote') return 'extract'
  if (role === 'LI') return 'hang'
  if (role === 'P' && look === 'hang') return 'hang'
  if (role === 'P' && (lines ?? 1) <= 2) return 'body'
  return role
}

/** The blocks a page-level check is about: the page's text blocks the rules gave a role, running heads and folios left out. */
export const pageBlocks = (ev: PageEvidence, rules: Record<string, BookRole>): string[] =>
  ev.blocks.filter((b) => b.kind === 'text' && rules[b.id] && rules[b.id] !== 'Artifact').map((b) => b.id)

const ROLE: Record<string, BookRole> = { body: 'P', title: 'H1', subhead: 'H2', subhead2: 'H3', caption: 'Caption', drop: 'Artifact' }
const LAYOUT = new Set(['Layout and style', 'Headings and sections', 'Tables', 'Order of the parts', 'Pages, notes and links'])

/** The role the rules gave each text block: its style's role (analyze.ts) in the page reader's words. Roles it has no word for are left out. */
export function rulesOfBook(evidence: PageEvidence[], styles: { key: string; role: string }[]): Record<string, BookRole> {
  const of = new Map(styles.map((s) => [s.key, ROLE[s.role]]))
  const out: Record<string, BookRole> = {}
  for (const e of evidence) for (const b of e.blocks) if (b.kind === 'text' && b.style && of.get(b.style)) out[b.id] = of.get(b.style)!
  return out
}

/** Open layout checks by PDF page (the item's page is the printed one), each tied to {@link pageBlocks}. */
export function layoutItemsByPage(items: Omit<OpenItem, 'blocks'>[], evidence: PageEvidence[], rules: Record<string, BookRole>): Map<number, OpenItem[]> {
  const printed = new Map<string, PageEvidence>()
  for (const e of evidence) if (!printed.has(e.printed)) printed.set(e.printed, e)
  const out = new Map<number, OpenItem[]>()
  for (const it of items) {
    const e = it.page ? printed.get(it.page) : undefined
    if (e && LAYOUT.has(it.kind)) out.set(e.page, [...(out.get(e.page) ?? []), { ...it, blocks: pageBlocks(e, rules) }])
  }
  return out
}

/** An agreed role is the role the rules already gave: laying it on the build changes nothing, so only a different one is kept. */
export const changingOps = (ops: Op[], rules: Record<string, BookRole>): Op[] => ops.filter((o) => o.op !== 'role' || asDecision(rules[o.id]) !== o.role)

/**
 * Match `boxes`, keep a role only where the rules and the detector agree, and close the open items whose blocks all agreed.
 * A wide box labels each column's block. It never emits a merge.
 */
export function resolvePage(o: {
  ev: PageEvidence
  boxes: DetBox[]
  tier: 'ppv3' | 'egret'
  rules: Record<string, BookRole>
  items?: OpenItem[]
}): ResolveResult {
  const matches = matchPage(o.ev, o.boxes, o.tier)
  const byId = new Map(matches.map((m) => [m.id, m]))
  const ops: Op[] = []
  const agreed = new Map<string, { role: BookRole; score: number; rule: string }>()
  for (const block of o.ev.blocks) {
    const rule = o.rules[block.id]
    const m: BlockMatch | undefined = byId.get(block.id)
    if (!rule || !m || m.abstain || m.score === undefined || !m.role || m.role.kind === 'figure') continue
    const label = detLabel(m.role)
    const bodySized = block.kind === 'text' && (block.size ?? 0) >= (block.bodySize ?? 10) * 0.9
    if (agree({ rule, det: label, score: m.score, bodySized }) !== 'auto') continue
    const written: BookRole = m.role.kind === 'heading' ? rule : m.role.kind === 'role' ? m.role.role : rule
    const look = m.role.kind === 'role' ? m.role.look : undefined
    const opRole = asDecision(written)
    ops.push({ op: 'role', id: block.id, role: opRole })
    agreed.set(block.id, { role: written, score: m.score, rule: ebookClass(written, look, block.lines) })
  }
  const resolutions: ResolveResult['resolutions'] = []
  const notes: DecisionNote[] = []
  for (const item of o.items ?? []) {
    if (!item.blocks.length || item.blocks.some((id) => !agreed.has(id))) continue
    const parts = item.blocks.map((id) => agreed.get(id)!)
    const score = Math.min(...parts.map((p) => p.score))
    const role = parts[0].role
    const resolution: Resolution = {
      how: 'ai',
      role,
      sources: ['rule', 'det'],
      p: score,
      blocks: item.blocks,
      rule: parts[0].rule,
    }
    const key = qcKey({ rule: item.rule, kind: item.kind, file: item.file, page: item.page, msg: item.msg })
    resolutions.push({ key, resolution })
    notes.push({
      step: 'Page reader',
      item: item.blocks.join(' '),
      chosen: role,
      how: 'ai',
      status: 'applied',
      rule: resolution.rule,
      reason: `rules + detector agree (${score.toFixed(2)})`,
    })
  }
  return { decision: { page: o.ev.page, by: 'ai', ops }, resolutions, notes }
}
