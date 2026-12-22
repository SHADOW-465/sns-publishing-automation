import { isRtl, type Section } from '../epub/package.ts'
import type { EditAction } from '../editor/ops.ts'
import { htmlLangAttrs } from '../settings.ts'
import { xhtmlDoc } from '../xml.ts'
import { bytes, text, type Files } from '../zip.ts'
import type { IrEditAction } from './edit-ops.ts'
import { IrEditorSession } from './editor-session.ts'
import type { RenderOptions } from './render-xhtml.ts'
import type { IrBook, IrSection } from './types.ts'

let session: IrEditorSession | undefined
let renderOpts: RenderOptions | undefined

function sectionFileName(stem: string): string {
  return /\.x?html?$/i.test(stem) ? stem : `${stem}.xhtml`
}

function findSectionForPath(book: IrBook, filePath: string): IrSection | undefined {
  const rel = filePath.replace(/^OEBPS\//, '')
  return (
    book.sections.find((s) => sectionFileName(s.stem) === rel || sectionFileName(s.stem) === filePath) ??
    book.sections.find((s) => s.stem === rel || s.id === rel || s.id === filePath)
  )
}

function resolveFilePathForSection(files: Files, section: IrSection): string {
  const fileName = sectionFileName(section.stem)
  const oebps = `OEBPS/${fileName}`
  if (files.has(oebps)) return oebps
  if (files.has(fileName)) return fileName
  for (const key of files.keys()) {
    if (key.endsWith(`/${fileName}`)) return key
  }
  return oebps
}

function writeRenderedSection(
  files: Files,
  targetPath: string,
  book: IrBook,
  rendered: Section,
  opts?: RenderOptions,
): void {
  const existing = files.get(targetPath)
  if (existing) {
    const prev = text(existing)
    if (/(<body\b[^>]*>)[\s\S]*?(<\/body>)/i.test(prev)) {
      const updated = prev.replace(
        /(<body\b[^>]*>)[\s\S]*?(<\/body>)/i,
        (_m, open: string, close: string) => `${open}\n${rendered.body}\n${close}`,
      )
      files.set(targetPath, bytes(updated))
      return
    }
  }
  const mode = opts?.mode ?? (book.meta.profile === 'standard' ? 'standard' : 'accessible')
  const standard = mode === 'standard'
  const lang = book.meta.language || 'en'
  const langAttrs =
    (standard && opts?.std?.stdPageLang === 'none' ? '' : htmlLangAttrs(lang)) + (isRtl(lang) ? ' dir="rtl"' : '')
  const docHtml = xhtmlDoc(langAttrs, rendered.title, opts?.cssHref ?? 'css/style.css', rendered.body, standard)
  files.set(targetPath, bytes(docHtml))
}

function verifyActiveLock(current: IrEditorSession): void {
  if (!current.book.aiLock) return
  const lock = current.verifyLock()
  if (lock.mismatches.length > 0) {
    throw new Error(`Text lock mismatch on block(s): ${lock.mismatches.join(', ')}`)
  }
}

/** Attach an `IrBook` as the active IR editing session for the preview editor. */
export function attachIrBook(book: IrBook, opts?: RenderOptions): IrEditorSession {
  session = new IrEditorSession(book)
  renderOpts = opts
  return session
}

/** The active IR editing session, if an `IrBook` is currently attached. */
export function activeIrSession(): IrEditorSession | undefined {
  return session
}

/** Forget the active IR editing session and render options. */
export function resetIrEditing(): void {
  session = undefined
  renderOpts = undefined
}

/** Map a DOM editor `EditAction` to an `IrEditAction`, or `undefined` for non-IR actions (`font`, `format`, `firstLine`, `space`). */
export function mapEditActionToIr(action: EditAction): IrEditAction | undefined {
  switch (action.type) {
    case 'align':
    case 'style':
    case 'rangeStyle':
    case 'indent':
    case 'role':
    case 'split':
    case 'join':
      return action
    case 'font':
    case 'format':
    case 'firstLine':
    case 'space':
      return undefined
  }
}

/**
 * Apply an editor action through the active `IrEditorSession`, verify `aiLock`,
 * and re-render the affected section into a fresh `Files` map.
 * Returns `undefined` when no IR session is active, the action is non-IR, or the file has no matching section.
 */
export function applyIrEditToFiles(
  files: Files,
  filePath: string,
  blockIndex: number,
  action: EditAction,
  label: string,
): { files: Files; nextIndex: number } | undefined {
  if (!session) return undefined
  const irAction = mapEditActionToIr(action)
  if (!irAction) return undefined
  const section = findSectionForPath(session.book, filePath)
  if (!section) return undefined

  const nextIndex = session.apply(section.id, blockIndex, irAction, label)
  try {
    verifyActiveLock(session)
  } catch (err) {
    session.undo()
    throw err
  }

  const rendered = session.renderSection(section.id, renderOpts)
  const nextFiles: Files = new Map(files)
  writeRenderedSection(nextFiles, filePath, session.book, rendered, renderOpts)
  return { files: nextFiles, nextIndex }
}

/**
 * Undo or redo on the active `IrEditorSession` and re-render any modified sections into a fresh `Files` map.
 * Returns `undefined` when no IR session is active or there is nothing to undo/redo.
 */
export function undoIrEditToFiles(files: Files, which: 'undo' | 'redo'): Files | undefined {
  if (!session) return undefined
  const prevBook = session.book
  const ok = which === 'undo' ? session.undo() : session.redo()
  if (!ok) return undefined

  verifyActiveLock(session)

  const prevById = new Map(prevBook.sections.map((s) => [s.id, s]))
  const changed = session.book.sections.filter((s) => prevById.get(s.id) !== s)
  const toRender = changed.length ? changed : session.book.sections

  const nextFiles: Files = new Map(files)
  for (const sec of toRender) {
    const rendered = session.renderSection(sec.id, renderOpts)
    const targetPath = resolveFilePathForSection(nextFiles, sec)
    writeRenderedSection(nextFiles, targetPath, session.book, rendered, renderOpts)
  }
  return nextFiles
}
