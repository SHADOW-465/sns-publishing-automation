import { joinRaisedLines, addLetterWidths, smallCapPhrases, type LetterWidths, pageLayout, splitSpread, isTwoUpSpread, isBoldFont, type Line, type PageLayout } from '../pdf/layout.ts'
import { clusterDrawings } from '../pdf/drawings.ts'
import { decodeFrameMask } from '../pdf/decor.ts'
import { isPrintStamp } from '../pdf/slug.ts'
import { readContents, readLists, matchHeadings, type Contents } from './contents.ts'
import { fillNumbers, pageLabels } from '../pdf/numbers.ts'
import { sectionTypeOf } from '../epub/locale.ts'
import { languageFromBook } from '../lang.ts'
import { readFront } from './front.ts'
import { imprintScore, pickImprintPage, readIsbns } from './imprint-page.ts'
import { ISBN_LINE, normaliseIsbnChars } from '../epub/imprint.ts'
import type { BookMeta } from '../epub/package.ts'
import { imageObject, type Raster } from '../pdf/raster.ts'
import { decide, evidence, scoreStyle, type Canon, type Evidence } from '../structure/score.ts'
import { styleStats, type StyleStats } from '../structure/features.ts'
import { pdfFeatures } from './features.ts'
import { pdfNotes } from './notes.ts'
import type { NoteFinding } from '../structure/notes.ts'
import { settings } from '../settings.ts'
import { bookEvidence, type EvidencePage, type PageEvidence } from '../pdf/evidence.ts'
import { lockOfBook, type BlockLock } from '../ai/lock.ts'
import { pdfOpen } from '../pdf/wasm.ts'

/** Default cap. Call sites read settings().imageMaxPx so a client layer can change it. */
export const MAX_IMAGE_SIDE = 1900
// =============================================================================================
// Print PDF → EPUB, step 1: read every page and work out what each font style is for.
// Deduced from Automation/WORD-to-EPUB-Automation (print PDF vs the hand-made EPUB).
// =============================================================================================

export const PDF_ROLES = ['body', 'text', 'chapter-number', 'title', 'subhead', 'subhead2', 'caption', 'dropcap', 'drop'] as const
export type PdfRole = (typeof PDF_ROLES)[number]

export const PDF_ROLE_HELP: Record<PdfRole, string> = {
  body: 'Main text (paragraphs, indents and extracts detected from the layout)',
  text: 'Other paragraph text (boxes, lists, notes)',
  'chapter-number': 'Chapter number (starts a chapter)',
  title: 'Chapter / section title',
  subhead: 'Subheading (h2)',
  subhead2: 'Minor heading (h3)',
  caption: 'Picture caption',
  dropcap: 'Drop cap letter',
  drop: 'Remove (print-only furniture)',
}

export interface PLine extends Line {
  key: string
  page: number // pdf page index
  col: number // column start x
  imprint?: boolean
  /** this very line is a heading the printed contents names, whatever its font style says */
  forced?: PdfRole
  /** the properly cased text from the contents page, for a heading set in small caps ("cambia tu mente: …") */
  replaceWith?: string
  /** the rest of a heading whose text was replaced */
  skip?: boolean
  dropcap?: string
  /** the line the drop cap letter was read from, when it was a line of its own: its block is part of this line's paragraph */
  dropFrom?: PLine
  /** a superscript the reader had as its own line, now at the end of this line: its block follows this line's block */
  also?: PLine[]
  /** page marker to emit with this line (TOC / index pages, rebuilt from raw lines) */
  mark?: string
}

export interface PdfStyleInfo {
  key: string
  count: number
  samples: string[]
  role: PdfRole
  unsure: boolean
  reason: string
  /** 0-1 from the evidence below (structure/score.ts); under 0.6 a person should look */
  confidence?: number
  evidence?: Evidence<Canon>[]
  action?: 'silent' | 'listed' | 'blocked'
}

export type PdfProfile = Record<string, PdfRole>

export interface PdfBook {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  pdfjs: any
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  doc: any
  pages: (Omit<PageLayout, 'lines'> & { lines: PLine[]; /** running heads and folios taken out of `lines` (PAR-001) */ furniture?: PLine[] })[]
  numbers: number[] // printed page number per PDF page
  /** the label of each page as the e-book shows it: the number, or roman numerals before page 1 */
  labels: string[]
  styles: PdfStyleInfo[]
  meta: BookMeta
  /** PDF page indexes before the first content section (half-title, title, full-page pictures) */
  front: number[]
  brand: string
  bodyKey: string
  bodySize: number
  lead: number // body line spacing
  step: number // paragraph indent
  imprintPage?: number
  /** PDF page index of the full title page and of the half-title, when the PDF has them */
  titlePage?: number
  halfTitle?: number
  /** the printed contents page(s), read: where each part and chapter starts */
  contents?: Contents
  /** the kinds of notes found (a superscript number plus a numbered line at the foot of the page), each reference matched to its note */
  notes: NoteFinding[]
  /** footnotes turned into real notes by the builder (extractFootnotes), once; the foot lines are then gone from `pages` */
  footnotes?: import('./notes.ts').FootNote[]
  /** the layout JSON of every PDF page (pdf/evidence.ts), the same whichever pipeline read the book */
  evidence?: PageEvidence[]
  /** the letters of every text block of the evidence, as hashes (ai/lock.ts): what the page reader may never change */
  lock?: BlockLock
}

// InDesign slug: file name + print date/time, often doubled ("02-06-202602-06-2026  19:06"): see pdf/slug.ts
const SLUG = { test: isPrintStamp }
const shape = (s: string) => s.replace(/\d+/g, '').replace(/\s+/g, ' ').trim().toLowerCase()
const family = (font: string) => font.replace(/-.*$/, '').replace(/(MT|Std|Pro|LT)$/g, (m) => m)
export const styleKey = (l: Line) => `${family(l.font)}${isBoldFont(l.font) ? ' Bold' : ''} ${Math.round(l.size * 2) / 2}`

export function titleCase(s: string): string {
  if (s !== s.toUpperCase()) return s
  // small words stay lower case inside a title, in the languages the clients publish (es, pt, fr, it, de, en)
  const small = /^(a|an|and|as|at|but|by|for|in|of|on|or|the|to|with|de|la|el|y|del|en|los|las|lo|un|una|unos|unas|al|por|con|para|sin|o|u|e|da|do|das|dos|em|no|na|nos|nas|um|uma|ao|aos|à|às|pelo|pela|pelos|pelas|le|les|des|du|et|ou|au|aux|il|gli|di|della|delle|dei|nel|per|und|der|die|von|zu|im|mit)$/i
  // Roman numerals stay capitals: "PART II" is "Part II", not "Part Ii"
  const roman = /^(?=[ivxlc]+$)c{0,3}(xc|xl|l?x{0,3})(ix|iv|v?i{0,3})$/i
  // the first word is capitalised even after a number ("2. EL CRECIMIENTO" → "2. El Crecimiento"), and after a colon
  let first = true
  return s.toLowerCase().replace(/\p{L}[\p{L}'’]*|[:.?!]/gu, (w) => {
    if (/^[:.?!]$/.test(w)) return (first = true), w
    const out = roman.test(w) && w.length > 1 ? w.toUpperCase() : !first && small.test(w) ? w : w[0].toUpperCase() + w.slice(1)
    first = false
    return out
  })
}


/** column starts of a set of lines: clusters of left edges at least 60pt apart */
export function columnStarts(lines: Line[]): number[] {
  const xs = [...new Set(lines.map((l) => Math.round(l.x0)))].sort((a, b) => a - b)
  const sizes = lines.map((l) => l.size).sort((a, b) => a - b)
  // narrow columns (a 3-column index) start closer than 60 pt: accept a start that close when both sides hold a column's worth of lines and nothing runs across
  const narrow = Math.min(60, Math.max(24, (sizes[sizes.length >> 1] ?? 10) * 3.5))
  const starts: number[] = []
  for (const x of xs) {
    const last = starts[starts.length - 1]
    if (last === undefined || x - last > 60) starts.push(x)
    else if (x - last > narrow) {
      const a = lines.filter((l) => l.x0 >= last - 3 && l.x0 < x - 3)
      const b = lines.filter((l) => l.x0 >= x - 3 && l.x0 < x + narrow / 2)
      if (a.length >= 8 && b.length >= 8 && a.filter((l) => l.x1 > x + 3).length <= a.length * 0.1) starts.push(x)
    }
  }
  return starts
}
export const columnOf = (starts: number[], x0: number) => [...starts].reverse().find((s) => s <= x0 + 3) ?? starts[0] ?? 0

/**
 * Display type with wide kerning/tracking ("HER BAL" for HERBAL) sometimes splits a word into two tokens.
 * Join adjacent tokens on display lines (removing spaces only, letters unchanged) when the joined word appears
 * elsewhere in the book and at least one half is not a standalone word in the book.
 */
export function joinSplitDisplayWords(pages: { lines: Line[] }[], textSize: number): void {
  const known = new Map<string, number>()
  for (const p of pages) {
    for (const l of p.lines) {
      if (l.size >= textSize * 1.35) continue
      for (const m of l.text.matchAll(/\p{L}{2,}/gu)) {
        const w = m[0].toLocaleLowerCase()
        known.set(w, (known.get(w) ?? 0) + 1)
      }
    }
  }
  const joinText = (s: string): string => {
    const parts = s.split(/( +)/)
    if (parts.length < 3) return s
    const out: string[] = [parts[0]]
    for (let i = 1; i < parts.length; i += 2) {
      const sp = parts[i]
      const next = parts[i + 1] ?? ''
      const prev = out[out.length - 1]
      const a = prev.match(/(\p{L}+)$/u)?.[1]
      const b = next.match(/^(\p{L}+)/u)?.[1]
      if (a && b && a === prev && b === next) {
        const cab = known.get((a + b).toLocaleLowerCase()) ?? 0
        const minHalf = Math.min(known.get(a.toLocaleLowerCase()) ?? 0, known.get(b.toLocaleLowerCase()) ?? 0)
        if (cab > 0 && (minHalf === 0 || (minHalf <= 2 && cab >= minHalf * 5))) {
          out[out.length - 1] = prev + next
          continue
        }
      }
      out.push(sp, next)
    }
    return out.join('')
  }
  for (const p of pages) {
    for (const l of p.lines) {
      if (l.size < textSize * 1.35 || !l.text.includes(' ')) continue
      let changed = false
      for (const r of l.runs) {
        const j = joinText(r.text)
        if (j !== r.text) { r.text = j; changed = true }
      }
      if (changed) l.text = l.runs.map((r) => r.text).join('').replace(/\s+/g, ' ').trim()
    }
  }
}

export async function analyzePdf(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  pdfjs: any, data: Uint8Array, raster: Raster, saved: PdfProfile = {}, onProgress?: (done: number, total: number) => void,
  opts: { splitSpreads?: boolean; /** false: do not derive heading roles from a printed contents page (accessible PDF keeps the font-size rules) */ structure?: boolean; /** keep running heads and folios in the lines (they are still listed in `furniture`) */ keepFurniture?: boolean } = {},
): Promise<PdfBook> {
  const doc = await pdfjs.getDocument(pdfOpen(data)).promise
  const raw: PageLayout[] = []
  const evPages: EvidencePage[] = []
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i)
    const layout = await pageLayout(pdfjs, page, i - 1, { unrotate: opts.structure !== false, glyphs: true })
    // the evidence reads the page before this pipeline changes it, upright as PDF/UA reads it, so both pipelines see the same blocks.
    // ponytail: a square page drawn sideways is not told apart; read pageLayout's own `turned` if one ever turns up
    const turned = layout.width !== page.view[2] - page.view[0]
    evPages.push(turned ? await pageLayout(pdfjs, page, i - 1) : { ...layout, scChunks: undefined, images: [...layout.images] })
    // pictures are decoded while the page is read: encode them before any raster.page() call so page.objs stays intact
    for (const im of layout.images) {
      if (im.jpeg) continue
      const obj = await imageObject(page, im.id)
      im.jpeg = obj ? await raster.image(obj, im.crop, settings().imageMaxPx, im.alpha).catch(() => null) : null
    }
    // full-page decorative masks (e.g. leafy contents border): decode to a compact transparent PNG while page.objs is live
    if (layout.masks?.length) {
      for (const m of layout.masks) {
        if (!m.id || m.png) continue
        const obj = (await imageObject(page, m.id)) as Parameters<typeof decodeFrameMask>[0]
        const dec = await decodeFrameMask(obj, m, raster)
        if (dec) {
          m.png = dec.png
          if (dec.slices) m.slices = dec.slices
        }
      }
    }
    if (layout.maskGraphics?.length) {
      for (const m of layout.maskGraphics) {
        if (!m.id || m.png) continue
        const obj = (await imageObject(page, m.id)) as Parameters<typeof decodeFrameMask>[0]
        const dec = await decodeFrameMask(obj, m, raster, 400)
        if (dec) m.png = dec.png
      }
    }
    // a chart drawn as vectors has no image XObject: rasterise the drawing and drop the labels that sit inside it.
    // PDF/UA (structure: false) keeps the vectors and the labels; it tags the chart itself.
    const vx0 = layout.xOrigin ?? 0
    for (const box of opts.structure === false ? [] : clusterDrawings(layout)) {
      const rect = { x0: Math.max(0, box.x0 - vx0), y0: Math.max(0, box.y0), x1: Math.min(layout.width, box.x1 - vx0), y1: Math.min(layout.height, box.y1) }
      const jpeg = await raster.page(page, Math.min(settings().imageMaxPx, Math.max(80, Math.round((rect.y1 - rect.y0) * settings().imageDpi / 72))), rect).catch(() => null)
      if (!jpeg) continue
      layout.images.push({ id: `vector-${layout.images.length}`, x0: box.x0, y0: box.y0, x1: box.x1, y1: box.y1, crop: { l: 0, t: 0, r: 1, b: 1 }, jpeg })
      layout.lines = layout.lines.filter((l) => {
        const cx = (l.x0 + l.x1) / 2
        const cy = l.y + l.size / 2
        return !(cx > box.x0 && cx < box.x1 && cy > box.y0 && cy < box.y1)
      })
    }
    // a spread PDF (two printed pages side by side) is read as two pages, or the left page's text would be a "column" of the right one
    // a raised or lowered piece (CO₂) goes back into its line before the running-head and folio test sees it as a lone digit at the page top.
    // Copies: the evidence (and the PDF/UA tagger) keep the lines as drawn.
    // A line the join leaves alone stays the shared object, so later in-place text repairs (letter-spaced heads) reach the evidence as on the PDF/UA path.
    const joined = <T extends { lines: Line[] }>(l: T): T => {
      if (opts.structure === false) return l
      const copies = structuredClone(l.lines)
      const origin = new Map(copies.map((c, k) => [c, l.lines[k]]))
      return { ...l, lines: joinRaisedLines(copies.slice()).map((c) => { const o = origin.get(c); return o && o.text === c.text && o.runs.length === c.runs.length ? o : c }) }
    }
    if (opts.splitSpreads && isTwoUpSpread(layout)) for (const half of splitSpread(layout, i - 1)) raw.push({ ...joined(half), index: raw.length })
    else raw.push({ ...joined(layout), src: i - 1, index: raw.length })
    page.cleanup()
    onProgress?.(i, doc.numPages)
  }

  // mixed-case small caps ("Andrew Lange, ND,"): judged against each font's letter widths over the whole book
  const letterWidths: LetterWidths = new Map()
  for (const p of raw) if (p.scChunks) addLetterWidths(letterWidths, p.scChunks)
  for (const p of raw) if (p.scChunks) (p.scPhrases = smallCapPhrases(p.scChunks, letterWidths)), delete p.scChunks

  // body text size first: folios are body-sized, chapter numbers (also plain numbers) are huge
  const sizeChars = new Map<number, number>()
  for (const p of raw) for (const l of p.lines) sizeChars.set(Math.round(l.size * 2) / 2, (sizeChars.get(Math.round(l.size * 2) / 2) ?? 0) + l.text.length)
  const textSize = [...sizeChars].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 10
  // display lines with kerning/tracking gaps ("HER BAL" for HERBAL): join only when the book's own vocabulary confirms the joined word
  joinSplitDisplayWords(raw, textSize)

  // ---- slug, running heads, folios → printed page numbers ----
  const band = (p: PageLayout, l: Line) => l.y < p.height * 0.13 || l.y > p.height * 0.87
  // a folio may be roman ("xiii"): drop it so "Prólogo xiii" and "xii Prólogo" share a shape. Digits are already gone.
  const folioShape = (s: string) => shape(s).replace(/(^|\s)[ivxlcdm]{1,7}(?=\s|$)/gi, ' ').replace(/\s+/g, ' ').trim()
  const folioLine = (s: string) => /^(\d{1,4}|[ivxlcdm]{1,7})\b|\b(\d{1,4}|[ivxlcdm]{1,7})$/i.test(s.trim())
  const freq = new Map<string, number>()
  for (const p of raw) for (const l of p.lines) if (band(p, l)) freq.set(folioShape(l.text), (freq.get(folioShape(l.text)) ?? 0) + 1)
  // the very same words (digits too) on three pages or more are a running head, whatever a number in them says ("Vorwort zur 3. Aufl.")
  const same = new Map<string, number>()
  for (const p of raw) for (const l of p.lines) if (band(p, l)) same.set(l.text.trim(), (same.get(l.text.trim()) ?? 0) + 1)
  const folios: (number | undefined)[] = []
  const pages = raw.map((p) => {
    let folio: number | undefined
    let pureFolio = false
    const gone: Line[] = []
    const lines = p.lines.filter((l) => {
      if (SLUG.test(l.text)) return false
      if (!band(p, l) || l.size > textSize * 1.3) return true
      const pure = /^(\d{1,4}|[ivxlc]{1,7})$/i.test(l.text.trim()) // arabic or roman folio
      // a contents page number sits on the title's baseline ("Title …… 64"). A folio has the band to itself.
      if (pure && p.lines.some((o) => o !== l && Math.abs(o.base - l.base) < 3 && o.text.trim().length > 12)) return true
      // a lone chapter/entry number at the top of a page right above its title in the same style ("6" / "Strengthening the Periphery 118") is not a folio
      if (pure && l.y < p.height * 0.13 && p.lines.some((o) => o !== l && o.base > l.base && o.base - l.base < l.size * 2.2 && styleKey(o) === styleKey(l))) return true
      // a head that carries its folio ("Prólogo xiii" / "xii Prólogo") repeats twice; other band lines need three
      if (pure || ((freq.get(folioShape(l.text)) ?? 0) >= (folioLine(l.text) ? 2 : 3) && l.text.length < 90)) {
        const m = l.text.trim().match(/^(\d{1,4})\b|\b(\d{1,4})$/)
        if (m && (pure ? !pureFolio : folio === undefined)) (folio = Number(m[1] ?? m[2])), (pureFolio = pure)
        // "Chapter 3" repeats in shape but not in number: numbered lines only go if the number is
        // the folio (checked below, once the page numbers are known)
        const keep = !pure && /\d/.test(l.text) && (same.get(l.text.trim()) ?? 0) < 3
        if (!keep) gone.push(l)
        return keep
      }
      return true
    })
    folios.push(folio)
    const own = (l: Line) => ({ ...l, key: styleKey(l), page: p.index, col: 0 }) as PLine
    return { ...p, lines: lines.map(own), furniture: gone.map(own) }
  })
  // printed page = PDF page + the offset most folios agree on (robust against stray numbers)
  const offsets = new Map<number, number>()
  folios.forEach((f, i) => f !== undefined && offsets.set(f - i, (offsets.get(f - i) ?? 0) + 1))
  const offset = [...offsets].sort((a, b) => b[1] - a[1])[0]?.[0]
  const numbers = offset === undefined ? fillNumbers(folios).map((n, i) => (typeof n === 'number' ? n : i + 1)) : folios.map((_, i) => i + offset)
  // running heads that occur on too few pages to repeat ("Index 191"): small edge line holding the folio
  const takeOut = (p: (typeof pages)[number], gone: (l: PLine) => boolean) => {
    p.furniture.push(...p.lines.filter(gone))
    p.lines = p.lines.filter((l) => !gone(l))
  }
  pages.forEach((p, i) => {
    const n = String(numbers[i])
    takeOut(p, (l) => band(p, l) && l.size <= textSize * 1.3 && l.text.length < 60 && new RegExp(`^${n}\\b|\\b${n}$`).test(l.text.trim()))
  })
  // a running head that carries its own page number ("2 Introducción de Barbara") keeps counting with the pages even where the
  // printed numbering is not the one most pages agree on (a section that restarts): the same line, in the same place, whose number
  // moves one step per page is furniture too. "Chapter 3" does not move with the page, so it stays.
  const heads = new Map<string, { p: (typeof pages)[number]; l: PLine; off: number }[]>()
  pages.forEach((p, i) => {
    for (const l of p.lines) {
      const d = l.text.trim().match(/^(\d{1,4})\b|\b(\d{1,4})$/)
      if (!d || !band(p, l) || l.size > textSize * 1.3 || l.text.length >= 90) continue
      const k = `${shape(l.text)}|${l.y < p.height / 2 ? 'top' : 'foot'}|${Math.round(l.size * 2)}`
      heads.set(k, [...(heads.get(k) ?? []), { p, l, off: Number(d[1] ?? d[2]) - i }])
    }
  })
  for (const group of heads.values()) {
    if (group.length < 3) continue
    const votes = new Map<number, number>()
    for (const g of group) votes.set(g.off, (votes.get(g.off) ?? 0) + 1)
    const [off, n] = [...votes].sort((a, b) => b[1] - a[1])[0]
    if (n >= 3 && n >= group.length * 0.7) for (const g of group) if (g.off === off) takeOut(g.p, (l) => l === g.l)
  }
  // a running head on too few pages to repeat ("Introduction" on the one page of a short chapter) sits where the others sit, in their style:
  // the same style on the same line, on three pages or more, marks the place. It is furniture too, or it would be read into the text.
  const spots: { key: string; y: number; at: Set<number> }[] = []
  for (const p of pages)
    for (const l of p.furniture) {
      if (!/\p{L}/u.test(l.text)) continue
      const s = spots.find((x) => x.key === l.key && Math.abs(x.y - l.y) < 1.5) ?? (spots.push({ key: l.key, y: l.y, at: new Set() }), spots[spots.length - 1])
      s.at.add(p.index)
    }
  for (const p of pages)
    takeOut(p, (l) => band(p, l) && l.size <= textSize * 1.3 && l.text.trim().length < 60 && /\p{L}/u.test(l.text) && spots.some((s) => s.at.size >= 3 && s.key === l.key && Math.abs(s.y - l.y) < 1.5))
  if (opts.keepFurniture)
    for (const p of pages) {
      p.lines = [...p.lines, ...p.furniture].sort((a, b) => a.y - b.y || a.x0 - b.x0)
      p.furniture = []
    }

  // ---- style roles ----
  const stats = new Map<string, { lines: PLine[]; chars: number; size: number; bold: boolean }>()
  for (const p of pages)
    for (const l of p.lines) {
      const s = stats.get(l.key) ?? { lines: [], chars: 0, size: l.size, bold: /Bold/.test(l.key) }
      s.lines.push(l)
      s.chars += l.text.length
      stats.set(l.key, s)
    }
  const bodyKey = [...stats].sort((a, b) => b[1].chars - a[1].chars)[0]?.[0] ?? ''
  const bodySize = stats.get(bodyKey)?.size ?? 10
  const imageLines = new Set<PLine>()
  for (const p of pages)
    for (const l of p.lines) if (p.images.some((im) => l.y >= im.y1 - 4 && l.y - im.y1 < 30 && l.x0 < im.x1 && l.x1 > im.x0)) imageLines.add(l)
  const infos: PdfStyleInfo[] = []
  for (const [key, s] of stats) {
    const share = (f: (l: PLine) => boolean) => s.lines.filter(f).length / s.lines.length
    const avg = s.chars / s.lines.length
    const r = s.size / bodySize
    let role: PdfRole
    let reason: string
    let unsure = false
    if (key === bodyKey) (role = 'body'), (reason = 'most text is set in this style')
    else if (r >= 3 && share((l) => /^\d{1,3}$/.test(l.text.trim())) >= 0.8) (role = 'chapter-number'), (reason = 'very large number')
    else if (r >= 2.5 && avg <= 2) (role = 'dropcap'), (reason = 'very large single letter')
    else if (r >= 1.6 && avg < 70) (role = 'title'), (reason = 'large short lines')
    else if (s.bold && r >= 1.05 && avg < 80) (role = 'subhead'), (reason = 'bold, larger than body text')
    else if (r <= 0.88 && (share((l) => l.marker) >= 0.15 || share((l) => imageLines.has(l)) >= 0.3)) (role = 'caption'), (reason = 'small text next to pictures')
    else if (opts.structure !== false && share((l) => !!l.sc) >= 0.7 && avg < 90 && s.lines.length >= 2) (role = 'subhead2'), (reason = 'short lines in small caps'), (unsure = s.lines.length < 4)
    else if (s.bold && avg < 60) (role = 'subhead2'), (reason = 'bold short lines'), (unsure = s.lines.length < 4)
    else (role = 'text'), (reason = 'paragraph text in another style'), (unsure = s.lines.length < 4)
    if (saved[key]) (role = saved[key]), (reason = 'from saved publisher profile'), (unsure = false)
    infos.push({ key, count: s.lines.length, samples: s.lines.slice(0, 3).map((l) => l.text.slice(0, 120)), role, unsure, reason })
  }
  infos.sort((a, b) => b.count - a.count)

  // ---- the printed contents: where each part and chapter starts, and what its heading looks like ----
  // Font sizes alone cannot tell a chapter label ("Capítulo 1", 15pt) from a subhead. The contents page names every
  // chapter: the lines that match it in the body show which font styles are chapter labels and titles.
  const contents = opts.structure === false ? undefined : readContents(pages, textSize)
  if (contents) {
    const all = matchHeadings(contents, pages, numbers, (l) => l.key === bodyKey)
    const found = all.filter((m) => m.entry.level !== 2)
    // subsections listed in the contents are subheads inside the chapters
    for (const m of all.filter((x) => x.entry.level === 2)) for (const l of m.lines) l.forced = 'subhead'
    // …and each matched line itself is a chapter label or title, even where its font style is shared with other text
    for (const m of found) {
      const last = m.lines[m.lines.length - 1].key
      for (const l of m.lines) l.forced = l.key !== last && m.lines.length > 1 ? 'chapter-number' : 'title'
    }
    // lists of exercises and the like: their entries name subheads inside the chapters
    for (const list of readLists(pages, textSize, Math.max(...contents.pages))) {
      for (const m of matchHeadings(list, pages, numbers, (l) => l.key === bodyKey)) {
        m.lines.forEach((l, k) => {
          if (l.forced) return
          l.forced = 'subhead2'
          if (k === 0) l.replaceWith = m.entry.text
          else l.skip = true
        })
      }
    }
  }
  // ---- every signal votes on every style (structure/score.ts); the first-match role above is one weak vote ----
  const canonOf: Record<PdfRole, Canon> = { body: 'p', text: 'p', 'chapter-number': 'chapter-label', title: 'chapter-title', subhead: 'h2', subhead2: 'h3', caption: 'caption', dropcap: 'dropcap', drop: 'drop' }
  const pdfRole = (c: Canon, key: string): PdfRole =>
    c === 'p' ? (key === bodyKey ? 'body' : 'text')
    : c === 'chapter-label' || c === 'part-label' ? 'chapter-number'
    : c === 'chapter-title' || c === 'part-title' || c === 'section-title' ? 'title'
    : c === 'h2' ? 'subhead' : c === 'h3' || c === 'h4' || c === 'h5' ? 'subhead2'
    : c === 'caption' || c === 'dropcap' || c === 'drop' ? c : 'text'
  const feats = pdfFeatures(pages, numbers, { bodyKey, bodySize, imageLines })
  // the space above each line (the line above it that overlaps it in x), and the book's line spacing from the body text
  const gapAbove = new Map<PLine, number>()
  const bodyGaps: number[] = []
  for (const p of pages) {
    const sorted = [...p.lines].sort((a, b) => a.y - b.y)
    sorted.forEach((l, i) => {
      for (let j = i - 1; j >= 0; j--) {
        const q = sorted[j]
        if (Math.min(q.x1, l.x1) - Math.max(q.x0, l.x0) <= 0) continue
        gapAbove.set(l, l.y - q.y)
        if (l.key === bodyKey && q.key === bodyKey && l.y - q.y < bodySize * 2) bodyGaps.push(l.y - q.y)
        break
      }
    })
  }
  const leadEst = bodyGaps.sort((a, b) => a - b)[Math.floor(bodyGaps.length / 2)] ?? bodySize * 1.2
  const bodyFamily = family(stats.get(bodyKey)?.lines[0]?.font ?? '')
  const statsOf = new Map<string, StyleStats>()
  for (const info of infos) {
    const ls = stats.get(info.key)!.lines
    const avg = stats.get(info.key)!.chars / ls.length
    // short lines in capitals, a little larger than the text ("DOCTOR EXPERIENCE" in a medium-weight sans) are headings whatever the font weight is called
    const capsLine = (l: PLine) => { const t = l.text.replace(/[^\p{L}]/gu, ''); return t.length >= 4 && t === t.toLocaleUpperCase() }
    const look = info.key !== bodyKey && ((opts.structure !== false && ls.filter((l) => !!l.sc).length / ls.length >= 0.7 && avg < 90 && ls.length >= 2) || (/Bold/.test(info.key) && avg < 60)
      || (ls.length >= 3 && avg < 60 && ls.filter(capsLine).length / ls.length >= 0.8 && ls[0].size >= bodySize * 1.05)
      // a face of its own (not the body's family), only ever short single lines that end no sentence, with more than a line and a half of space above:
      // a subhead even when it is no bigger and no bolder than the text ("Antiviral" in a medium-weight sans)
      || (opts.structure !== false && ls.length >= 3 && avg < 60 && family(ls[0].font) !== bodyFamily && ls.filter((l) => !/[.!?…]["”’)]*$/.test(l.text.trim()) && (gapAbove.get(l) ?? 0) > leadEst * 1.45).length / ls.length >= 0.8
        && ls.filter((l) => ls.some((m) => m !== l && m.page === l.page && m.y > l.y && m.y - l.y < leadEst * 1.45)).length <= ls.length * 0.1))
    statsOf.set(info.key, styleStats(info.key, ls.map((l) => Object.assign(feats.get(l)!, { headingLook: look }))))
  }
  const scoreCtx = {
    bodyKey, pairs: new Map<string, Canon>(), chapters: Math.max(6, contents?.entries.filter((e) => e.level === 1).length ?? 0),
    fallback: new Map(infos.map((i) => [i.key, { role: canonOf[i.role], reason: i.reason }] as const)),
  }
  for (const info of infos) {
    const ev = saved[info.key] ? [evidence<Canon>('saved', canonOf[saved[info.key]], 'saved decision for this style')] : scoreStyle(statsOf.get(info.key)!, scoreCtx)
    const dec = decide(ev)
    if (!saved[info.key]) {
      info.role = pdfRole(dec.role, info.key)
      info.reason = ev.filter((e) => e.role === dec.role && e.signal !== 'fallback').sort((a, b) => b.weight - a.weight).map((e) => e.note).join('; ') || info.reason
    }
    info.unsure = saved[info.key] ? false : dec.action === 'blocked'
    info.action = saved[info.key] ? 'silent' : dec.action
    info.confidence = saved[info.key] ? 1 : dec.confidence
    info.evidence = ev
  }
  const roleOf = new Map(infos.map((i) => [i.key, i.role]))

  // ---- body metrics: line spacing and paragraph indent ----
  const diffs: number[] = []
  const offs = new Map<number, number>()
  for (const p of pages) {
    const body = p.lines.filter((l) => l.key === bodyKey)
    const starts = columnStarts(body)
    for (const l of p.lines) l.col = columnOf(starts, l.x0)
    const byCol = new Map<number, PLine[]>()
    for (const l of body) byCol.set(l.col, [...(byCol.get(l.col) ?? []), l])
    for (const ls of byCol.values()) {
      ls.sort((a, b) => a.y - b.y)
      for (let i = 1; i < ls.length; i++) diffs.push(Math.round((ls[i].base - ls[i - 1].base) * 2) / 2)
      for (const l of ls) {
        const o = Math.round(l.x0 - l.col)
        if (o > 2 && o < 40) offs.set(o, (offs.get(o) ?? 0) + 1)
      }
    }
  }
  const mode = (xs: number[]) => {
    const m = new Map<number, number>()
    for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1)
    return [...m].sort((a, b) => b[1] - a[1])[0]?.[0]
  }
  const lead = mode(diffs.filter((d) => d > bodySize * 0.9 && d < bodySize * 2)) ?? bodySize * 1.3
  const step = [...offs].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 12

  // ---- front matter: pages before the first real section ----
  const tocSet = new Set(contents?.pages ?? [])
  const isSectionStart = (l: PLine) =>
    roleOf.get(l.key) === 'chapter-number' ||
    ((roleOf.get(l.key) === 'title' || roleOf.get(l.key) === 'subhead') && !!sectionTypeOf(titleCase(l.text)))
  const styledStart = pages.findIndex((p) => !tocSet.has(p.index) && p.lines.some(isSectionStart))
  const wordsOf = (p: { lines: PLine[] }) => p.lines.reduce((n, l) => n + (l.text.trim() ? l.text.trim().split(/\s+/).length : 0), 0)
  // no display-type opener (an edited volume sets "INTRODUCCIÓN" in the body face): the short pages
  // before the printed contents are the half-title and the title, not a back-matter section
  let front: number[]
  // the first heading the printed contents names ends the front matter too, whatever its font style says (an opener set in a
  // face the style rules do not read as a heading must not push the whole book into the front matter)
  const forcedAt = contents ? pages.findIndex((p) => !tocSet.has(p.index) && p.lines.some((l) => l.forced === 'title' || l.forced === 'chapter-number')) : -1
  const frontEnd = styledStart >= 0 && forcedAt >= 0 ? Math.min(styledStart, forcedAt) : styledStart >= 0 ? styledStart : -1
  if (frontEnd >= 0) front = pages.slice(0, frontEnd).map((p) => p.index).filter((i) => !tocSet.has(i))
  else if (contents) {
    const forced = forcedAt
    const cut = forced >= 0 ? forced : contents.pages[0]
    front = pages.slice(0, cut).filter((p) => !tocSet.has(p.index) && wordsOf(p) < 80).map((p) => p.index)
  } else front = []

  // ---- imprint: the column holding ISBN + copyright wording ----
  let imprintPage: number | undefined
  // the page that reads most like a copyright page (first 8 / last 4 pages) is the imprint, whatever its layout
  const picked = pickImprintPage(pages.map((p) => p.lines.map((l) => l.text)))
  if (picked >= 0) {
    const p = pages[picked]
    imprintPage = p.index
    const starts = columnStarts(p.lines)
    // the imprint column is the imprint; on a front page of small print the rest of the small print (a QR-code blurb off to the side) goes
    // with it. A page at the back shares its space with other text, so only the column that reads like an imprint counts there.
    const cols = starts.map((s) => p.lines.filter((l) => columnOf(starts, l.x0) === s))
    const mine = cols.filter((col) => imprintScore(col.map((l) => l.text)) >= 3)
    const small = mine.length ? Math.max(...mine.flat().map((l) => l.size)) : 0
    for (const col of cols) {
      const quiet = picked < 8 && !p.lines.some((l) => l.size > bodySize * 1.25) && col.every((l) => Math.abs(l.size - small) < 0.6)
      if (mine.includes(col) || quiet) col.forEach((l) => (l.imprint = true))
    }
  }
  for (const p of picked >= 0 ? [] : pages) {
    const starts = columnStarts(p.lines)
    for (const s of starts) {
      const col = p.lines.filter((l) => columnOf(starts, l.x0) === s)
      const txt = col.map((l) => l.text).join('\n')
      if (ISBN_LINE.test(txt) && /©|all rights reserved|first published|british library|copyright/i.test(txt)) {
        col.forEach((l) => (l.imprint = true))
        imprintPage = p.index
      }
    }
  }

  // no ISBN printed (the e-book has its own): a front page full of imprint wording is still the copyright page
  if (imprintPage === undefined && opts.structure !== false) {
    const IMPRINT_LINE = /©|\(c\)\s*\d{4}|\bedici[óo]n\b|\bedition\b|\bauflage\b|first published|dep[óo]sito legal|printed in|impreso en|gedruckt|todos los derechos|all rights reserved|derechos reservados|t[íi]tulo original|original title|traducci[óo]n|translated by|^www\.|copyright/i
    for (const p of pages.slice(0, 16)) {
      const hits = p.lines.filter((l) => IMPRINT_LINE.test(l.text)).length
      if (hits >= 3 && hits >= p.lines.length * 0.3) {
        p.lines.forEach((l) => (l.imprint = true))
        imprintPage = p.index
        break
      }
    }
  }

  // ---- metadata guesses ----
  // hyphen look-alikes (U+2010/2011 in "978‑989‑785‑502‑3") read as hyphens, so the ISBN and the dates are found
  const imprint = imprintPage !== undefined ? pages[imprintPage].lines.filter((l) => l.imprint).map((l) => normaliseIsbnChars(l.text)) : []
  const publisher = imprintPublisher(imprint)
  const year = imprint.join(' ').match(/\b(19|20)\d{2}\b/)?.[0] ?? String(new Date().getFullYear())
  // the print ISBN keeps the separators it is printed with (the e-ISBN is written in the same style, epub/imprint.ts formatLike)
  const isbns = readIsbns(imprint)
  const printIsbn = isbns.print || (imprint.join('\n').match(/i\.?\s?s\.?\s?b\.?\s?n[^\d]*([\d][\d -]{9,16}[\dxX])/i)?.[1] ?? '').trim()
  const info = await doc.getMetadata().catch(() => null)
  // the language the PDF declares can be wrong or missing: the book's own text decides (a region tag is kept when it agrees)
  const declared = (info?.info?.Language as string | undefined)?.replace(/_/g, '-').trim()
  const bodyText = pages.flatMap((p) => p.lines.map((l) => l.text)).join(' ')
  const language = languageFromBook(declared, bodyText)
  const fm = readFront(
    front.filter((i) => i !== imprintPage).map((i) => pages[i]).filter((p) => p.lines.length),
    imprint, { title: String(info?.info?.Title ?? '').trim(), author: String(info?.info?.Author ?? '').trim() }, titleCase, language.slice(0, 2),
  )
  const { author, subtitle } = fm
  const meta: BookMeta = {
    title: fm.title,
    subtitle,
    authors: titleCase(author),
    publisher,
    language,
    eisbn: isbns.eisbn,
    printIsbn,
    rights: author ? `Copyright © ${titleCase(author)} ${year}` : '',
    certifiedBy: '',
    conformsTo: '',
  }

  // brand colour: the most used strong fill colour (headings in the reference use it too)
  const colours = new Map<string, number>()
  for (const p of pages)
    for (const f of p.fills) {
      const area = (f.x1 - f.x0) * (f.y1 - f.y0)
      if (area > p.width * p.height * 0.6) continue
      const [r, g, b] = [1, 3, 5].map((i) => parseInt(f.color.slice(i, i + 2), 16))
      if (Math.max(r, g, b) - Math.min(r, g, b) < 20 || Math.min(r, g, b) > 200) continue // greys and near-whites
      colours.set(f.color, (colours.get(f.color) ?? 0) + area)
    }
  const brand = [...colours].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '#333333'

  const notes = pdfNotes(pages.map((p, i) => ({ height: p.height, lines: p.lines, label: String(numbers[i]) })), bodySize)
  // a spread read as two pages is printed with the number of its left page
  const pageEv = bookEvidence(evPages, (i) => String(numbers[raw.findIndex((p) => p.src === i)] ?? i + 1))
  return { pdfjs, doc, pages, numbers, labels: pageLabels(numbers), styles: infos, meta, front, brand, bodyKey, bodySize, lead, step, imprintPage, titlePage: fm.titlePage, halfTitle: fm.halfTitle, contents, notes, evidence: pageEv, lock: lockOfBook(pageEv, evPages) }
}

/** The publisher the imprint names. A credit line ("Coordenação editorial: Maria José Batista", "Editor: …") names a person, not the
 *  house; the house is a line with a publishing word, or the company in the copyright line ("© Autora e Gradiva Publicações, S. A., 2026"). */
export function imprintPublisher(imprint: string[]): string {
  const HOUSE = /\b(press|publishing|publishers?|books|verlag|editorial|ediciones|éditions|editions|edições|edicoes|publicações|publicacoes|editora|editores|edizioni|editore|uitgeverij|förlag|forlag|wydawnictwo)\b/iu
  const LABELLED = /^\s*([^:]{1,40}):\s*\S/u
  const HOUSE_LABEL = /^(publisher|published by|publicado por|editado por|editorial|editora|verlag|éditeur|editeur|editore|uitgever)$/iu
  const tidy = (t: string) => t.replace(/^\s*(?:copyright\s*)?(?:©|\(c\))\s*/iu, '').replace(/^(?:1[5-9]|20)\d{2}\s*(?:by\s+)?/iu, '').replace(/,?\s*\b(?:1[5-9]|20)\d{2}\b.*$/u, '')
    .replace(/^(?:(?:o|a|el|la|il|der|die|the|l[’'])\s*)?(?:autor[a]?|author|auteur|autore|autrice|autorin)\s+(?:e|and|et|und|y|ed)\s+/iu, '')
    .replace(/,?\s*\b(?:s\.\s?a\.|s\.\s?l\.|lda\.?|ltd\.?|ltda\.?|gmbh|inc\.?|llc|s\.\s?r\.\s?l\.|plc)\s*$/iu, '').replace(/[\s,;.]+$/u, '').trim()
  for (const raw of imprint) {
    const t = raw.trim()
    const lab = t.match(LABELLED)
    if (lab && HOUSE_LABEL.test(lab[1].trim())) return tidy(t.slice(t.indexOf(':') + 1))
  }
  for (const raw of imprint) {
    const t = raw.trim()
    const lab = t.match(LABELLED)
    if (lab && !/^(?:copyright|©)/iu.test(t)) continue // "Coordenação editorial: …" is a credit
    if (!/\s/.test(t) || /@|www\.|https?:/iu.test(t)) continue // a web address or a social handle ("gradiva.publicacoes")
    if (HOUSE.test(t) && t.length < 80) {
      const v = tidy(t)
      if (v && v.length < 60) return v
    }
  }
  return ''
}
