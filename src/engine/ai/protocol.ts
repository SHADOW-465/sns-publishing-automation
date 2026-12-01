// Messages between the page and the page-reader worker. Ids and role codes only: no book text, no model prose.
import type { DecisionRole } from '../pdf/decision.ts'

/** A role the detector or a later reader may name. Codes, not sentences. */
export type RoleCode = DecisionRole | 'Epigraph' | 'Attribution' | 'Verse'

/** Where a start-up failure happened. The page turns the code into one sentence. */
export type FailStage = 'runtime' | 'download' | 'hash' | 'init' | 'space'

export type LoadTier = 'egret' | 'ppv3' | 'vlm'

/** Page → worker. `img` is a transferred bitmap; it is not a copy of the book. */
export type ToWorker =
  | { t: 'probe' }
  | { t: 'load'; tier: LoadTier }
  | { t: 'detect'; page: number; img: ImageBitmap; ptPerPx: number }
  | { t: 'judge'; page: number; img: ImageBitmap; rows: { id: string; box: [number, number, number, number] }[]; codes: RoleCode[] }
  | { t: 'cancel' }
  | { t: 'dispose' }

/**
 * Worker → page. The only open strings are ids (`file`, `id`) and the GPU's own vendor/arch ids.
 * Role answers are `RoleCode`. Failures are a `FailStage`, never a sentence.
 */
export type FromWorker =
  | { t: 'device'; gpu: { f16: boolean; vendor: string; arch: string; fallback: boolean } | null; mem: number; cores: number; quota: number; usage: number; persisted: boolean }
  | { t: 'progress'; file: string; loaded: number; total: number }
  | { t: 'ready'; backend: 'webgpu' | 'wasm'; ms: number }
  | { t: 'error'; stage: FailStage }
  | { t: 'boxes'; page: number; boxes: { cls: number; score: number; bbox: [number, number, number, number]; order?: number }[]; ms: number }
  | { t: 'roles'; page: number; out: { id: string; code: RoleCode; p: number; top2: [RoleCode, number][] }[]; ms: number; mode: 'logprob' | 'grammar' }
  | { t: 'cancelled' }

/** Box in PDF points, top-down, as the worker reports it. */
export interface DetBox {
  cls: number
  score: number
  bbox: [number, number, number, number]
  order?: number
}
