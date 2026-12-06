import { canon } from '../ai/lock.ts'
import type {
  IrBlock,
  IrBlockquoteBlock,
  IrHeadingBlock,
  IrInline,
  IrMarks,
  IrParagraphBlock,
  IrProvenance,
  IrSection,
  IrTextInline,
  IrTocEntry,
} from './types.ts'
import { extractPlainText, walkBlocks } from './validate.ts'

export type IrAlign = 'left' | 'center' | 'right' | 'justify'
export type IrStyleProp = 'bold' | 'italic' | 'smallCaps'
export type IrRole =
  | 'body'
  | 'h1'
  | 'h2'
  | 'h3'
  | 'h4'
  | 'h5'
  | 'h6'
  | 'epigraph'
  | 'quote'
  | 'attribution'
  | 'caption'
  | 'decoration'

export type IrEditAction =
  | { type: 'align'; value: IrAlign }
  | { type: 'style'; prop: IrStyleProp }
  | { type: 'rangeStyle'; prop: IrStyleProp; start: number; end: number }
  | { type: 'indent'; delta: 1 | -1 }
  | { type: 'role'; value: IrRole }
  | { type: 'split'; offset: number }
  | { type: 'join' }

function cleanMarks(marks?: IrMarks): IrMarks | undefined {
  if (!marks) return undefined
  const next: IrMarks = {}
  if (marks.italic) next.italic = true
  if (marks.bold) next.bold = true
  if (marks.smallCaps) next.smallCaps = true
  if (marks.upper) next.upper = true
  if (marks.sup) next.sup = true
  if (marks.sub) next.sub = true
  if (marks.underline) next.underline = true
  if (marks.strike) next.strike = true
  if (marks.code) next.code = true
  if (marks.className) next.className = marks.className
  if (marks.decls && Object.keys(marks.decls).length) next.decls = { ...marks.decls }
  return Object.keys(next).length ? next : undefined
}

function withMark(marks: IrMarks | undefined, prop: IrStyleProp, enabled: boolean): IrMarks | undefined {
  const next: IrMarks = { ...(marks ?? {}) }
  if (enabled) next[prop] = true
  else delete next[prop]
  return cleanMarks(next)
}

function sameMarks(a?: IrMarks, b?: IrMarks): boolean {
  const ca = cleanMarks(a)
  const cb = cleanMarks(b)
  if (!ca && !cb) return true
  if (!ca || !cb) return false
  const ka = Object.keys(ca) as (keyof IrMarks)[]
  const kb = Object.keys(cb) as (keyof IrMarks)[]
  if (ka.length !== kb.length) return false
  return ka.every((k) => {
    if (k === 'decls') {
      const da = ca.decls ?? {}
      const db = cb.decls ?? {}
      const dka = Object.keys(da)
      const dkb = Object.keys(db)
      return dka.length === dkb.length && dka.every((dk) => da[dk] === db[dk])
    }
    return ca[k] === cb[k]
  })
}

function sameStringArray(a?: string[], b?: string[]): boolean {
  if (!a?.length && !b?.length) return true
  if (!a || !b || a.length !== b.length) return false
  return a.every((v, i) => v === b[i])
}

function coalesceInlines(inlines: IrInline[]): IrInline[] {
  const out: IrInline[] = []
  for (const inline of inlines) {
    if (inline.kind === 'link') {
      out.push({ ...inline, children: coalesceInlines(inline.children) })
      continue
    }
    if (inline.kind === 'text') {
      if (!inline.text) continue
      const cleaned = cleanMarks(inline.marks)
      const prev = out[out.length - 1]
      if (
        prev &&
        prev.kind === 'text' &&
        prev.lang === inline.lang &&
        sameMarks(prev.marks, cleaned) &&
        sameStringArray(prev.lockIds, inline.lockIds)
      ) {
        out[out.length - 1] = { ...prev, text: prev.text + inline.text }
        continue
      }
      const { marks: _drop, ...rest } = inline
      out.push(cleaned ? { ...rest, marks: cleaned } : rest)
      continue
    }
    out.push(inline)
  }
  return out
}

function collectTextNodes(inlines: IrInline[], acc: IrTextInline[] = []): IrTextInline[] {
  for (const inline of inlines) {
    if (inline.kind === 'text') acc.push(inline)
    else if (inline.kind === 'link') collectTextNodes(inline.children, acc)
  }
  return acc
}

function mapTextNodes(inlines: IrInline[], fn: (t: IrTextInline) => IrTextInline): IrInline[] {
  return inlines.map((inline) => {
    if (inline.kind === 'text') return fn(inline)
    if (inline.kind === 'link') return { ...inline, children: mapTextNodes(inline.children, fn) }
    return inline
  })
}

function inlineTextLength(inline: IrInline): number {
  switch (inline.kind) {
    case 'text':
      return inline.text.length
    case 'link':
      return extractPlainText(inline.children).length
    case 'noteRef':
      return inline.label?.length ?? 0
    case 'break':
      return 1
    case 'pageBreak':
    case 'anchor':
    case 'math':
      return 0
  }
}

function styleAtOffset(inlines: IrInline[], offset: number, prop: IrStyleProp): boolean | undefined {
  let pos = 0
  for (const inline of inlines) {
    const len = inlineTextLength(inline)
    if (inline.kind === 'text') {
      if (len > 0 && offset < pos + len) return !!inline.marks?.[prop]
    } else if (inline.kind === 'link') {
      if (len > 0 && offset < pos + len) {
        const inner = styleAtOffset(inline.children, Math.max(0, offset - pos), prop)
        if (inner !== undefined) return inner
      }
    }
    pos += len
  }
  return undefined
}

function applyRangeStyleInlines(
  inlines: IrInline[],
  start: number,
  end: number,
  prop: IrStyleProp,
  enable: boolean,
  baseOffset = 0,
): { inlines: IrInline[]; nextOffset: number } {
  const out: IrInline[] = []
  let pos = baseOffset

  for (const inline of inlines) {
    const len = inlineTextLength(inline)
    const nodeStart = pos
    const nodeEnd = pos + len

    if (inline.kind === 'link') {
      if (nodeEnd <= start || nodeStart >= end) {
        out.push(inline)
      } else {
        const res = applyRangeStyleInlines(inline.children, start, end, prop, enable, nodeStart)
        out.push({ ...inline, children: res.inlines })
      }
      pos = nodeEnd
      continue
    }

    if (inline.kind === 'text') {
      if (nodeEnd <= start || nodeStart >= end || len === 0) {
        out.push(inline)
      } else {
        const cutA = Math.max(0, start - nodeStart)
        const cutB = Math.min(len, end - nodeStart)
        if (cutA > 0) {
          out.push({ ...inline, text: inline.text.slice(0, cutA) })
        }
        if (cutA < cutB) {
          const nextMarks = withMark(inline.marks, prop, enable)
          const { marks: _drop, ...rest } = inline
          out.push({
            ...rest,
            text: inline.text.slice(cutA, cutB),
            ...(nextMarks ? { marks: nextMarks } : {}),
          })
        }
        if (cutB < len) {
          out.push({ ...inline, text: inline.text.slice(cutB) })
        }
      }
      pos = nodeEnd
      continue
    }

    out.push(inline)
    pos = nodeEnd
  }

  return { inlines: out, nextOffset: pos }
}

function toggleBlockStyle(block: IrBlock, prop: IrStyleProp): IrBlock {
  if (block.kind === 'paragraph' || block.kind === 'heading' || block.kind === 'indexEntry') {
    const texts = collectTextNodes(block.inlines).filter((t) => t.text.length > 0)
    const allOn = texts.length > 0 && texts.every((t) => !!t.marks?.[prop])
    const nextInlines = coalesceInlines(
      mapTextNodes(block.inlines, (t) => ({ ...t, marks: withMark(t.marks, prop, !allOn) })),
    )
    return { ...block, inlines: nextInlines }
  }
  if (block.kind === 'blockquote' || block.kind === 'aside') {
    return { ...block, blocks: block.blocks.map((b) => toggleBlockStyle(b, prop)) }
  }
  throw new Error(`Cannot toggle inline style on block of kind "${block.kind}".`)
}

function splitInlinesAt(inlines: IrInline[], offset: number): [IrInline[], IrInline[]] {
  const left: IrInline[] = []
  const right: IrInline[] = []
  let pos = 0

  for (const inline of inlines) {
    const len = inlineTextLength(inline)
    const nodeStart = pos
    const nodeEnd = pos + len

    if (len === 0) {
      if (pos < offset) left.push(inline)
      else right.push(inline)
      continue
    }

    if (nodeEnd <= offset) {
      left.push(inline)
    } else if (nodeStart >= offset) {
      right.push(inline)
    } else if (inline.kind === 'text') {
      const cut = offset - nodeStart
      if (cut > 0) left.push({ ...inline, text: inline.text.slice(0, cut) })
      if (cut < len) right.push({ ...inline, text: inline.text.slice(cut) })
    } else if (inline.kind === 'link') {
      const [lKids, rKids] = splitInlinesAt(inline.children, offset - nodeStart)
      if (lKids.length) left.push({ ...inline, children: lKids })
      if (rKids.length) right.push({ ...inline, children: rKids })
    } else {
      // Non-splittable inline with text length (e.g. noteRef or break)
      if (offset - nodeStart < len) right.push(inline)
      else left.push(inline)
    }

    pos = nodeEnd
  }

  return [left, right]
}

function trimTrailingWhitespace(inlines: IrInline[]): IrInline[] {
  const out = inlines.map((i) => ({ ...i }))
  while (out.length > 0) {
    const last = out[out.length - 1]
    if (last.kind === 'text') {
      const trimmed = last.text.replace(/\s+$/u, '')
      if (trimmed.length === 0) {
        out.pop()
        continue
      }
      out[out.length - 1] = { ...last, text: trimmed }
      break
    }
    if (last.kind === 'link') {
      const trimmedKids = trimTrailingWhitespace(last.children)
      if (trimmedKids.length === 0) {
        out.pop()
        continue
      }
      out[out.length - 1] = { ...last, children: trimmedKids }
      break
    }
    if (last.kind === 'break') {
      out.pop()
      continue
    }
    break
  }
  return out
}

function trimLeadingWhitespace(inlines: IrInline[]): IrInline[] {
  const out = inlines.map((i) => ({ ...i }))
  while (out.length > 0) {
    const first = out[0]
    if (first.kind === 'text') {
      const trimmed = first.text.replace(/^\s+/u, '')
      if (trimmed.length === 0) {
        out.shift()
        continue
      }
      out[0] = { ...first, text: trimmed }
      break
    }
    if (first.kind === 'link') {
      const trimmedKids = trimLeadingWhitespace(first.children)
      if (trimmedKids.length === 0) {
        out.shift()
        continue
      }
      out[0] = { ...first, children: trimmedKids }
      break
    }
    if (first.kind === 'break') {
      out.shift()
      continue
    }
    break
  }
  return out
}

function cloneProvenance(prov?: IrProvenance): IrProvenance | undefined {
  if (!prov) return undefined
  return {
    ...prov,
    blockLockIds: prov.blockLockIds ? [...prov.blockLockIds] : undefined,
    pdfBox: prov.pdfBox ? ([...prov.pdfBox] as [number, number, number, number]) : undefined,
    pdfLines: prov.pdfLines ? [...prov.pdfLines] : undefined,
  }
}

function extractBlockInlines(block: IrBlock): IrInline[] {
  if (block.kind === 'paragraph' || block.kind === 'heading' || block.kind === 'indexEntry') {
    return block.inlines
  }
  if (block.kind === 'blockquote') {
    const out: IrInline[] = []
    block.blocks.forEach((child, idx) => {
      if (idx > 0 && out.length > 0) out.push({ kind: 'text', text: ' ' })
      out.push(...extractBlockInlines(child))
    })
    return out
  }
  throw new Error(`Cannot change role of block kind "${block.kind}".`)
}

function applyRole(block: IrBlock, role: IrRole): IrBlock {
  const inlines = extractBlockInlines(block)
  const base = {
    ...(block.id ? { id: block.id } : {}),
    ...(block.align ? { align: block.align } : {}),
    ...(block.lang ? { lang: block.lang } : {}),
    ...(block.provenance ? { provenance: cloneProvenance(block.provenance) } : {}),
  }

  if (/^h[1-6]$/.test(role)) {
    const level = Number(role[1]) as 1 | 2 | 3 | 4 | 5 | 6
    const out: IrHeadingBlock = {
      ...base,
      kind: 'heading',
      level,
      inlines,
    }
    return out
  }

  if (role === 'quote') {
    const out: IrBlockquoteBlock = {
      ...base,
      kind: 'blockquote',
      className: 'extract1',
      blocks: [{ kind: 'paragraph', variant: 'noindent', inlines }],
    }
    return out
  }

  const paraBase: IrParagraphBlock = {
    ...base,
    kind: 'paragraph',
    inlines,
  }

  switch (role) {
    case 'body':
      return { ...paraBase, variant: 'body' }
    case 'epigraph':
      return { ...paraBase, variant: 'noindent', className: 'epigraph' }
    case 'attribution':
      return { ...paraBase, variant: 'noindent', className: 'attribution', align: 'right' }
    case 'caption':
      return { ...paraBase, variant: 'caption', className: 'caption1' }
    case 'decoration':
      return { ...paraBase, variant: 'noindent', className: 'decoration' }
    default:
      throw new Error(`Unsupported role "${role}".`)
  }
}

/**
 * Apply a pure, immutable `IrEditAction` to `section.blocks[blockIndex]`.
 * Returns the updated `IrSection` and the cursor's next block index.
 */
export function applyIrAction(
  section: IrSection,
  blockIndex: number,
  action: IrEditAction,
): { section: IrSection; nextIndex: number } {
  const block = section.blocks[blockIndex]
  if (!block) {
    throw new Error('That block is no longer in the section.')
  }

  const blocks = [...section.blocks]

  switch (action.type) {
    case 'align': {
      blocks[blockIndex] = { ...block, align: action.value }
      return { section: { ...section, blocks }, nextIndex: blockIndex }
    }

    case 'style': {
      blocks[blockIndex] = toggleBlockStyle(block, action.prop)
      return { section: { ...section, blocks }, nextIndex: blockIndex }
    }

    case 'rangeStyle': {
      if (block.kind !== 'paragraph' && block.kind !== 'heading' && block.kind !== 'indexEntry') {
        throw new Error(`Cannot apply rangeStyle to block kind "${block.kind}".`)
      }
      const total = extractPlainText(block.inlines).length
      if (!(action.start >= 0 && action.end > action.start && action.end <= total)) {
        throw new Error('Select some text inside the block first.')
      }
      const isOn = styleAtOffset(block.inlines, action.start, action.prop) ?? false
      const { inlines } = applyRangeStyleInlines(block.inlines, action.start, action.end, action.prop, !isOn)
      blocks[blockIndex] = { ...block, inlines: coalesceInlines(inlines) }
      return { section: { ...section, blocks }, nextIndex: blockIndex }
    }

    case 'indent': {
      if (block.kind === 'paragraph') {
        const next = Math.max(0, (block.indentLevel ?? 0) + action.delta)
        blocks[blockIndex] = { ...block, indentLevel: next }
        return { section: { ...section, blocks }, nextIndex: blockIndex }
      }
      if (block.kind === 'blockquote') {
        const next = Math.max(0, Math.round(((block.insetLeftEm ?? 0) + action.delta * 1.5) * 10) / 10)
        blocks[blockIndex] = { ...block, insetLeftEm: next }
        return { section: { ...section, blocks }, nextIndex: blockIndex }
      }
      throw new Error(`Cannot indent block of kind "${block.kind}".`)
    }

    case 'role': {
      blocks[blockIndex] = applyRole(block, action.value)
      return { section: { ...section, blocks }, nextIndex: blockIndex }
    }

    case 'split': {
      if (block.kind !== 'paragraph' && block.kind !== 'heading') {
        throw new Error(`Cannot split block of kind "${block.kind}".`)
      }
      const total = extractPlainText(block.inlines).length
      if (action.offset <= 0 || action.offset >= total) {
        throw new Error('Put the cursor inside the line, between two words, to split it.')
      }
      const [rawLeft, rawRight] = splitInlinesAt(block.inlines, action.offset)
      const leftInlines = coalesceInlines(trimTrailingWhitespace(rawLeft))
      const rightInlines = coalesceInlines(trimLeadingWhitespace(rawRight))

      const first: IrBlock = { ...block, inlines: leftInlines }
      const { id: _dropId, ...rest } = block
      const second: IrBlock = {
        ...rest,
        inlines: rightInlines,
        ...(block.provenance ? { provenance: cloneProvenance(block.provenance) } : {}),
      }
      blocks.splice(blockIndex, 1, first, second)
      return { section: { ...section, blocks }, nextIndex: blockIndex + 1 }
    }

    case 'join': {
      const next = section.blocks[blockIndex + 1]
      if (!next) {
        throw new Error('There is no block after this one to join it with.')
      }
      if (
        (block.kind !== 'paragraph' && block.kind !== 'heading') ||
        (next.kind !== 'paragraph' && next.kind !== 'heading')
      ) {
        throw new Error('Cannot join blocks of these kinds.')
      }
      const aText = extractPlainText(block.inlines)
      const bText = extractPlainText(next.inlines)
      const sep: IrInline[] =
        aText && bText && !/\s$/u.test(aText) && !/^\s/u.test(bText) ? [{ kind: 'text', text: ' ' }] : []
      const mergedInlines = coalesceInlines([...block.inlines, ...sep, ...next.inlines])

      const lockIds = [
        ...(block.provenance?.blockLockIds ?? []),
        ...(next.provenance?.blockLockIds ?? []),
      ].filter(Boolean)
      const uniqueLockIds = [...new Set(lockIds)]
      const mergedProv =
        block.provenance || next.provenance
          ? {
              ...(next.provenance ? cloneProvenance(next.provenance) : {}),
              ...(block.provenance ? cloneProvenance(block.provenance) : {}),
              ...(uniqueLockIds.length ? { blockLockIds: uniqueLockIds } : {}),
            }
          : undefined

      const merged: IrBlock = {
        ...block,
        inlines: mergedInlines,
        ...(mergedProv ? { provenance: mergedProv } : {}),
      }
      blocks.splice(blockIndex, 2, merged)
      return { section: { ...section, blocks }, nextIndex: blockIndex }
    }
  }
}

/** Extract the canonical (`canon()`) letter sequence of an entire `IrSection` for zero-text-change checks. */
export function sectionCanonicalText(section: IrSection): string {
  const parts: string[] = []
  if (section.opener) {
    if (section.opener.label) parts.push(extractPlainText(section.opener.label))
    if (section.opener.title) parts.push(extractPlainText(section.opener.title))
    if (section.opener.subtitle) parts.push(extractPlainText(section.opener.subtitle))
  }
  walkBlocks(section.blocks, (block) => {
    switch (block.kind) {
      case 'paragraph':
      case 'heading':
      case 'indexEntry':
        parts.push(extractPlainText(block.inlines))
        break
      case 'verse':
        for (const stanza of block.stanzas) {
          for (const line of stanza) parts.push(extractPlainText(line))
        }
        break
      case 'aside':
        if (block.header) parts.push(extractPlainText(block.header))
        break
      case 'table':
        if (block.caption) parts.push(extractPlainText(block.caption))
        break
      case 'toc': {
        const walkToc = (entries: IrTocEntry[]) => {
          for (const entry of entries) {
            if (entry.label) parts.push(extractPlainText(entry.label))
            parts.push(extractPlainText(entry.inlines))
            if (entry.children) walkToc(entry.children)
          }
        }
        walkToc(block.entries)
        break
      }
      default:
        break
    }
  })
  return canon(parts.join(''))
}

/** Assert that an edit preserved the canonical text of `before` and `after` identically. */
export function assertZeroTextChange(before: IrSection, after: IrSection): void {
  const a = sectionCanonicalText(before)
  const b = sectionCanonicalText(after)
  if (a !== b) {
    throw new Error(`Section canonical text changed (before ${a.length} chars, after ${b.length} chars).`)
  }
}
