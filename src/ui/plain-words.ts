// Plain words for the screens. Codes and file paths stay available for Tech details; book text inside quotes is left as printed.

const ROLE_LABELS: [RegExp, string][] = [
  [/^(?:h1|book-title)$/i, 'Book title'],
  [/^(?:h2|chapter|chapter-title|title)$/i, 'Chapter title'],
  [/^(?:h[3-6]|subhead2?)$/i, 'Sub-heading'],
  [/^(?:p|body|text)$/i, 'Normal text'],
  [/^(?:artifact|drop)$/i, 'Decoration (skip)'],
  [/^caption$/i, 'Picture caption'],
  [/^note$/i, 'Footnote'],
]

/** Heading, tag, or style code as a person would say it. An unknown code is returned unchanged. */
export function plainRoleLabel(role: string): string {
  const key = role.trim()
  for (const [re, label] of ROLE_LABELS) if (re.test(key)) return label
  return role
}

const MATTERHORN = /PDF\/UA\s+Matterhorn\s+(\d{2}-\d{3})|Matterhorn\s+(\d{2}-\d{3})/gi
const RULE_CODE = /\b(?!(?:ISBN-(?:10|13)|UTF-8|PDF-[12]|WCAG-2)\b)[A-Z]{2,4}-\d{2,3}\b/g

function tidyGap(s: string): string {
  return s
    .replace(/\(\s*\)|\[\s*\]/g, ' ')
    .replace(/(^|\s)[:\-–—]+(?=\s|$)/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .replace(/^[,:;\-–—]+\s*/, '')
    .replace(/\s*[,:;\-–—]+$/, '')
}

/** Pull a rule code out of a message so the screen can show the words and hide the code. */
export function splitTechCode(msg: string): { text: string; code?: string } {
  const codes: string[] = []
  let text = msg.replace(MATTERHORN, (m, a: string | undefined, b: string | undefined) => {
    const id = a || b
    codes.push(/PDF\/UA/i.test(m) ? `PDF/UA Matterhorn ${id}` : `Matterhorn ${id}`)
    return ' '
  })
  text = text.replace(RULE_CODE, (m) => {
    codes.push(m)
    return ' '
  })
  if (!codes.length) return { text: msg.trim() }
  return { text: tidyGap(text), code: codes.join(', ') }
}

function like(match: string, to: string): string {
  const c = match[0]
  if (!c || c.toLowerCase() === c.toUpperCase()) return to
  if (c === c.toUpperCase() && to[0] === to[0].toLowerCase()) return to[0].toUpperCase() + to.slice(1)
  return to
}

type Swap = [RegExp, string, boolean?]

// Longer phrases first. The third flag keeps the replacement exactly (symbol codes are not sentence starts).
const PHRASES: Swap[] = [
  [/hide from the reading order/gi, 'decoration (skip)'],
  [/soft[ -]hyphens/gi, 'hidden dashes'],
  [/soft[ -]hyphen/gi, 'hidden dash'],
  [/U\+00AD/gi, 'hidden dash', true],
  [/alt attributes?/gi, 'picture words'],
  [/alt texts?/gi, 'picture words'],
  [/missingAlt/gi, 'picture words'],
  [/\bartifacts?\b/gi, 'decoration (skip)'],
  [/navigation menu/gi, 'Table of contents'],
  [/\blandmarks?\b/gi, 'Table of contents'],
  [/\bncx\b/gi, 'Table of contents'],
  [/\bnav\b/gi, 'Table of contents'],
  [/\bspine\b/gi, 'reading order'],
  [/(?<![\w<])H1\b/g, 'Book title'],
  [/(?<![\w<])h1\b/g, 'Book title'],
  [/(?<![\w<])H2\b/g, 'Chapter title'],
  [/(?<![\w<])h2\b/g, 'Chapter title'],
  [/(?<![\w<])H[3-6]\b/g, 'Sub-heading'],
  [/(?<![\w<])h[3-6]\b/g, 'Sub-heading'],
]

const QUOTED = /“[^”]*”|«[^»]*»|‘[^’]*’|"[^"]*"|(?<!\w)'[^'\n]+'(?!\w)/g
const KEPT_CODE = /PDF\/UA\s+Matterhorn\s+\d{2}-\d{3}|\b(?!(?:ISBN-(?:10|13)|UTF-8|PDF-[12]|WCAG-2)\b)[A-Z]{2,4}-\d{2,3}\b/g

/** Jargon in a message, with quoted book text and rule codes left untouched. */
export function plainMessage(msg: string): string {
  let s = msg
    .replace(/role\s*=\s*["']heading["'](?:\s+aria-level\s*=\s*["']?\d+["']?)?/gi, (m) => like(m, 'heading label'))
    .replace(/\baria-level\b(?:\s*=\s*["']?\d+["']?)?/gi, (m) => like(m, 'heading label'))
  const back: string[] = []
  const put = (m: string) => {
    back.push(m)
    return `\uE000${back.length - 1}\uE001`
  }
  s = s.replace(QUOTED, put).replace(KEPT_CODE, put)
  for (const [re, to, exact] of PHRASES) s = s.replace(re, (m) => (exact ? to : like(m, to)))
  return s.replace(/\uE000(\d+)\uE001/g, (_, n: string) => back[Number(n)] ?? _)
}

const STEM_NAME: [RegExp, string][] = [
  [/^cover(?:-image)?$/, 'Cover'],
  [/^(?:half|halftitle|half[-_]title)$/, 'Half title'],
  [/^(?:title|titlepage|title[-_]page)$/, 'Title page'],
  [/^copyright$/, 'Copyright'],
  [/^(?:ded|dedic|dedication)$/, 'Dedication'],
  [/^(?:epi|epig|epigraph)$/, 'Epigraph'],
  [/^(?:pref|preface)$/, 'Preface'],
  [/^(?:intro|introduction)$/, 'Introduction'],
  [/^(?:ack|acknowledgments|acknowledgements)$/, 'Acknowledgements'],
  [/^(?:toc|contents)$/, 'Contents'],
  [/^nav$/, 'Table of contents'],
  [/^(?:glos|gloss|glossary|glosario)$/, 'Glossary'],
  [/^(?:ata|about|about[-_]author|author|bio|aut)$/, 'About the author'],
  [/^(?:app|apend|appendix)$/, 'Appendix'],
  [/^(?:col|colophon)$/, 'Colophon'],
  [/^(?:front|fm)$/, 'Front pages'],
  [/^(?:back|bm)$/, 'Back pages'],
  [/^index$/, 'Index'],
  [/^(?:notes|endnotes|footnotes)$/, 'Notes'],
  [/^(?:bibliography|biblio|bib)$/, 'Bibliography'],
]

function stemOf(file: string): string {
  const base = (file.split(/[/\\]/).pop() ?? file).trim()
  return base.replace(/\.(?:xhtml|html|htm|xml)$/i, '').toLowerCase()
}

function chapterName(stem: string): string | undefined {
  const ch = stem.match(/^(?:chapter|chap|ch)[-_]?0*(\d+)$/)
  if (ch) return `Chapter ${Number(ch[1])}`
  const part = stem.match(/^part[-_]?0*(\d+)$/)
  if (part) return `Part ${Number(part[1])}`
  const app = stem.match(/^(?:appendix|apend|app)[-_]?0*(\d+)$/)
  if (app) return `Appendix ${Number(app[1])}`
  return undefined
}

function friendlyStem(stem: string): string | undefined {
  const chapter = chapterName(stem)
  if (chapter) return chapter
  for (const [re, name] of STEM_NAME) if (re.test(stem)) return name
}

function friendlyType(type: string, stem: string): string | undefined {
  const t = type.toLowerCase()
  if (t === 'chapter') return chapterName(stem) ?? 'Chapter'
  if (t === 'part') return chapterName(stem) ?? 'Part'
  if (t === 'appendix') return chapterName(stem) ?? 'Appendix'
  return STEM_NAME.find(([re]) => re.test(t))?.[1]
}

function tidyStem(stem: string): string {
  return stem.replace(/[-_]+/g, ' ').replace(/\b\p{L}/gu, (c) => c.toUpperCase())
}

/** `OEBPS/chapter01.xhtml` and page `12` become `Chapter 1, page 12`. A section title wins over the file name. */
export function plainLocation(file?: string, page?: string, sections?: { file: string; nav?: string; type?: string }[]): string {
  const pg = page?.trim() ?? ''
  const raw = file?.trim() ?? ''
  if (!raw) return pg ? `Page ${pg}` : ''
  const stem = stemOf(raw)
  const sec = sections?.find((s) => stemOf(s.file) === stem)
  const named = sec?.nav?.trim() || (sec?.type ? friendlyType(sec.type, stem) : undefined) || friendlyStem(stem) || tidyStem(stem)
  return pg ? `${named}, page ${pg}` : named
}

const GO_ON = 'You can choose Continue anyway to go on with what was built, or try again.'

function sentence(s: string): string {
  const t = s.trim()
  if (!t) return ''
  return /[.!?]$/.test(t) ? t : `${t}.`
}

/** A thrown error as the next thing to try. `stepName` is the step that stopped, without a trailing ellipsis. */
export function plainError(raw: string, stepName?: string): string {
  const src = raw.trim()
  let text: string
  if (/META-INF\/container\.xml/i.test(src)) {
    text = 'This file is not an InDesign e-book export. Choose the .epub or .zip exported from InDesign.'
  } else if (/Package document \(OPF\)|\bOPF\b/i.test(src)) {
    text = 'This e-book file looks incomplete or damaged. Export it again and retry.'
  } else if (/request failed \(500\)|\(500\)|\bHTTP\s*500\b|\b500\b/.test(src)) {
    text = 'The server could not finish that request. Please try again.'
  } else {
    const body = sentence(plainMessage(src))
    text = /Continue anyway/.test(body) ? body : `${body} ${GO_ON}`.trim()
  }
  const step = (stepName ?? '').replace(/\u2026$/u, '').replace(/\.{3}$/, '').trim()
  return step ? `${step}: ${text}` : text
}

export { cardText, hasBrokenTemplate, PLAIN_FALLBACK, plainCard, PROBLEM_RULE_IDS, visibleLeaks } from './plain-cards.ts'
export type { PlainCard } from './plain-cards.ts'
