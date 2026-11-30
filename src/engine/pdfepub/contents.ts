import type { PLine } from './analyze.ts'
import { sectionTypeOf } from '../epub/locale.ts'

// =============================================================================================
// The printed contents page is the book's own table of parts and chapters. Reading it tells the
// tool where every chapter starts, what its heading looks like (which fonts are chapter labels and
// titles) and how the e-book's contents page must be laid out — for any book, whatever the fonts.
// The same reader serves the "list of exercises" style pages (entries, some under a label).
// =============================================================================================

export interface ContentsEntry {
  /** "Capítulo 5. Cómo expresar tu Yo Auténtico a todas horas" (leaders and page number removed) */
  text: string
  /** printed page the entry points to; parts and labels have none */
  page?: number
  /** printed page string as shown on the contents page (e.g. "10" or "ix") */
  rawPage?: string
  /** lone chapter number printed on a line above this entry (e.g. "1") */
  numLine?: PLine
  /** subtitle lines printed below this entry (e.g. italic subtitle under title) */
  subLines?: PLine[]
  /** part = a centred heading without page ("Segunda parte"); label = a line without page that heads the entries under it ("Capítulo 3") */
  kind: 'entry' | 'part' | 'label'
  /** the lines of the contents page that make up the entry */
  lines: PLine[]
  /** the page (PDF page index) the entry sits on */
  on: number
  /** 2 = a subsection listed under a chapter (set in from the chapter entries) */
  level?: 1 | 2
}

export interface Contents {
  /** PDF page indexes of the contents pages */
  pages: number[]
  entries: ContentsEntry[]
  /** true when the printed contents page is centred rather than left-aligned */
  centred?: boolean
}

export const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]+/gu, '')
const ROMAN = /^[ivxlcdm]{1,7}$/i
/** a page reference at the end of a row: after leaders, dots or spaces */
const REF = /(?:[.·…]{2,}|\s|\t)\s*(\d{1,4}|[ivxlcdm]{1,7})\s*$/i
const LEADERS = /\s*[.·…_]{2,}\s*/g

export interface Row {
  lines: PLine[]
  base: number
  x0: number
  x1: number // right edge of the text, before the page number
  text: string
  page: number
  ref?: number | string
  centred: boolean
}

/** Rows of a page: lines on one baseline (title, leaders and page number are separate lines in the PDF). */
export function rowsOf(lines: PLine[], width: number, pageIdx: number): Row[] {
  const rows: Row[] = []
  for (const l of [...lines].sort((a, b) => a.base - b.base || a.x0 - b.x0)) {
    if (!l.text.trim()) continue
    const r = rows.find((x) => Math.abs(x.base - l.base) < Math.max(2, l.size * 0.3))
    if (r) r.lines.push(l)
    else rows.push({ lines: [l], base: l.base, x0: 0, x1: 0, text: '', page: pageIdx, centred: false })
  }
  for (const r of rows) {
    r.lines.sort((a, b) => a.x0 - b.x0)
    r.x0 = r.lines[0].x0
    r.x1 = r.lines[r.lines.length - 1].x1
    let text = r.lines.map((l) => l.text.trim()).join(' ').replace(LEADERS, ' ').replace(/\s+/g, ' ').trim()
    const m = text.match(REF)
    if (m && text.length > m[0].length) {
      const raw = m[1]
      // a page reference is the last thing on the row, at the right (or on a centred contents row, where short entries end near mid-page);
      // roman numerals only as roman pages (not "mix", "civil"…)
      const right = r.x1 > width * 0.6 || (r.x0 > width * 0.25 && r.x1 > width * 0.52 && !/^(chapter|part|cap[ií]tulo|parte|kapitel|teil|chapitre|partie|secci[oó]n|section)\b/i.test(text))
      if (/^\d+$/.test(raw) ? right : ROMAN.test(raw) && right && /[.·…\s]/.test(text.charAt(text.length - raw.length - 1))) {
        r.ref = /^\d+$/.test(raw) ? Number(raw) : raw
        text = text.slice(0, text.length - m[0].length).replace(/[\s.·…]+$/, '').trim()
        // the text ends before the page number: its right edge is the line before the last one
        const body = r.lines.filter((l) => !/^[\d.·…\s]+$/.test(l.text) && !ROMAN.test(l.text.trim()))
        if (body.length) r.x1 = body[body.length - 1].x1
      }
    }
    r.text = text
  }
  // the page number alone on the next row, at the right edge ("Inflammation" / "10"): it belongs to the title above it
  for (let i = rows.length - 1; i > 0; i--) {
    const r = rows[i]
    const above = rows[i - 1]
    const lone = r.text.match(/^(\d{1,4})$/)
    if (lone && r.ref === undefined && above.ref === undefined && above.text.length > 2 && !/^\d+$/.test(above.text) && r.x0 > width * 0.7 && r.base - above.base < Math.max(r.lines[0].size, above.lines[0].size) * 2.2 && above.x1 < r.x0 - 3) {
      above.ref = Number(lone[1])
      above.lines.push(...r.lines)
      rows.splice(i, 1)
    }
  }
  // the text column of the page: number-less rows centred in it are part headings
  const ref = rows.filter((r) => r.ref !== undefined)
  if (ref.length >= 2) {
    const left = ref.map((r) => r.x0).sort((a, b) => a - b)[Math.floor(ref.length / 2)]
    const right = Math.max(...ref.map((r) => Math.max(...r.lines.map((l) => l.x1))))
    const w = right - left
    for (const r of rows) r.centred = r.ref === undefined && Math.abs((r.x0 + r.x1) / 2 - (left + right) / 2) < w * 0.05 && r.x0 > left + w * 0.06
  }
  return rows.sort((a, b) => a.base - b.base)
}

// "ÍNDICE" set larger than the text, or in capitals in the text size
const isTocHeading = (l: PLine, bodySize: number) => {
  const t = l.text.trim().replace(/\s+/g, ' ')
  return (l.size >= bodySize * 1.2 || (l.size >= bodySize * 0.95 && /\p{Lu}/u.test(t) && t === t.toLocaleUpperCase())) && sectionTypeOf(t) === 'toc'
}

/** Entries of one page's rows: wrapped titles joined, centred part headings and labels told apart. */
export function entriesOf(rows: Row[], pageIdx: number, skipLine?: (l: PLine) => boolean): ContentsEntry[] {
  const entries: ContentsEntry[] = []
  let buf: Row[] = []
  let pendingNum: PLine | undefined
  const mk = (rs: Row[], kind: ContentsEntry['kind'], page?: number, numLine?: PLine): ContentsEntry => {
    const lastRef = rs[rs.length - 1]?.ref
    return {
      text: rs.map((r) => r.text).join(' ').replace(/\s+/g, ' ').trim(),
      page,
      rawPage: kind === 'entry' && lastRef !== undefined ? String(lastRef) : undefined,
      numLine,
      kind,
      lines: rs.flatMap((r) => r.lines),
      on: pageIdx,
    }
  }
  const flushLoose = () => {
    // rows without a page number: a centred block is a part heading, a left one a label
    if (buf.length) entries.push(mk(buf, buf.every((r) => r.centred) ? 'part' : 'label'))
    buf = []
  }
  for (const r of rows) {
    if (skipLine && r.lines.every(skipLine)) {
      flushLoose()
      pendingNum = undefined
      continue
    }
    // a lone chapter number ("1", "10") sits above its entry: end any preceding subtitle block and hold the number for the next entry
    if (r.ref === undefined && r.lines.length === 1 && /^\d{1,3}\s*[•·]?$/.test(r.text)) {
      flushLoose()
      pendingNum = r.lines[0]
      continue
    }
    // a bare chapter label ("Capítulo 3") heads the entries under it: it is not the first line of the next entry
    if (buf.length === 1 && !buf[0].centred && sectionTypeOf(buf[0].text) === 'chapter' && buf[0].text.split(/\s+/).length <= 3) flushLoose()
    if (r.ref === undefined) {
      if (buf.length && buf[0].centred !== r.centred) flushLoose()
      buf.push(r)
      continue
    }
    // a wrapped title continues on an indented row in the same style; a row at the same left edge or a different style (italic subtitle -> upright title) starts its own entry
    const prevLine = buf[buf.length - 1]?.lines[0]
    const curLine = r.lines[0]
    const sameStyle = !!prevLine && !!curLine && Math.abs(prevLine.size - curLine.size) <= 0.6 && Boolean(prevLine.runs[0]?.italic) === Boolean(curLine.runs[0]?.italic)
    const takeNum = (firstRow: Row) => {
      const n = pendingNum && firstRow.base - pendingNum.base < Math.max(firstRow.lines[0].size, pendingNum.size) * 4 ? pendingNum : undefined
      pendingNum = undefined
      return n
    }
    if (buf.length && !buf[0].centred && sameStyle && r.x0 > buf[0].x0 + 3) {
      entries.push(mk([...buf, r], 'entry', typeof r.ref === 'number' ? r.ref : undefined, takeNum(buf[0])))
      buf = []
      continue
    }
    flushLoose()
    entries.push(mk([r], 'entry', typeof r.ref === 'number' ? r.ref : undefined, takeNum(r)))
  }
  flushLoose()
  return entries.filter((e) => e.text)
}

/** Find and read the printed contents (first pages of the book); undefined when there is none. */
export function readContents(pages: { index: number; width: number; lines: PLine[] }[], bodySize: number): Contents | undefined {
  const limit = Math.min(pages.length, 40)
  let first = -1
  for (let i = 0; i < limit; i++) {
    const rows = rowsOf(pages[i].lines, pages[i].width, i)
    if (pages[i].lines.some((l) => isTocHeading(l, bodySize)) && rows.filter((r) => r.ref !== undefined).length >= 3) {
      first = i
      break
    }
  }
  if (first < 0) return undefined
  const tocPages = [first]
  let lastRef = rowsOf(pages[first].lines, pages[first].width, first).map((r) => r.ref).filter((x): x is number => typeof x === 'number').pop()
  for (let i = first + 1; i < limit; i++) {
    const rows = rowsOf(pages[i].lines, pages[i].width, i)
    const withRef = rows.filter((r) => r.ref !== undefined).length
    // continuation pages: mostly rows that end in page numbers (plus centred part headings)
    const runningHead = pages[i].lines.some((l) => sectionTypeOf(l.text.trim().replace(/^\d+\s*|\s*\d+$/g, '')) === 'toc')
    // a centred contents page also has a chapter number and a subtitle row under every entry: the page numbers still rise from the page before
    const refs = rows.map((r) => r.ref).filter((x): x is number => typeof x === 'number')
    const rising = refs.length >= 3 && refs.every((n, k) => k === 0 || n >= refs[k - 1]) && refs[0] >= (lastRef ?? 0)
    if (withRef >= 3 && (withRef >= rows.filter((r) => !r.centred).length * 0.5 || runningHead || rising)) {
      tocPages.push(i)
      lastRef = refs[refs.length - 1] ?? lastRef
    }
    else break
  }
  const entries0 = tocPages.flatMap((pi) => entriesOf(rowsOf(pages[pi].lines, pages[pi].width, pi), pi, (l) => isTocHeading(l, bodySize) || sectionTypeOf(l.text.trim()) === 'toc'))
  // an edited volume: "1. Title that wraps / over lines" then "Author Name . . . 23". The title rows have no page number
  // and read as a label; the row with the number is the byline. The entry is the title, pointing at the byline's page.
  const entries: ContentsEntry[] = []
  for (let k = 0; k < entries0.length; k++) {
    const e = entries0[k]
    const n = entries0[k + 1]
    if (e.kind === 'label' && n?.kind === 'entry' && n.on === e.on && (e.lines.length >= 2 || /^\d{1,3}\.\s/.test(e.text)) && !sectionTypeOf(n.text) && Math.abs(n.lines[0].x0 - e.lines[0].x0) < 3) {
      entries.push({ ...n, text: e.text, lines: e.lines })
      k++
    } else entries.push(e)
  }
  // a contents page with two levels sets the second one in: its entries are subheads of the chapters, not sections of their own
  // (measured per page: left and right pages have different margins)
  const leftOf = new Map<number, number>()
  for (const pi of tocPages) {
    const xs = entries.filter((e) => e.kind === 'entry' && e.on === pi).map((e) => e.lines[0].x0).sort((a, b) => a - b)
    leftOf.set(pi, xs.length ? xs[Math.floor(xs.length * 0.1)] : 0)
  }
  // a contents page set on the middle of the page (every entry centred, so the left edges all differ) has one level: an indent means nothing there
  const centredOn = new Set<number>()
  for (const pi of tocPages) {
    const es = entries.filter((e) => e.kind === 'entry' && e.on === pi)
    const mids = es.map((e) => (e.lines[0].x0 + e.lines[0].x1) / 2)
    const lefts = es.map((e) => e.lines[0].x0)
    const spread = (xs: number[]) => (xs.length ? Math.max(...xs) - Math.min(...xs) : 0)
    if (es.length >= 4 && spread(mids) < 16 && spread(lefts) > 15 && spread(mids) < spread(lefts) * 0.5) centredOn.add(pi)
  }
  // fold subtitle rows (smaller or italic lines directly under an entry, not a part/section heading) into the entry's subLines
  const folded: ContentsEntry[] = []
  for (const e of entries) {
    const prev = folded[folded.length - 1]
    const sl = e.lines[0]
    const hl = prev?.lines[0]
    const subStyle = !!sl && !!hl && (sl.size < hl.size - 0.5 || (Boolean(sl.runs[0]?.italic) && !Boolean(hl.runs[0]?.italic)))
    if (prev && prev.kind === 'entry' && e.kind !== 'entry' && e.on === prev.on && !sectionTypeOf(e.text) && subStyle) {
      ;(prev.subLines ??= []).push(...e.lines)
    } else {
      folded.push(e)
    }
  }
  for (const e of folded) e.level = e.kind === 'entry' && !centredOn.has(e.on) && e.lines[0].x0 > (leftOf.get(e.on) ?? 0) + 8 && !sectionTypeOf(e.text) ? 2 : 1
  const centred = centredOn.size > 0 && centredOn.size >= tocPages.length / 2
  return folded.filter((e) => e.kind !== 'label').length >= 3 ? { pages: tocPages, entries: folded, centred } : undefined
}

/** "List of exercises / figures / tables" pages after the contents: entries with page numbers that name headings inside the chapters. */
export function readLists(pages: { index: number; width: number; lines: PLine[] }[], bodySize: number, after: number): Contents[] {
  const out: Contents[] = []
  const limit = Math.min(pages.length, 40)
  for (let i = after + 1; i < limit; i++) {
    const head = pages[i].lines.find((l) => l.size >= bodySize * 1.2 && sectionTypeOf(l.text.trim().replace(/\s+/g, ' ')) === 'list')
    if (!head) continue
    const rows = rowsOf(pages[i].lines, pages[i].width, i)
    if (rows.filter((r) => r.ref !== undefined).length < 2) continue
    const idx = [i]
    for (let j = i + 1; j < limit; j++) {
      const rj = rowsOf(pages[j].lines, pages[j].width, j)
      if (rj.filter((r) => r.ref !== undefined).length >= 2 && !pages[j].lines.some((l) => l.size >= bodySize * 1.2 && sectionTypeOf(l.text.trim()))) idx.push(j)
      else break
    }
    const entries = idx.flatMap((pi) => entriesOf(rowsOf(pages[pi].lines, pages[pi].width, pi), pi, (l) => l === head))
    out.push({ pages: idx, entries })
    i = idx[idx.length - 1]
  }
  return out
}

export interface HeadingMatch {
  entry: ContentsEntry
  /** the lines of the body page that make up the heading, first to last */
  lines: PLine[]
}

/** Match a printed contents entry to its section: printed page number first, then best title, preferring unused sections. */
export function matchContentsSection<T extends { type: string; number?: string; firstPage?: number }>(
  e: ContentsEntry,
  others: T[],
  titleText: (x: T) => string,
  taken: Set<T>,
  listMode = false,
): T | undefined {
  const n = norm(e.text)
  const titleOf = (x: T) => norm(titleText(x))
  const full = (x: T) => norm(`${x.number ?? ''}${titleText(x)}`)
  const pick = (cands: T[]) => cands.find((x) => !taken.has(x)) ?? cands[0]
  if (e.kind === 'part') {
    return pick(others.filter((x) => x.type === 'part' && (full(x) === n || (n.startsWith(norm(x.number ?? '#')) && (titleOf(x) === n.slice(norm(x.number ?? '').length) || !titleOf(x))))))
  }
  if (e.kind === 'label') {
    return pick(others.filter((x) => x.type === 'chapter' && x.number && norm(x.number) === n))
  }
  if (listMode) return undefined
  const byExact = (xs: T[]) => xs.filter((x) => full(x) === n || (titleOf(x).length > 3 && n === titleOf(x)))
  const byFuzzy = (xs: T[]) => {
    const starts = xs.filter((x) => x.type === 'chapter' && titleOf(x).length > 3 && titleOf(x).startsWith(n))
    const ends = xs.filter((x) => titleOf(x).length > 3 && n.endsWith(titleOf(x)) && !starts.includes(x))
    return [...starts, ...ends]
  }
  const unused = others.filter((x) => !taken.has(x))
  if (e.page !== undefined) {
    const onPage = others.filter((x) => x.firstPage === e.page && x.type !== 'part')
    const onPageUnused = onPage.filter((x) => !taken.has(x))
    const hit = byExact(onPageUnused)[0] ?? byFuzzy(onPageUnused)[0] ?? onPageUnused[0]
    if (hit) return hit
  }
  const hitUnused = byExact(unused)[0] ?? byFuzzy(unused)[0]
  if (hitUnused) return hitUnused
  if (e.page !== undefined) {
    const onPage = others.filter((x) => x.firstPage === e.page && x.type !== 'part')
    const hit = byExact(onPage)[0] ?? byFuzzy(onPage)[0] ?? onPage[0]
    if (hit) return hit
  }
  return byExact(others)[0] ?? byFuzzy(others)[0]
}

/** Find each entry's heading in the body: the lines on (or right after) its printed page whose text, joined, is the entry. */
export function matchHeadings(
  c: Contents, pages: { index: number; lines: PLine[]; width: number; height: number }[], numbers: number[], isBody: (l: PLine) => boolean,
): HeadingMatch[] {
  const out: HeadingMatch[] = []
  const skip = new Set(c.pages)
  let searchFrom = Math.max(...c.pages) + 1
  for (const e of c.entries) {
    if (e.kind === 'label') continue
    const want = norm(e.text)
    if (!want) continue
    // candidate pages: the printed page (and its neighbours), or, for parts without a page, everything from the last match on
    let cand: number[] = []
    if (e.page !== undefined) {
      const at = numbers.findIndex((n, i) => n === e.page && !skip.has(i) && i >= searchFrom - 3)
      // printed numbers worked out from the folios can be a few pages off in the front of the book (unnumbered openers, split spreads)
      if (at >= 0) cand = [at, at + 1, at - 1, at + 2, at - 2, at + 3, at - 3].filter((x) => x >= searchFrom - 3 && !skip.has(x))
    }
    if (!cand.length) cand = pages.map((_, i) => i).filter((i) => i >= searchFrom && !skip.has(i))
    let hit: HeadingMatch | undefined
    // not on (or near) the printed page: the page numbers drifted (pages added by split spreads): look on from the last match
    const later = pages.map((_, i) => i).filter((i) => i >= searchFrom && i < searchFrom + 120 && !skip.has(i) && !cand.includes(i))
    // (only for titles in capitals of the text face: a styled heading far from its page is some other line)
    for (const pi of e.page !== undefined ? [...cand, ...later] : cand) {
      const far = !cand.includes(pi)
      const ls = (pages[pi]?.lines ?? []).filter((l) => l.text.trim()).sort((a, b) => a.y - b.y || a.x0 - b.x0)
      for (let i = 0; i < ls.length && !hit; i++) {
        let acc = ''
        const got: PLine[] = []
        for (let j = i; j < ls.length && j < i + 10; j++) {
          acc += norm(ls[j].text)
          got.push(ls[j])
          if (acc.length > want.length || !want.startsWith(acc)) {
            // the contents ran the byline into the title ("… en México Joaquín García"): the capitals at the top of the page are the title
            const caps = (l: PLine) => /\p{Lu}/u.test(l.text) && l.text === l.text.toLocaleUpperCase()
            const prev: PLine[] = []
            for (const l of got) if (caps(l)) prev.push(l); else break
            const a0 = prev.map((l) => norm(l.text)).join('')
            if (prev.length && i <= 2 && a0.length >= want.length * 0.5 && want.startsWith(a0) && prev.every((l) => /\p{Lu}/u.test(l.text) && l.text === l.text.toLocaleUpperCase())) hit = { entry: e, lines: prev }
            break
          }
          if (acc === want || (acc.length >= want.length * 0.9 && want.startsWith(acc))) {
            // a heading is not set in the body font
            // …unless it is set in capitals at the top of its page (a chapter title in the text face, all caps: dinamicas)
            const capsTop = i <= 2 && got.every((l) => /\p{Lu}/u.test(l.text) && l.text === l.text.toLocaleUpperCase())
            if (got.some((l) => !isBody(l)) || capsTop) hit = { entry: e, lines: [...got] }
            else if (i <= 2) {
              // the whole entry matched, byline included: the title is the run of capitals it starts with
              const prev: PLine[] = []
              for (const l of got) if (/\p{Lu}/u.test(l.text) && l.text === l.text.toLocaleUpperCase()) prev.push(l); else break
              if (prev.length && prev.map((l) => norm(l.text)).join('').length >= want.length * 0.5) hit = { entry: e, lines: prev }
            }
            break
          }
        }
      }
      if (hit && far && !hit.lines.every(isBody)) hit = undefined
      if (hit) {
        searchFrom = pi
        break
      }
    }
    if (hit) out.push(hit)
  }
  return out
}
