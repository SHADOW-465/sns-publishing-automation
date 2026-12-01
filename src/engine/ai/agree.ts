// Rules against the detector. Auto-resolve only when they agree, the score is high, and the role is not high-impact.
import type { BookRole, ClassRole } from './classes.ts'

/** Detector score at or above this, with agreement, may close a check. Calibrated again after the eval. */
export const AGREE_SCORE = 0.8

export type Agree = 'auto' | 'needs a look'

/** The label the agreement test sees. A heading class confirms whatever level the rules gave. */
export type DetLabel = BookRole | 'heading' | 'figure' | 'table' | 'abstain'

export function detLabel(role: ClassRole | undefined): DetLabel {
  if (!role || role.kind === 'abstain') return 'abstain'
  if (role.kind === 'heading') return 'heading'
  if (role.kind === 'figure') return role.figure
  return role.role
}

const HEADING: Set<string> = new Set(['H1', 'H2', 'H3', 'H4', 'H5', 'H6'])

function same(rule: BookRole, det: DetLabel): boolean {
  if (det === 'heading') return HEADING.has(rule)
  if (det === 'abstain' || det === 'figure' || det === 'table') return false
  return det === rule
}

/** H1–H3, contents, epigraph, verse, and an artifact on body-sized type go to a person (or a later reader). */
export function highImpact(rule: BookRole, bodySized = false): boolean {
  if (rule === 'H1' || rule === 'H2' || rule === 'H3' || rule === 'TOCI' || rule === 'Epigraph' || rule === 'Verse') return true
  return rule === 'Artifact' && bodySized
}

/** `auto` only when the detector and the rules name the same role and the score is at least {@link AGREE_SCORE}. */
export function agree(o: { rule: BookRole; det: DetLabel; score: number; bodySized?: boolean }): Agree {
  if (!same(o.rule, o.det) || o.score < AGREE_SCORE || highImpact(o.rule, o.bodySized)) return 'needs a look'
  return 'auto'
}
