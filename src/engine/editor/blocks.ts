// The click-in editor works on the "blocks" of an XHTML page: the smallest paragraph-like elements. Words are locked, so everything here
// reads text and never changes it. Pure: works on any Document (the book's XHTML parsed as XML, or the preview's HTML).
import { strFromU8, strToU8 } from 'fflate'

export const BLOCK_SEL = 'p, h1, h2, h3, h4, h5, h6, figcaption, li, dt, dd, td, th, blockquote'

/** The smallest blocks, in reading order. The editor and the preview count them the same way, so an index means one block in both. */
export function blocksOf(doc: Document): Element[] {
  const root = doc.body ?? doc.documentElement
  // sorted: some engines return a selector list's matches grouped by selector, not in document order
  return [...root.querySelectorAll(BLOCK_SEL)].filter((el) => !el.querySelector(BLOCK_SEL)).sort((a, b) => (a.compareDocumentPosition(b) & 4 ? -1 : 1))
}

/** Characters of a block with all white space dropped: the white space between words is layout, the letters are the book. */
export const stripWs = (s: string) => s.replace(/\s+/gu, '')
export const blockText = (el: Element) => stripWs(el.textContent ?? '')
/** The words of a block, in order: what must stay the same whatever markup is put around them. */
export const wordsOf = (el: Element) => (el.textContent ?? '').split(/\s+/u).filter(Boolean)
export const bodyText = (doc: Document) => stripWs((doc.body ?? doc.documentElement).textContent ?? '')

/** cyrb53: a 53-bit string hash, as text. Not a secret; it only has to notice a changed letter. */
export function hashText(s: string): string {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    h1 = Math.imul(h1 ^ c, 2654435761)
    h2 = Math.imul(h2 ^ c, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return `${(4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16)}-${s.length}`
}

export const XHTML_PATH = /\.(xhtml|html?)$/i

export function parseXhtml(data: Uint8Array): Document {
  const doc = new DOMParser().parseFromString(strFromU8(data).replace(/^﻿/, ''), 'application/xhtml+xml')
  if (doc.getElementsByTagName('parsererror').length) throw new Error('This page could not be read for editing.')
  return doc
}

export function serializeXhtml(doc: Document, original?: Uint8Array): Uint8Array {
  const hadDecl = original ? /^\s*<\?xml/.test(strFromU8(original.subarray(0, 64))) : true
  const body = new XMLSerializer().serializeToString(doc)
  return strToU8((hadDecl && !/^\s*<\?xml/.test(body) ? '<?xml version="1.0" encoding="UTF-8"?>\n' : '') + body)
}

/** What a block looks like, from its markup: the features "apply to similar" matches on, and the features a training label keeps. No words. */
export interface BlockFeatures {
  tag: string
  cls: string
  align: string
  font: string
  bold: boolean
  italic: boolean
  smallCaps: boolean
  indent: string
  /** length only: the words never leave the page */
  chars: number
  words: number
  allCaps: boolean
  startsWithDigit: boolean
}

export function styleOf(el: Element): Record<string, string> {
  const out: Record<string, string> = {}
  for (const part of (el.getAttribute('style') ?? '').split(';')) {
    const i = part.indexOf(':')
    if (i > 0) out[part.slice(0, i).trim().toLowerCase()] = part.slice(i + 1).trim()
  }
  return out
}

export function blockFeatures(el: Element): BlockFeatures {
  const st = styleOf(el)
  const tag = el.localName.toLowerCase()
  const cls = el.getAttribute('class') ?? ''
  const text = (el.textContent ?? '').trim()
  const letters = text.replace(/[^\p{L}]/gu, '')
  return {
    tag,
    cls,
    align: st['text-align'] ?? (/\bal-(left|center|right|justify)\b/.exec(cls)?.[1] ?? ''),
    font: st['font-family'] ?? '',
    bold: /^(bold|[6-9]00)$/.test(st['font-weight'] ?? '') || (/^h[1-6]$/.test(tag) && st['font-weight'] !== 'normal'),
    italic: st['font-style'] === 'italic',
    smallCaps: st['font-variant'] === 'small-caps',
    indent: st['margin-left'] ?? '',
    chars: stripWs(text).length,
    words: text ? text.split(/\s+/u).length : 0,
    allCaps: letters.length > 1 && letters === letters.toLocaleUpperCase() && letters !== letters.toLocaleLowerCase(),
    startsWithDigit: /^\d/.test(text),
  }
}

/** Blocks that share these are "similar": same markup, same look. Length and wording are left out on purpose. */
export const similarKey = (f: BlockFeatures) => [f.tag, f.cls, f.align, f.font, f.bold, f.italic, f.smallCaps, f.indent, f.allCaps].join('|')
