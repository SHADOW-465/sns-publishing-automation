import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { QcSection, Resolution } from '../engine/review/qc.ts'
import { HEADING_CHOICES, SECTION_CHOICES, bookFieldLabel, alignButton, validateEisbnInput, type FixAction } from './fix-actions.ts'
import type { Align } from '../engine/editor/ops.ts'
import { buildFixItems, type FixItem } from './fix-items.ts'
import { fixCardId, fixItemsToNeeds, type Need } from './needs.ts'
import { goToNeed } from './NeedsDialog.ts'

// Step 2 list: a traffic light, then the problems in plain words. Red first. Nothing here is greyed out.

type Band = 'all' | 'red' | 'amber'

export function FixList({ sections, bookSections, clientWritesAlt, ignoredIds, resolved, onUndoResolved, selectedId, onSelect, onFixAction, onEditLayout, renderActions, extraTech, headerAction, jumpToId, onOpenDecide }: {
  sections: QcSection[]
  bookSections?: { file: string; nav?: string; type?: string }[]
  clientWritesAlt?: boolean
  ignoredIds?: Set<string>
  /** checks the page reader closed, by qcKey: they leave the counts and are listed in a folded group, each with an undo */
  resolved?: Map<string, Resolution>
  onUndoResolved?: (key: string) => void
  selectedId?: string
  onSelect: (item: FixItem) => void
  /** One-click fixes. Absent on a read-only list. */
  onFixAction?: (action: FixAction) => void
  /** Opens the spot in Edit layout, for a difference with no one-click fix. */
  onEditLayout?: (item: FixItem) => void
  renderActions?: (item: FixItem) => ReactNode
  /** External checker notes shown only when Tech details is open. */
  extraTech?: string[]
  /** Optional action slot on the traffic-light bar. */
  headerAction?: ReactNode
  /** Programmatic jump from NeedsDialog "Go to it": expands group, selects item, and flashes its card. */
  jumpToId?: { id: string; seq: number }
  /** Opens the Must-Decide popup for open red / accept-guess items. */
  onOpenDecide?: (needs: Need[]) => void
}) {
  const [band, setBand] = useState<Band>('all')
  const [showTech, setShowTech] = useState(false)
  const [showAlt, setShowAlt] = useState(false)
  const redGroupRef = useRef<HTMLDetailsElement>(null)
  const amberGroupRef = useRef<HTMLDetailsElement>(null)
  const built = useMemo(
    () => buildFixItems({ sections, bookSections, clientWritesAlt: !!clientWritesAlt && !showAlt, ignoredIds, resolved }),
    [sections, bookSections, clientWritesAlt, showAlt, ignoredIds, resolved],
  )
  const total = built.items.length
  const redItems = useMemo(() => built.items.filter((i) => i.severity === 'red'), [built.items])
  const amberItems = useMemo(() => built.items.filter((i) => i.severity === 'amber'), [built.items])
  const decideNeeds = useMemo(() => fixItemsToNeeds(built.items), [built.items])
  const shown = band === 'all' ? built.items : band === 'red' ? redItems : amberItems
  const extraNotes = useMemo(() => (extraTech ?? []).map((n) => n.trim()).filter(Boolean), [extraTech])
  const onSelectRef = useRef(onSelect)
  onSelectRef.current = onSelect
  const itemsRef = useRef(built.items)
  itemsRef.current = built.items
  useEffect(() => {
    if (!jumpToId) return
    const item = itemsRef.current.find((i) => i.id === jumpToId.id)
    if (!item) return
    setBand('all')
    if (item.severity === 'red' && redGroupRef.current) redGroupRef.current.open = true
    if (item.severity === 'amber' && amberGroupRef.current) amberGroupRef.current.open = true
    onSelectRef.current(item)
    const timer = setTimeout(() => {
      if (item.severity === 'red' && redGroupRef.current) redGroupRef.current.open = true
      if (item.severity === 'amber' && amberGroupRef.current) amberGroupRef.current.open = true
      goToNeed(fixCardId(item.id))
    }, 0)
    return () => clearTimeout(timer)
  }, [jumpToId])
  const renderCard = (item: FixItem) => (
    <li key={item.id}>
      <article id={fixCardId(item.id)} className={`fix-card ${item.severity}${selectedId === item.id ? ' on' : ''}`}>
        <button type="button" className="fix-open" aria-pressed={selectedId === item.id} onClick={() => onSelect(item)}>
          <span className="fix-title-row">
            <span className={`fix-sev ${item.severity}`} aria-hidden="true" />
            <strong>{item.title}</strong>
          </span>
          {item.where && <span className="fix-where">{item.where}</span>}
          {item.detail && item.detail !== item.title && <span className="fix-detail">{item.detail}</span>}
        </button>
        {(onFixAction || renderActions) && (
          <div className="fix-actions">
            {onFixAction && <FixControls item={item} onFix={onFixAction} onEditLayout={onEditLayout} />}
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
  )
  const decideBtn = onOpenDecide && decideNeeds.length > 0 ? (
    <button type="button" className="small" onClick={() => onOpenDecide(decideNeeds)}>
      Decide {decideNeeds.length} {decideNeeds.length === 1 ? 'item' : 'items'}…
    </button>
  ) : null
  return (
    <div className="fix-list-wrap">
      <div className={`traffic-bar ${built.status}`} role="status">
        <span className="lights" aria-hidden="true"><i /><i /><i /></span>
        <strong>{built.headline}</strong>
        {(decideBtn || headerAction) && <span className="traffic-action">{decideBtn}{headerAction}</span>}
      </div>
      <div className="fix-filters" role="group" aria-label="Which problems to show">
        <button type="button" className={`chip${band === 'all' ? ' on' : ''}`} aria-pressed={band === 'all'} onClick={() => setBand('all')}>All ({total})</button>
        <button type="button" className={`chip${band === 'red' ? ' on' : ''}`} aria-pressed={band === 'red'} onClick={() => setBand('red')}>Must fix ({built.counts.red})</button>
        <button type="button" className={`chip${band === 'amber' ? ' on' : ''}`} aria-pressed={band === 'amber'} onClick={() => setBand('amber')}>Quick check ({built.counts.amber})</button>
        <button type="button" className="link" aria-expanded={showTech} onClick={() => setShowTech((v) => !v)}>{showTech ? 'Hide tech details' : 'Tech details'}</button>
      </div>
      {showTech && extraNotes.length > 0 && (
        <ul className="fix-tech">
          {extraNotes.map((n, i) => <li key={`${i}:${n}`}>{n}</li>)}
        </ul>
      )}
      {built.hiddenAltCount > 0 && (
        <p className="fix-note">
          Picture words are handled by the client ({built.hiddenAltCount} alert{built.hiddenAltCount === 1 ? '' : 's'} hidden).{' '}
          <button type="button" className="link" onClick={() => setShowAlt(true)}>Show anyway</button>
        </p>
      )}
      {shown.length === 0 ? (
        <p className="muted small">{built.items.length === 0 ? 'Nothing to fix on this list.' : 'Nothing in this colour. Choose All to see the whole list.'}</p>
      ) : band === 'all' ? (
        <>
          {redItems.length > 0 && (
            <details ref={redGroupRef} className="fix-group red" open>
              <summary>Must fix first ({redItems.length})</summary>
              <ul className="fix-list">{redItems.map(renderCard)}</ul>
            </details>
          )}
          {amberItems.length > 0 && (
            <details ref={amberGroupRef} key={redItems.length > 0 ? 'amber-closed' : 'amber-open'} className="fix-group amber" open={redItems.length === 0}>
              <summary>Quick things to check ({amberItems.length})</summary>
              <ul className="fix-list">{amberItems.map(renderCard)}</ul>
            </details>
          )}
        </>
      ) : (
        <ul className="fix-list">{shown.map(renderCard)}</ul>
      )}
      {built.info.length > 0 && (
        <details className="fix-group info">
          <summary>For your information ({built.info.length}), nothing to do</summary>
          <ul className="fix-list">
            {built.info.map((item) => (
              <li key={item.id}>
                <article className="fix-card">
                  <strong>{item.title}</strong>
                  {item.detail && item.detail !== item.title && <span className="fix-detail">{item.detail}</span>}
                </article>
              </li>
            ))}
          </ul>
        </details>
      )}
      {built.decided.length > 0 && (
        <details className="fix-group decided">
          <summary>Decided by the page reader ({built.decided.length})</summary>
          <ul className="fix-list">
            {built.decided.map(({ item, resolution }) => (
              <li key={item.id}>
                <article className="fix-card">
                  <strong>{item.title}</strong>
                  {item.where && <span className="fix-where">{item.where}</span>}
                  <span className="fix-detail">Read as {resolution.role} ({Math.round(resolution.p * 100)}%, {resolution.sources.join(' + ')}). {resolution.rule}</span>
                  {onUndoResolved && <button type="button" className="link" onClick={() => onUndoResolved(item.key)}>Undo</button>}
                </article>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}

function FixControls({ item, onFix, onEditLayout }: { item: FixItem; onFix: (action: FixAction) => void; onEditLayout?: (item: FixItem) => void }) {
  const [text, setText] = useState('')
  const [hint, setHint] = useState('')
  const skip = (item.severity === 'amber' || item.fixKind === 'accept-guess') && (
    <button type="button" className="link fix-skip" onClick={() => onFix({ type: 'ignore', item })}>Keep as is</button>
  )
  // an unsure style is decided in Structure › Check these first: open it there instead of a dead end
  const target = typeof item.payload?.target === 'string' ? item.payload.target : ''
  if (item.fixKind === 'accept-guess' && target) {
    return (
      <>
        <button type="button" onClick={() => goToNeed(target)}>Choose what it is</button>
        {skip}
      </>
    )
  }
  if (item.fixKind === 'first-line') {
    const want = item.payload?.want === 'indent' ? 'indent' : 'flush'
    return (
      <>
        <button type="button" onClick={() => onFix({ type: 'set-first-line', item, want })}>
          {want === 'flush' ? 'Remove first-line indent' : 'Add first-line indent'}
        </button>
        {skip}
      </>
    )
  }
  const align = item.payload?.value as Align | undefined
  if ((item.fixKind === 'align' && align) || item.fixKind === 'layout') {
    return (
      <>
        {item.fixKind === 'align' && align && <button type="button" onClick={() => onFix({ type: 'set-align', item, value: align })}>{alignButton(align)}</button>}
        {item.fixKind === 'layout' && onEditLayout && <button type="button" onClick={() => onEditLayout(item)}>Open in Edit layout</button>}
        {skip}
      </>
    )
  }
  if (item.fixKind === 'info-only' || item.fixKind === 'accept-guess') return skip || null
  const broken = String(item.payload?.broken ?? item.preview?.snippet ?? '')
  const joined = broken.replace(/-\s*/u, '')
  return (
    <>
      {item.fixKind === 'join-word' && broken && joined !== broken && (
        <button type="button" onClick={() => onFix({ type: 'join-word', item, broken, everywhere: item.payload?.everywhere === true })}>Join to "{joined}"</button>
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
