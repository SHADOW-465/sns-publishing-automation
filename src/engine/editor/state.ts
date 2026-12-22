// The one editing session of the book on screen. A flow asks for it by the files it shows: files the session did not produce are a
// new build, and get a new session (and a new text baseline) taken from them.
import { zipEpub, type Files } from '../zip.ts'
import { EditorSession, replayOps, type EditOp } from './session.ts'
import { rebase, takeBaseline, verifyText, type TextLockResult, type TextProblem } from './lock.ts'
import { stripDataB, verifyAiLock, type BlockLock } from '../ai/lock.ts'

let session: EditorSession | undefined
/** the letters of the text blocks the page reader may have touched, from the last build that carried them (ai/lock.ts) */
let aiLock: BlockLock | undefined

/** The session for these files; a build the session did not make starts a fresh one. */
export function sessionFor(files: Files): EditorSession {
  if (!session || session.files !== files) session = new EditorSession(files)
  return session
}

/** A new book is being read: forget the old session and its edits. */
export const resetEditing = () => { session = undefined; aiLock = undefined }

/** The letters of the files the download is about to write against the baseline of the session that made them. No session for them: nothing was edited. */
export function lockFor(files: Files | undefined): TextLockResult {
  if (!files) return { ok: true }
  const problems: TextProblem[] = []
  if (aiLock) {
    // the page reader's blocks: every marked element still holds the letters read from the PDF, and taking the marks off changes none
    const v = verifyAiLock(files, aiLock)
    for (const id of v.mismatches) problems.push({ file: '', block: 0, found: `page reader block ${id} differs`, expected: '' })
    const stripped = verifyText(stripDataB(files), takeBaseline(files))
    if (!stripped.ok) problems.push(...stripped.problems)
  }
  const own = session && session.files === files ? session.verify() : { ok: true as const }
  if (!own.ok) problems.push(...own.problems)
  return problems.length ? { ok: false, problems } : { ok: true }
}

export interface Reapplied<T> { result: T; applied: number; skipped: EditOp[] }

/**
 * A rebuild produced fresh files. The layout decisions made in the editor are replayed onto them (a block whose letters
 * differ in the rebuild is skipped, never forced), and the rebuilt words become the new baseline.
 */
export function reapplyEdits<T extends { files: Files; epub: Uint8Array; aiLock?: BlockLock }>(built: T): Reapplied<T> {
  aiLock = built.aiLock
  const ops = session?.ops ?? []
  if (!ops.length) {
    session = undefined
    return { result: built, applied: 0, skipped: [] }
  }
  const r = replayOps(built.files, ops)
  let baseline = takeBaseline(built.files)
  for (const path of r.hyphenPages) baseline = rebase(baseline, r.files, path)
  session = new EditorSession(r.files, baseline)
  session.ops = ops.filter((o) => !r.skipped.includes(o))
  return { result: { ...built, files: r.files, epub: zipEpub(stripDataB(r.files)) }, applied: r.applied, skipped: r.skipped }
}
