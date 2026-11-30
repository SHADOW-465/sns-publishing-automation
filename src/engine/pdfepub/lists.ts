// =============================================================================================
// Print PDF → EPUB: a run of short lines set one under the other is a poem or a list. A poem is ragged prose-like lines in the body
// face; a list is names or terms: bullets or numbers, "Term: meaning", every word capitalised ("Linden Flower"), a Latin name in
// brackets, columns split by tabs, or one or two words a line. Lists become list items, never verse.
// =============================================================================================

interface Ln {
  text: string
  size: number
  runs?: { x0: number; x1: number }[]
}

const SMALL = /^(?:a|an|and|as|at|by|de|del|der|die|el|et|for|in|la|le|los|of|on|or|the|to|und|with|y)$/i
const MARK = /^\s*(?:[•▪●◦■·–—-]\s*\S|\(?\d{1,3}[.)]\s+\S|\(?[a-z][.)]\s+\S)/
const words = (t: string) => t.trim().split(/\s+/).filter(Boolean)

/** Every word that carries meaning starts with a capital: "Black Currant", "Calcium, Vitamins D and K2", "Goldenrod (poor transition from Th1 to Th2)" does not count the bracket. */
const titleCased = (t: string) => {
  const ws = words(t.replace(/\([^)]*\)/g, ' ')).filter((w) => /\p{L}/u.test(w) && !SMALL.test(w.replace(/[^\p{L}]/gu, '')))
  return ws.length > 0 && ws.every((w) => /^[\p{Lu}\d]/u.test(w.replace(/^[(“"‘']+/u, '')))
}

/** Is this run of short lines a list (names, terms, bullets, columns) rather than a poem? */
export function looksLikeList(run: Ln[]): boolean {
  if (run.length < 2) return false
  const share = (f: (l: Ln) => boolean) => run.filter(f).length / run.length
  if (share((l) => MARK.test(l.text)) >= 0.6) return true
  if (share((l) => /\S:\s+\S/.test(l.text)) >= 0.5) return true
  // columns: two pieces of text on one line with a wide gap between them
  if (share((l) => !!l.runs && l.runs.some((r, i) => i > 0 && r.x0 - l.runs![i - 1].x1 > l.size * 1.5)) >= 0.5) return true
  if (share((l) => /\)$/.test(l.text.trim()) && /\p{L}\s*\(/u.test(l.text)) >= 0.6) return true
  // index entries: a term, then page numbers ("mRNA vaccines, 183–84, 186, 208")
  if (share((l) => /\p{L}.*,\s*\d+(?:[–-]\d+)?(?:,\s*\d+(?:[–-]\d+)?)*$/u.test(l.text.trim())) >= 0.6) return true
  // names and terms: no sentence punctuation at the line ends, every line capitalised word by word, or only a word or two
  const open = share((l) => !/[.,;!?]$/.test(l.text.trim()))
  if (share((l) => titleCased(l.text)) >= 0.7 && open >= 0.5) return true
  if (share((l) => words(l.text).length <= 2) >= 0.8) return true
  return false
}

/** The lines of a run that really set the list: the common style and left edge. The tail of the paragraph above ("ness, heat, …") or a bold label below ("Th1 Deficiency:") are not items. */
export function listCore<T extends { x0: number; key: string }>(run: T[]): T[] {
  const top = <K>(xs: K[]) => {
    const m = new Map<K, number>()
    for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1)
    return [...m.entries()].sort((a, b) => b[1] - a[1])[0]?.[0]
  }
  const key = top(run.map((l) => l.key))
  const x0 = top(run.filter((l) => l.key === key).map((l) => Math.round(l.x0 / 3)))
  return run.filter((l) => l.key === key && Math.round(l.x0 / 3) === x0)
}
