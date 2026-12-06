import type {
  IrBlock,
  IrBook,
  IrInline,
  IrTableBlock,
  IrTocEntry,
} from './types.ts'

/** Structural or accessibility validation finding on an `IrBook`. */
export interface IrIssue {
  level: 'error' | 'warn'
  code: string
  msg: string
  sectionId?: string
  blockId?: string
}

/** Visit every block in `blocks` in pre-order, recursing into nested block containers. */
export function walkBlocks(blocks: IrBlock[], fn: (block: IrBlock) => void): void {
  for (const block of blocks) {
    fn(block)
    switch (block.kind) {
      case 'blockquote':
      case 'aside':
        walkBlocks(block.blocks, fn)
        break
      case 'figure':
        if (block.caption) walkBlocks(block.caption, fn)
        break
      case 'list':
        for (const item of block.items) {
          walkBlocks(item.blocks, fn)
          if (item.sublists) walkBlocks(item.sublists, fn)
        }
        break
      case 'table':
        for (const row of [...block.head, ...block.body, ...(block.foot ?? [])]) {
          for (const cell of row.cells) walkBlocks(cell.blocks, fn)
        }
        break
      default:
        break
    }
  }
}

/** Extract concatenated plain text from `inlines` without altering characters inside `text` nodes. */
export function extractPlainText(inlines: IrInline[]): string {
  let out = ''
  for (const inline of inlines) {
    switch (inline.kind) {
      case 'text':
        out += inline.text
        break
      case 'link':
        out += extractPlainText(inline.children)
        break
      case 'noteRef':
        if (inline.label) out += inline.label
        break
      case 'break':
        out += ' '
        break
      case 'pageBreak':
      case 'anchor':
      case 'math':
        break
    }
  }
  return out
}

function walkInlines(inlines: IrInline[], fn: (inline: IrInline) => void): void {
  for (const inline of inlines) {
    fn(inline)
    if (inline.kind === 'link') walkInlines(inline.children, fn)
  }
}

function walkTocEntries(entries: IrTocEntry[], fn: (inline: IrInline) => void): void {
  for (const entry of entries) {
    if (entry.label) walkInlines(entry.label, fn)
    walkInlines(entry.inlines, fn)
    if (entry.children) walkTocEntries(entry.children, fn)
  }
}

function walkBlockInlines(block: IrBlock, fn: (inline: IrInline) => void): void {
  switch (block.kind) {
    case 'paragraph':
    case 'heading':
    case 'indexEntry':
      walkInlines(block.inlines, fn)
      break
    case 'verse':
      for (const stanza of block.stanzas) {
        for (const line of stanza) walkInlines(line, fn)
      }
      break
    case 'table':
      if (block.caption) walkInlines(block.caption, fn)
      break
    case 'aside':
      if (block.header) walkInlines(block.header, fn)
      break
    case 'toc':
      walkTocEntries(block.entries, fn)
      break
    default:
      break
  }
}

function validateTable(
  block: IrTableBlock,
  accessible: boolean,
  issues: IrIssue[],
  sectionId?: string,
): void {
  const rows = [...block.head, ...block.body, ...(block.foot ?? [])]
  let hasHeader = false
  for (const row of rows) {
    if (row.cells.length === 0) {
      issues.push({
        level: 'error',
        code: 'EMPTY_TABLE_ROW',
        msg: 'Table row contains no cells.',
        sectionId,
        blockId: block.id,
      })
      continue
    }
    for (const cell of row.cells) {
      if (cell.isHeader) hasHeader = true
      if (cell.colspan !== undefined && (!Number.isInteger(cell.colspan) || cell.colspan < 1)) {
        issues.push({
          level: 'error',
          code: 'INVALID_TABLE_SPAN',
          msg: `Invalid table cell colspan (${cell.colspan}); expected integer >= 1.`,
          sectionId,
          blockId: block.id,
        })
      }
      if (cell.rowspan !== undefined && (!Number.isInteger(cell.rowspan) || cell.rowspan < 1)) {
        issues.push({
          level: 'error',
          code: 'INVALID_TABLE_SPAN',
          msg: `Invalid table cell rowspan (${cell.rowspan}); expected integer >= 1.`,
          sectionId,
          blockId: block.id,
        })
      }
    }
  }
  if (accessible && rows.length > 0 && !hasHeader) {
    issues.push({
      level: 'warn',
      code: 'TABLE_NO_HEADER',
      msg: 'Table has no header cells (isHeader) in accessible profile.',
      sectionId,
      blockId: block.id,
    })
  }
}

/** Validate structural and referential integrity of an `IrBook`. */
export function validateIr(book: IrBook): IrIssue[] {
  const issues: IrIssue[] = []
  const accessible = book.meta.profile !== 'standard'
  const seenSectionIds = new Set<string>()
  const seenBlockIds = new Set<string>()

  const checkInlines = (inlines: IrInline[], sectionId?: string, blockId?: string) => {
    walkInlines(inlines, (inline) => {
      if (inline.kind === 'noteRef' && !Object.hasOwn(book.notes, inline.noteId)) {
        issues.push({
          level: 'error',
          code: 'BROKEN_NOTE_REF',
          msg: `Note reference points to missing note "${inline.noteId}".`,
          sectionId,
          blockId,
        })
      }
    })
  }

  const checkBlock = (block: IrBlock, sectionId?: string) => {
    if (block.id) {
      if (seenBlockIds.has(block.id)) {
        issues.push({
          level: 'error',
          code: 'DUPLICATE_BLOCK_ID',
          msg: `Duplicate block id "${block.id}".`,
          sectionId,
          blockId: block.id,
        })
      } else {
        seenBlockIds.add(block.id)
      }
    }

    walkBlockInlines(block, (inline) => {
      if (inline.kind === 'noteRef' && !Object.hasOwn(book.notes, inline.noteId)) {
        issues.push({
          level: 'error',
          code: 'BROKEN_NOTE_REF',
          msg: `Note reference points to missing note "${inline.noteId}".`,
          sectionId,
          blockId: block.id,
        })
      }
    })

    if (block.kind === 'figure' && !Object.hasOwn(book.assets, block.assetId)) {
      issues.push({
        level: 'error',
        code: 'BROKEN_ASSET_REF',
        msg: `Figure references missing asset "${block.assetId}".`,
        sectionId,
        blockId: block.id,
      })
    }

    if (block.kind === 'toc' && block.frameAssetId !== undefined && !Object.hasOwn(book.assets, block.frameAssetId)) {
      issues.push({
        level: 'error',
        code: 'BROKEN_ASSET_REF',
        msg: `TOC frame references missing asset "${block.frameAssetId}".`,
        sectionId,
        blockId: block.id,
      })
    }

    if (block.kind === 'table') {
      validateTable(block, accessible, issues, sectionId)
    }
  }

  for (const section of book.sections) {
    const sid = section.id || undefined

    if (!section.id.trim()) {
      issues.push({
        level: 'error',
        code: 'EMPTY_SECTION_ID',
        msg: 'Section has an empty id.',
      })
    } else if (seenSectionIds.has(section.id)) {
      issues.push({
        level: 'error',
        code: 'DUPLICATE_SECTION_ID',
        msg: `Duplicate section id "${section.id}".`,
        sectionId: section.id,
      })
    } else {
      seenSectionIds.add(section.id)
    }

    if (!section.stem.trim()) {
      issues.push({
        level: 'error',
        code: 'EMPTY_SECTION_STEM',
        msg: 'Section has an empty stem.',
        sectionId: sid,
      })
    }

    if (section.opener) {
      if (section.opener.label) checkInlines(section.opener.label, sid, section.opener.headId)
      if (section.opener.title) checkInlines(section.opener.title, sid, section.opener.headId)
      if (section.opener.subtitle) checkInlines(section.opener.subtitle, sid, section.opener.headId)
    }

    let lastHeadingLevel = section.opener?.title && section.opener.title.length > 0 ? 1 : 0

    walkBlocks(section.blocks, (block) => {
      checkBlock(block, sid)
      if (accessible && block.kind === 'heading') {
        if (block.level > lastHeadingLevel + 1) {
          issues.push({
            level: 'warn',
            code: 'SKIPPED_HEADING_LEVEL',
            msg: `Heading level h${block.level} skips level(s) after ${lastHeadingLevel === 0 ? 'document start' : `h${lastHeadingLevel}`}.`,
            sectionId: sid,
            blockId: block.id,
          })
        }
        lastHeadingLevel = block.level
      }
    })
  }

  for (const note of Object.values(book.notes)) {
    walkBlocks(note.blocks, (block) => checkBlock(block, note.sourceSectionId))
  }

  return issues
}
