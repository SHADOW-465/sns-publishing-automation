import type { PLine } from './analyze.ts'

// =============================================================================================
// Print PDF → EPUB: front pages that are text (blurbs, a dedication, a copyright page read as plain lines) keep the way the
// print sets them. Alignment comes from where the lines sit, never from the kind of page:
//   justified = the lines fill the measure (all but the last), centred = both margins equal while the widths vary,
//   right = the lines end on the right edge and start at different places, otherwise left.
// =============================================================================================

export type Align = 'left' | 'center' | 'right' | 'justify'

interface Box {
  x0: number
  x1: number
}

/** The alignment of one paragraph from its lines' extents against the text column [L, R]; undefined when a single line fills the measure (no evidence). */
export function paragraphAlign(lines: Box[], L: number, R: number, em: number): Align | undefined {
  const W = R - L
  const tol = Math.max(2, em * 0.25)
  const mid = (l: Box) => (l.x0 + l.x1) / 2
  const cm = (L + R) / 2
  const startsSpread = new Set(lines.map((l) => Math.round(l.x0 / 4))).size
  if (lines.length === 1) {
    const l = lines[0]
    if (l.x1 - l.x0 > W * 0.9) return undefined
    if (Math.abs(mid(l) - cm) < tol * 1.5 && l.x0 - L > em * 2 && R - l.x1 > em * 2) return 'center'
    if ((Math.abs(l.x1 - R) < tol || (l.x0 >= cm - em && l.x0 - L > (R - l.x1) * 2)) && l.x0 - L > em * 3) return 'right'
    return 'left'
  }
  const body = lines.slice(0, -1)
  const flushRight = (l: Box, k: number) => Math.abs(l.x1 - R) <= tol * k
  // a first-line indent is allowed: most lines start on the left edge
  if (body.length >= 2 && body.filter((l) => flushRight(l, 1.5)).length >= body.length * 0.7 && body.filter((l) => l.x0 <= L + em * 1.6).length >= body.length * 0.7) return 'justify'
  // a shared left edge is flush left, even when the block sits in the middle of the page column (a side column, a narrow list)
  const leftEdge = Math.min(...lines.map((l) => l.x0))
  const sharedLeft = lines.filter((l) => l.x0 - leftEdge <= em).length >= lines.length * 0.8
  if (!sharedLeft && lines.every((l) => Math.abs(mid(l) - cm) < tol * 1.5) && startsSpread > 1) return 'center'
  if (!sharedLeft && lines.every((l) => flushRight(l, 1.5)) && startsSpread >= 2) return 'right'
  if (body.length && body.filter((l) => flushRight(l, 1)).length >= body.length * 0.8 && startsSpread > 2) return 'right'
  return 'left'
}

const mode = (xs: number[], bin = 2) => {
  const m = new Map<number, number>()
  for (const x of xs) m.set(Math.round(x / bin) * bin, (m.get(Math.round(x / bin) * bin) ?? 0) + 1)
  return [...m.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0
}

/** The text column of a page: the left and right edge the long lines share (the extremes when no line is long). */
export function textColumn(lines: Box[]): { L: number; R: number } {
  const widest = Math.max(...lines.map((l) => l.x1 - l.x0))
  const wide = lines.filter((l) => l.x1 - l.x0 > widest * 0.7)
  return wide.length >= 3 ? { L: mode(wide.map((l) => l.x0)), R: mode(wide.map((l) => l.x1)) } : { L: Math.min(...lines.map((l) => l.x0)), R: Math.max(...lines.map((l) => l.x1)) }
}

export interface FrontPara {
  lines: PLine[]
  align: Align
  /** 0 body size, 1 a step up, 2 display type */
  rank: 0 | 1 | 2
}

/** The size most characters are set in. */
function bodySizeOf(lines: PLine[]): number {
  const m = new Map<number, number>()
  for (const l of lines) m.set(Math.round(l.size * 2) / 2, (m.get(Math.round(l.size * 2) / 2) ?? 0) + l.text.length)
  return [...m.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 10
}

/** Lines of a front page → paragraphs, each with the alignment its lines show. */
export function frontParas(input: PLine[]): FrontPara[] {
  const lines = input.filter((l) => l.text.trim()).sort((a, b) => a.base - b.base || a.x0 - b.x0)
  if (!lines.length) return []
  const { L, R } = textColumn(lines)
  const cm = (L + R) / 2
  const body = bodySizeOf(lines)
  // lines of one size set one under the other: their usual step is the line spacing
  const steps = lines.slice(1).map((l, i) => (Math.abs(l.size - lines[i].size) < 0.6 ? l.base - lines[i].base : 0)).filter((d) => d > 0).sort((a, b) => a - b)
  const pitch = steps[Math.floor(steps.length / 2)] ?? body * 1.3
  // a page set on the middle: every line sits on the centre, so a short line does not end a paragraph
  const centred = lines.length > 2 && lines.filter((l) => Math.abs((l.x0 + l.x1) / 2 - cm) < Math.max(2, l.size * 0.4)).length >= lines.length * 0.8 && lines.filter((l) => l.x0 - L > l.size).length >= lines.length * 0.5
  const out: PLine[][] = []
  let prev: PLine | undefined
  for (const l of lines) {
    const gap = prev ? l.base - prev.base : 0
    const bothRight =
      !!prev &&
      Math.abs(l.x1 - R) <= Math.max(3, l.size * 0.4) &&
      Math.abs(prev.x1 - R) <= Math.max(3, prev.size * 0.4) &&
      prev.x0 > L + l.size * 2 &&
      l.x0 > L + l.size * 2
    const split =
      !prev ||
      Math.abs(l.size - prev.size) > 0.6 ||
      gap > Math.max(pitch * 1.35, l.size * 1.6) ||
      (!centred && !bothRight && (l.x0 - prev.x0 > l.size * 0.8 || prev.x1 < R - l.size * 3))
    if (split) out.push([l])
    else out[out.length - 1].push(l)
    prev = l
  }
  const paras = out.map((ls) => ({ lines: ls, align: paragraphAlign(ls, L, R, ls[0].size), size: ls[0].size }))
  // a single full line adopts what the page's wrapped paragraphs do (a one-line paragraph in a justified column is justified)
  const votes = new Map<Align, number>()
  for (const p of paras) if (p.lines.length > 1 && p.align) votes.set(p.align, (votes.get(p.align) ?? 0) + p.lines.length)
  const page = [...votes.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'left'
  return paras.map((p) => ({
    lines: p.lines,
    align: p.align ?? page,
    rank: p.size >= body * 1.8 ? 2 : p.size >= body * 1.25 ? 1 : 0,
  }))
}

/** Is this front page a title or half-title (a few short lines, display type over small type) rather than a page of running text? */
export function isTitleLike(lines: PLine[]): boolean {
  const ls = lines.filter((l) => l.text.trim())
  if (!ls.length) return false
  if (ls.length > 14) return false
  const body = bodySizeOf(ls)
  const biggest = Math.max(...ls.map((l) => l.size))
  // three or more lines of one size, all starting on the same edge, are a block of text
  const sorted = ls.slice().sort((a, b) => a.base - b.base)
  let run = 1
  for (let i = 1; i < sorted.length; i++) {
    run = Math.abs(sorted[i].size - sorted[i - 1].size) < 0.6 && Math.abs(sorted[i].x0 - sorted[i - 1].x0) < 2 && sorted[i].base - sorted[i - 1].base < sorted[i].size * 2 ? run + 1 : 1
    if (run >= 3 && sorted[i].size < biggest * 0.8) return false
  }
  // wrapped text: lines that long fill most of the page width
  const width = Math.max(...ls.map((l) => l.x1)) - Math.min(...ls.map((l) => l.x0))
  const wide = ls.filter((l) => l.x1 - l.x0 > width * 0.85 && l.size <= body * 1.05).length
  return wide < 3 && (biggest >= body * 1.3 || ls.length <= 4)
}
