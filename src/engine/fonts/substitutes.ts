// Fonts of a print PDF: the PDF's own font names come first in every font-family, then a free fallback, then the generic family.
// Data-only table below; extend it by adding a row. The fallbacks are bundled in src/assets/fonts/<family>/ (SIL OFL, licence text beside them).
import { isBoldFont, isItalicFont, cleanFont, fontFlagsByName } from '../pdf/layout.ts'
import { settings } from '../settings.ts'

export type FontCategory = 'serif' | 'sans' | 'mono' | 'script' | 'display'

export interface FontFlags { mono?: boolean; serif?: boolean; bold?: boolean; italic?: boolean }

/** A free font bundled with the engine: the folder, the CSS family name and the licence. */
export interface BundledFamily { family: string; dir: string; licence: 'OFL' }
export const BUNDLED: Record<string, BundledFamily> = {
  'EB Garamond': { family: 'EB Garamond', dir: 'EBGaramond', licence: 'OFL' },
  'Alegreya Sans': { family: 'Alegreya Sans', dir: 'AlegreyaSans', licence: 'OFL' },
  Cabin: { family: 'Cabin', dir: 'Cabin', licence: 'OFL' },
}

/** match: regex on the base name. family: a key of BUNDLED, or none to leave it to the generic family. */
export const SUBSTITUTES: { match: RegExp; family?: string; category: FontCategory; why: string }[] = [
  { match: /garamond/i, family: 'EB Garamond', category: 'serif', why: 'Garamond is EB Garamond’s model' },
  // Gill Sans is a humanist sans from Johnston’s lettering; Cabin is the free humanist sans closest to it (Gill/Johnston proportions, flared stems)
  { match: /gill\s?sans/i, family: 'Cabin', category: 'sans', why: 'a free humanist sans close to Gill Sans' },
  // Angie Sans is a calligraphic humanist sans (pen-written stroke contrast, open shapes); Alegreya Sans has the same calligraphic skeleton, Cabin is too geometric
  { match: /angie\s?sans/i, family: 'Alegreya Sans', category: 'sans', why: 'a calligraphic humanist sans like Angie Sans' },
  { match: /zeitung/i, family: 'Cabin', category: 'sans', why: 'a clean humanist sans close to Zeitung Micro Pro' },
  { match: /optima/i, family: 'Alegreya Sans', category: 'sans', why: 'a flared humanist sans close to Optima' },
  { match: /helvetica|arial|univers|frutiger|myriad/i, category: 'sans', why: 'the reader’s own sans-serif is a close grotesque' },
  { match: /halis/i, category: 'sans', why: 'a rounded geometric sans whose name and PDF flags do not say so; the reader’s own sans-serif is closer than a serif' },
  { match: /times/i, category: 'serif', why: 'the reader’s own serif is Times-like' },
  { match: /courier/i, category: 'mono', why: 'the reader’s own monospace' },
]
/** no table match: serif books get EB Garamond, the rest the generic family */
const BY_CATEGORY: Partial<Record<FontCategory, string>> = { serif: 'EB Garamond' }

const SANS = /sans|arial|helvetica|gothic|grotesk|myriad|frutiger|futura|calibri|verdana|univers|gill|avenir|segoe|tahoma|trebuchet|optima|din\b|roboto|angie|zeitung|lato|cabin/i
const MONO = /courier|mono|consolas|typewriter|\bcode\b|menlo/i
const SCRIPT = /script|brush|handwrit|calligraph|zapfino|chancery/i
const DISPLAY = /display|poster|headline|titling/i

export interface FontFacts {
  /** the name in the PDF, subset prefix off ("GillSansMTPro-Bold") */
  base: string
  /** PostScript family, style off ("GillSansMTPro") */
  psFamily: string
  /** readable family ("Gill Sans MT Pro") */
  family: string
  category: FontCategory
  weight: number
  italic: boolean
  /** a PDF's font program is never copied into the e-book (subset, licensed): always false */
  embeddable: false
}

export function humanFamily(ps: string): string {
  return ps.replace(/Premr/g, 'Premier').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([A-Z]{2,})([A-Z][a-z])/g, '$1 $2').replace(/\s+/g, ' ').trim()
}

export function weightOf(base: string): number {
  const n = base.match(/-(\d)00\b/)
  if (n) return Number(n[1]) * 100
  if (/black|heavy|ultra/i.test(base)) return 900
  if (/extrabold|xbold/i.test(base)) return 800
  if (/semibold|smbd|semibd|demi/i.test(base)) return 600
  if (/bold/i.test(base)) return 700
  if (/medium/i.test(base)) return 500
  if (/extralight|ultralight/i.test(base)) return 200
  if (/light/i.test(base)) return 300
  if (/thin/i.test(base)) return 100
  return isBoldFont(base) ? 700 : 400
}

export function fontFacts(raw: string, flags: FontFlags = {}): FontFacts {
  const base = cleanFont(raw).trim()
  // "GillSansMTPro-Bold" and "Arial,Bold": the family is what comes before the first dash or comma
  const psFamily = base.split(/[-,]/)[0] || base
  const category: FontCategory = MONO.test(base) || flags.mono ? 'mono' : SCRIPT.test(base) ? 'script' : SANS.test(base) ? 'sans' : DISPLAY.test(base) ? 'display' : flags.serif === false ? 'sans' : 'serif'
  const w = weightOf(base)
  return { base, psFamily, family: humanFamily(psFamily), category, weight: flags.bold && w < 600 ? 700 : w, italic: isItalicFont(base) || !!flags.italic, embeddable: false }
}

export interface FontChoice {
  facts: FontFacts
  /** the bundled free fallback, or none (generic family only) */
  fallback?: BundledFamily
  /** how it was chosen: the client's fontMap, the built-in table, the classification, or nothing (substitution off) */
  by: 'fontMap' | 'table' | 'classification' | 'generic' | 'off'
  why: string
  generic: 'serif' | 'sans-serif' | 'monospace' | 'cursive'
}

const genericOf = (c: FontCategory): FontChoice['generic'] => (c === 'sans' ? 'sans-serif' : c === 'mono' ? 'monospace' : c === 'script' ? 'cursive' : 'serif')
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '')

/** the client's fontMap: an exact base name (or family), or "/regex/" */
function mapped(facts: FontFacts): BundledFamily | undefined {
  for (const [k, v] of Object.entries(settings().fontMap ?? {})) {
    const re = /^\/(.+)\/$/.exec(k)
    const hit = re ? new RegExp(re[1], 'i').test(facts.base) : norm(k) === norm(facts.base) || norm(k) === norm(facts.psFamily)
    const fam = Object.values(BUNDLED).find((b) => norm(b.family) === norm(v))
    if (hit && fam) return fam
  }
}

export function chooseFont(raw: string, flags?: FontFlags): FontChoice {
  const facts = fontFacts(raw, flags)
  const generic = genericOf(facts.category)
  if (settings().fontSubstitution === 'off') return { facts, by: 'off', why: 'substitution is off', generic }
  const m = mapped(facts)
  if (m) return { facts, fallback: m, by: 'fontMap', why: 'set in the font map', generic }
  const t = SUBSTITUTES.find((r) => r.match.test(facts.base))
  if (t) return { facts: { ...facts, category: t.category }, fallback: t.family ? BUNDLED[t.family] : undefined, by: 'table', why: t.why, generic: genericOf(t.category) }
  const c = BY_CATEGORY[facts.category]
  return c
    ? { facts, fallback: BUNDLED[c], by: 'classification', why: `no table row; ${facts.category} fonts take ${c}`, generic }
    : { facts, by: 'generic', why: `no table row; ${facts.category} fonts take the reader’s ${generic} family`, generic }
}

// ---- what this book used (reset at the start of each build) ----
const used = new Map<string, FontChoice>()
export const resetFontUse = () => used.clear()
export const fontsUsed = (): FontChoice[] => [...used.values()]
const q = (s: string) => `"${s.replace(/"/g, '')}"`
/** font-family value: the PDF's names first, the free fallback, the generic. Records the use for the report and for embedding. */
export function fontStack(raw: string): string {
  const c = chooseFont(raw, fontFlagsByName.get(cleanFont(raw)))
  if (!used.has(c.facts.psFamily)) used.set(c.facts.psFamily, c)
  return stackOfChoice(c)
}
/** the font-family value for a choice already made (the editor's font list) */
export function stackOfChoice(c: FontChoice): string {
  const names = [...new Set([c.facts.family, c.facts.psFamily])].map(q)
  return [...names, ...(c.fallback ? [q(c.fallback.family)] : []), c.generic].join(', ')
}
