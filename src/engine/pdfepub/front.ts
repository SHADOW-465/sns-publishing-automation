import { COMPANY, CREDIT, FILEISH, NAME, NOT_A_NAME, nameCase, norm } from '../indesign/front.ts'
import { sectionTypeOf } from '../epub/locale.ts'
import { plausibleAuthor } from '../epub/names.ts'

// =============================================================================================
// Print PDF → EPUB: title, subtitle and author from the title page, the half-title and the cataloguing lines of the imprint.
// The title is the biggest type on the title page; the author is a person line that the imprint confirms ("The right of X to be
// identified", "Copyright © X", "Family, Given, 1950–") or that looks like a name. A printing line is never the author.
// =============================================================================================

export interface FrontLine {
  text: string
  size: number
  y: number
  /** left edge, when the page is read from a PDF: lines on one row read left to right */
  x0?: number
}
const sameRow = (a: FrontLine, b: FrontLine) => Math.min(a.y + a.size, b.y + b.size) - Math.max(a.y, b.y) > Math.min(a.size, b.size) * 0.5
/** top to bottom, and left to right within a row ("WITH" in 12 pt before "MATERIA MEDICA" in 18 pt on the same line) */
const readingOrder = (a: FrontLine, b: FrontLine) => (sameRow(a, b) && a.x0 !== undefined && b.x0 !== undefined ? a.x0 - b.x0 : a.y - b.y)
export interface FrontPage {
  index: number
  lines: FrontLine[]
}
export interface FrontRead {
  title: string
  subtitle: string
  author: string
  /** PDF page index of the full title page / of the half-title, when the PDF has them */
  titlePage?: number
  halfTitle?: number
}

const YEAR = String.raw`(?:1[5-9]|20)\d{2}`
const clean = (s: string) => s.replace(/\s+/g, ' ').replace(/[\s,;:.]+$/, '').trim()

const AUTHOR_LABEL = /^(?:autor(?:a|es|as|\(a\))?|author(?:s|\(s\))?|auteur(?:e|s)?|autore|autrice|verfasser(?:in)?|autorin)\s*:\s*(.+)$/iu
const TITLE_LABEL = /^(?:t[íi]tulo|title|titel|titre|titolo)\s*:\s*(.+)$/iu
/** The title a copyright page prints after a label ("Título: Sistemas Partidários: Reflexões…"); "Título original" (a translation's source) is not it. */
export function imprintTitle(lines: string[]): string {
  for (const t of lines) {
    const m = t.trim().match(TITLE_LABEL)
    if (m && m[1].trim().length > 2) return clean(m[1])
  }
  return ''
}

/** Names the imprint gives for the author, most reliable first. */
export function imprintAuthors(lines: string[]): string[] {
  const out: string[] = []
  const add = (s: string | undefined) => {
    const t = clean((s ?? '').replace(/^(?:by|text by|written by)\s+/i, '').replace(new RegExp(`\\s*\\b${YEAR}\\b.*$`), ''))
    if (t && plausibleAuthor(t) && !COMPANY.test(t) && !NOT_A_NAME.test(t) && !out.includes(t)) out.push(t)
  }
  const text = lines.map((l) => l.trim())
  // a labelled credit line ("Autor: Conceição Pequito Teixeira", "Author: …", "Auteur : …") names the author outright
  for (const t of text) add(t.match(AUTHOR_LABEL)?.[1])
  for (const t of text) add(t.match(/\bthe right of (.+?) to be identified/i)?.[1])
  for (const t of text) add(t.match(/^(?:copyright\s*)?(?:©|\(c\)|c(?=\s+\p{Lu}))\s*(?:(?:19|20)\d{2}\s*(?:by\s+)?)?(.+)$/iu)?.[1])
  // "Text and illustrations copyright © 2027 by Matthew Wood": the credit may follow words, and a year, and "by"
  for (const t of text) add(t.match(/\b(?:copyright|©)\s*(?:©\s*)?(?:(?:19|20)\d{2}\s*)?\bby\s+(.+)$/i)?.[1])
  // cataloguing record: "Poulton-Smith, Anthony, 1950–" → "Anthony Poulton-Smith"
  for (const t of text) {
    const m = t.match(/^(\p{Lu}[\p{L}'’-]+(?: \p{Lu}[\p{L}'’-]+)*),\s+(\p{Lu}[\p{L}.'’ -]*?),?\s+(?:b\.\s*|\()?(?:1[5-9]|20)\d{2}\s*[-–)]/u)
    if (m) add(`${m[2]} ${m[1]}`)
  }
  for (const t of text) add(t.match(/^(?:text|words|written) by (.+)$/i)?.[1])
  return out
}

/** "Anthony Poulton-Smith", "A. Autor and B. Autora": every part is a name. Returns the names joined with ", ", or '' */
function personLine(raw: string, lang: string): string {
  const t = clean(raw.replace(/^(?:by|von|par|por|di)\s+/i, ''))
  if (!t || !plausibleAuthor(t) || COMPANY.test(t) || CREDIT.test(t) || NOT_A_NAME.test(t) || FILEISH.test(t) || sectionTypeOf(t)) return ''
  // letters after the name ("Robert Dale Rogers, RH(AHG)", "Jane Doe, PhD") are credentials, not another person
  const credential = (p: string) => /\(|^(?:[\p{Lu}]{2,6}\.?|(?:[\p{Lu}]\.){2,4})(?:,|$)/u.test(p.trim()) && !/\p{Ll}/u.test(p.replace(/\([^)]*\)/g, ''))
  const parts = t.split(/\s*(?:,|&|\band\b|\by\b|\bund\b|\bet\b)\s*/i).filter((p) => !credential(p)).map((p) => nameCase(p.trim(), lang)).filter(Boolean)
  return parts.length && parts.length <= 4 && parts.every((p) => p.split(/\s+/).length <= 5 && NAME.test(p)) ? parts.join(', ') : ''
}

export function readFront(
  pages: FrontPage[], imprint: string[], fromFile: { title: string; author: string }, titleCase: (s: string) => string, lang = 'en',
): FrontRead {
  const evidence = imprintAuthors(imprint)
  const known = (t: string) => evidence.some((e) => norm(e) === norm(t) || (norm(t).length > 4 && norm(e).includes(norm(t))))
  const text = pages.filter((p) => p.lines.some((l) => l.text.trim()))

  const read = (p: FrontPage) => {
    const ls = p.lines.filter((l) => l.text.trim()).sort(readingOrder)
    const max = Math.max(...ls.map((l) => l.size))
    // the author: a line the imprint confirms, else the first line that reads as a person; the biggest type is the title, never the author
    const people = ls.filter((l) => l.size < max - 0.5 && !!personLine(l.text, lang))
    // (the author stands under a subtitle that is set in capitalised words, so with no confirmation the lowest person line wins)
    const person = people.find((l) => known(personLine(l.text, lang).split(', ')[0])) ?? people[people.length - 1]
    // several authors set as "Matthew Wood / with / Robert Rogers": person lines joined by a connector standing alone on its row are one block
    // (a "WITH" that shares its row with other type is part of the subtitle)
    const CONNECTOR = /^(?:with|and|&|y|und|et|mit|con|e)$/i
    const joint = (a: FrontLine, b: FrontLine) => ls.some((c) => CONNECTOR.test(c.text.trim()) && c.y > a.y && c.y < b.y && !ls.some((o) => o !== c && sameRow(o, c)))
    const byY = people.slice().sort((a, b) => a.y - b.y)
    const chain: FrontLine[] = []
    if (person) {
      let at = byY.indexOf(person)
      while (at > 0 && joint(byY[at - 1], byY[at])) at--
      chain.push(byY[at])
      for (let k = at + 1; k < byY.length && joint(byY[k - 1], byY[k]); k++) chain.push(byY[k])
    }
    const confirmed = person && known(personLine(person.text, lang).split(', ')[0])
    // title type: the lines near the biggest size ("CONTEMPORARY" 60 pt over "CERAMICS" 100 pt), not the author's line or the small print under it
    if (!confirmed) {
      // the name the imprint gives, set over several lines ("Conceição" / "Pequito" / "Teixeira"): those lines are the author
      const whole = norm(ls.map((l) => l.text).join(' '))
      const named = evidence.find((e) => norm(e).length > 5 && whole.includes(norm(e)))
      if (named) {
        const nameLines = ls.filter((l) => norm(l.text).length >= 2 && norm(named).includes(norm(l.text)))
        if (nameLines.length) {
          const titleLines = ls.filter((l) => l.size >= max * 0.55 && !nameLines.includes(l))
          const rest = ls.filter((l) => !titleLines.includes(l) && !nameLines.includes(l))
          // "Matthew Wood" / "with" / "Robert Rogers": the next person joined by a connector is a second author
          const more: string[] = []
          let tail = nameLines[nameLines.length - 1]
          for (const nx of byY.filter((x) => x.y > tail.y && !nameLines.includes(x))) if (joint(tail, nx)) (more.push(personLine(nx.text, lang)), (tail = nx))
          return { p, ls, titleLines, rest, author: [named, ...more.filter(Boolean)].join(', '), authorLine: nameLines[0], confirmed: true }
        }
      }
    }
    const titleLines = ls.filter((l) => l.size >= max * 0.55 && l !== person)
    const rest = ls.filter((l) => !titleLines.includes(l))
    const names = chain.map((c) => personLine(c.text, lang)).filter(Boolean)
    return { p, ls, titleLines, rest, author: names.length ? names.join(', ') : person ? personLine(person.text, lang) : '', authorLine: chain[0] ?? person, confirmed: !!confirmed }
  }
  const reads = text.map(read)
  // the title page is the page that names the author; failing that, the fullest page
  // the copyright page's "Título:" line also points at it: the page whose big type is that title
  const said = norm(imprintTitle(imprint))
  const saysTitle = (r: ReturnType<typeof read>) => { const t = norm(r.titleLines.map((l) => l.text).join(' ')); return !!said && t.length >= 4 && said.startsWith(t) }
  const best = [...reads].sort((a, b) => Number(b.confirmed) - Number(a.confirmed) || Number(saysTitle(b)) - Number(saysTitle(a)) || Number(!!b.author) - Number(!!a.author) || b.ls.length - a.ls.length)[0]
  const titlePage = best && (best.author || reads.length > 1) ? best : undefined
  // a half-title is an earlier page that holds nothing but (part of) the title
  const inTitle = (r: ReturnType<typeof read>, of: ReturnType<typeof read>) => {
    const whole = norm(of.ls.map((l) => l.text).join(''))
    return r.ls.length > 0 && r.ls.every((l) => whole.includes(norm(l.text)))
  }
  const half = titlePage
    ? reads.filter((r) => r !== titlePage && r.p.index < titlePage.p.index && inTitle(r, titlePage)).sort((a, b) => b.p.index - a.p.index)[0]
    : reads[0]
  const main = titlePage ?? half
  const joined = (r?: ReturnType<typeof read>) => (r ? r.titleLines.map((l) => l.text.trim()).join(' ') : '')

  let title = titleCase(joined(main))
  if (!title && fromFile.title && !FILEISH.test(fromFile.title)) title = titleCase(fromFile.title)
  let author = titlePage?.author ?? ''
  // the author never stays in the title ("A Dark History of Birmingham Anthony Poulton-Smith")
  if (author) {
    const a = author.split(', ')[0]
    const at = title.toLowerCase().lastIndexOf(a.toLowerCase())
    if (at > 0 && title.length - at <= a.length + 3) title = clean(title.slice(0, at))
  }
  if (!author) author = evidence[0] ?? ''
  if (!author) author = personLine(fromFile.author, lang)
  if (author && !plausibleAuthor(author)) author = ''

  // subtitle: what the title page prints between the title and the author (or after the title, with no author line)
  let subtitle = ''
  const src = titlePage ?? half
  if (src && src !== half) {
    const sub = src.rest.filter((l) => l !== src.authorLine && !COMPANY.test(l.text) && !CREDIT.test(l.text) && !FILEISH.test(l.text) && !/©|\bisbn\b|copyright/i.test(l.text)
      && (!src.authorLine || l.y < src.authorLine.y))
    subtitle = titleCase(sub.map((l) => l.text.trim()).join(' '))
  } else if (half) {
    subtitle = titleCase(half.rest.filter((l) => !COMPANY.test(l.text) && !personLine(l.text, lang)).map((l) => l.text.trim()).join(' '))
  }
  // the copyright page's own "Título:" line is the book's title as the publisher wrote it ("Title: Subtitle" splits in two)
  const labelled = imprintTitle(imprint)
  if (labelled) {
    const sub = subtitle && norm(labelled).endsWith(norm(subtitle)) ? subtitle : ''
    let t = sub ? clean(labelled.slice(0, labelled.toLowerCase().lastIndexOf(sub.toLowerCase().slice(0, 4)))) : labelled
    if (sub && !t) t = labelled
    if (!sub && !subtitle && /:\s/.test(labelled)) {
      const at = labelled.indexOf(': ')
      t = clean(labelled.slice(0, at))
      subtitle = titleCase(clean(labelled.slice(at + 2)))
    }
    title = titleCase(t)
  }
  return { title, subtitle, author, titlePage: titlePage?.p.index, halfTitle: half?.p.index }
}
