import { useMemo, useState, type ReactNode } from 'react'
import type { QcSection } from '../engine/review/qc.ts'
import { buildFixItems, type FixItem } from './fix-items.ts'

// Step 2 list: a traffic light, then the problems in plain words. Red first. Nothing here is greyed out.

type Band = 'all' | 'red' | 'amber'

export function FixList({ sections, bookSections, clientWritesAlt, ignoredIds, selectedId, onSelect, renderActions }: {
  sections: QcSection[]
  bookSections?: { file: string; nav?: string; type?: string }[]
  clientWritesAlt?: boolean
  ignoredIds?: Set<string>
  selectedId?: string
  onSelect: (item: FixItem) => void
  /** One-click fixes (UI-12) render here. Absent until a fix is wired. */
  renderActions?: (item: FixItem) => ReactNode
}) {
  const [band, setBand] = useState<Band>('all')
  const [showTech, setShowTech] = useState(false)
  const [showAlt, setShowAlt] = useState(false)
  const built = useMemo(
    () => buildFixItems({ sections, bookSections, clientWritesAlt: !!clientWritesAlt && !showAlt, ignoredIds }),
    [sections, bookSections, clientWritesAlt, showAlt, ignoredIds],
  )
  const shown = band === 'all' ? built.items : built.items.filter((i) => i.severity === band)
  return (
    <div className="fix-list-wrap">
      <div className={`traffic-bar ${built.status}`} role="status">
        <span className="lights" aria-hidden="true"><i /><i /><i /></span>
        <strong>{built.headline}</strong>
      </div>
      <div className="fix-filters" role="group" aria-label="Which problems to show">
        <button type="button" className={`chip${band === 'all' ? ' on' : ''}`} aria-pressed={band === 'all'} onClick={() => setBand('all')}>All</button>
        <button type="button" className={`chip${band === 'red' ? ' on' : ''}`} aria-pressed={band === 'red'} onClick={() => setBand('red')}>Red</button>
        <button type="button" className={`chip${band === 'amber' ? ' on' : ''}`} aria-pressed={band === 'amber'} onClick={() => setBand('amber')}>Amber</button>
        <button type="button" className="link" aria-expanded={showTech} onClick={() => setShowTech((v) => !v)}>{showTech ? 'Hide tech details' : 'Tech details'}</button>
      </div>
      {built.hiddenAltCount > 0 && (
        <p className="fix-note">
          Picture words are handled by the client ({built.hiddenAltCount} alert{built.hiddenAltCount === 1 ? '' : 's'} hidden).{' '}
          <button type="button" className="link" onClick={() => setShowAlt(true)}>Show anyway</button>
        </p>
      )}
      {shown.length === 0 ? (
        <p className="muted small">{built.items.length === 0 ? 'Nothing to fix on this list.' : 'Nothing in this colour. Choose All to see the whole list.'}</p>
      ) : (
        <ul className="fix-list">
          {shown.map((item) => (
            <li key={item.id}>
              <article className={`fix-card ${item.severity}${selectedId === item.id ? ' on' : ''}`}>
                <button type="button" className="fix-open" aria-pressed={selectedId === item.id} onClick={() => onSelect(item)}>
                  <strong>{item.title}</strong>
                  {item.where && <span className="fix-where">{item.where}</span>}
                  {item.detail && item.detail !== item.title && <span className="fix-detail">{item.detail}</span>}
                </button>
                {renderActions && <div className="fix-actions">{renderActions(item)}</div>}
                {showTech && item.tech && (
                  <p className="fix-tech">
                    {[item.tech.rule, item.tech.file, item.tech.source].filter(Boolean).join(' · ')}
                  </p>
                )}
              </article>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
