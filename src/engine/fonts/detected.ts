// The PDF fonts of the last book read (name + the free fallback chosen), kept in this browser so Settings → client → Fonts still lists them
// after a reload. A later book replaces the list. Font files the client uploads are not here: they live on the client layer (base64).
import type { FontChoice } from './substitutes.ts'

export interface DetectedFont {
  /** the key the client's fontMap / fontFiles use (the PDF's family name) */
  key: string
  /** the font name as the PDF has it */
  label: string
  /** the bundled free fallback chosen for it, when there is one */
  fallback?: string
}

const KEY = 'automation:detected-fonts'

export const detectedOf = (choices: FontChoice[]): DetectedFont[] =>
  choices.map((c) => ({ key: c.facts.psFamily, label: c.facts.base, ...(c.fallback ? { fallback: c.fallback.family } : {}) }))

/** Save the list of the book just built. An empty list (a book with no PDF fonts) keeps the last one. */
export function saveDetectedFonts(list: DetectedFont[], storage: Pick<Storage, 'setItem'> | undefined = typeof localStorage === 'undefined' ? undefined : localStorage) {
  if (!list.length || !storage) return
  try {
    storage.setItem(KEY, JSON.stringify(list))
  } catch {
    // storage full or blocked: the list is still shown for this visit
  }
}

export function loadDetectedFonts(storage: Pick<Storage, 'getItem'> | undefined = typeof localStorage === 'undefined' ? undefined : localStorage): DetectedFont[] {
  try {
    const v = JSON.parse(storage?.getItem(KEY) ?? '[]') as unknown
    return Array.isArray(v) ? v.filter((x): x is DetectedFont => !!x && typeof (x as DetectedFont).key === 'string' && typeof (x as DetectedFont).label === 'string') : []
  } catch {
    return []
  }
}
