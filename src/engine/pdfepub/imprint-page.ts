import { ISBN_LINE, normaliseIsbnChars } from '../epub/imprint.ts'

// =============================================================================================
// Print PDF → EPUB: which page is the imprint (copyright) page, and the ISBNs it prints.
// A page is scored on what it says, not on one fixed pair of words, so a copyright page that
// prints "ISBN 979-… (ebook)" with the rights text below, or one with no ISBN at all, is found.
// =============================================================================================

const ISBN_NO = /(?<![\d-])97[89][\d -]{9,15}\d(?![\d-])|(?<![\d-])\d[\d -]{8,14}[\dxX](?![\d-])/g
const SIGNALS: [RegExp, number][] = [
  [/©|\(c\)\s*\d{4}|\bcopyright\b/i, 2],
  [/all rights reserved|alle rechte vorbehalten|todos los derechos|tous droits r[ée]serv/i, 2],
  [ISBN_LINE, 2],
  [/\bisbn\b[^\d]*97[89]|(?<![\d-])97[89][\d -]{10,14}\d/i, 1],
  [/library of congress|cataloguing[- ]in[- ]publication|cataloging[- ]in[- ]publication|british library|\bCIP\b|deutsche nationalbibliothek/i, 2],
  [/printed (in|and bound|by)|impreso en|gedruckt|imprim[ée] en/i, 1],
  [/first (published|edition|printing)|primera edici[óo]n|erstausgabe|\bpublished by\b/i, 1],
  [/\b(?:19|20)\d{2}\b.*\b(?:press|publish|books|verlag|editorial|ediciones|éditions)\b|\b(?:press|publish|books|verlag|editorial|ediciones|éditions)\b/i, 1],
  [/\b[A-Z]{2}\s+\d{5}\b|\bP\.?O\.? Box\b|\bwww\.[\w.-]+\.\w+|\bStreet\b|\bRoad\b|\bAvenue\b/, 1],
]

/** How much a page's text reads like an imprint: each kind of signal counts once, however often it is repeated. */
export function imprintScore(lines: string[]): number {
  const text = lines.map(normaliseIsbnChars).join('\n')
  return SIGNALS.reduce((n, [re, w]) => n + (re.test(text) ? w : 0), 0)
}

/** The best imprint page among the first `head` and last `tail` pages (page texts, in order): its index, or -1 when none scores `min`. */
export function pickImprintPage(pages: string[][], head = 8, tail = 4, min = 5): number {
  let best = -1
  let top = min - 1
  pages.forEach((p, i) => {
    if (i >= head && i < pages.length - tail) return
    const s = imprintScore(p)
    // an earlier page wins a tie: the copyright page is on the back of the title page, not in the advertisements at the end
    if (s > top) (top = s), (best = i)
  })
  return best
}

const EBOOK = /\be-?\s?book\b|\be-?isbn\b|\bepub\b|\bdigital\b|\belectronic\b|\bkindle\b|\bpdf\b/i
const PRINT = /\bprint\b|\bpaper ?back\b|\bhard ?(back|cover)\b|\bpbk\b|\bhbk\b|\bsoft ?cover\b|\bcloth\b|\bgebunden\b|\btapa (dura|blanda)\b|\bbroch/i

/** Print and e-book ISBN as printed (same separators), told apart by the words round each number; one unlabelled number is the print one. */
export function readIsbns(lines: string[]): { print: string; eisbn: string } {
  const found: { no: string; ebook: boolean; print: boolean }[] = []
  const norm = lines.map(normaliseIsbnChars)
  norm.forEach((l, i) => {
    // the label may sit on the line above ("E-book ISBN" / "979-…")
    const ctx = `${/\bisbn\b[^\d]*$/i.test(norm[i - 1] ?? '') || EBOOK.test(norm[i - 1] ?? '') || PRINT.test(norm[i - 1] ?? '') ? norm[i - 1] : ''} ${l}`
    const hasLabel = ISBN_LINE.test(ctx)
    for (const m of l.matchAll(ISBN_NO)) {
      const digits = m[0].replace(/[^\dxX]/g, '')
      if (!(digits.length === 13 || (digits.length === 10 && hasLabel))) continue
      if (digits.length === 13 && !/^97[89]/.test(digits)) continue
      if (!hasLabel && digits.length !== 13) continue
      const near = l.slice(Math.max(0, (m.index ?? 0) - 24), (m.index ?? 0) + m[0].length + 24)
      found.push({ no: m[0].trim(), ebook: EBOOK.test(near) || (!PRINT.test(near) && EBOOK.test(ctx)), print: PRINT.test(near) })
    }
  })
  const eisbn = found.find((f) => f.ebook && !f.print)?.no ?? ''
  const print = found.find((f) => f.print && !f.ebook)?.no ?? found.find((f) => !f.ebook)?.no ?? ''
  return { print, eisbn }
}
