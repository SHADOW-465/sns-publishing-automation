// Problem-card wording. The screen gets a plain sentence. The raw line, rule code, file name and CSS class stay for Tech details.
// Book text inside quotes is kept. A line we cannot say plainly becomes the fallback, with the original under Tech details.
import { classifyStyleName } from '../engine/structure/dict.ts'
import { plainMessage, splitTechCode } from './plain-words.ts'

export const PLAIN_FALLBACK = 'Something on this page needs a look'

/** Rule ids the check and report generators put on a finding. A card never shows the id itself. */
export const PROBLEM_RULE_IDS = [
  'IMG-001', 'IMG-002', 'IMG-006', 'IMG-007', 'IMG-008', 'IMG-011',
  'FIG-003', 'NOT-001', 'NOTE-04',
  'TBL-001', 'TBL-01', 'STD-08',
  'TXT-007', 'TXT-008', 'TXT-010',
  'LNK-001', 'IDX-001', 'IDX-002',
  'FIL-001', 'SEM-001', 'SEM-005',
  'NAV-001', 'NAV-002', 'NAV-008', 'NAV-02',
  'PKG-001', 'PKG-003', 'PKG-004', 'PKG-005', 'PKG-01', 'PKG-022',
  'PGM-001', 'DOC-012', 'DOC-01',
  'PHD-002', 'PHD-005', 'PHD-006', 'PHD-008',
  'PFG-001', 'PFG-003', 'PTC-002', 'PLS-002',
  'PNT-001', 'PNT-004', 'PLK-004', 'PAR-001',
  'VAL-001', 'VAL-004', 'HD-07', 'HD-10', 'FM-03',
  'UA-02', 'UA-03', 'RSC-005', 'RSC-011', 'OPF-029',
] as const

const FAMILIES: Record<string, string> = {
  IMG: 'A picture needs a look.',
  FIG: 'A picture caption needs a look.',
  NOT: 'A note number needs a look.',
  NOTE: 'A note needs a look.',
  TBL: 'A table needs a look.',
  STD: 'A printed page number needs a look.',
  TXT: 'Some text needs a look.',
  LNK: 'A web link is missing.',
  IDX: 'An index link needs a look.',
  FIL: 'A part of the book is not where the plan says.',
  SEM: 'A part of the book is marked the wrong way.',
  NAV: 'The chapter list needs a look.',
  PKG: 'The book details need a look.',
  PGM: 'A page number marker needs a look.',
  DOC: 'The language or the order of the book needs a look.',
  PHD: 'A heading needs a look.',
  PFG: 'A picture in the PDF needs a look.',
  PTC: 'A contents line needs a look.',
  PLS: 'A list needs a look.',
  PNT: 'A note link needs a look.',
  PLK: 'A link in the PDF needs a look.',
  PAR: 'A running head is still in the reading order.',
  VAL: 'The download still has a problem.',
  HD: 'A chapter title needs a look.',
  FM: 'The title page needs a look.',
  UA: 'The accessible PDF settings need a look.',
  CSS: 'The look of the text needs a look.',
  TYP: 'The text layout needs a look.',
  PG: 'A printed page number needs a look.',
  QA: 'A check on the book needs a look.',
  PRO: 'The reading order needs a look.',
  RSC: 'A page is not put together correctly.',
  OPF: 'The book package needs a look.',
  ACC: 'An accessibility check needs a look.',
  A11Y: 'An accessibility check needs a look.',
  A11M: 'The accessibility details need a look.',
}

const SAY: Record<string, string> = {
  'part-label': 'Part number heading',
  'part-title': 'Part title',
  'chapter-label': 'Chapter number',
  'chapter-title': 'Chapter title',
  h1: 'Book title',
  h2: 'Sub-heading',
  h3: 'Sub-heading',
  h4: 'Sub-heading',
  h5: 'Sub-heading',
  h6: 'Sub-heading',
  'section-title': 'Section heading',
  p: 'This paragraph',
  drop: 'Running head',
  toc: 'Contents line',
  imprint: 'Copyright line',
  title: 'Title',
}

/** What an unsure style was read as, in plain words (InDesign roles and the PDF route's roles). */
const ROLE_SAY: Record<string, string> = {
  p: 'normal text',
  body: 'normal text',
  h2: 'a sub-heading',
  h3: 'a sub-heading',
  h4: 'a sub-sub-heading',
  h5: 'a minor heading',
  subhead: 'a sub-heading',
  'chapter-label': 'a chapter number',
  'chapter-title': 'a chapter title',
  'part-label': 'a part number',
  'part-title': 'a part title',
  'section-title': 'a section heading',
  title: 'a title',
  bullet: 'a bulleted list item',
  toc: 'a contents line',
  imprint: 'a copyright line',
  drop: 'something to leave out of the e-book',
}

const RULE = /\b(?!(?:ISBN-(?:10|13)|UTF-8|PDF-[12]|WCAG-2)\b)[A-Z]{2,5}-\d{2,3}\b/
const FILE = /\.(?:xhtml|html|css)\b/i
const CSS = /\b[a-z]+\.[A-Za-z_][A-Za-z0-9_]*\b/
const UNDER = /\b[A-Za-z][A-Za-z0-9]*_[A-Za-z0-9_]+\b/
const TAG = /<\/?[A-Za-z][^>]*>/
const QUOTED = /[“"][^”"]*[”"]/g
const BROKEN_TEMPLATE = /""|“”|(?:^|\s)\.(?:jpe?g|png|gif|svg|webp)\b|\bnot a valid\.|\bpageBreakSource\b/i

export function visibleLeaks(s: string): boolean {
  return RULE.test(s) || FILE.test(s) || CSS.test(s) || UNDER.test(s) || TAG.test(s)
}

export function hasBrokenTemplate(s: string): boolean {
  return BROKEN_TEMPLATE.test(s)
}

export interface PlainCard {
  title: string
  body: string
  raw: string
  code?: string
  css?: string
}

export function cardText(c: PlainCard): string {
  return c.body && c.body !== c.title ? `${c.title} ${c.body}` : c.title
}

function tidy(s: string): string {
  return s
    .replace(/\(\s*\)|\[\s*\]/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .replace(/^[,:;\-–—]+\s*/, '')
    .replace(/\s*[,:;\-–—]+$/, '')
}

function asSentence(s: string): string {
  const t = tidy(s)
  if (!t) return ''
  const c = t[0] === t[0].toLowerCase() ? t[0].toUpperCase() + t.slice(1) : t
  return /[.!?]$/.test(c) ? c : `${c}.`
}

function book(s: string): string {
  const t = s.replace(/\s+/g, ' ').trim()
  if (!t || visibleLeaks(t)) return ''
  return t.length > 160 ? `${t.slice(0, 157).trimEnd()}…` : t
}

function styleSay(key: string): string {
  const bare = key.replace(/^[a-z][a-z0-9]*\./i, '')
  const role = classifyStyleName(bare)?.role ?? classifyStyleName(key)?.role
  return (role && SAY[role]) || 'This text'
}

function alignSay(raw: string): string {
  const k = raw.trim().toLowerCase()
  if (k === 'center' || k === 'centre' || k === 'centered' || k === 'centred') return 'centred'
  if (k === 'left' || k === 'flush left') return 'flush left'
  if (k === 'right' || k === 'right-aligned') return 'right-aligned'
  if (k === 'justify' || k === 'justified') return 'justified'
  return 'lined up with the printed page'
}

function withBook(stem: string, text: string): string {
  const bit = book(text)
  const base = stem.replace(/\.$/, '')
  return asSentence(bit ? `${base}: ${bit}` : base)
}

type Hit = { title: string; body?: string }

const PATTERNS: { re: RegExp; go: (m: RegExpMatchArray, msg: string) => Hit }[] = [
  {
    re: /Style\s+(\S+)\s+is set to\s+[“"]([^”"]+)[”"]\s+alignment,\s+but\s+\d+\s+of\s+\d+\s+of its paragraphs are\s+[“"]([^”"]+)[”"]/i,
    go: (m) => ({ title: asSentence(`${styleSay(m[1])} should be ${alignSay(m[3])}`) }),
  },
  {
    re: /^Style\s+[“"]([^”"]+)[”"]\s+\((\d+)×\)\s+is read as:\s*([\w-]+)/i,
    go: (m, msg) => {
      const times = m[2] === '1' ? 'once' : `${m[2]} times`
      const example = book(msg.match(/for example\s+[“"]([^”"]+)[”"]/i)?.[1] ?? '')
      const short = example.length > 60 ? `${example.slice(0, 57).trimEnd()}…` : example
      const what = short ? `Text like “${short}”` : styleSay(m[1])
      const guess = ROLE_SAY[m[3].toLowerCase()]
      return {
        title: asSentence(`${what} is used ${times}. ${guess ? `The tool read it as ${guess}, but is not sure` : 'Choose what it is'}`),
        body: 'Choose what it is, or keep the tool’s guess.',
      }
    },
  },
  {
    re: /(?:TOC|Contents)\s+entry\s+[“"]([^”"]+)[”"]\s+could not be linked/i,
    go: (m) => ({ title: withBook('Chapter list link is broken', m[1]) }),
  },
  {
    re: /(?:TOC|Contents)\s+entry\s+[“"]([^”"]+)[”"]\s+linked by page number only/i,
    go: (m) => ({ title: withBook('Chapter list link only uses the page number', m[1]) }),
  },
  {
    re: /^Page\s+(\S+):\s+[“"]([^”"]+)[”"]\s+is\s+.+?\s+in the e-book but\s+(.+?)\s+in print/i,
    go: (m) => ({ title: withBook(`On page ${m[1]}, this line should be ${m[3].trim()}, like the printed page`, m[2]) }),
  },
  {
    re: /^Page\s+(\S+):\s+[“"]([^”"]+)[”"]\s+.+?\s+in the e-book\s+\(class\s+[^)]*\)\s+but\s+(.+?)\s+in print/i,
    go: (m) => ({ title: withBook(`On page ${m[1]}, the printed page says this line ${m[3].trim()}`, m[2]) }),
  },
  {
    re: /no alt attribute|missing alt|has no description|needs a description|alternate text|alternative text/i,
    go: (_m, msg) => ({
      title: /decorative/i.test(msg)
        ? 'A picture needs picture words, or mark it as decoration (skip).'
        : 'A picture needs picture words.',
    }),
  },
  { re: /\/Lang\b/i, go: () => ({ title: 'The book language is missing.' }) },
  { re: /^No structure tree/i, go: () => ({ title: 'This PDF has no reading structure.' }) },
  { re: /^MarkInfo\b/i, go: () => ({ title: 'This PDF is not marked so a screen reader can use it.' }) },
  { re: /pdfuaid:part/i, go: () => ({ title: 'The accessible PDF label is missing.' }) },
  {
    re: /^Page\s+(\S+)\s+has no StructParents entry/i,
    go: (m) => ({ title: asSentence(`Page ${m[1]} is missing from the reading structure`) }),
  },
  {
    re: /is missing or only InDesign['’]s grey placeholder/i,
    go: (_m, msg) => {
      const pg = msg.match(/\bpage\s+(\S+?)(?=[.,;:)\s]|$)/i)?.[1]
      return {
        title: pg
          ? `A picture on page ${pg} is missing or still a grey placeholder from InDesign. Replace it before final download.`
          : 'A picture is missing or still a grey placeholder from InDesign. Replace it before final download.',
      }
    },
  },
  {
    re: /E-book ISBN\s*(?:["“”]\s*["“”]?\s*)?is missing|E-book ISBN\s*(?:""|“”)/i,
    go: () => ({ title: 'No E-book ISBN is entered yet. Type the 13-digit number below.' }),
  },
  {
    re: /E-book ISBN\b.*not a valid/i,
    go: () => ({ title: 'The E-book ISBN is not a valid 13-digit number. Check the digits and save again.' }),
  },
  {
    re: /No cover uploaded/i,
    go: () => ({ title: 'No cover image was added yet. The placeholder cover from InDesign is being used — add the real cover in Step 1.' }),
  },
  {
    re: /\b(?:pageBreakSource|dc:source)\b/i,
    go: () => ({ title: 'This e-book has page numbers, but it does not name the printed book they came from. Add the Print ISBN in Book details.' }),
  },
  {
    re: /^(.+?):\s*still unsure,\s*kept as the tool guessed\.?$/i,
    go: (m) => {
      const stripped = tidy(m[1].replace(/\s*\([^)]*(?:[›»]|\?{2,})[^)]*\)/g, ''))
      const inner = (visibleLeaks(stripped) || JARGON.test(stripped) ? scrub(stripped) : plainMessage(stripped)).replace(/[.!?]+$/, '').trim()
      return { title: inner ? asSentence(`Needs your check: ${inner}`) : 'Something on this page needs your check.' }
    },
  },
]

function gloss(msg: string): string {
  return asSentence(plainMessage(msg))
}

function scrub(msg: string): string {
  let s = msg.replace(QUOTED, (m) => (visibleLeaks(m) ? ' ' : m))
  const back: string[] = []
  s = s.replace(QUOTED, (m) => {
    back.push(m)
    return `\uE000${back.length - 1}\uE001`
  })
  s = splitTechCode(s).text
  s = s
    .replace(/\b[\w./-]+\.(?:xhtml|html|htm|css)\b/gi, ' ')
    .replace(/\b[A-Za-z][A-Za-z0-9]*\.[A-Za-z_][A-Za-z0-9_]*\b/g, ' ')
    .replace(/\b(?:[\w.-]+\/)*[A-Za-z][A-Za-z0-9]*_[A-Za-z0-9_]+(?:\.(?:jpe?g|png|gif|svg|webp))?\b/gi, ' ')
    .replace(/(?:^|\s)\.(?:jpe?g|png|gif|svg|webp)\b/gi, ' ')
    .replace(/\(class\s*[^)]*\)/gi, ' ')
    // a tag that names a look is said in words, so the sentence keeps its meaning when the markup goes
    .replace(/\(\s*<sup>\s*\)|<sup>/gi, (m) => (m.startsWith('(') ? ' ' : 'superscript'))
    .replace(/\(\s*<sub>\s*\)|<sub>/gi, (m) => (m.startsWith('(') ? ' ' : 'subscript'))
    .replace(/<[^>]+>/g, ' ')
    .replace(/(?:^|\s)\/[A-Za-z][A-Za-z0-9]*/g, ' ')
    .replace(/\b(?:epub:type|role|aria-[\w-]+|xml:lang)\s*=\s*["'][^"']*["']/gi, ' ')
    .replace(/\b(?:epub:type|xml:lang|aria-level|noteref|figcaption)\b/gi, ' ')
    .replace(/\be\.g\./gi, 'for example')
    .replace(/\bi\.e\./gi, 'that is')
  s = plainMessage(s)
  s = s.replace(/\uE000(\d+)\uE001/g, (_, n: string) => back[Number(n)] ?? _)
  return asSentence(s)
}

const JARGON = /\b(structparents|markinfo|pdfuaid|mimetype|xmlns|epub:type|xml:lang|aria-level|figcaption|noteref|pagebreak|pagebreaksource|pagenavigation|dc:source|stylesheet|namespace|opf)\b/i

function goodEnough(s: string): boolean {
  if (!s || visibleLeaks(s) || JARGON.test(s)) return false
  return s.split(/\s+/).filter((w) => /\p{L}/u.test(w)).length >= 3
}

function techCss(msg: string): string | undefined {
  const found = new Set<string>()
  for (const m of msg.matchAll(new RegExp(CSS, 'g'))) found.add(m[0])
  for (const m of msg.matchAll(new RegExp(UNDER, 'g'))) found.add(m[0])
  const list = [...found].filter((s) => !RULE.test(s))
  return list.length ? list.join(', ') : undefined
}

function firstCode(msg: string, rule?: string): string | undefined {
  const from = [rule, splitTechCode(msg).code].filter(Boolean).join(', ')
  const hit = from.match(RULE)
  return hit?.[0]
}

function familySentence(code?: string): string | undefined {
  if (!code) return undefined
  return FAMILIES[code.split('-')[0]]
}

function pack(msg: string, title: string, body: string, rule?: string): PlainCard {
  const raw = msg.replace(/\s+/g, ' ').trim()
  let t = title.trim()
  let b = body.trim()
  if (!t || visibleLeaks(t) || visibleLeaks(b)) {
    t = PLAIN_FALLBACK
    b = ''
  }
  const code = firstCode(raw, rule)
  const css = techCss(raw)
  return { title: t, body: b, raw, ...(code ? { code } : {}), ...(css ? { css } : {}) }
}

/** Plain title and sentence for one finding. `raw` is the generator line, for Tech details only. */
export function plainCard(msg: string, rule?: string): PlainCard {
  const raw = (msg ?? '').replace(/\s+/g, ' ').trim()
  if (!raw) return pack('', PLAIN_FALLBACK, '', rule)
  for (const { re, go } of PATTERNS) {
    const m = raw.match(re)
    if (!m) continue
    const hit = go(m, raw)
    return pack(raw, hit.title, hit.body ?? '', rule)
  }
  if (!visibleLeaks(raw) && !JARGON.test(raw)) {
    const g = gloss(raw)
    if (g && !visibleLeaks(g) && !JARGON.test(g)) return pack(raw, g, '', rule)
  }
  const cleaned = scrub(raw)
  if (goodEnough(cleaned)) return pack(raw, cleaned, '', rule)
  const fam = familySentence(firstCode(raw, rule))
  if (fam) {
    const q = [...raw.matchAll(QUOTED)].map((m) => book(m[0].slice(1, -1))).find(Boolean)
    return pack(raw, q ? withBook(fam.replace(/\.$/, ''), q) : fam, '', rule)
  }
  return pack(raw, PLAIN_FALLBACK, '', rule)
}
