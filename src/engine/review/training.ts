// Training labels: every time a person resolves a layout warning in the editor (chooses a role, accepts the layout as it is), the block's
// features and the role chosen are written to an append-only list on this computer. It is future training data for the page reader.
// Features describe the block (tag, class, alignment, font, lengths, capitals); they never hold the words. Nothing is sent anywhere.
import type { BlockFeatures } from '../editor/blocks.ts'

export interface TrainingLabel {
  at: string
  /** what the person did: chose a role, accepted the layout as detected, or copied a look onto similar blocks */
  kind: 'role-chosen' | 'layout-accepted' | 'applied-to-similar'
  file: string
  /** 1-based block on the page when it was resolved */
  block: number
  /** the block as it was detected, before the choice */
  features: BlockFeatures
  /** the role the person chose, or the one they accepted */
  role: string
  /** the review warning this resolved, when it came from one */
  reviewId?: string
  /** blocks the same look was copied onto */
  similar?: number
}

const KEY = 'automation:training-labels'
let labels: TrainingLabel[] | undefined

const load = (): TrainingLabel[] => {
  if (labels) return labels
  try {
    labels = JSON.parse(localStorage.getItem(KEY) ?? '[]') as TrainingLabel[]
  } catch {
    labels = []
  }
  return labels
}

/** Append one label. Never changes or removes an earlier one. */
export function recordTrainingLabel(l: Omit<TrainingLabel, 'at'>): TrainingLabel {
  const rec: TrainingLabel = { ...l, at: new Date().toISOString() }
  load().push(rec)
  try {
    localStorage.setItem(KEY, JSON.stringify(labels))
  } catch {
    // storage full or blocked: the label stays for this visit
  }
  return rec
}

export const trainingLabels = (): readonly TrainingLabel[] => load()
/** one JSON line per label, for a training export */
export const trainingJsonl = () => load().map((l) => JSON.stringify(l)).join('\n')
/** tests only */
export const resetTrainingLabels = () => { labels = [] }
