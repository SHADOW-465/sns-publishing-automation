import { useState, type ReactNode } from 'react'
import { Icon } from './icons.tsx'

const LABELS = ['Add book', 'Check & fix', 'Download'] as const
const BLOCKED = 'Add your book files and press Start checking first.'

export function SimpleSteps({ at, canCheck, canDownload, onGo, right }: {
  at: 0 | 1 | 2
  canCheck: boolean
  canDownload: boolean
  onGo: (step: 0 | 1 | 2) => void
  right?: ReactNode
}) {
  const [hint, setHint] = useState('')
  const go = (step: 0 | 1 | 2) => {
    if ((step === 1 && !canCheck) || (step === 2 && !canDownload)) {
      setHint(BLOCKED)
      return
    }
    setHint('')
    onGo(step)
  }
  return (
    <div className="simple-steps">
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
        {right ? <div className="simple-steps-right">{right}</div> : null}
      </div>
      {hint ? <p className="step-hint" role="status">{hint}</p> : null}
    </div>
  )
}
