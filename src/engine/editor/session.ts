// The editing session of one built book: the files as they are now, the structured overlay of every layout edit (so a rebuild can
// re-apply them), undo/redo, and the text baseline that proves the words did not change. Pure: no React, no DOM beyond Document.
import type { Files } from '../zip.ts'
import { popHistory, pushHistory, type UndoEntry } from '../../ui/use-undo.ts'
import { recordTrainingLabel } from '../review/training.ts'
import { blocksOf, blockFeatures, blockText, hashText, parseXhtml, serializeXhtml, similarKey, XHTML_PATH, type BlockFeatures } from './blocks.ts'
import { applyAction, formatOf, roleOf, type EditAction } from './ops.ts'
import { rebase, takeBaseline, verifyText, type TextBaseline, type TextLockResult } from './lock.ts'
import { joinSplitWordInHtml, stripSoftHyphensInHtml } from '../../ui/fix-actions.ts'
import { bytes, text } from '../zip.ts'

/** A hyphen fix a person asked for on a card. The only edits that touch a character: a hyphen left from a printed line end, or a hidden one. */
export type TextFix = { type: 'joinWord'; broken: string } | { type: 'stripSoft' }
const isTextFix = (a: EditAction | TextFix): a is TextFix => a.type === 'joinWord' || a.type === 'stripSoft'
function fixHyphens(html: string, fix: TextFix): { html: string; count: number } {
  if (fix.type === 'joinWord') return joinSplitWordInHtml(html, fix.broken)
  const r = stripSoftHyphensInHtml(html)
  return { html: r.html, count: r.removed }
}

/** One layout decision, kept so a rebuild can replay it. `hash` is the letters of the block it was made on: a replay skips a block whose letters differ. */
export interface EditOp {
  file: string
  /** 0-based block on the page at the time of the edit (earlier ops already applied) */
  block: number
  hash: string
  action: EditAction | TextFix
}

interface Snapshot { files: Files; ops: EditOp[]; baseline: TextBaseline }

export interface ReplayResult { files: Files; applied: number; skipped: EditOp[]; /** pages where a hyphen fix was replayed */ hyphenPages: Set<string> }

/** Apply a list of ops to freshly built files. An op whose block is gone or whose letters differ is skipped and returned, never forced. */
export function replayOps(files: Files, ops: EditOp[]): ReplayResult {
  const docs = new Map<string, Document>()
  const skipped: EditOp[] = []
  const hyphenPages = new Set<string>()
  let applied = 0
  for (const op of ops) {
    const data = files.get(op.file)
    if (!data) { skipped.push(op); continue }
    let doc = docs.get(op.file)
    if (!doc) { doc = parseXhtml(data); docs.set(op.file, doc) }
    if (isTextFix(op.action)) {
      const r = fixHyphens(text(serializeXhtml(doc, data)), op.action)
      if (!r.count) { skipped.push(op); continue }
      docs.set(op.file, parseXhtml(bytes(r.html)))
      hyphenPages.add(op.file)
      applied++
      continue
    }
    const el = blocksOf(doc)[op.block]
    if (!el || hashText(blockText(el)) !== op.hash) { skipped.push(op); continue }
    try {
      applyAction(doc, op.block, op.action)
      applied++
    } catch {
      skipped.push(op)
    }
  }
  const out: Files = new Map(files)
  for (const [path, doc] of docs) out.set(path, serializeXhtml(doc, files.get(path)))
  return { files: out, applied, skipped, hyphenPages }
}

export class EditorSession {
  files: Files
  ops: EditOp[] = []
  baseline: TextBaseline
  private past: UndoEntry<Snapshot>[] = []
  private future: UndoEntry<Snapshot>[] = []
  /** features of the selected block as detected, before the person changed it: what "apply to similar" matches on */
  private detected?: { file: string; block: number; features: BlockFeatures }

  constructor(files: Files, baseline: TextBaseline = takeBaseline(files)) {
    this.files = files
    this.baseline = baseline
  }

  get canUndo() { return this.past.length > 0 }
  get canRedo() { return this.future.length > 0 }
  get lastLabel() { return this.past[this.past.length - 1]?.label }

  private snapshot(label: string) {
    this.past = pushHistory(this.past, label, { files: this.files, ops: this.ops, baseline: this.baseline }, 50)
    this.future = []
  }

  /** The person clicked a block: remember how it was detected, before any change. */
  select(file: string, block: number): BlockFeatures | undefined {
    const data = this.files.get(file)
    if (!data) return undefined
    const el = blocksOf(parseXhtml(data))[block]
    if (!el) return undefined
    const features = blockFeatures(el)
    if (this.detected?.file !== file || this.detected.block !== block) this.detected = { file, block, features }
    return features
  }

  featuresOf(file: string, block: number): BlockFeatures | undefined {
    const el = blocksOf(parseXhtml(this.files.get(file)!))[block]
    return el ? blockFeatures(el) : undefined
  }

  /** Apply one edit; returns the block the cursor belongs in. Throws a plain sentence when the edit cannot be done. */
  apply(file: string, block: number, action: EditAction, label: string, reviewId?: string): number {
    const data = this.files.get(file)
    if (!data) throw new Error('That page is not in the book.')
    const doc = parseXhtml(data)
    const before = blocksOf(doc)[block]
    if (!before) throw new Error('That block is no longer on the page.')
    const hash = hashText(blockText(before))
    const features = blockFeatures(before)
    const next = applyAction(doc, block, action)
    this.snapshot(label)
    this.files = new Map(this.files).set(file, serializeXhtml(doc, data))
    this.ops = [...this.ops, { file, block, hash, action }]
    if (action.type === 'role') recordTrainingLabel({ kind: 'role-chosen', file, block: block + 1, features: this.detected?.file === file && this.detected.block === block ? this.detected.features : features, role: action.value, reviewId })
    return next
  }

  /**
   * Take line-end or hidden hyphens out, on one page or (no page) everywhere. One undo step, kept with the layout edits so a rebuild
   * replays both. The text check follows it only if hyphens are all that changed. Returns how many were fixed.
   */
  fixText(fix: TextFix, label: string, file?: string): number {
    const files = new Map(this.files)
    const added: EditOp[] = []
    let baseline = this.baseline
    let count = 0
    for (const path of file ? [file] : [...files.keys()].filter((p) => XHTML_PATH.test(p))) {
      const data = files.get(path)
      if (!data) continue
      const r = fixHyphens(text(data), fix)
      if (!r.count) continue
      count += r.count
      files.set(path, bytes(r.html))
      baseline = rebase(baseline, files, path)
      added.push({ file: path, block: -1, hash: '', action: fix })
    }
    if (!count) return 0
    this.snapshot(label)
    this.files = files
    this.baseline = baseline
    this.ops = [...this.ops, ...added]
    return count
  }

  /** The person says the block's layout is right as detected: a training label, no change to the book. */
  acceptLayout(file: string, block: number, reviewId?: string) {
    const f = this.featuresOf(file, block)
    const el = blocksOf(parseXhtml(this.files.get(file)!))[block]
    if (f && el) recordTrainingLabel({ kind: 'layout-accepted', file, block: block + 1, features: f, role: roleOf(el), reviewId })
  }

  /** Copy the look of a block onto every other block that was detected with the same features. One undo step; progress after each page. */
  async applyToSimilar(file: string, block: number, onProgress?: (done: number, total: number) => void): Promise<number> {
    const src = blocksOf(parseXhtml(this.files.get(file)!))[block]
    if (!src) throw new Error('That block is no longer on the page.')
    const key = similarKey(this.detected?.file === file && this.detected.block === block ? this.detected.features : blockFeatures(src))
    const action = formatOf(src)
    const pages = [...this.files.keys()].filter((p) => XHTML_PATH.test(p))
    const files = new Map(this.files)
    const added: EditOp[] = []
    let done = 0
    for (const path of pages) {
      const data = files.get(path)!
      const doc = parseXhtml(data)
      let changed = false
      blocksOf(doc).forEach((el, i) => {
        if ((path === file && i === block) || similarKey(blockFeatures(el)) !== key) return
        const hash = hashText(blockText(el))
        applyAction(doc, i, action)
        added.push({ file: path, block: i, hash, action })
        changed = true
      })
      if (changed) files.set(path, serializeXhtml(doc, data))
      onProgress?.(++done, pages.length)
      await new Promise((r) => setTimeout(r, 0)) // let the progress show between pages
    }
    if (!added.length) return 0
    this.snapshot(`Apply to ${added.length} similar block${added.length === 1 ? '' : 's'}`)
    this.files = files
    this.ops = [...this.ops, ...added]
    const features = this.detected?.features ?? blockFeatures(src)
    recordTrainingLabel({ kind: 'applied-to-similar', file, block: block + 1, features, role: roleOf(src), similar: added.length })
    return added.length
  }

  undo(): boolean {
    const { entry, rest } = popHistory(this.past)
    if (!entry) return false
    this.future = pushHistory(this.future, entry.label, { files: this.files, ops: this.ops, baseline: this.baseline }, 50)
    this.past = rest
    this.files = entry.state.files
    this.ops = entry.state.ops
    this.baseline = entry.state.baseline
    return true
  }

  redo(): boolean {
    const { entry, rest } = popHistory(this.future)
    if (!entry) return false
    this.past = pushHistory(this.past, entry.label, { files: this.files, ops: this.ops, baseline: this.baseline }, 50)
    this.future = rest
    this.files = entry.state.files
    this.ops = entry.state.ops
    this.baseline = entry.state.baseline
    return true
  }

  /** Zero text-diff against the letters taken when the book was loaded. */
  verify(): TextLockResult {
    return verifyText(this.files, this.baseline)
  }
}
