// Print imprint → e-book copyright page. Deduced from both reference books:
//  * print-only lines go (legal deposit, printer, typesetter)
//  * the print ISBN is replaced by the e-book ISBN, written in the same style as the print one
//  * English-language publishers add the standard e-book notice and rights statement
//    (Crowood reference); the Spanish reference keeps its print wording.

import { isHousePrintOnly } from '../settings.ts'
import { plausibleAuthor } from './names.ts'

export const PRINT_ONLY =
  /druck und bindung|gesamtherstellung|^\s*(satz|druck|herstellung|schrift)\s*:|gedruckt auf|printed in (germany|austria|switzerland)|gedrukt (door|op)|drukwerk|bedrukt|dep[óo]sito legal|impreso en|printed (in|and bound)|gedruckt|imprim[ée] (en|au|par)|stampato|impresso (em|no)|printed by|typeset by|typesetting by|composici[óo]n|maquetaci[óo]n|papel (utilizado|empleado)|para la impresi[óo]n de este libro|paper (used|in this book|from responsible)|printed on (acid|recycled|fsc|paper)|\bfsc\b|papier (utilis|issu|aus)|carta (utilizzata|certificata)|papel (certificado|reciclado)|bosques (y plantaciones )?gestionad|se termin[óo] de imprimir|terminó de imprimirse|acab[óo]se de imprimir|achev[ée] d.imprimer|finito di stampare|this book was printed/i
/** The built-in print-only rules in words, for the Settings screen. */
export const PRINT_ONLY_EXAMPLES = [
  'Legal deposit — “Depósito legal…”',
  'Printer — “Impreso en…”, “Printed in / by…”, “Gedruckt…”, “Imprimé en…”, “Stampato…”',
  'Typesetting — “Typeset by…”, “Composición…”, “Maquetación…”, “Satz:”, “Druck und Bindung…”, “Gesamtherstellung…”, “Gedrukt door…”',
  'Paper and forest notices — “El papel utilizado…”, “FSC”, “printed on recycled paper”',
  'Printer’s colophon — “Se terminó de imprimir…”, “Achevé d’imprimer…”, “Finito di stampare…”',
]
export const ISBN_LINE = /\bi\.?\s?s\.?\s?b\.?\s?n\b/i
/** Dash look-alikes (non-breaking hyphen U+2011, figure/en/em dash, minus sign, wave dash…) read as "-", space look-alikes (no-break,
 *  thin, figure, narrow no-break…) as " ", fullwidth digits as ASCII, and invisible soft hyphens and zero-width marks go. */
export const normaliseIsbnChars = (s: string): string =>
  s
    .replace(/[‐-―−⸺⸻⹀⹝〜〰゠︱︲﹘﹣－֊]/g, '-')
    .replace(/[   -   　]/g, ' ')
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[­​-‍⁠﻿]/g, '')
export const PRINT_RIGHTS = /all rights reserved\. no part of this (publication|book)|no part of this (publication|book) may be reproduced/i

export interface CopyrightRules {
  /** inserted before the rights statement, e.g. "This e-book first published in {year}" */
  ebookNotice: string
  /** inserted after the notice, e.g. "© {author} {year}" (skipped when the imprint already has one) */
  copyrightLine: string
  /** replaces the print "no part of this publication may be reproduced…" paragraph (empty = keep) */
  rightsStatement: string
}

export const DEFAULT_RULES: Record<string, CopyrightRules> = {
  en: {
    ebookNotice: 'This e-book first published in {year}',
    copyrightLine: '© {author} {year}',
    rightsStatement:
      'All rights reserved. This e-book is copyright material and must not be copied, reproduced, transferred, distributed, leased, licensed or publicly performed or used in any way except as specifically permitted in writing by the publishers, as allowed under the terms and conditions under which it was purchased or as strictly permitted by applicable copyright law. Any unauthorised distribution or use of this text may be a direct infringement of the author’s and publisher’s rights, and those responsible may be liable in law accordingly.',
  },
  none: { ebookNotice: '', copyrightLine: '', rightsStatement: '' },
}

// Default rules keep the print copyright text verbatim; stock e-book notices apply only when a client setup specifies them.
export const rulesFor = (_lang: string) => DEFAULT_RULES.none

/** Write `digits` with the same separators as `model` ("978 0 7198 4711 0" → "978 0 7198 4712 7"). */
export function formatLike(digits: string, model: string): string {
  const groups = model.match(/[\dXx]+/g)
  const d = digits.replace(/[^\dXx]/g, '')
  if (!groups || groups.join('').length !== d.length) return digits
  const sep = model.match(/\d([ -])\d/)?.[1] ?? '-'
  let i = 0
  return groups.map((g) => d.slice(i, (i += g.length))).join(sep)
}

export interface ImprintPara {
  html: string
  text: string
  /** vertical space before this paragraph in print */
  gap: boolean
  /** how the print sets this paragraph (PDF input): left, center, right or justify */
  align?: string
}

export interface ImprintResult {
  paras: { html: string; cls: 'first' | 'tight' | 'spaced'; align?: string }[]
  removed: string[]
  isbnReplaced: string | undefined
  /** further ISBN lines (the e-book's own, "ISBN … (ebook)") that the one e-book ISBN line replaces: not lost text */
  isbnMerged: string[]
}

export function transformImprint(
  src: ImprintPara[],
  opt: { eisbn: string; eisbnLabel?: string; rules: CopyrightRules; author: string; year: string; esc: (s: string) => string },
): ImprintResult {
  const fill = (t: string) => t.replace(/\{year\}/g, opt.year).replace(/\{author\}/g, opt.author)
  const out: ImprintResult['paras'] = []
  const removed: string[] = []
  let isbnReplaced: string | undefined
  const isbnMerged: string[] = []
  let noticeDone = false
  const addNotice = () => {
    if (noticeDone) return
    noticeDone = true
    if (opt.rules.ebookNotice) out.push({ html: opt.esc(fill(opt.rules.ebookNotice)), cls: 'spaced' })
    const hasCopy = src.some((p) => /^©|^copyright ©/i.test(p.text) && p.text.includes(opt.author))
    // a copyright line is only made from a name that can be an author (never "First published 2026")
    if (opt.rules.copyrightLine && !hasCopy && plausibleAuthor(opt.author)) out.push({ html: opt.esc(fill(opt.rules.copyrightLine)), cls: 'spaced' })
  }
  for (const p of src) {
    if (PRINT_ONLY.test(p.text) || isHousePrintOnly(p.text)) {
      removed.push(p.text)
      continue
    }
    if (ISBN_LINE.test(p.text) && /\d{3}/.test(p.text)) {
      if (!isbnReplaced && opt.eisbn) {
        const eisbn = normaliseIsbnChars(opt.eisbn)
        const txt = normaliseIsbnChars(p.text)
        const printNo = txt.match(/[\d][\d -]{9,16}[\dxX]/)?.[0] ?? ''
        const shown = /[ -]/.test(eisbn) ? eisbn : formatLike(eisbn, printNo)
        // keep the print label ("ISBN", "I.S.B.N.:") unless the language has an e-book label; lowercase/small-caps "isbn" gets <span class="small-caps">ISBN</span>
        const rawLabel = txt.slice(0, txt.indexOf(printNo)).trim() || 'ISBN'
        const smallCapsIsbn = !opt.eisbnLabel && (/\bisbn\b/.test(rawLabel) || /small-caps/i.test(p.html))
        if (smallCapsIsbn) {
          const prefix = opt.esc(rawLabel).replace(/\bisbn\b/i, '<span class="small-caps">ISBN</span>')
          out.push({ html: `${prefix} ${opt.esc(shown)}`, cls: p.gap ? 'spaced' : 'tight' })
        } else {
          const line = opt.eisbnLabel ? `${opt.eisbnLabel}: ${shown}` : `${rawLabel} ${shown}`
          out.push({ html: opt.esc(line), cls: p.gap ? 'spaced' : 'tight' })
        }
        isbnReplaced = p.text
      } else if (isbnReplaced) isbnMerged.push(p.text)
      continue
    }
    if (PRINT_RIGHTS.test(p.text) && opt.rules.rightsStatement) {
      addNotice()
      out.push({ html: opt.esc(opt.rules.rightsStatement), cls: 'spaced' })
      continue
    }
    out.push({ html: p.html, cls: out.length === 0 ? 'first' : p.gap ? 'spaced' : 'tight', align: p.align })
  }
  if (!noticeDone && (opt.rules.ebookNotice || opt.rules.copyrightLine)) {
    // no print rights paragraph to anchor on: notice goes after the address block
    const at = out.findIndex((p, i) => i > 0 && p.cls === 'spaced')
    const before = out.splice(at < 0 ? out.length : at)
    addNotice()
    out.push(...before)
  }
  if (!isbnReplaced && opt.eisbn) out.push({ html: opt.esc(`ISBN ${opt.eisbn}`), cls: 'spaced' })
  return { paras: out, removed, isbnReplaced, isbnMerged }
}
