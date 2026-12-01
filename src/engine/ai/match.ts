// Detector boxes → evidence block ids. Coverage for text, IoU for figures (DESIGN_AI phase 2).
import type { BBox, PageEvidence } from '../pdf/evidence.ts'
import { classOf, type ClassRole } from './classes.ts'
import type { DetBox } from './protocol.ts'

export type { DetBox }

export interface BlockMatch {
  id: string
  abstain: boolean
  cls?: number
  score?: number
  order?: number
  role?: ClassRole
}

const SCORE_CUT = 0.3
const NMS_IOU = 0.7
const TEXT_COVER = 0.6
const FIGURE_IOU = 0.5

const area = (b: BBox) => Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1])

function inter(a: BBox, b: BBox): number {
  return area([Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])])
}

function iou(a: BBox, b: BBox): number {
  const i = inter(a, b)
  const u = area(a) + area(b) - i
  return u <= 0 ? 0 : i / u
}

/** Drop weak boxes, then one box per class when two overlap at IoU ≥ 0.7. */
export function filterBoxes(boxes: DetBox[]): DetBox[] {
  const kept = boxes.filter((b) => b.score >= SCORE_CUT)
  const by = new Map<number, DetBox[]>()
  for (const b of kept) by.set(b.cls, [...(by.get(b.cls) ?? []), b])
  const out: DetBox[] = []
  for (const list of by.values()) {
    const left = [...list].sort((a, b) => b.score - a.score)
    const take: DetBox[] = []
    for (const b of left) if (!take.some((k) => iou(k.bbox, b.bbox) >= NMS_IOU)) take.push(b)
    out.push(...take)
  }
  return out
}

/** A stand-in for the model: the boxes it would have returned, already in page points. */
export function fakeDetector(boxes: DetBox[]): DetBox[] {
  return boxes
}

/**
 * One assignment per block. A box that covers two columns labels each block; it does not merge them.
 * Text needs coverage ≥ 0.6 (IoU breaks a tie). A figure needs IoU ≥ 0.5. Otherwise the detector abstains.
 */
export function matchPage(ev: PageEvidence, boxes: DetBox[], tier: 'ppv3' | 'egret'): BlockMatch[] {
  const kept = filterBoxes(boxes)
  return ev.blocks.map((block) => {
    if (block.kind === 'figure') {
      let best: { box: DetBox; iou: number } | undefined
      for (const box of kept) {
        const v = iou(block.bbox, box.bbox)
        if (!best || v > best.iou) best = { box, iou: v }
      }
      if (!best || best.iou < FIGURE_IOU) return { id: block.id, abstain: true }
      return { id: block.id, abstain: false, cls: best.box.cls, score: best.box.score, order: best.box.order, role: classOf(tier, best.box.cls) }
    }
    const a = area(block.bbox)
    let best: { box: DetBox; cover: number; iou: number } | undefined
    for (const box of kept) {
      const cover = a <= 0 ? 0 : inter(block.bbox, box.bbox) / a
      const v = iou(block.bbox, box.bbox)
      if (!best || cover > best.cover + 1e-9 || (Math.abs(cover - best.cover) <= 1e-9 && v > best.iou)) best = { box, cover, iou: v }
    }
    if (!best || best.cover < TEXT_COVER) return { id: block.id, abstain: true }
    return { id: block.id, abstain: false, cls: best.box.cls, score: best.box.score, order: best.box.order, role: classOf(tier, best.box.cls) }
  })
}
