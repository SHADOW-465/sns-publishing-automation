import { percentOf } from './use-job.ts'

export interface ProgressCardProps {
  title: string
  detail?: string
  step?: number
  totalSteps?: number
  done?: number
  total?: number
  onCancel?: () => void
}

export function ProgressCard({ title, detail, step, totalSteps, done, total, onCancel }: ProgressCardProps) {
  const pct = percentOf(done, total)
  const hasStep = typeof step === 'number' && typeof totalSteps === 'number' && totalSteps > 0
  return (
    <div className="progress-card" role="status" aria-live="polite">
      <div className="progress-head">
        <div className="progress-title-wrap">
          {hasStep && (
            <span className="progress-step">
              Step {step} of {totalSteps}
            </span>
          )}
          <strong className="progress-title">{title}</strong>
        </div>
        <span className="progress-pct">{pct !== undefined ? `${pct}%` : 'Working…'}</span>
      </div>
      <div
        className="progress-track"
        role="progressbar"
        aria-label={title}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
      >
        <div
          className={pct !== undefined ? 'progress-fill' : 'progress-fill indeterminate'}
          style={pct !== undefined ? { transform: `scaleX(${pct / 100})` } : undefined}
        />
      </div>
      {(detail || onCancel) && (
        <div className="progress-foot">
          {detail ? <span className="progress-detail">{detail}</span> : <span />}
          {onCancel && (
            <button type="button" className="ghost progress-cancel" onClick={onCancel}>
              Cancel
            </button>
          )}
        </div>
      )}
    </div>
  )
}
