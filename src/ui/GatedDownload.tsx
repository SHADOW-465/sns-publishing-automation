import { useEffect, useRef, useState } from 'react'
import { download } from './shared.tsx'
import { Icon } from './icons.tsx'
import { actorName, hasSignedInName } from './SpecStep.tsx'
import { highlightNeeds, NeedsDialog } from './NeedsDialog.ts'
import { textProblemLine, type TextLockResult, type TextProblem } from '../engine/editor/lock.ts'
import { EDITOR_TARGET } from './EditablePreview.tsx'
import { reviewNotesName } from '../engine/review/decisions.ts'
import { continueAnyway, draftFileName, gateReport, MIN_REASON, type ExportGate, type GateIssue, type GateOverride } from '../engine/check/exportgate.ts'
import { formatDurationWords } from './book-timer.ts'
import { listGate, type FixListResult } from './fix-items.ts'
import { plainCard } from './plain-cards.ts'

// Step 3 download. A clean file is the final book. Anything still open downloads a _DRAFT copy.
// A fix-severity problem asks for a one-line note first. The button is never disabled except while a job runs.
// I’ll fix it myself and Continue anyway stay available: nothing here turns the download off.

export const GATE_TARGET = 'gate-problems'

const ALT_ONLY = /alt text|alternate text|alternative text|\balt attribute\b|needs a description|\bno description\b|picture description|missing alt|picture words/i
const technicalSource = (source: string) => /^(EPUBCheck|PDF\/UA)\b/i.test(source)

/** Picture-word gaps the client will fill do not change final vs draft. EPUBCheck and PDF/UA errors always count. */
function forVerdict(gate: ExportGate, clientWritesAlt?: boolean): ExportGate {
  if (!clientWritesAlt) return gate
  const keep = (i: GateIssue) => technicalSource(i.source) || !ALT_ONLY.test(i.msg)
  const fixes = gate.fixes.filter(keep)
  const checks = gate.checks.filter(keep)
  if (fixes.length === gate.fixes.length && checks.length === gate.checks.length) return gate
  return { ...gate, fixes, checks, blocked: fixes.length > 0 }
}

export function GatedDownload({ list, textLock, gate, data, name, type, ctx, notes, onFix, onBackToFix, busy, clientWritesAlt, editSeconds }: {
  /** the Step 2 list: the verdict and the numbers here are read from it */
  list?: FixListResult
  /** the word lock: the letters of the pages against the book as loaded. A difference refuses the download (no override: the words are the book's). */
  textLock?: () => TextLockResult
  /** undefined while the checks are still running */
  gate: ExportGate | undefined
  data: Uint8Array
  name: string
  type: string
  label: string
  ctx: { client: string; book: string; specHash?: string }
  /** the review notes for this file (what the tool decided or left unsure); they are downloaded with the file and by their own button */
  notes?: (override?: GateOverride) => string
  /** "Fix with AI" for the problems the checks found: decide what can be decided, build and check again */
  onFix?: () => Promise<void> | void
  /** Jump back to Step 2 (Check & fix) to resolve open items */
  onBackToFix?: () => void
  busy?: boolean
  /** when set, missing picture words do not by themselves make this a draft; technical errors still do */
  clientWritesAlt?: boolean
  /** Total active editing seconds recorded for this book session. */
  editSeconds?: number
}) {
  const [actor, setActor] = useState(actorName())
  const [reason, setReason] = useState('')
  const [err, setErr] = useState('')
  const [override, setOverride] = useState<GateOverride>()
  const [textProblems, setTextProblems] = useState<TextProblem[]>()
  /** true (and the Needs dialog opens) when a page's letters differ from the book as loaded */
  const refusedByTextLock = () => {
    const r = textLock?.()
    if (!r || r.ok) return false
    setTextProblems(r.problems)
    return true
  }
  const actorRef = useRef<HTMLInputElement>(null)
  const reasonRef = useRef<HTMLInputElement>(null)
  useEffect(() => { setOverride(undefined); setErr('') }, [gate]) // a new check starts again: an old override does not carry over

  if (!gate) return <span className="muted small">The checks run on the file before it is downloaded. Build and check it to download.</span>
  const base = forVerdict(gate, clientWritesAlt)
  const view = list ? listGate(base, list) : base
  const kept = list?.kept ?? []
  const isGreen = !view.blocked && view.checks.length === 0
  const isRed = view.blocked
  const isAmber = !view.blocked && view.checks.length > 0
  const fileName = isGreen ? name : draftFileName(name)
  const notesName = isGreen ? reviewNotesName(name) : reviewNotesName(draftFileName(name))
  const reportName = fileName.replace(/\.[^.]+$/, '') + '.report.md'
  const needsNote = isRed && !override
  const signedIn = hasSignedInName()
  const hidden = gate.fixes.length + gate.checks.length - base.fixes.length - base.checks.length
  const hiddenLine = hidden > 0 ? ` ${hidden} picture-word ${hidden === 1 ? 'note is' : 'notes are'} left for the client and not counted here.` : ''
  const keptLine = kept.length ? ` ${kept.length} ${kept.length === 1 ? 'item was' : 'items were'} kept as is; the check report names ${kept.length === 1 ? 'it' : 'them'}.` : ''
  const skipped = gate.skipped.length ? ` ${gate.skipped.map((s) => plainCard(s).title).join(' ')}` : ''
  const headline = isGreen ? 'Ready to download' : isRed ? `${view.fixes.length} problem${view.fixes.length === 1 ? '' : 's'} still open` : `${view.checks.length} thing${view.checks.length === 1 ? '' : 's'} to look at`
  const detail = isGreen
    ? `Nothing to fix or check. This file is the final book.${keptLine}${hiddenLine}${skipped}`
    : isRed
      ? `Fix these before a final copy, or download a draft copy with a short note. The file name includes _DRAFT.${view.checks.length ? ` ${view.checks.length} more to look at.` : ''}${keptLine}${hiddenLine}${skipped}`
      : `Nothing is broken. This download is a draft copy, so the file name includes _DRAFT.${keptLine}${hiddenLine}${skipped}`
  const out = (o?: GateOverride) => {
    download(data, fileName, type)
    if (notes) setTimeout(() => download(notes(o), notesName, 'text/plain'), 400) // the notes ride along as a second file; the button beside Download gives them again
  }
  const proceed = async () => {
    if (refusedByTextLock()) return
    if (isRed && !override) {
      if (!actor.trim()) {
        setErr('Type your name first: an override is recorded with who made it.')
        setTimeout(() => actorRef.current?.focus(), 0)
        return
      }
      if (reason.trim().replace(/\s+/g, ' ').length < MIN_REASON) {
        setErr(`Type a reason (at least ${MIN_REASON} characters) before downloading the draft copy.`)
        setTimeout(() => reasonRef.current?.focus(), 0)
        return
      }
    }
    setErr('')
    const o = isRed ? override ?? (await continueAnyway(view, { actor, reason, client: ctx.client, book: ctx.book, specHash: ctx.specHash })) : undefined
    if (o) setOverride(o)
    out(o)
  }
  const report = () => {
    const body = gateReport(view, override, fileName)
    const keptNote = kept.length ? `\n## Kept as is by a person (${kept.length})\n\n${kept.map((i) => `- ${i.where ? `${i.where}: ` : ''}${i.tech?.raw ?? i.title}`).join('\n')}\n` : ''
    const timeNote = editSeconds && editSeconds > 0 ? `\n- **Editing time:** ${formatDurationWords(editSeconds)}\n` : ''
    download(body + keptNote + timeNote, reportName, 'text/markdown')
  }
  void onFix
  const myself = () => highlightNeeds([{ id: 'gate', label: '', group: 'problem', kind: 'choice', target: GATE_TARGET }])
  const tone = isGreen ? 'final' : 'draft'
  return (
    <div className="stack download-step">
      <div className={`verdict ${isGreen ? 'good' : isRed ? 'bad' : 'meh'}`} role="status" id={isRed ? GATE_TARGET : undefined}>
        <strong>{headline}</strong>
        <span>{detail}</span>
        {editSeconds && editSeconds > 0 ? (
          <p className="download-time muted small">
            <Icon name="clock" size={14} /> Editing time for this book: <strong>{formatDurationWords(editSeconds)}</strong>
          </p>
        ) : null}
        {!isGreen && onBackToFix && (
          <div className="verdict-actions">
            <button type="button" onClick={onBackToFix}>← Back to Check &amp; fix</button>
          </div>
        )}
      </div>
      {needsNote && (
        <div className="form">
          <p className="muted small">The draft copy needs a short note (at least {MIN_REASON} characters). It is saved with the file.</p>
          {signedIn ? <p className="muted small">Recorded under: {actor}</p> : (
            <label><span>Your name (required)</span><input ref={actorRef} value={actor} onChange={(e) => (setActor(e.target.value), setErr(''))} /></label>
          )}
          <label><span>Reason (required, at least {MIN_REASON} characters)</span><input ref={reasonRef} value={reason} onChange={(e) => (setReason(e.target.value), setErr(''))} /></label>
          {err && <p className="err small" role="alert">{err}</p>}
        </div>
      )}
      <span className="row" style={{ marginTop: 0 }}>
        <button className="primary big" onClick={() => proceed()} disabled={busy} aria-busy={busy || undefined} data-tone={tone}>
          {busy ? <><span className="spinner" aria-hidden="true" /> Working…</> : <><Icon name="download" size={17} /> {isGreen ? 'Download final book' : 'Download draft copy'}</>}
        </button>
        {notes && <button onClick={() => download(notes(override), notesName, 'text/plain')} title="What the tool decided on its own and what it left unsure">Download review notes</button>}
        <button onClick={report}>Download check report</button>
      </span>
      {isRed && (
        <span className="row">
          <button onClick={myself}>I’ll fix it myself</button>
          <button onClick={() => proceed()}>Continue anyway</button>
        </span>
      )}
      {!isGreen && (
        <details className="flow-fold">
          <summary>Open issues ({view.fixes.length + view.checks.length})</summary>
          <ul className="open-issues-list">
            {[...view.fixes, ...view.checks].map((issue, i) => {
              const card = plainCard(issue.msg)
              return (
                <li key={i} className={i < view.fixes.length ? 'err' : 'warn'}>
                  <strong>{card.title}</strong>
                  {card.body && <span>: {card.body}</span>}
                </li>
              )
            })}
          </ul>
        </details>
      )}
      {textProblems && (
        <NeedsDialog
          headline="The words no longer match the book"
          intro="The download is stopped: only layout may change in the editor, never a letter. Undo the change, or go to the editor."
          // ids starting with file: are not decisions, so the dialog offers no Fix with AI / Continue anyway
          needs={textProblems.map((p, i) => ({ id: `file:text-${i}`, label: textProblemLine(p), group: 'page', kind: 'choice' as const, target: EDITOR_TARGET }))}
          onClose={() => setTextProblems(undefined)}
          onGoTo={() => onBackToFix?.()}
        />
      )}
      {override && <p className="muted small">Draft copy saved. The open problems are in the review notes.</p>}
      {isAmber && <p className="muted small">Go back to Check &amp; fix. When each item is fixed or set to Keep as is, this becomes the final book.</p>}
    </div>
  )
}
