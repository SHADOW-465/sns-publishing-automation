import { formatDuration } from './book-timer.ts'
import { Icon } from './icons.tsx'

export function BookTimer({ elapsedSec, running, onTogglePause, onReset }: {
  elapsedSec: number
  running: boolean
  onTogglePause: () => void
  onReset: () => void
}) {
  return (
    <div className="book-timer" data-running={running ? '1' : '0'} role="timer" aria-label="Book editing timer">
      <span className="book-timer-dot" aria-hidden="true" />
      <Icon name="clock" size={14} />
      <span className="book-timer-label">Edit time</span>
      <time className="book-timer-val">{formatDuration(elapsedSec)}</time>
      <button
        type="button"
        className="ghost book-timer-btn"
        onClick={onTogglePause}
        aria-label={running ? 'Pause edit timer' : 'Resume edit timer'}
        title={running ? 'Pause timer' : 'Resume timer'}
      >
        <Icon name={running ? 'pause' : 'play'} size={13} />
      </button>
      {elapsedSec > 0 && (
        <button
          type="button"
          className="ghost book-timer-btn"
          onClick={onReset}
          aria-label="Reset edit timer"
          title="Reset timer"
        >
          <Icon name="refresh" size={13} />
        </button>
      )}
    </div>
  )
}
