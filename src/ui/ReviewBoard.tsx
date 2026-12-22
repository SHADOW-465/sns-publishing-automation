import { useMemo, useRef, useState, type ReactNode } from 'react'
import type { Files } from '../engine/zip.ts'
import type { PrintPage } from '../engine/pdf/pages.ts'
import type { CheckReport } from '../engine/check/epub.ts'
import type { ReviewItem } from '../engine/epub/package.ts'
import type { ExportGate } from '../engine/check/exportgate.ts'
import type { ValidatorResult } from '../engine/check/gate.ts'
import type { DecisionNote } from '../engine/review/decisions.ts'
import { buildQc, buildPdfQc, type QcItem, type Resolution } from '../engine/review/qc.ts'
import { settings } from '../engine/settings.ts'
import { Icon } from './icons.tsx'
import { FixList } from './FixList.tsx'
import type { FixAction } from './fix-actions.ts'
import type { FixItem } from './fix-items.ts'
import type { Need } from './needs.ts'
import { jobChoice } from './job-choice.ts'
import { plainCard } from './plain-cards.ts'
import { plainLocation } from './plain-words.ts'
import { Preview, type PreviewHighlight } from './Preview.tsx'
import { EditablePreview } from './EditablePreview.tsx'
import { PdfPagePreview } from './PdfPagePreview.tsx'
import { ComparePrint, flaggedPages } from './wizard.tsx'

// Step 2: a traffic-light list of problems, red first.
// Clicking a problem opens its page. A fix button edits only when the route wires one.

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

export function ReviewBoard({ gate, files, base = 'OEBPS/', report, review, ec, a11y, left, pdf, sections, clientWritesAlt, ignoredIds, resolved, onUndoResolved, onFixAction, printPdf, printPages, onAddPrintPdf, extraTech, headerAction, jumpToId, onOpenDecide, onFilesChange }: {
  /** the download check of this file: what only it found joins the list */
  gate?: Pick<ExportGate, 'fixes' | 'checks'>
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
  /** checks the page reader closed, by qcKey, and how to give one back */
  resolved?: Map<string, Resolution>
  onUndoResolved?: (key: string) => void
  /** One-click fixes on each problem card. Omitted on a read-only check. */
  onFixAction?: (action: FixAction) => void
  /** Print PDF bytes, so the preview can sit beside the printed page. */
  printPdf?: Uint8Array
  printPages?: PrintPage[]
  /** Opens step 1 so the person can attach the print PDF. Never a dead button. */
  onAddPrintPdf?: () => void
  /** External checker notes forwarded into FixList's single Tech details toggle. */
  extraTech?: string[]
  /** Optional action slot on FixList's traffic-light bar. */
  headerAction?: ReactNode
  /** Programmatic jump from NeedsDialog "Go to it": expands group, selects card, jumps live preview. */
  jumpToId?: { id: string; seq: number }
  /** Opens the Must-Decide popup from the traffic-light bar. */
  onOpenDecide?: (needs: Need[]) => void
  /** The book's files after a layout edit. Given: the book page can be edited in place (words stay locked). Omitted: read-only. */
  onFilesChange?: (files: Files) => void
}) {
  const headings = useMemo(
    () => (pdf ? buildPdfQc({ review: pdf.review, left: pdf.left ?? left, gate }) : buildQc({ files: files!, base, report: report!, review, ec, a11y, left, gate })),
    [files, base, report, review, ec, a11y, left, pdf, gate],
  )
  const [at, setAt] = useState<QcItem>()
  const [pdfAt, setPdfAt] = useState(0)
  const [spot, setSpot] = useState<{ page: number; box?: PdfBox; banner?: string; tone: 'red' | 'amber' }>()
  const [view, setView] = useState<'book' | 'print'>('book')
  const [editing, setEditing] = useState(false)
  const writesAlt = clientWritesAlt ?? jobChoice()?.clientWritesAlt ?? settings().clientWritesAlt
  const pane = useRef<HTMLElement>(null)
  const done = (pdf?.review ?? review ?? []).filter((r) => r.level === 'info')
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
    <details className="flow-fold">
      <summary>
        <span className="badge info">{done.length}</span>{' '}
        <strong>Changes made automatically</strong> <span className="muted small">— what the tool fixed or removed, for your records</span>
      </summary>
      <ul className="findings">
        {done.map((r, i) => {
          const card = plainCard(r.msg)
          return (
            <li key={i} className="pass">
              <span className="ic"><Icon name="check" size={15} /></span> {card.title}
            </li>
          )
        })}
      </ul>
    </details>
  )
  const list = (
    <>
      <FixList
        sections={headings}
        bookSections={sections}
        clientWritesAlt={writesAlt}
        ignoredIds={ignoredIds}
        resolved={resolved}
        onUndoResolved={onUndoResolved}
        selectedId={at?.id}
        onSelect={pick}
        onFixAction={onFixAction}
        onEditLayout={onFilesChange && ((item) => { pick(item); setView('book'); setEditing(true) })}
        extraTech={extraTech}
        headerAction={headerAction}
        jumpToId={jumpToId}
        onOpenDecide={onOpenDecide}
      />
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
                    {at?.file ? <>Showing {plainLocation(at.file, at.page, sections)}</> : file ? <>Book page. Click a problem to mark it.</> : <span className="muted">Click a problem to see its page.</span>}
                  </p>
                  {onFilesChange && (
                    <button type="button" className={editing ? 'on' : ''} aria-pressed={editing} onClick={() => setEditing((v) => !v)}>{editing ? 'Done editing layout' : 'Edit layout'}</button>
                  )}
                  {files && file && (editing && onFilesChange
                    ? <EditablePreview files={files} base={base} file={file} anchor={at?.anchor} highlight={highlight} onFiles={onFilesChange} />
                    : <Preview files={files} base={base} file={file} anchor={at?.anchor} highlight={highlight} />)}
                </>
              )}
            </>
          )}
        </aside>
      </div>
    </div>
  )
}
