import { useMemo, useState, type ReactNode } from 'react'
import type { QcSection } from '../engine/review/qc.ts'
import { HEADING_CHOICES, SECTION_CHOICES, bookFieldLabel, validateEisbnInput, type FixAction } from './fix-actions.ts'
import { buildFixItems, type FixItem } from './fix-items.ts'

// Step 2 list: a traffic light, then the problems in plain words. Red first. Nothing here is greyed out.

type Band = 'all' | 'red' | 'amber'

export function FixList({ sections, bookSections, clientWritesAlt, ignoredIds, selectedId, onSelect, onFixAction, renderActions }: {
  sections: QcSection[]
  bookSections?: { file: string; nav?: string; type?: string }[]
  clientWritesAlt?: boolean
  ignoredIds?: Set<string>
  selectedId?: string
  onSelect: (item: FixItem) => void
  /** One-click fixes. Absent on a read-only list. */
  onFixAction?: (action: FixAction) => void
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
                {(onFixAction || renderActions) && (
                  <div className="fix-actions">
                    {onFixAction && <FixControls item={item} onFix={onFixAction} />}
                    {renderActions?.(item)}
                  </div>
                )}
                {showTech && item.tech && (
                  <p className="fix-tech">
                    {[item.tech.rule, item.tech.css, item.tech.file, item.tech.raw, item.tech.source].filter(Boolean).join(' · ')}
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

function FixControls({ item, onFix }: { item: FixItem; onFix: (action: FixAction) => void }) {
  const [text, setText] = useState('')
  const [hint, setHint] = useState('')
  const skip = (item.severity === 'amber' || item.fixKind === 'accept-guess') && (
    <button type="button" className="link fix-skip" onClick={() => onFix({ type: 'ignore', item })}>Skip / Keep as is</button>
  )
  if (item.fixKind === 'info-only' || item.fixKind === 'accept-guess') return skip || null
  const broken = String(item.payload?.broken ?? item.preview?.snippet ?? '')
  const joined = broken.replace(/-\s+/u, '')
  return (
    <>
      {item.fixKind === 'join-word' && broken && joined !== broken && (
        <button type="button" onClick={() => onFix({ type: 'join-word', item, broken })}>Join to "{joined}"</button>
      )}
      {item.fixKind === 'strip-soft-hyphen' && (
        <button type="button" onClick={() => onFix({ type: 'strip-soft-hyphen', item })}>Remove hidden dashes</button>
      )}
      {item.fixKind === 'heading' && (
        <>
          <button type="button" onClick={() => onFix({ type: 'set-heading', item, role: 'Chapter title' })}>Make Chapter title</button>
          <select aria-label="Heading" defaultValue="" onChange={(e) => {
            const role = e.target.value
            e.target.value = ''
            if (role) onFix({ type: 'set-heading', item, role })
          }}>
            <option value="">Change heading…</option>
            {HEADING_CHOICES.map((role) => <option key={role} value={role}>{role}</option>)}
          </select>
        </>
      )}
      {item.fixKind === 'section-type' && (
        <select aria-label="Section" defaultValue="" onChange={(e) => {
          const sectionType = e.target.value
          e.target.value = ''
          if (sectionType) onFix({ type: 'set-section-type', item, sectionType })
        }}>
          <option value="">Choose a section…</option>
          {SECTION_CHOICES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
        </select>
      )}
      {item.fixKind === 'picture-words' && (
        <>
          <input type="text" aria-label="Picture words" value={text} placeholder="What the picture shows" onChange={(e) => setText(e.target.value)} />
          <button type="button" onClick={() => onFix({ type: 'set-picture-words', item, text })}>Save</button>
          <button type="button" onClick={() => onFix({ type: 'mark-decorative', item })}>Decoration (skip)</button>
        </>
      )}
      {item.fixKind === 'book-detail' && (
        <>
          <input type="text" aria-label={bookFieldLabel(String(item.payload?.field ?? 'title'))} value={text} placeholder={bookFieldLabel(String(item.payload?.field ?? 'title'))} onChange={(e) => { setText(e.target.value); setHint('') }} />
          <button type="button" onClick={() => {
            const field = String(item.payload?.field ?? 'title')
            if (field === 'isbn' || field === 'eisbn') {
              const v = validateEisbnInput(text)
              if (!v.valid) { setHint(v.message ?? ''); return }
            }
            onFix({ type: 'set-book-detail', item, field, value: text })
          }}>Save</button>
          {hint && <p className="fix-hint" role="status">{hint}</p>}
        </>
      )}
      {skip}
    </>
  )
}
