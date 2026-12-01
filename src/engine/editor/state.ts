// The one editing session of the book on screen. A flow asks for it by the files it shows: files the session did not produce are a
// new build, and get a new session (and a new text baseline) taken from them.
import { zipEpub, type Files } from '../zip.ts'
import { EditorSession, replayOps, type EditOp } from './session.ts'
import { takeBaseline, type TextLockResult } from './lock.ts'

let session: EditorSession | undefined

/** The session for these files; a build the session did not make starts a fresh one. */
export function sessionFor(files: Files): EditorSession {
  if (!session || session.files !== files) session = new EditorSession(files)
  return session
}

/** A new book is being read: forget the old session and its edits. */
export const resetEditing = () => { session = undefined }

/** The letters of the files the download is about to write against the baseline of the session that made them. No session for them: nothing was edited. */
export function lockFor(files: Files | undefined): TextLockResult {
  if (!files || !session || session.files !== files) return { ok: true }
  return session.verify()
}

export interface Reapplied<T> { result: T; applied: number; skipped: EditOp[] }

/**
 * A rebuild produced fresh files. The layout decisions made in the editor are replayed onto them (a block whose letters
 * differ in the rebuild is skipped, never forced), and the rebuilt words become the new baseline.
 */
export function reapplyEdits<T extends { files: Files; epub: Uint8Array }>(built: T): Reapplied<T> {
  const ops = session?.ops ?? []
  if (!ops.length) {
    session = undefined
    return { result: built, applied: 0, skipped: [] }
  }
  const baseline = takeBaseline(built.files)
  const r = replayOps(built.files, ops)
  session = new EditorSession(r.files, baseline)
  session.ops = ops.filter((o) => !r.skipped.includes(o))
  return { result: { ...built, files: r.files, epub: zipEpub(r.files) }, applied: r.applied, skipped: r.skipped }
}
