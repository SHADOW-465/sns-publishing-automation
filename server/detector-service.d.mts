import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Plugin } from 'vite'

export type DetectorTier = 'egret' | 'ppv3'
export type DetectorEp = 'cpu' | 'dml'

export interface DetBox {
  cls: number
  score: number
  bbox: [number, number, number, number]
  order?: number
}

export const SIDE: Record<DetectorTier, number>
export function tensorOf(rgba: ArrayLike<number>, side: number, tier: DetectorTier): Float32Array
export function ppExtras(w: number, h: number): { imShape: number[]; scaleFactor: number[] }
export function decodeEgret(logits: ArrayLike<number>, boxes: ArrayLike<number>, q: number, w: number, h: number, nc?: number, cut?: number): DetBox[]
export function decodePP(rows: ArrayLike<number>, ptPerPx: number, count?: number, cut?: number): DetBox[]

export function ortDirs(): string[]
export function modelDirs(): string[]
export function findOrt(): string | null
export function findModel(tier: DetectorTier): string | null
export function availableModels(): string[]
export function availableProviders(): string[]
export function detectorStatus(): { available: boolean; models: string[]; providers: string[]; loaded: string | null }
export function unloadDetector(): Promise<void>
export function runDetect(opts: {
  rgbaBase64: string | Uint8Array
  width: number
  height: number
  ptPerPx?: number
  tier?: DetectorTier
  ep?: DetectorEp
}): Promise<{ boxes: DetBox[]; tier: DetectorTier; ms: number; ep: DetectorEp } | null>
export function detectorHandler(req: IncomingMessage, res: ServerResponse): void
export function detectorPlugin(): Plugin
