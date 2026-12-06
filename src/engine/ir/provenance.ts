import { canon, type BlockLock } from '../ai/lock.ts'
import { sha256 } from '../ai/sha256.ts'
import type {
  IrBlock,
  IrBook,
  IrInline,
  IrProvenance,
  IrTocEntry,
} from './types.ts'
import { extractPlainText, walkBlocks } from './validate.ts'

export interface IrLockResult {
  checked: number
  matched: number
  mismatches: string[]
  missing: string[]
  omitted: string[]
}

/** Format ` data-b="..."` attribute when `prov?.blockLockIds` is non-empty, or `''` otherwise. */
export function dataBAttr(prov?: IrProvenance): string {
  const ids = prov?.blockLockIds?.filter(Boolean)
  if (!ids?.length) return ''
  return ` data-b="${ids.map((id) => id.replace(/&/g, '&amp;').replace(/"/g, '&quot;')).join(' ')}"`
}

function appendCollected(out: Map<string, string>, id: string, text: string): void {
  const prev = out.get(id)
  if (prev === undefined) {
    out.set(id, text)
  } else if (text) {
    out.set(id, prev ? `${prev} ${text}` : text)
  }
}

function splitTextForLockIds(
  raw: string,
  ids: string[],
  lock: BlockLock | undefined,
  left: Map<string, number>,
): string[] {
  if (ids.length === 0) return []
  if (ids.length === 1) return [raw]
  if (!lock) return ids.map((_, idx) => (idx === 0 ? raw : ''))

  const chars = [...raw.normalize('NFC')]
  let cursor = 0
  return ids.map((id, idx) => {
    const entry = lock[id]
    if (!entry) return ''
    if (!left.has(id)) left.set(id, entry.n)
    const needed = left.get(id)!
    if (idx === ids.length - 1) {
      const tail = chars.slice(cursor).join('')
      left.set(id, Math.max(0, needed - canon(tail).length))
      cursor = chars.length
      return tail
    }
    const start = cursor
    let taken = 0
    while (cursor < chars.length && taken < needed) {
      taken += canon(chars[cursor]).length
      cursor++
    }
    left.set(id, Math.max(0, needed - taken))
    return chars.slice(start, cursor).join('')
  })
}

function attributeToIds(
  out: Map<string, string>,
  ids: string[] | undefined,
  raw: string,
  lock: BlockLock | undefined,
  left: Map<string, number>,
): void {
  const clean = ids?.filter(Boolean) ?? []
  if (!clean.length) return
  const parts = splitTextForLockIds(raw, clean, lock, left)
  for (let i = 0; i < clean.length; i++) {
    appendCollected(out, clean[i], parts[i] ?? '')
  }
}

function collectInlineLockIds(inlines: IrInline[], acc: Set<string>): void {
  for (const inline of inlines) {
    if (inline.kind === 'text' && inline.lockIds?.length) {
      for (const id of inline.lockIds) if (id) acc.add(id)
    } else if (inline.kind === 'link') {
      collectInlineLockIds(inline.children, acc)
    }
  }
}

function attributeInlineLocks(
  out: Map<string, string>,
  inlines: IrInline[],
  lock: BlockLock | undefined,
  left: Map<string, number>,
  fallbackIds?: string[],
): void {
  for (const inline of inlines) {
    if (inline.kind === 'text') {
      const ids = inline.lockIds?.length ? inline.lockIds : fallbackIds
      if (ids?.length) attributeToIds(out, ids, inline.text, lock, left)
    } else if (inline.kind === 'link') {
      attributeInlineLocks(out, inline.children, lock, left, fallbackIds)
    } else if (inline.kind === 'noteRef' && inline.label && fallbackIds?.length) {
      attributeToIds(out, fallbackIds, inline.label, lock, left)
    } else if (inline.kind === 'break' && fallbackIds?.length) {
      attributeToIds(out, fallbackIds, ' ', lock, left)
    }
  }
}

function attributeInlinesWithProvenance(
  out: Map<string, string>,
  inlines: IrInline[],
  provIds: string[] | undefined,
  lock: BlockLock | undefined,
  left: Map<string, number>,
): void {
  const inlineIds = new Set<string>()
  collectInlineLockIds(inlines, inlineIds)
  const blockIds = provIds?.filter(Boolean) ?? []

  if (inlineIds.size > 0) {
    // If block-level provenance covers all inline lockIds (or adds more from a merge) and
    // inline lockIds don't partition into >= 2 distinct inline-level IDs, attribute the full block text.
    const allInlineInBlock = [...inlineIds].every((id) => blockIds.includes(id))
    if (blockIds.length > 0 && allInlineInBlock && (inlineIds.size === 1 || inlineIds.size < blockIds.length)) {
      attributeToIds(out, blockIds, extractPlainText(inlines), lock, left)
      return
    }
    attributeInlineLocks(out, inlines, lock, left, blockIds.length === 1 ? blockIds : undefined)
    return
  }

  if (blockIds.length > 0) {
    attributeToIds(out, blockIds, extractPlainText(inlines), lock, left)
  }
}

function blockHasNestedProvenance(block: IrBlock): boolean {
  let found = false
  const checkInlines = (inlines: IrInline[]) => {
    const ids = new Set<string>()
    collectInlineLockIds(inlines, ids)
    if (ids.size > 0) found = true
  }
  switch (block.kind) {
    case 'blockquote':
    case 'aside':
      walkBlocks(block.blocks, (child) => {
        if (child.provenance?.blockLockIds?.length) found = true
        if (child.kind === 'paragraph' || child.kind === 'heading' || child.kind === 'indexEntry') checkInlines(child.inlines)
      })
      break
    case 'figure':
      if (block.caption) {
        walkBlocks(block.caption, (child) => {
          if (child.provenance?.blockLockIds?.length) found = true
          if (child.kind === 'paragraph' || child.kind === 'heading') checkInlines(child.inlines)
        })
      }
      break
    case 'list':
      for (const item of block.items) {
        if (item.provenance?.blockLockIds?.length) found = true
        walkBlocks(item.blocks, (child) => {
          if (child.provenance?.blockLockIds?.length) found = true
          if (child.kind === 'paragraph' || child.kind === 'heading') checkInlines(child.inlines)
        })
        if (item.sublists) {
          walkBlocks(item.sublists, (child) => {
            if (child.provenance?.blockLockIds?.length) found = true
          })
        }
      }
      break
    case 'table':
      if (block.caption) checkInlines(block.caption)
      for (const row of [...block.head, ...block.body, ...(block.foot ?? [])]) {
        if (row.provenance?.blockLockIds?.length) found = true
        for (const cell of row.cells) {
          if (cell.provenance?.blockLockIds?.length) found = true
          walkBlocks(cell.blocks, (child) => {
            if (child.provenance?.blockLockIds?.length) found = true
            if (child.kind === 'paragraph' || child.kind === 'heading') checkInlines(child.inlines)
          })
        }
      }
      break
    case 'toc': {
      const scanToc = (entries: IrTocEntry[]) => {
        for (const e of entries) {
          if (e.provenance?.blockLockIds?.length) found = true
          if (e.label) checkInlines(e.label)
          checkInlines(e.inlines)
          if (e.children) scanToc(e.children)
        }
      }
      scanToc(block.entries)
      break
    }
    default:
      break
  }
  return found
}

function extractBlocksPlainText(blocks: IrBlock[]): string {
  const parts: string[] = []
  walkBlocks(blocks, (b) => {
    if (b.kind === 'paragraph' || b.kind === 'heading' || b.kind === 'indexEntry') {
      const t = extractPlainText(b.inlines)
      if (t) parts.push(t)
    } else if (b.kind === 'verse') {
      for (const stanza of b.stanzas) {
        for (const line of stanza) {
          const t = extractPlainText(line)
          if (t) parts.push(t)
        }
      }
    } else if (b.kind === 'aside' && b.header) {
      const t = extractPlainText(b.header)
      if (t) parts.push(t)
    } else if (b.kind === 'table' && b.caption) {
      const t = extractPlainText(b.caption)
      if (t) parts.push(t)
    } else if (b.kind === 'toc') {
      const walkEntries = (entries: IrTocEntry[]) => {
        for (const e of entries) {
          if (e.label) {
            const lt = extractPlainText(e.label)
            if (lt) parts.push(lt)
          }
          const et = extractPlainText(e.inlines)
          if (et) parts.push(et)
          if (e.children) walkEntries(e.children)
        }
      }
      walkEntries(b.entries)
    }
  })
  return parts.join(' ')
}

function collectTocEntries(
  out: Map<string, string>,
  entries: IrTocEntry[],
  lock: BlockLock | undefined,
  left: Map<string, number>,
): void {
  for (const entry of entries) {
    const combined: IrInline[] = [
      ...(entry.label ?? []),
      ...(entry.label?.length && entry.inlines.length ? [{ kind: 'text', text: ' ' } as IrInline] : []),
      ...entry.inlines,
    ]
    attributeInlinesWithProvenance(out, combined, entry.provenance?.blockLockIds, lock, left)
    if (entry.children?.length) collectTocEntries(out, entry.children, lock, left)
  }
}

/**
 * Walk all sections (`opener` + `blocks`) and `notes` in `book`, collecting text in reading order
 * for every `blockLockId` referenced via `provenance.blockLockIds` or inline `text.lockIds`.
 */
export function collectIrLockText(book: IrBook): Map<string, string> {
  const out = new Map<string, string>()
  const lock = book.aiLock
  const left = new Map<string, number>()

  const visitBlocks = (blocks: IrBlock[]) => {
    walkBlocks(blocks, (block) => {
      const provIds = block.provenance?.blockLockIds
      switch (block.kind) {
        case 'paragraph':
        case 'heading':
        case 'indexEntry':
          attributeInlinesWithProvenance(out, block.inlines, provIds, lock, left)
          break
        case 'verse': {
          const allInlines: IrInline[] = []
          for (const stanza of block.stanzas) {
            for (const line of stanza) {
              if (allInlines.length) allInlines.push({ kind: 'text', text: ' ' })
              allInlines.push(...line)
            }
          }
          attributeInlinesWithProvenance(out, allInlines, provIds, lock, left)
          break
        }
        case 'aside':
          if (block.header) {
            attributeInlinesWithProvenance(
              out,
              block.header,
              blockHasNestedProvenance(block) ? undefined : provIds,
              lock,
              left,
            )
          }
          if (provIds?.length && !blockHasNestedProvenance(block) && !block.header?.length) {
            attributeToIds(out, provIds, extractBlocksPlainText(block.blocks), lock, left)
          }
          break
        case 'table':
          if (block.caption) {
            attributeInlinesWithProvenance(
              out,
              block.caption,
              blockHasNestedProvenance(block) ? undefined : provIds,
              lock,
              left,
            )
          }
          for (const row of [...block.head, ...block.body, ...(block.foot ?? [])]) {
            for (const cell of row.cells) {
              if (cell.provenance?.blockLockIds?.length) {
                const cellHasChildProv = cell.blocks.some((cb) => !!cb.provenance?.blockLockIds?.length)
                if (!cellHasChildProv) {
                  attributeToIds(out, cell.provenance.blockLockIds, extractBlocksPlainText(cell.blocks), lock, left)
                }
              }
            }
          }
          if (provIds?.length && !blockHasNestedProvenance(block)) {
            attributeToIds(out, provIds, extractBlocksPlainText([block]), lock, left)
          }
          break
        case 'toc':
          collectTocEntries(out, block.entries, lock, left)
          if (provIds?.length && !blockHasNestedProvenance(block)) {
            attributeToIds(out, provIds, extractBlocksPlainText([block]), lock, left)
          }
          break
        case 'list':
          for (const item of block.items) {
            if (item.provenance?.blockLockIds?.length) {
              const itemHasChildProv = item.blocks.some((ib) => !!ib.provenance?.blockLockIds?.length)
              if (!itemHasChildProv) {
                attributeToIds(out, item.provenance.blockLockIds, extractBlocksPlainText(item.blocks), lock, left)
              }
            }
          }
          if (provIds?.length && !blockHasNestedProvenance(block)) {
            attributeToIds(out, provIds, extractBlocksPlainText([block]), lock, left)
          }
          break
        case 'blockquote':
        case 'figure':
          if (provIds?.length && !blockHasNestedProvenance(block)) {
            attributeToIds(out, provIds, extractBlocksPlainText([block]), lock, left)
          }
          break
        default:
          break
      }
    })
  }

  for (const section of book.sections) {
    if (section.opener) {
      if (section.opener.label) attributeInlineLocks(out, section.opener.label, lock, left)
      if (section.opener.title) attributeInlineLocks(out, section.opener.title, lock, left)
      if (section.opener.subtitle) attributeInlineLocks(out, section.opener.subtitle, lock, left)
    }
    visitBlocks(section.blocks)
  }

  for (const note of Object.values(book.notes)) {
    const noteHasNested = note.blocks.some((b) => !!b.provenance?.blockLockIds?.length || blockHasNestedProvenance(b))
    if (note.provenance?.blockLockIds?.length && !noteHasNested) {
      attributeToIds(out, note.provenance.blockLockIds, extractBlocksPlainText(note.blocks), lock, left)
    } else {
      visitBlocks(note.blocks)
    }
  }

  return out
}

/**
 * Compare canonical text collected from `book` against `book.aiLock`, treating keys in
 * `book.omittedBlocks` as intentionally omitted rather than missing or mismatched.
 */
export function verifyIrLock(book: IrBook): IrLockResult {
  const collected = collectIrLockText(book)
  const lock = book.aiLock ?? {}
  const omittedSet = new Set(Object.keys(book.omittedBlocks ?? {}))
  const mismatches: string[] = []
  let matched = 0

  for (const [id, rawText] of collected) {
    const entry = lock[id]
    const canonical = canon(rawText)
    if (!entry || canonical.length !== entry.n || sha256(canonical) !== entry.h) {
      mismatches.push(id)
    } else {
      matched++
    }
  }

  const missing: string[] = []
  const omitted: string[] = []
  for (const id of Object.keys(lock)) {
    if (collected.has(id)) continue
    if (omittedSet.has(id)) omitted.push(id)
    else missing.push(id)
  }

  return {
    checked: collected.size,
    matched,
    mismatches,
    missing,
    omitted,
  }
}
