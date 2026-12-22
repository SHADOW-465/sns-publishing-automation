// The preview as a click-in editor. Click a block, then use the bar (or Enter to split a line, Backspace at the start to join it with the one
// before). Layout, formatting and structure are editable; the words are locked: no key, paste, drop or IME input reaches the text, and the
// letters of every page are checked against the book as loaded before anything is exported (engine/editor/lock.ts).
import { useRef, useState } from 'react'
import type { Files } from '../engine/zip.ts'
import { Preview, type PreviewHighlight } from './Preview.tsx'
import { sessionFor } from '../engine/editor/state.ts'
import { activeIrSession, applyIrEditToFiles, undoIrEditToFiles } from '../engine/ir/editor-state.ts'
import { blocksOf } from '../engine/editor/blocks.ts'
import { allowInputType, keyIntent } from '../engine/editor/lock.ts'
import { ROLES, ROLE_LABEL, nextSpace, roleOf, textOffsetIn, type Align, type EditAction, type Role, type Side } from '../engine/editor/ops.ts'
import { fontsUsed, stackOfChoice } from '../engine/fonts/substitutes.ts'
import { firstLineAction } from './fix-actions.ts'
import { Icon, type IconName } from './icons.tsx'

const ALIGNS: { value: Align; label: string; icon: IconName }[] = [
  { value: 'left', label: 'Align left', icon: 'alignLeft' },
  { value: 'center', label: 'Centre', icon: 'alignCenter' },
  { value: 'right', label: 'Align right', icon: 'alignRight' },
  { value: 'justify', label: 'Justify', icon: 'alignJustify' },
]
export const EDITOR_TARGET = 'layout-editor'

export function EditablePreview({ files, file, base, anchor, highlight, onFiles }: {
  files: Files
  /** the page, relative to `base` */
  file: string
  base?: string
  anchor?: string
  highlight?: PreviewHighlight
  /** the book's files after an edit: the caller makes them the book that is shown and exported */
  onFiles: (files: Files) => void
}) {
  const path = (base ?? 'OEBPS/') + file
  const [sel, setSel] = useState<number>()
  const [role, setRole] = useState<Role>('body')
  const [msg, setMsg] = useState('')
  const [progress, setProgress] = useState<{ done: number; total: number }>()
  const [, bump] = useState(0)
  const selRef = useRef<number | undefined>(undefined)
  const caretRef = useRef<number | undefined>(undefined)
  const scrollRef = useRef<number | undefined>(undefined)
  /** characters of the selected block that are highlighted, when the person selected some text */
  const rangeRef = useRef<{ start: number; end: number } | undefined>(undefined)
  const frameRef = useRef<HTMLIFrameElement | null>(null)
  // the listeners live as long as the loaded page: they read what they need through refs
  const live = useRef({ files, path, onFiles })
  live.current = { files, path, onFiles }
  const fonts = fontsUsed().map((c) => ({ label: c.facts.family, stack: stackOfChoice(c) }))

  const mark = (doc: Document) => {
    for (const el of doc.querySelectorAll('[data-sns-sel]')) (el as HTMLElement).style.outline = '', (el as HTMLElement).style.outlineOffset = '', el.removeAttribute('data-sns-sel')
    const el = selRef.current === undefined ? undefined : blocksOf(doc)[selRef.current]
    if (!el) return
    ;(el as HTMLElement).style.outline = '2px solid #23407a'
    ;(el as HTMLElement).style.outlineOffset = '2px'
    el.setAttribute('data-sns-sel', '1')
    setRole(roleOf(el))
  }

  /** bold / italic / small caps: on the highlighted text when there is some, else on the whole block */
  const styleAction = (prop: 'bold' | 'italic' | 'smallCaps'): EditAction => {
    const r = rangeRef.current
    return r && r.end > r.start ? { type: 'rangeStyle', prop, start: r.start, end: r.end } : { type: 'style', prop }
  }
  const run = (action: EditAction, label: string) => {
    const at = selRef.current
    if (at === undefined) return setMsg('Click a block in the preview first, then choose what to change.')
    try {
      scrollRef.current = frameRef.current?.contentWindow?.scrollY
      const ir = activeIrSession() ? applyIrEditToFiles(live.current.files, live.current.path, at, action, label) : undefined
      if (ir) {
        selRef.current = ir.nextIndex
        setSel(ir.nextIndex)
        caretRef.current = undefined
        rangeRef.current = undefined
        setMsg('')
        live.current.onFiles(ir.files)
        return
      }
      const s = sessionFor(live.current.files)
      const next = s.apply(live.current.path, at, action, label)
      selRef.current = next
      setSel(next)
      caretRef.current = undefined
      rangeRef.current = undefined
      setMsg('')
      live.current.onFiles(s.files)
    } catch (e) {
      setMsg((e as Error).message)
    }
  }
  const split = () => {
    if (caretRef.current === undefined) return setMsg('Click inside the text where the line should break, then press Enter (or Split line).')
    run({ type: 'split', offset: caretRef.current }, 'Split line')
  }
  const joinNext = () => run({ type: 'join' }, 'Join with next')
  /** the first line only: off when the block starts indented on screen, on when it starts at the margin */
  const firstLine = () => {
    const at = selRef.current
    if (at === undefined) return setMsg('Click a block in the preview first, then choose what to change.')
    const doc = frameRef.current?.contentDocument
    const el = doc ? blocksOf(doc)[at] : undefined
    const indented = !!(el && doc?.defaultView && parseFloat(doc.defaultView.getComputedStyle(el).textIndent) > 0)
    run(firstLineAction(live.current.files, indented ? 'flush' : 'indent'), indented ? 'Remove first-line indent' : 'Add first-line indent')
  }
  /** space above / below: one step from what the page shows now */
  const space = (side: Side, dir: 1 | -1) => {
    const at = selRef.current
    const doc = frameRef.current?.contentDocument
    const el = at === undefined || !doc ? undefined : blocksOf(doc)[at]
    const view = doc?.defaultView
    if (!el || !view) return setMsg('Click a block in the preview first, then choose what to change.')
    const px = (e: Element | null, prop: 'marginTop' | 'marginBottom' | 'fontSize') => (e ? parseFloat(view.getComputedStyle(e)[prop]) || 0 : 0)
    const now = side === 'above'
      ? { own: px(el, 'marginTop'), neighbour: px(el.previousElementSibling, 'marginBottom'), font: px(el, 'fontSize') }
      : { own: px(el, 'marginBottom'), neighbour: px(el.nextElementSibling, 'marginTop'), font: px(el, 'fontSize') }
    try {
      run({ type: 'space', side, em: nextSpace(side, dir, now) }, `${dir > 0 ? 'More' : 'Less'} space ${side}`)
    } catch (e) {
      setMsg((e as Error).message)
    }
  }
  const joinPrevious = () => {
    const at = selRef.current
    if (!at) return setMsg('This is the first block on the page: there is nothing before it to join with.')
    selRef.current = at - 1
    run({ type: 'join' }, 'Join with previous')
  }
  const undoRedo = (which: 'undo' | 'redo') => {
    scrollRef.current = frameRef.current?.contentWindow?.scrollY
    if (activeIrSession()) {
      const nextFiles = undoIrEditToFiles(live.current.files, which)
      if (nextFiles) {
        setMsg('')
        live.current.onFiles(nextFiles)
        return
      }
    }
    const s = sessionFor(live.current.files)
    if (!(which === 'undo' ? s.undo() : s.redo())) return setMsg(which === 'undo' ? 'Nothing to undo.' : 'Nothing to redo.')
    setMsg('')
    live.current.onFiles(s.files)
  }
  const similar = async () => {
    const at = selRef.current
    if (at === undefined) return setMsg('Click a block first. Its look is copied onto blocks that were detected the same way.')
    try {
      const s = sessionFor(live.current.files)
      scrollRef.current = frameRef.current?.contentWindow?.scrollY
      setProgress({ done: 0, total: 1 })
      const n = await s.applyToSimilar(live.current.path, at, (done, total) => setProgress({ done, total }))
      setMsg(n ? `Applied to ${n} similar block${n === 1 ? '' : 's'}.` : 'No other block was detected the same way.')
      if (n) live.current.onFiles(s.files)
    } catch (e) {
      setMsg((e as Error).message)
    } finally {
      setProgress(undefined)
    }
  }

  const attach = (frame: HTMLIFrameElement) => {
    frameRef.current = frame
    const doc = frame.contentDocument
    if (!doc) return
    if (scrollRef.current !== undefined) frame.contentWindow?.scrollTo(0, scrollRef.current)
    mark(doc)
    const caret = () => {
      const s = doc.getSelection()
      const b = selRef.current === undefined ? undefined : blocksOf(doc)[selRef.current]
      const inside = !!(b && s && s.rangeCount && s.anchorNode && s.focusNode && b.contains(s.anchorNode) && b.contains(s.focusNode))
      caretRef.current = inside && s!.isCollapsed ? textOffsetIn(b!, s!.anchorNode!, s!.anchorOffset) : undefined
      if (inside && !s!.isCollapsed) {
        const x = textOffsetIn(b!, s!.anchorNode!, s!.anchorOffset)
        const y = textOffsetIn(b!, s!.focusNode!, s!.focusOffset)
        rangeRef.current = { start: Math.min(x, y), end: Math.max(x, y) }
      } else rangeRef.current = undefined
    }
    doc.addEventListener('click', (e) => {
      e.preventDefault() // links in the book do not leave the page
      const t = e.target as Node
      const i = blocksOf(doc).findIndex((b) => b === t || b.contains(t))
      if (i < 0) return
      selRef.current = i
      setSel(i)
      caret()
      sessionFor(live.current.files).select(live.current.path, i)
      mark(doc)
    })
    doc.addEventListener('selectionchange', caret)
    // layer 1 of the word lock: nothing typed, pasted, cut, dropped or composed reaches the text
    const stop = (e: Event) => e.preventDefault()
    doc.addEventListener('beforeinput', (e) => { if (!allowInputType((e as InputEvent).inputType)) e.preventDefault() })
    for (const t of ['paste', 'cut', 'drop', 'dragstart', 'compositionstart', 'compositionupdate']) doc.addEventListener(t, stop)
    doc.addEventListener('keydown', (e) => {
      const intent = keyIntent(e, caretRef.current === 0)
      if (intent === 'move' || intent === 'copy') return
      e.preventDefault()
      if (intent === 'split') split()
      else if (intent === 'join-previous') joinPrevious()
      else if (intent === 'undo' || intent === 'redo') undoRedo(intent)
    })
  }

  const ir = activeIrSession()
  const s = sessionFor(files)
  const btn = (label: string, onClick: () => void, extra: { on?: boolean; text?: string } = {}) => (
    <button type="button" className={extra.on ? 'on' : undefined} aria-label={label} title={label} onClick={onClick}>{extra.text ?? label}</button>
  )
  return (
    <div className="layout-editor" id={EDITOR_TARGET}>
      <div className="editor-bar" role="toolbar" aria-label="Layout editor">
        <span className="editor-group" role="group" aria-label="Alignment">
          {ALIGNS.map((a) => (
            <button type="button" key={a.value} aria-label={a.label} title={a.label} onClick={() => run({ type: 'align', value: a.value }, a.label)}>
              <Icon name={a.icon} size={15} />
            </button>
          ))}
        </span>
        <span className="editor-sep" aria-hidden="true" />
        <span className="editor-group" role="group" aria-label="Style">
          {btn('Bold (selected text, or the whole block)', () => run(styleAction('bold'), 'Bold'), { text: 'B' })}
          {btn('Italic (selected text, or the whole block)', () => run(styleAction('italic'), 'Italic'), { text: 'I' })}
          {btn('Small caps (selected text, or the whole block)', () => run(styleAction('smallCaps'), 'Small caps'), { text: 'Sc' })}
          <button type="button" aria-label="Move the whole paragraph right (indent more)" title="Move the whole paragraph right (indent more)" onClick={() => run({ type: 'indent', delta: 1 }, 'Indent')}>
            <Icon name="indent" size={15} />
          </button>
          <button type="button" aria-label="Move the whole paragraph left (indent less)" title="Move the whole paragraph left (indent less)" onClick={() => run({ type: 'indent', delta: -1 }, 'Indent less')}>
            <Icon name="outdent" size={15} />
          </button>
          {btn('First-line indent on or off (only the first line moves)', firstLine, { text: 'First line' })}
        </span>
        <span className="editor-sep" aria-hidden="true" />
        {(['above', 'below'] as const).map((side) => (
          <span className="editor-group" role="group" aria-label={`Space ${side}`} key={side}>
            <span className="editor-label" aria-hidden="true">Space {side}</span>
            {btn(`Less space ${side}`, () => space(side, -1), { text: '−' })}
            {btn(`More space ${side}`, () => space(side, 1), { text: '+' })}
          </span>
        ))}
        <span className="editor-sep" aria-hidden="true" />
        <label className="editor-select">
          <span>Font</span>
          <select aria-label="Font" value="" onChange={(e) => e.target.value !== '' && run({ type: 'font', value: e.target.value === '-' ? '' : e.target.value }, 'Font')}>
            <option value="">Choose…</option>
            <option value="-">Book default</option>
            {fonts.map((f) => <option key={f.stack} value={f.stack}>{f.label}</option>)}
            <option value="serif">Serif</option>
            <option value="sans-serif">Sans-serif</option>
          </select>
        </label>
        <label className="editor-select">
          <span>Role</span>
          <select aria-label="Role" value={role} onChange={(e) => run({ type: 'role', value: e.target.value as Role }, ROLE_LABEL[e.target.value as Role])}>
            {ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
          </select>
        </label>
        <span className="editor-sep" aria-hidden="true" />
        <span className="editor-group" role="group" aria-label="Structure">
          {btn('Split line at the cursor (Enter)', split, { text: 'Split line' })}
          {btn('Join with the next block', joinNext, { text: 'Join with next' })}
          {btn('Apply this look to similar blocks', () => void similar(), { text: 'Apply to similar' })}
          {btn('The layout of this block is right as it is', () => { if (selRef.current === undefined) setMsg('Click a block first.'); else (s.acceptLayout(path, selRef.current), setMsg('Recorded: this layout is right.')) }, { text: 'Layout is right' })}
        </span>
        <span className="editor-sep" aria-hidden="true" />
        <span className="editor-group" role="group" aria-label="History">
          <button type="button" aria-label="Undo" title="Undo" onClick={() => undoRedo('undo')}>
            <Icon name="undo" size={14} /> {(ir?.canUndo ? `Undo ${ir.lastLabel ?? ''}` : s.canUndo ? `Undo ${s.lastLabel ?? ''}` : 'Undo').trim()}
          </button>
          <button type="button" aria-label="Redo" title="Redo" onClick={() => undoRedo('redo')}>
            <Icon name="redo" size={14} /> Redo
          </button>
        </span>
      </div>
      <p className="note small" role="status">
        {progress ? <><progress value={progress.done} max={progress.total} /> Applying: page {progress.done} of {progress.total}…</> : msg || (sel === undefined ? 'Click a block to edit its layout. The words themselves cannot be changed here.' : `Block ${sel + 1} selected. Enter splits the line at the cursor; Backspace at the start joins it with the one before.`)}
      </p>
      <Preview files={files} base={base} file={file} anchor={anchor} highlight={highlight} onFrameLoad={(f) => { attach(f); bump((n) => n + 1) }} />
    </div>
  )
}
