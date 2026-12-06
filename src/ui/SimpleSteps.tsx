import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Icon } from './icons.tsx'
import { useUndoShortcut } from './use-undo.ts'

const LABELS = ['Add book', 'Check & fix', 'Download'] as const
const BLOCKED = 'Add your book files and press Start checking first.'

function savedClock(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
}

export function SimpleSteps({ at, canCheck, canDownload, onGo, right, timer, undoCount = 0, undoLabel, onUndo, savedAt, onSaveClose }: {
  at: 0 | 1 | 2
  canCheck: boolean
  canDownload: boolean
  onGo: (step: 0 | 1 | 2) => void
  right?: ReactNode
  timer?: ReactNode
  undoCount?: number
  undoLabel?: string
  onUndo?: () => void
  savedAt?: string
  onSaveClose?: () => void
}) {
  const [hint, setHint] = useState('')
  const [undoNote, setUndoNote] = useState('')
  const noteTimer = useRef(0)
  const bar = useRef<HTMLDivElement>(null)
  useEffect(() => () => window.clearTimeout(noteTimer.current), [])
  const handleUndo = useCallback(() => {
    // Home and the other flows stay mounted. Only the bar on screen should answer.
    if (bar.current?.closest('[hidden]')) return
    if (!undoCount) {
      setUndoNote('Nothing to undo yet.')
      window.clearTimeout(noteTimer.current)
      noteTimer.current = window.setTimeout(() => setUndoNote(''), 2500)
      return
    }
    setUndoNote('')
    onUndo?.()
  }, [undoCount, onUndo])
  useUndoShortcut(handleUndo, true)
  const clock = savedAt ? savedClock(savedAt) : ''
  const savedLabel = savedAt ? (clock ? `Saved ${clock}` : 'Saved') : ''
  const go = (step: 0 | 1 | 2) => {
    if ((step === 1 && !canCheck) || (step === 2 && !canDownload)) {
      setHint(BLOCKED)
      return
    }
    setHint('')
    onGo(step)
  }
  return (
    <div className="simple-steps" ref={bar}>
      <div className="simple-steps-row">
        <ol aria-label="Steps">
          {LABELS.map((label, i) => {
            const step = i as 0 | 1 | 2
            const state = i === at ? 'on' : i < at ? 'done' : ''
            return (
              <li key={label} className={state || undefined}>
                <button type="button" onClick={() => go(step)} aria-current={i === at ? 'step' : undefined}>
                  <span className="n" aria-hidden="true">{state === 'done' ? <Icon name="check" size={14} /> : i + 1}</span>
                  <strong>{i + 1}. {label}</strong>
                </button>
              </li>
            )
          })}
        </ol>
        {timer ? <div className="simple-steps-timer">{timer}</div> : null}
        <div className="simple-steps-right">
          {savedLabel ? <span className="save-indicator">{savedLabel}</span> : null}
          <button type="button" className="ghost undo-btn" onClick={handleUndo} title={undoLabel ? `Undo: ${undoLabel}` : 'Undo last change'}><Icon name="undo" size={16} /> Undo{undoCount ? ` (${undoCount})` : ''}</button>
          {onSaveClose ? <button type="button" className="ghost save-close" onClick={onSaveClose}>Save & close</button> : null}
          {right}
        </div>
      </div>
      {undoNote ? <p className="undo-note" role="status">{undoNote}</p> : null}
      {hint ? <p className="step-hint" role="status">{hint}</p> : null}
    </div>
  )
}
