// Which detector this computer may run. Pure: the probe is just numbers (DESIGN_AI phase 2).

export interface Probe {
  /** WebGPU adapter. `fallback` is a software adapter and is not used. */
  gpu: { f16: boolean; fallback: boolean } | null
  /** navigator.deviceMemory, in GB. 0 when the browser does not say. */
  mem: number
  /** quota − usage, in bytes. */
  free: number
}

export type DetectorTier = 'ppv3' | 'egret' | 'none'

/** PP-DocLayoutV3 on a real WebGPU adapter. Otherwise Egret-m on one WASM thread. Below 4 GB or 300 MB free: rules only. */
export function pickDetector(p: Probe): { tier: DetectorTier; why?: 'memory' | 'quota' } {
  if (p.mem > 0 && p.mem < 4) return { tier: 'none', why: 'memory' }
  if (p.free < 300 * 1e6) return { tier: 'none', why: 'quota' }
  if (p.gpu && !p.gpu.fallback) return { tier: 'ppv3' }
  return { tier: 'egret' }
}
