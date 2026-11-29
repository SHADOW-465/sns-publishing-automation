import { useState } from 'react'

// The check-report bar. One plain sentence on the screen. Checker names stay behind Tech details.

export function gateBannerSentence(verdict: 'green' | 'amber' | 'red', problems: number): string {
  if (verdict === 'red') {
    const n = problems > 0 ? problems : 1
    return n === 1 ? '1 problem needs fixing before download.' : `${n} problems need fixing before download.`
  }
  if (verdict === 'amber') return 'No errors found. A final official check still needs to run before delivery.'
  return 'No errors found. Ready to download.'
}

/** Amber uses the warning colour (`warn` / `amber`). It must not use the error bar. */
export function gateBannerClass(verdict: 'green' | 'amber' | 'red'): string {
  if (verdict === 'green') return 'verdict good'
  if (verdict === 'amber') return 'verdict warn amber'
  return 'verdict bad'
}

export function GateBanner({ verdict, problems, notes, hideTech = false }: { verdict: 'green' | 'amber' | 'red'; problems: number; notes: string[]; hideTech?: boolean }) {
  const [showTech, setShowTech] = useState(false)
  const detail = hideTech ? [] : notes.map((n) => n.trim()).filter(Boolean)
  return (
    <div className="gate-banner">
      <p className={gateBannerClass(verdict)} role="status">
        <strong>{gateBannerSentence(verdict, problems)}</strong>
      </p>
      {detail.length > 0 && (
        <>
          <button type="button" className="link" aria-expanded={showTech} onClick={() => setShowTech((v) => !v)}>
            {showTech ? 'Hide tech details' : 'Tech details'}
          </button>
          {showTech && (
            <ul className="fix-tech">
              {detail.map((n, i) => <li key={`${i}:${n}`}>{n}</li>)}
            </ul>
          )}
        </>
      )}
    </div>
  )
}
