import { useMemo, useRef, useState } from 'react'
import type { Files } from '../engine/zip.ts'
import type { PrintPage } from '../engine/pdf/pages.ts'
import type { CheckReport } from '../engine/check/epub.ts'
import type { ReviewItem } from '../engine/epub/package.ts'
import type { ValidatorResult } from '../engine/check/gate.ts'
import type { DecisionNote } from '../engine/review/decisions.ts'
import { buildQc, buildPdfQc, stateOf, type QcItem, type QcSection } from '../engine/review/qc.ts'
import { settings } from '../engine/settings.ts'
import { Icon } from './icons.tsx'
import { FixList } from './FixList.tsx'
import type { FixAction } from './fix-actions.ts'
import type { FixItem } from './fix-items.ts'
import { jobChoice } from './job-choice.ts'
import { plainCard } from './plain-cards.ts'
import { plainLocation } from './plain-words.ts'
import { Preview, type PreviewHighlight } from './Preview.tsx'
import { PdfPagePreview } from './PdfPagePreview.tsx'
import { ComparePrint, flaggedPages } from './wizard.tsx'

// Step 2: a traffic-light list of problems, red first. "Group by 7 check areas" keeps the old headings.
// Clicking a problem opens its page. A fix button edits only when the route wires one.

const SHOWN = 25 // per sub-group; a book with 1,500 index links does not paint them all at once

type PdfBox = { x0: number; y0: number; x1: number; y1: number }

export interface PdfQcProps {
  stats: Record<string, number>
  review: ReviewItem[]
  left?: DecisionNote[]
  pdfData?: Uint8Array
  totalPages?: number
  pageLabels?: (string | number)[]
  figures?: { key: string; page: number; box: PdfBox }[]
  printPdf?: Uint8Array
}

/** "page 5" in a PDF/UA finding is the 5th PDF page. A printed label (iv, or a folio past the file) is the fallback. */
function pdfPageIndex(token: string | undefined, labels: (string | number)[] | undefined, total: number): number {
  if (!token || total <= 0) return 0
  const n = Number(token)
  if (Number.isInteger(n) && n >= 1 && n <= total) return n - 1
  const byLabel = labels?.findIndex((p) => String(p).toLowerCase() === token.toLowerCase()) ?? -1
  if (byLabel >= 0) return byLabel
  return 0
}

function pdfSpot(i: QcItem, box: PdfBox | undefined, pdf: PdfQcProps): { page: number; box?: PdfBox; banner?: string; tone: 'red' | 'amber' } {
  const total = pdf.totalPages && pdf.totalPages > 0 ? pdf.totalPages : (pdf.pageLabels?.length ?? 0)
  const token = i.page ?? i.msg.match(/\bpages?\s+([A-Za-z0-9]+)/i)?.[1]
  const page = pdfPageIndex(token, pdf.pageLabels, total)
  const blob = `${i.kind}\n${i.msg}`
  const onPage = (pdf.figures ?? []).filter((f) => f.page === page)
  const keyed = onPage.find((f) => blob.includes(f.key))?.box
  const picture = /picture|figure|image|chart|diagram|\balt\b/i.test(blob)
  const matched = box ?? keyed ?? (token && picture && onPage.length === 1 ? onPage[0].box : undefined)
  const pageWide = !matched && /language|reading order/i.test(blob)
  return { page, box: matched, banner: pageWide ? plainCard(i.msg, i.rule).title : undefined, tone: i.level === 'error' ? 'red' : 'amber' }
}

export function ReviewBoard({ files, base = 'OEBPS/', report, review, ec, a11y, left, pdf, sections, clientWritesAlt, ignoredIds, onFixAction, printPdf, printPages, onAddPrintPdf }: {
  files?: Files
  base?: string
  report?: CheckReport
  review?: ReviewItem[]
  ec?: ValidatorResult | null
  a11y?: (ValidatorResult & { by: string }) | null
  left?: DecisionNote[]
  pdf?: PdfQcProps
  /** chapter names for plain spots such as "Chapter 1, page 12" */
  sections?: { file: string; nav?: string; type?: string }[]
  /** when the client will write picture words, those alerts stay out of the list until Show anyway */
  clientWritesAlt?: boolean
  ignoredIds?: Set<string>
  /** One-click fixes on each problem card. Omitted on a read-only check. */
  onFixAction?: (action: FixAction) => void
  /** Print PDF bytes, so the preview can sit beside the printed page. */
  printPdf?: Uint8Array
  printPages?: PrintPage[]
  /** Opens step 1 so the person can attach the print PDF. Never a dead button. */
  onAddPrintPdf?: () => void
}) {
  const headings = useMemo(
    () => (pdf ? buildPdfQc({ review: pdf.review, left: pdf.left ?? left }) : buildQc({ files: files!, base, report: report!, review, ec, a11y, left })),
    [files, base, report, review, ec, a11y, left, pdf],
  )
  const [showTech, setShowTech] = useState(false)
  const [grouped, setGrouped] = useState(false)
  const [at, setAt] = useState<QcItem>()
  const [pdfAt, setPdfAt] = useState(0)
  const [spot, setSpot] = useState<{ page: number; box?: PdfBox; banner?: string; tone: 'red' | 'amber' }>()
  const [view, setView] = useState<'book' | 'print'>('book')
  const writesAlt = clientWritesAlt ?? jobChoice()?.clientWritesAlt ?? settings().clientWritesAlt
  const pane = useRef<HTMLElement>(null)
  const open = headings.reduce((n, s) => n + s.items.length + s.notRun.length, 0)
  const errors = headings.reduce((n, s) => n + s.errors, 0)
  const done = (pdf?.review ?? review ?? []).filter((r) => r.level === 'info')
  const jump = (key: string) => {
    const h = document.getElementById(`qc-${key}`)
    h?.scrollIntoView({ block: 'start', behavior: 'smooth' })
    h?.focus({ preventScroll: true })
  }
  const show = (i: QcItem, box?: PdfBox) => {
    setAt(i)
    if (pdf?.pdfData) {
      const next = pdfSpot(i, box, pdf)
      setSpot(next)
      setPdfAt(next.page)
    }
    const r = pane.current?.getBoundingClientRect()
    if (r && (r.top < 0 || r.top > window.innerHeight * 0.6)) pane.current?.scrollIntoView({ block: 'start', behavior: 'smooth' })
  }
  const pick = (item: FixItem) => {
    const hit = headings.flatMap((s) => s.items).find((i) => i.id === item.id)
    const base: QcItem = hit ?? {
      id: item.id,
      level: item.severity === 'red' ? 'error' : 'warn',
      heading: item.headingKey,
      kind: item.title,
      msg: item.detail,
      file: item.preview?.file,
      anchor: item.preview?.anchor,
      page: item.preview?.page,
      rule: item.tech?.rule,
      source: item.tech?.source ?? '',
    }
    show({
      ...base,
      file: base.file ?? item.preview?.file,
      anchor: base.anchor ?? item.preview?.anchor,
      page: base.page ?? item.preview?.page,
      snippet: base.snippet ?? item.preview?.snippet,
      imgSrc: base.imgSrc ?? item.preview?.imgSrc,
    }, item.preview?.box)
  }
  const defaultFile = useMemo(() => {
    for (const s of headings) for (const i of s.items) if (i.file) return i.file
    return sections?.find((s) => s.file)?.file
  }, [headings, sections])
  const file = at?.file ?? defaultFile
  const highlight = useMemo((): PreviewHighlight | undefined => {
    if (!at?.file) return undefined
    const tone = at.level === 'error' ? 'red' : 'amber'
    if (!at.snippet && !at.imgSrc && !at.anchor) return undefined
    return { text: at.snippet, imgSrc: at.imgSrc, anchor: at.anchor, tone }
  }, [at])
  const doneBlock = done.length > 0 && (
    <details className="group">
      <summary>
        <span className="badge info">{done.length}</span>
        <strong>Changes made automatically</strong> <span className="muted small">— what the tool fixed or removed, for your records</span>
      </summary>
      <ul className="findings">
        {done.map((r, i) => {
          const card = plainCard(r.msg)
          return (
            <li key={i} className="pass">
              <span className="ic"><Icon name="check" size={15} /></span> {card.title}
              {showTech && <span className="tech-meta">{[card.code, card.css, r.where, card.raw].filter(Boolean).join(' · ')}</span>}
            </li>
          )
        })}
      </ul>
    </details>
  )
  const areas = (
    <>
      <div className={`verdict ${errors ? 'bad' : open ? 'meh' : 'good'}`} role="status">
        <strong>{errors ? `${errors} problem${errors > 1 ? 's' : ''} to fix before delivery` : open ? `Ready — ${open} thing${open > 1 ? 's' : ''} to look at` : 'Ready to deliver'}</strong>
        <button type="button" className="link" aria-expanded={showTech} onClick={() => setShowTech((v) => !v)}>{showTech ? 'Hide tech details' : 'Tech details'}</button>
        {pdf ? (
          <span>
            {pdf.stats.headings ?? 0} headings · {pdf.stats.figures ?? 0} pictures · {pdf.stats.links ?? 0} links · {pdf.stats.taggedOps ?? 0} content pieces tagged · {pdf.stats.artifactOps ?? 0} marked as decoration
          </span>
        ) : report && (
          <span>
            {report.stats.documents} files · {report.stats.words.toLocaleString()} words · {report.stats.pages} page markers · {report.stats.images} pictures
            {report.stats.notes ? ` · ${report.stats.notes} note links` : ''}
          </span>
        )}
      </div>
      <nav aria-label="Review checks" className="qc-tabs">
        <ol>
          {headings.map((s) => {
            const st = stateOf(s)
            return (
              <li key={s.key}>
                <button onClick={() => jump(s.key)}>
                  <span className={`badge ${st.tone}`}>{st.label}</span>
                  <span>{s.title}</span>
                </button>
              </li>
            )
          })}
        </ol>
      </nav>
      {headings.map((s) => <Heading key={s.key} s={s} at={at} onShow={show} showTech={showTech} sections={sections} />)}
    </>
  )
  const list = (
    <>
      <div className="fix-filters">
        <button type="button" className={`chip${grouped ? ' on' : ''}`} aria-pressed={grouped} onClick={() => setGrouped((v) => !v)}>Group by 7 check areas</button>
      </div>
      {grouped ? areas : (
        <FixList sections={headings} bookSections={sections} clientWritesAlt={writesAlt} ignoredIds={ignoredIds} selectedId={at?.id} onSelect={pick} onFixAction={onFixAction} />
      )}
      {doneBlock}
    </>
  )
  return (
    <div className="qc">
      <div className="qc-grid">
        <div className="qc-sections">{list}</div>
        <aside className="qc-pane" ref={pane} aria-label="Preview of the spot">
          {pdf?.pdfData ? (
            <>
              <p className="small" role="status">{at ? 'This page has the problem you picked. The coloured box is the spot.' : 'Click a problem. Its page opens here.'}</p>
              <PdfPagePreview
                pdfData={pdf.pdfData}
                pageIndex={pdfAt}
                totalPages={pdf.totalPages ?? pdf.pageLabels?.length ?? 0}
                pageLabels={pdf.pageLabels}
                highlightBox={spot?.box && spot.page === pdfAt ? spot.box : undefined}
                highlightTone={spot?.tone}
                pageBanner={spot?.banner && spot.page === pdfAt ? spot.banner : undefined}
                onPageChange={setPdfAt}
              />
            </>
          ) : (
            <>
              <div className="pane-toggle" role="group" aria-label="How to look at this page">
                <button type="button" className={view === 'book' ? 'on' : ''} aria-pressed={view === 'book'} onClick={() => setView('book')}>Book page</button>
                <button type="button" className={view === 'print' ? 'on' : ''} aria-pressed={view === 'print'} onClick={() => setView('print')}>Compare with print</button>
              </div>
              {view === 'print' ? (
                printPdf && printPages && files ? (
                  <ComparePrint files={files} pages={printPages} pdf={printPdf} flagged={report ? flaggedPages(report) : []} page={at?.page} />
                ) : (
                  <div className="pane-empty">
                    <p>Add the print PDF in Step 1 to compare pages side by side.</p>
                    <button type="button" onClick={() => onAddPrintPdf?.()}>Add the print PDF</button>
                  </div>
                )
              ) : (
                <>
                  <p className="small" role="status">
                    {at?.file ? <>Showing {plainLocation(at.file, at.page, sections)}{showTech && <> <code>{at.file}</code></>}</> : file ? <>Book page. Click a problem to mark it.</> : <span className="muted">Click a problem to see its page.</span>}
                  </p>
                  {files && file && <Preview files={files} base={base} file={file} anchor={at?.anchor} highlight={highlight} />}
                </>
              )}
            </>
          )}
        </aside>
      </div>
    </div>
  )
}

function Heading({ s, at, onShow, showTech, sections }: { s: QcSection; at?: QcItem; onShow: (i: QcItem) => void; showTech: boolean; sections?: { file: string; nav?: string; type?: string }[] }) {
  const st = stateOf(s)
  const [all, setAll] = useState<Set<string>>(new Set())
  const kinds = useMemo(() => {
    const m = new Map<string, QcItem[]>()
    for (const i of s.items) m.set(i.kind, [...(m.get(i.kind) ?? []), i])
    return [...m]
  }, [s.items])
  return (
    <section className="group qc-heading" aria-labelledby={`qc-${s.key}`}>
      <h3 id={`qc-${s.key}`} tabIndex={-1}>
        <span className={`badge ${st.tone}`}>{st.label}</span> {s.title}
      </h3>
      {st.tone === 'good' && <p className="muted small">Nothing needs you here. Checked: {s.checks}.</p>}
      {s.notRun.map((m) => <p key={m} className="note warnbox small">{m}</p>)}
      {kinds.map(([kind, list]) => {
        const more = list.length > SHOWN && !all.has(kind)
        return (
          <div key={kind} className="qc-kind">
            <h4>{kind} <span className="muted small">({list.length})</span></h4>
            <ul className="findings qc-items">
              {(more ? list.slice(0, SHOWN) : list).map((i) => {
                const card = plainCard(i.msg, i.rule)
                const say = card.body && card.body !== card.title ? `${card.title} ${card.body}` : card.title
                return (
                <li key={i.id} className={`${i.level === 'error' ? 'error' : 'warn'}${at?.id === i.id ? ' on' : ''}`}>
                  <span className="ic"><Icon name={i.level === 'error' ? 'x' : 'alert'} size={15} /></span>
                  <span className="lvl">{i.level === 'error' ? 'Must fix' : 'Check'}</span>
                  <span>
                    {say}
                    {showTech && (i.rule || card.code) && <> <code className="tech-meta">{i.rule || card.code}</code></>}
                    <span className="qc-at small muted">
                      {plainLocation(i.file, i.page, sections)}
                      {showTech && card.css && <> <code className="tech-meta">{card.css}</code></>}
                      {showTech && i.file && <> <code className="tech-meta">{i.file}</code></>}
                      {showTech && <span className="tech-meta">{card.raw}</span>}
                      {showTech && i.source && <> <span className="tech-meta">{i.source}</span></>}
                      {(i.file || i.page) && (
                        <button className="chip" onClick={() => onShow(i)} aria-label={`Show in preview: ${say.slice(0, 60)}`}>
                          Show in preview
                        </button>
                      )}
                    </span>
                  </span>
                </li>
                )
              })}
            </ul>
            {more && <button className="link" aria-expanded="false" onClick={() => setAll(new Set(all).add(kind))}>Show all {list.length}</button>}
          </div>
        )
      })}
    </section>
  )
}
