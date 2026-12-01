// The block text lock (DESIGN_AI, phase 1e). The words of the book are the book's: whatever the page reader decides, no letter may change.
// At read time every text block's letters are hashed (only the hashes are kept). The build marks the elements made from a block the
// page reader touched with data-b="p12.b03" (several ids for a merge). After the build, and again at download, the letters of each
// marked element are hashed and compared. The reader never returns text, so this is a second, independent proof.
import { strFromU8 } from 'fflate'
import type { Files } from '../zip.ts'
import { parseXml, resolvePath } from '../xml.ts'
import { lineTexts, type BBox, type EvidencePage, type PageEvidence } from '../pdf/evidence.ts'
import { centreIn, type PageDecision } from '../pdf/decision.ts'
import type { PdfBook, PLine } from '../pdfepub/analyze.ts'
import { sha256 } from './sha256.ts'

/**
 * The letters of a text: NFC, no white space, no soft hyphen, no hyphen (the build joins line-end hyphens and keeps compound ones).
 * Case is folded: the build writes the letters of a small-caps run in capitals (they are set in capitals by CSS), which is a
 * case change, not a different letter.
 */
export const canon = (s: string): string => s.normalize('NFC').replace(/[\s\u00AD\u2010-]/gu, '').toLowerCase()

/** n: length of the block's canon text (so a merged element can be cut back into its blocks); h: its SHA-256. */
export interface LockEntry { n: number; h: string }
export type BlockLock = Record<string, LockEntry>

/** The lock of one page: each text block, from the full text of its lines (not the shortened EvidenceBlock.text). */
export function lockOf(ev: PageEvidence, lines: Map<string, string>): BlockLock {
  const out: BlockLock = {}
  for (const b of ev.blocks) {
    if (b.kind !== 'text' || !b.lineIds?.length) continue
    const t = canon(b.lineIds.map((id) => lines.get(id) ?? '').join(' '))
    out[b.id] = { n: t.length, h: sha256(t) }
  }
  return out
}

export function lockOfBook(evs: PageEvidence[], pages: EvidencePage[]): BlockLock {
  const out: BlockLock = {}
  evs.forEach((ev, i) => Object.assign(out, lockOf(ev, lineTexts(pages[i], ev.page))))
  return out
}

const spineOrder = (files: Files): string[] => {
  const xhtml = [...files.keys()].filter((p) => /\.x?html?$/i.test(p))
  try {
    const opfPath = strFromU8(files.get('META-INF/container.xml')!).match(/full-path="([^"]+)"/)?.[1]
    const opf = parseXml(strFromU8(files.get(opfPath!)!))
    const href = new Map(Array.from(opf.getElementsByTagName('item')).map((i) => [i.getAttribute('id'), resolvePath(opfPath!, i.getAttribute('href') ?? '')]))
    const spine = Array.from(opf.getElementsByTagName('itemref')).map((r) => href.get(r.getAttribute('idref'))).filter((p): p is string => !!p && files.has(p))
    return [...spine, ...xhtml.filter((p) => !spine.includes(p))]
  } catch {
    return xhtml.sort()
  }
}

export interface LockResult {
  /** blocks whose letters were compared */
  checked: number
  /** ids whose letters differ from the lock (ids only, never text) */
  mismatches: string[]
  /** ids that were required (`expected`) and are not in the book */
  missing: string[]
}

/**
 * Re-hash the letters of every element that carries data-b against the lock. An element made from several blocks is cut back into
 * them by their lengths; a block set in several elements (a split) is read in book order and compared as a whole.
 * `expected`: ids the page reader touched that must be there (a block decided Artifact is not expected).
 */
export function verifyAiLock(files: Files, lock: BlockLock, expected: Iterable<string> = []): LockResult {
  const parts = new Map<string, string[]>()
  const left = new Map<string, number>()
  const bad = new Set<string>()
  for (const path of spineOrder(files)) {
    const data = files.get(path)
    if (!data) continue
    const src = strFromU8(data)
    if (!src.includes('data-b="')) continue
    let doc: Document
    try {
      doc = parseXml(src.replace(/^﻿/, ''))
    } catch {
      continue // the book's own checks report a page that does not parse
    }
    for (const el of Array.from(doc.querySelectorAll('[data-b]'))) {
      const ids = (el.getAttribute('data-b') ?? '').split(/\s+/).filter(Boolean)
      let rest = canon(el.textContent ?? '')
      ids.forEach((id, k) => {
        const e = lock[id]
        if (!e) return void bad.add(id)
        if (!left.has(id)) left.set(id, e.n)
        const take = k === ids.length - 1 ? rest.length : Math.min(left.get(id)!, rest.length)
        left.set(id, left.get(id)! - take)
        parts.set(id, [...(parts.get(id) ?? []), rest.slice(0, take)])
        rest = rest.slice(take)
      })
    }
  }
  for (const [id, ps] of parts) {
    const t = ps.join('')
    if (t.length !== lock[id].n || sha256(t) !== lock[id].h) bad.add(id)
  }
  const missing = [...expected].filter((id) => !parts.has(id))
  return { checked: parts.size, mismatches: [...bad], missing }
}

/** The files as they are delivered: no data-b. Only an attribute goes, so no letter can change. */
export function stripDataB(files: Files): Files {
  const out: Files = new Map(files)
  for (const [path, data] of files) {
    if (!/\.x?html?$/i.test(path)) continue
    const src = strFromU8(data)
    if (src.includes(' data-b="')) out.set(path, new TextEncoder().encode(src.replace(/ data-b="[^"]*"/g, '')))
  }
  return out
}

/** The text block (evidence id) each line of a book belongs to: the smallest block its middle falls in, as decide() reads a line. */
export function lineBlocks(book: PdfBook): Map<PLine, string> {
  const out = new Map<PLine, string>()
  const area = (b: BBox) => (b[2] - b[0]) * (b[3] - b[1])
  for (const p of book.pages) {
    const ev = book.evidence?.[p.src ?? p.index]
    if (!ev) continue
    const text = ev.blocks.filter((b) => b.kind === 'text').sort((a, b) => area(a.bbox) - area(b.bbox))
    for (const l of p.lines) {
      const b = text.find((b) => centreIn((l.x0 + l.x1) / 2, l.y + l.size / 2, b.bbox, 0.5))
      if (b) out.set(l, b.id)
    }
  }
  return out
}

/** The text blocks the page reader's operations name, and the ones it decided Artifact (those may leave the book). */
export function touchedBlocks(decisions: PageDecision[] | undefined, lock: BlockLock): { touched: Set<string>; artifact: Set<string> } {
  const touched = new Set<string>()
  const artifact = new Set<string>()
  for (const d of decisions ?? []) {
    if (d.by !== 'ai') continue
    for (const op of d.ops) {
      const ids = op.op === 'role' || op.op === 'split' ? [op.id] : op.op === 'merge' || op.op === 'order' ? op.ids : op.op === 'continues' ? [op.id, op.from] : []
      for (const id of ids) if (lock[id]) touched.add(id)
      if (op.op === 'role' && op.role === 'Artifact') artifact.add(op.id)
    }
  }
  return { touched, artifact }
}
