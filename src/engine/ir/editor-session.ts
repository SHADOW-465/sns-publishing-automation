import { popHistory, pushHistory, type UndoEntry } from '../../ui/use-undo.ts'
import type { Section } from '../epub/package.ts'
import { applyIrAction, assertZeroTextChange, type IrEditAction } from './edit-ops.ts'
import { verifyIrLock, type IrLockResult } from './provenance.ts'
import { renderBookSections, type RenderOptions } from './render-xhtml.ts'
import type { IrBook } from './types.ts'

const MAX_IR_UNDO = 50

export interface IrEditRecord {
  sectionId: string
  blockIndex: number
  action: IrEditAction
  label: string
}

interface IrSnapshot {
  book: IrBook
  ops: IrEditRecord[]
}

/**
 * Immutable IR editing session with bounded 50-step undo/redo, zero-text-change assertions,
 * AI lock verification, and deterministic Accessible / Standard XHTML rendering.
 */
export class IrEditorSession {
  book: IrBook
  ops: IrEditRecord[] = []
  private past: UndoEntry<IrSnapshot>[] = []
  private future: UndoEntry<IrSnapshot>[] = []

  constructor(book: IrBook) {
    this.book = book
  }

  get canUndo(): boolean {
    return this.past.length > 0
  }

  get canRedo(): boolean {
    return this.future.length > 0
  }

  get lastLabel(): string | undefined {
    return this.past[this.past.length - 1]?.label
  }

  private snapshot(label: string): void {
    this.past = pushHistory(this.past, label, { book: this.book, ops: this.ops }, MAX_IR_UNDO)
    this.future = []
  }

  /** Apply one IR edit to a block, assert zero canonical text change, push undo snapshot, and return the next block index. */
  apply(sectionId: string, blockIndex: number, action: IrEditAction, label: string): number {
    const sectionIdx = this.book.sections.findIndex((s) => s.id === sectionId)
    if (sectionIdx < 0) {
      throw new Error(`Section "${sectionId}" is not in the book.`)
    }
    const prevSection = this.book.sections[sectionIdx]
    const { section: nextSection, nextIndex } = applyIrAction(prevSection, blockIndex, action)
    assertZeroTextChange(prevSection, nextSection)

    this.snapshot(label)
    const nextSections = [...this.book.sections]
    nextSections[sectionIdx] = nextSection
    this.book = { ...this.book, sections: nextSections }
    this.ops = [...this.ops, { sectionId, blockIndex, action, label }]
    return nextIndex
  }

  /** Revert the most recent edit, if any. */
  undo(): boolean {
    const { entry, rest } = popHistory(this.past)
    if (!entry) return false
    this.future = pushHistory(this.future, entry.label, { book: this.book, ops: this.ops }, MAX_IR_UNDO)
    this.past = rest
    this.book = entry.state.book
    this.ops = entry.state.ops
    return true
  }

  /** Re-apply the most recently undone edit, if any. */
  redo(): boolean {
    const { entry, rest } = popHistory(this.future)
    if (!entry) return false
    this.past = pushHistory(this.past, entry.label, { book: this.book, ops: this.ops }, MAX_IR_UNDO)
    this.future = rest
    this.book = entry.state.book
    this.ops = entry.state.ops
    return true
  }

  /** Verify all provenance lock entries in the current IR book against `book.aiLock`. */
  verifyLock(): IrLockResult {
    return verifyIrLock(this.book)
  }

  /** Deterministically render a single section from the current IR book. */
  renderSection(sectionId: string, opts?: RenderOptions): Section {
    const section = renderBookSections(this.book, opts).find((s) => s.id === sectionId)
    if (!section) {
      throw new Error(`Section "${sectionId}" is not in the book.`)
    }
    return section
  }

  /** Deterministically render all sections ready for `packageEpub()`. */
  renderAll(opts?: RenderOptions): Section[] {
    return renderBookSections(this.book, opts)
  }
}
