// Accessible PDF picture drafting. With the online helper off, this returns before any request and before the saved key is read.
import { draftPictureAlts, mimeOf, visionConfig, type AltDraftResult } from '../engine/epub/alt-ai.ts'
import { settings } from '../engine/settings.ts'

export interface UaDraftFigure {
  key: string
  thumb?: Uint8Array | null
  caption: string
}

export type UaDraftOutcome =
  | { ok: false; reason: 'off' | 'empty' }
  | { ok: true; drafted: AltDraftResult[] }

/** Draft descriptions for the given picture keys. `off` means the Settings switch is off: no call is made. */
export async function draftUaPictures(
  figures: UaDraftFigure[],
  keys: string[],
  lang: string,
  onProgress?: (done: number, total: number) => void,
): Promise<UaDraftOutcome> {
  if (!settings().cloudFix) return { ok: false, reason: 'off' }
  const targets = figures.filter((f) => keys.includes(f.key) && f.thumb && f.thumb.length)
  if (!targets.length) return { ok: false, reason: 'empty' }
  const drafted = await draftPictureAlts(
    targets.map((f) => ({ id: f.key, bytes: f.thumb!, mime: mimeOf('picture.jpg', f.thumb!), caption: f.caption, nearby: '' })),
    lang,
    visionConfig(),
    onProgress,
  )
  return { ok: true, drafted }
}
