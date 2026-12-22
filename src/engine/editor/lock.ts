// The words are locked. Two layers keep them so:
//   1. the input guard: what the keyboard, paste, drop and IME may do in the preview (only structure: Enter splits, Backspace at the start joins);
//   2. the text check: the letters of every page are hashed when the book is loaded into the editor, and an export is refused if any page's
//      letters differ (white space is layout and is ignored).
import { unzip, type Files } from '../zip.ts'
import { blocksOf, bodyText, hashText, parseXhtml, stripWs, XHTML_PATH } from './blocks.ts'

export type KeyIntent = 'split' | 'join-previous' | 'undo' | 'redo' | 'move' | 'copy' | 'block'

export interface KeyLike { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; shiftKey?: boolean }

const MOVES = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown', 'Tab', 'Escape', 'Shift', 'Control', 'Alt', 'Meta'])

/** What a key press may do. Every printable key, Delete, cut and paste are blocked. */
export function keyIntent(e: KeyLike, caretAtBlockStart: boolean): KeyIntent {
  const mod = !!(e.ctrlKey || e.metaKey)
  const k = e.key.toLowerCase()
  if (mod && k === 'z') return e.shiftKey ? 'redo' : 'undo'
  if (mod && k === 'y') return 'redo'
  if (mod && (k === 'c' || k === 'a')) return 'copy'
  if (mod) return 'block' // cut, paste, bold and the rest: the toolbar does those
  if (e.key === 'Enter') return 'split'
  if (e.key === 'Backspace' && caretAtBlockStart) return 'join-previous'
  if (MOVES.has(e.key)) return 'move'
  return 'block'
}

/** `beforeinput` types: none of them may reach the page. The structural ones are done by keyIntent instead. */
export const allowInputType = (_inputType: string) => false

export interface TextBaseline {
  /** page path → hash of all its letters */
  pages: Map<string, { hash: string; text: string }>
}

/** Take the letters of every page of the book as loaded. */
export function takeBaseline(files: Files): TextBaseline {
  const pages = new Map<string, { hash: string; text: string }>()
  for (const [path, data] of files) {
    if (!XHTML_PATH.test(path)) continue
    try {
      const text = bodyText(parseXhtml(data))
      pages.set(path, { hash: hashText(text), text })
    } catch {
      // a page that does not parse cannot be edited either; the book's own checks report it
    }
  }
  return { pages }
}

const noHyphens = (s: string) => s.replace(/[\u00AD\u2010-]/gu, '')

/** The baseline after a person's hyphen fix on one page. Refuses when anything but hyphens differs, so no other letter can slip through. */
export function rebase(baseline: TextBaseline, files: Files, path: string): TextBaseline {
  const was = baseline.pages.get(path)
  const now = bodyText(parseXhtml(files.get(path)!))
  if (!was || noHyphens(now) !== noHyphens(was.text)) throw new Error('That fix would change more than a hyphen, so nothing was changed.')
  return { pages: new Map(baseline.pages).set(path, { hash: hashText(now), text: now }) }
}

export interface TextProblem {
  file: string
  /** 1-based block on that page where the letters first differ */
  block: number
  /** a few letters around the difference, as they are now */
  found: string
  expected: string
}
export type TextLockResult = { ok: true } | { ok: false; problems: TextProblem[] }

/** Zero text-diff: every page's letters equal the baseline's. A missing or extra page counts as a difference. */
export function verifyText(files: Files, baseline: TextBaseline): TextLockResult {
  const problems: TextProblem[] = []
  for (const [path, was] of baseline.pages) {
    const data = files.get(path)
    if (!data) {
      problems.push({ file: path, block: 0, found: '(page missing)', expected: was.text.slice(0, 30) })
      continue
    }
    let doc: Document
    try {
      doc = parseXhtml(data)
    } catch {
      problems.push({ file: path, block: 0, found: '(page unreadable)', expected: was.text.slice(0, 30) })
      continue
    }
    const now = bodyText(doc)
    if (hashText(now) === was.hash && now === was.text) continue
    let i = 0
    while (i < now.length && i < was.text.length && now[i] === was.text[i]) i++
    let at = 0
    let block = 1
    for (const b of blocksOf(doc)) {
      at += stripWs(b.textContent ?? '').length
      if (at > i) break
      block++
    }
    problems.push({ file: path, block, found: now.slice(Math.max(0, i - 8), i + 22), expected: was.text.slice(Math.max(0, i - 8), i + 22) })
  }
  return problems.length ? { ok: false, problems } : { ok: true }
}

/** For the export: the zipped EPUB's own letters against the baseline, whatever the editor thinks it wrote. */
export const verifyExport = (epub: Uint8Array, baseline: TextBaseline): TextLockResult => verifyText(unzip(epub), baseline)

/** Plain words for the Needs dialog. No book text beyond a few letters of context. */
export function textProblemLine(p: TextProblem): string {
  const where = p.block ? `${p.file.split('/').pop()}, block ${p.block}` : p.file.split('/').pop()
  return `The letters of ${where} no longer match the book (now “…${p.found}…”, was “…${p.expected}…”). Undo the change, or add the book again.`
}
