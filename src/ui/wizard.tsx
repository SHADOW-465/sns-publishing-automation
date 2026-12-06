import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { PrintPage } from '../engine/pdf/pages.ts'
import type { CheckReport, Finding } from '../engine/check/epub.ts'
import { deliveryCounts, extraReview } from '../engine/check/counts.ts'
import type { ReviewItem, Section } from '../engine/epub/package.ts'
import { text, unzip, type Files } from '../engine/zip.ts'
import { Preview } from './Preview.tsx'
import { httpValidator, type ValidatorResult } from '../engine/check/gate.ts'
import type { VerapdfResult } from '../engine/check/exportgate.ts'
import { axePages, iframeAxe } from '../engine/check/axe.ts'
import { Icon, type IconName } from './icons.tsx'
import { NeedsDialog, NeedsLine } from './NeedsDialog.ts'
import { acceptableNeeds, isInput, nextPlan, type Need } from './needs.ts'
import { ProgressCard } from './ProgressCard.tsx'

// Building blocks of the step-by-step screens: the step bar, inline help, the book outline and
// the quality report. Plain words first; the technical term in brackets where it helps.

export function StepNav({ onBack, onNext, next = 'Next', nextDisabled, children, needs = [], onAcceptAll, onFix, onContinueAnyway, onMyself, onGoTo, onQuickAction, openRequest, autoOpen, intro }: {
  onBack?: () => void
  onNext?: () => void
  next?: string
  /** only for "busy": a job that is really running. Unsure items never grey Next out: they pass `needs` and open the three choices. */
  nextDisabled?: boolean
  children?: ReactNode
  needs?: Need[]
  onAcceptAll?: () => void
  /** "Fix with AI": decide every unsure item with the best guess (or the vision model), write it in the review notes, go on */
  onFix?: () => void
  /** "Continue anyway": write the unsure items in the review notes as left unsure, go on. Defaults to plain Next. */
  onContinueAnyway?: () => void
  /** "I'll fix it myself": defaults to highlighting the unsure items on this step */
  onMyself?: () => void
  /** Called when the user clicks "Go to it" inside NeedsDialog */
  onGoTo?: (need: Need) => void
  /** Called when the user clicks a 1-click quick action inside NeedsDialog */
  onQuickAction?: (need: Need) => void
  /** Incrementing counter to open NeedsDialog programmatically (e.g. from the traffic-light bar). */
  openRequest?: number
  /** open the dialog as soon as the step shows (once per visit: the step mounts its StepNav afresh) */
  autoOpen?: boolean
  intro?: ReactNode
}) {
  const [open, setOpen] = useState(() => !!autoOpen && needs.length > 0)
  useEffect(() => {
    if (!needs.length) setOpen(false)
  }, [needs.length])
  useEffect(() => {
    if (openRequest && needs.length > 0) setOpen(true)
  }, [openRequest])
  const plan = nextPlan({ busy: nextDisabled, needs })
  const noFile = plan.missingInput.length > 0 && plan.choices.length === 0
  return (
    <div className="stepnav">
      {onBack ? (
        <button className="ghost" onClick={onBack}>
          <Icon name="left" size={16} /> Back
        </button>
      ) : (
        <span />
      )}
      <span className="muted small stepnav-msg">
        {needs.length > 0 && <NeedsLine needs={needs} />}
        {children}
      </span>
      {onNext && (
        <button className="primary" onClick={() => (plan.opens === 'dialog' ? setOpen(true) : onNext())} disabled={plan.disabled} aria-busy={plan.disabled || undefined} aria-haspopup={needs.length ? 'dialog' : undefined}>
          {plan.disabled ? (
            <><span className="spinner" aria-hidden="true" /> Working…</>
          ) : (
            <>{next} <Icon name="right" size={16} /></>
          )}
        </button>
      )}
      {open && needs.length > 0 && (
        <NeedsDialog
          needs={needs}
          headline={noFile ? 'Add the file first' : undefined}
          intro={intro ?? (noFile ? 'There is nothing to read yet. Add the file in the box above, then press the button again.' : undefined)}
          onClose={() => setOpen(false)}
          onAcceptAll={acceptableNeeds(needs).length ? onAcceptAll : undefined}
          onFix={onFix}
          onMyself={onMyself}
          onGoTo={onGoTo}
          onQuickAction={onQuickAction}
          onContinueAnyway={onContinueAnyway ?? onNext}
        />
      )}
    </div>
  )
}
/** "What is this?" — a short explanation that stays out of the way until asked for. */
export function Help({ title = 'What is this?', children }: { title?: string; children: ReactNode }) {
  return (
    <details className="help">
      <summary>{title}</summary>
      <div>{children}</div>
    </details>
  )
}

export function Status({
  busy,
  error,
  notice,
  progress,
  step,
  detail,
  onCancel,
}: {
  busy?: string
  error?: string
  notice?: string
  progress?: { done: number; total: number }
  step?: { current: number; total: number }
  detail?: string
  onCancel?: () => void
}) {
  return (
    <>
      {busy && (
        <ProgressCard
          title={busy}
          detail={detail}
          step={step?.current}
          totalSteps={step?.total}
          done={progress?.done}
          total={progress?.total}
          onCancel={onCancel}
        />
      )}
      {error && (
        <p className="err box" role="alert">
          {error}
        </p>
      )}
      {notice && <p className="note">{notice}</p>}
    </>
  )
}

// ---------------------------------------------------------------------------------------------
// book outline: what the reader will get, in order
// ---------------------------------------------------------------------------------------------

export const KIND: Record<string, string> = {
  cover: 'Cover', halftitle: 'Half title', title: 'Title page', copyright: 'Copyright page', dedication: 'Dedication', epigraph: 'Epigraph',
  toc: 'Contents', list: 'List', introduction: 'Introduction', preface: 'Preface', foreword: 'Foreword', prologue: 'Prologue', part: 'Part',
  chapter: 'Chapter', conclusion: 'Conclusion', epilogue: 'Epilogue', afterword: 'Afterword', glossary: 'Glossary', appendix: 'Appendix',
  bibliography: 'Bibliography', notes: 'Notes', index: 'Index', about: 'About the author', contributors: 'Contributors', acknowledgments: 'Acknowledgements',
  other: 'Other',
}

export function Outline({ sections, files, base = 'OEBPS/', onType, onTitle, titles }: {
  sections: Pick<Section, 'file' | 'type' | 'nav'>[]
  files: Files
  base?: string
  onType?: (index: number, type: string) => void
  /** title for a part the book itself did not name */
  onTitle?: (index: number, title: string) => void
  titles?: Record<number, string>
}) {
  const [open, setOpen] = useState(sections.find((s) => s.type === 'chapter')?.file ?? sections[0]?.file)
  const info = (s: Pick<Section, 'file'>) => {
    const html = text(files.get(base + s.file) ?? new Uint8Array())
    const pages = [...html.matchAll(/id="(?:page-|Page_)([^"]+)"/g)].map((m) => m[1])
    const words = html.replace(/<[^>]+>/g, ' ').split(/\s+/).filter((w) => /\p{L}/u.test(w)).length
    return { pages, words, notes: (html.match(/doc-noteref/g) ?? []).length, imgs: (html.match(/<img /g) ?? []).length }
  }
  return (
    <div className="preview-grid">
      <nav aria-label="Book outline">
        <ol>
          {sections.map((s, idx) => {
            const i = info(s)
            const tiny = s.type === 'chapter' && i.words < 40
            const title = (titles?.[idx] ?? '').trim() || s.nav
            return (
              <li key={s.file}>
                {onType && (
                  <select className="kindsel" aria-label={`Type of “${title || s.file}”`} value={s.type} onChange={(e) => onType(idx, e.target.value)}>
                    {Object.entries(KIND).filter(([k]) => k !== 'cover').map(([k, v]) => (
                      <option key={k} value={k}>{v}</option>
                    ))}
                  </select>
                )}
                {onTitle && !s.nav.trim() && (
                  <label className="navtitle">
                    <span>Title in the contents</span>
                    <input aria-label={`Title for part ${idx + 1}`} placeholder="This part has no title" value={titles?.[idx] ?? ''} onChange={(e) => onTitle(idx, e.target.value)} />
                  </label>
                )}
                <button className={open === s.file ? 'on' : ''} onClick={() => setOpen(s.file)}>
                  {!onType && <span className={`kind k-${s.type}`}>{KIND[s.type] ?? s.type}</span>} {title || <em className="muted">(no title)</em>}
                  <small>
                    {i.pages.length ? `p. ${i.pages[0]}${i.pages.length > 1 ? `–${i.pages[i.pages.length - 1]}` : ''} · ` : ''}
                    {i.words.toLocaleString()} words{i.imgs ? ` · ${i.imgs} picture${i.imgs > 1 ? 's' : ''}` : ''}{i.notes ? ` · ${i.notes} notes` : ''}
                    {tiny && <span className="flag">very short</span>}
                  </small>
                </button>
              </li>
            )
          })}
        </ol>
      </nav>
      <Preview files={files} file={open} base={base} />
    </div>
  )
}

// ---------------------------------------------------------------------------------------------
// quality report
// ---------------------------------------------------------------------------------------------

// ---------------------------------------------------------------------------------------------
// side by side: the printed page next to the same page of the e-book
// ---------------------------------------------------------------------------------------------

/** Printed pages named in the "Looks like the print book" part of a report. */
export const flaggedPages = (r?: CheckReport) =>
  (r?.groups.find((g) => g.id === 'look')?.findings ?? []).filter((f) => f.level !== 'pass').map((f) => f.msg.match(/^Page (\S+):/)?.[1] ?? '').filter(Boolean)

export function ComparePrint({ files, pages, pdf, flagged = [], page }: { files: Files; pages: PrintPage[]; pdf: Uint8Array; flagged?: string[]; page?: string }) {
  // printed pages that have a marker in the e-book, and the file holding each
  const where = useMemo(() => {
    const m = new Map<string, string>()
    for (const [p, d] of files) if (/\.xhtml$/.test(p) && !p.endsWith('nav.xhtml')) for (const x of text(d).matchAll(/id="page-([^"]+)"/g)) m.set(x[1], p.replace(/^OEBPS\//, ''))
    return m
  }, [files])
  const list = useMemo(() => pages.filter((p) => !p.blank && where.has(p.n)), [pages, where])
  const [n, setN] = useState(() => (page && list.some((p) => p.n === page) ? page : flagged[0] ?? list[0]?.n ?? ''))
  // Jump to the problem's printed page when the selection changes. A hand-picked page stays until then.
  useEffect(() => {
    if (page && list.some((p) => p.n === page)) setN(page)
  }, [page, list])
  const [img, setImg] = useState<string>()
  const doc = useRef<{ task: { promise: Promise<{ getPage: (i: number) => Promise<unknown> }>; destroy: () => void } }>(undefined)
  useEffect(() => () => doc.current?.task.destroy(), [])
  useEffect(() => {
    const pg = pages.find((p) => p.n === n)
    if (!pg) return
    let url = ''
    let live = true
    ;(async () => {
      const { pdfjs } = await import('./pdf.ts')
      const { browserRaster } = await import('./raster-browser.ts')
      doc.current ??= { task: pdfjs.getDocument({ data: pdf.slice() }) as never }
      const page = (await (await doc.current.task.promise).getPage(pg.pdfPage)) as { getViewport: (o: { scale: number }) => { width: number; height: number } }
      const vp = page.getViewport({ scale: 1 })
      const w = pg.half === undefined ? vp.width : vp.width / 2
      const x0 = pg.half === 1 ? w : 0
      const jpg = await browserRaster.page(page, 1100, { x0, y0: 0, x1: x0 + w, y1: vp.height })
      if (!live) return
      url = URL.createObjectURL(new Blob([jpg as BlobPart], { type: 'image/jpeg' }))
      setImg(url)
    })()
    return () => {
      live = false
      if (url) URL.revokeObjectURL(url)
    }
  }, [n, pages, pdf])
  const [edgeHint, setEdgeHint] = useState('')
  useEffect(() => {
    setEdgeHint('')
  }, [n])
  const at = list.findIndex((p) => p.n === n)
  return (
    <div className="compare">
      <div className="row" style={{ marginTop: 0 }}>
        <button onClick={() => (at <= 0 ? setEdgeHint('Already on the first page.') : (setEdgeHint(''), setN(list[at - 1].n)))}><Icon name="left" size={16} /> Previous</button>
        <label className="small">
          Printed page{' '}
          <select value={n} onChange={(e) => (setEdgeHint(''), setN(e.target.value))}>
            {list.map((p) => (
              <option key={p.n} value={p.n}>
                {p.n}{flagged.includes(p.n) ? ' — check' : ''}
              </option>
            ))}
          </select>
        </label>
        <button onClick={() => (at < 0 || at >= list.length - 1 ? setEdgeHint('Already on the last page.') : (setEdgeHint(''), setN(list[at + 1].n)))}>Next <Icon name="right" size={16} /></button>
        {edgeHint && <span className="muted small" role="status">{edgeHint}</span>}
        {flagged.length > 0 && (
          <span className="small">
            Pages to look at:{' '}
            {[...new Set(flagged)].slice(0, 12).map((f) => (
              <button key={f} className="chip" onClick={() => setN(f)}>{f}</button>
            ))}
          </span>
        )}
      </div>
      <div className="compare-grid">
        <figure>
          <figcaption>Print — page {n}</figcaption>
          {img ? <img src={img} alt={`Printed page ${n}`} /> : <p className="muted small">Rendering…</p>}
        </figure>
        <figure>
          <figcaption>E-book — from page {n}</figcaption>
          <Preview files={files} file={where.get(n)} anchor={`page-${n}`} />
        </figure>
      </div>
    </div>
  )
}

const ICON: Record<Finding['level'], IconName> = { error: 'x', warn: 'alert', pass: 'check' }
const WORD: Record<Finding['level'], string> = { error: 'Must fix', warn: 'Check', pass: 'OK' }

/** `epubcheckErrors`: what the bundled EPUBCheck and the accessibility check found, counted with the in-app problems so the verdict says the same as the boxes above it. */
export function CheckReportView({ report, review = [], epubcheckErrors = 0 }: { report: CheckReport; review?: ReviewItem[]; epubcheckErrors?: number }) {
  const extras = extraReview(report, review)
  const buildErr = extras.filter((r) => r.level === 'error')
  const buildWarn = extras.filter((r) => r.level === 'warn')
  const done = review.filter((r) => r.level === 'info')
  const counts = deliveryCounts(report, review)
  const errors = counts.errors + epubcheckErrors
  const warnings = counts.warnings
  return (
    <div className="report">
      <div className={`verdict ${errors ? 'bad' : warnings ? 'meh' : 'good'}`} role="status">
        <strong>{errors ? `${errors} problem${errors > 1 ? 's' : ''} to fix before delivery` : warnings ? 'Ready — with a few things to look at' : 'Ready to deliver'}</strong>
        <span>
          {report.stats.documents} files · {report.stats.words.toLocaleString()} words · {report.stats.pages} page markers · {report.stats.images} pictures
          {report.stats.notes ? ` · ${report.stats.notes} note links` : ''}
          {epubcheckErrors ? ` · ${epubcheckErrors} of the problems are from EPUBCheck or the accessibility check` : ''}
        </span>
      </div>
      {(buildErr.length > 0 || buildWarn.length > 0) && (
        <section className="group">
          <h3>From the conversion</h3>
          <ul className="findings">
            {[...buildErr, ...buildWarn].map((r, i) => (
              <li key={i} className={r.level === 'error' ? 'error' : 'warn'}>
                <span className="ic"><Icon name={r.level === 'error' ? 'x' : 'alert'} size={15} /></span>
                <span className="lvl">{r.level === 'error' ? 'Must fix' : 'Check'}</span> {r.msg} {r.where && <code>{r.where}</code>}
              </li>
            ))}
          </ul>
        </section>
      )}
      {report.groups.map((g) => {
        const bad = g.findings.filter((f) => f.level === 'error').length
        const meh = g.findings.filter((f) => f.level === 'warn').length
        return (
          <details key={g.id} className="group" open={bad + meh > 0}>
            <summary>
              <span className={`badge ${bad ? 'bad' : meh ? 'meh' : 'good'}`}>{bad ? `${bad} to fix` : meh ? `${meh} to check` : 'passed'}</span>
              <strong>{g.title}</strong> <span className="muted small">— {g.explain}</span>
            </summary>
            <ul className="findings">
              {[...g.findings].sort((a, b) => order(a) - order(b)).map((f, i) => (
                <li key={i} className={f.level}>
                  <span className="ic"><Icon name={ICON[f.level]} size={15} /></span>
                  <span className="lvl">{WORD[f.level]}</span> {f.msg} {f.where && <code>{f.where}</code>}
                </li>
              ))}
            </ul>
          </details>
        )
      })}
      {done.length > 0 && (
        <details className="group">
          <summary>
            <span className="badge info">{done.length}</span>
            <strong>Changes made automatically</strong> <span className="muted small">— what the tool fixed or removed, for your records</span>
          </summary>
          <ul className="findings">
            {done.map((r, i) => (
              <li key={i} className="pass">
                <span className="ic"><Icon name="check" size={15} /></span> {r.msg} {r.where && <code>{r.where}</code>}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}
const order = (f: Finding) => (f.level === 'error' ? 0 : f.level === 'warn' ? 1 : 2)

/** EPUBCheck from the bundled JRE (the local service at /api/epubcheck). null: it cannot run in this copy of the app. */
export const runEpubcheck = httpValidator('/api/epubcheck')

export function EpubcheckBox({ result }: { result: ValidatorResult | null | undefined }) {
  if (result === undefined) return null
  if (result === null) return <p className="note warnbox small">EPUBCheck did not run: this copy of the app has no EPUBCheck service. Run it from the app on your computer, or check the file in your own EPUBCheck before delivery.</p>
  if (!result.errors.length) return <p className="note small">EPUBCheck: no errors{result.warnings.length ? `, ${result.warnings.length} warning${result.warnings.length === 1 ? '' : 's'}` : ''}.</p>
  return (
    <div className="box err small" role="status">
      <strong>EPUBCheck found {result.errors.length} error{result.errors.length === 1 ? '' : 's'}.</strong> Fix these before downloading a final copy, or download a draft copy with a note.
      <ul>{result.errors.slice(0, 8).map((e) => <li key={e}>{e}</li>)}</ul>
      {result.errors.length > 8 && <p className="muted">…and {result.errors.length - 8} more.</p>}
    </div>
  )
}

export type A11yResult = ValidatorResult & { by: 'Ace by DAISY' | 'axe-core' }
/** Ace by DAISY from the local service for an accessible book; where the service is missing, axe-core (the engine inside Ace)
 *  on each page in the browser. Ace already runs axe, so the two are not added up. null: neither could run. */
export async function runAccessibility(epub: Uint8Array): Promise<A11yResult | null> {
  const files = unzip(epub)
  const opf = text([...files].find(([p]) => p.endsWith('.opf'))?.[1] ?? new Uint8Array())
  const ace = /schema:accessMode/.test(opf) ? await httpValidator('/api/ace')(epub) : null
  if (ace) return { ...ace, by: 'Ace by DAISY' }
  const axe = await axePages(files, iframeAxe)
  return axe && { ...axe, by: 'axe-core' }
}

export function AccessibilityBox({ result }: { result: A11yResult | null | undefined }) {
  if (result === undefined) return null
  if (result === null) return <p className="note warnbox small">The accessibility check did not run here. Check the file with Ace by DAISY before an accessibility certification.</p>
  if (!result.errors.length) return <p className="note small">{result.by}: no serious accessibility problems{result.warnings.length ? `, ${result.warnings.length} to look at` : ''}{result.by === 'axe-core' ? ' (the page checks inside Ace; the full Ace run is an optional extra install)' : ''}.</p>
  return (
    <div className="box err small" role="status">
      <strong>{result.by} found {result.errors.length} serious accessibility problem{result.errors.length === 1 ? '' : 's'}.</strong> Fix these before downloading a final copy, or download a draft copy with a note.
      <ul>{result.errors.slice(0, 8).map((e) => <li key={e}>{e}</li>)}</ul>
      {result.errors.length > 8 && <p className="muted">…and {result.errors.length - 8} more.</p>}
    </div>
  )
}

export type VerapdfCheckResult = VerapdfResult

/** POSTs a built PDF to the local veraPDF service (/api/verapdf). Returns null when unavailable or invalid so hosted mode degrades gracefully. */
export const httpVerapdf = (url = '/api/verapdf') => async (pdf: Uint8Array): Promise<VerapdfCheckResult | null> => {
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/pdf' },
      body: pdf as unknown as BodyInit,
    })
    if (!r.ok) return null
    const data = (await r.json()) as Partial<VerapdfCheckResult> | null
    if (!data || typeof data.compliant !== 'boolean' || !Array.isArray(data.errors) || !Array.isArray(data.warnings)) {
      return null
    }
    return {
      compliant: data.compliant,
      errors: data.errors.filter((x): x is string => typeof x === 'string'),
      warnings: data.warnings.filter((x): x is string => typeof x === 'string'),
      ...(typeof data.profile === 'string' ? { profile: data.profile } : {}),
    }
  } catch {
    return null
  }
}

/** veraPDF PDF/UA-1 check from the local service at /api/verapdf. null: it cannot run in this copy of the app. */
export const runVerapdf = httpVerapdf('/api/verapdf')

export function VerapdfBox({ result }: { result: VerapdfCheckResult | null | undefined }) {
  if (result === undefined) return null
  if (result === null) {
    return <p className="note warnbox small" role="status">veraPDF did not run: this copy of the app has no local veraPDF service (it needs tools/verapdf and Java). Run it on your computer or check the PDF in PAC or veraPDF before delivery.</p>
  }
  if (result.compliant && !result.errors.length) {
    return <p className="note small" role="status">veraPDF (PDF/UA-1): passed with no errors{result.warnings.length ? `, ${result.warnings.length} warning${result.warnings.length === 1 ? '' : 's'}` : ''}.</p>
  }
  if (!result.errors.length) {
    return (
      <div className="box err small" role="status">
        <strong>veraPDF reported that this PDF is not PDF/UA-1 compliant.</strong> Fix this before downloading a final copy, or download a draft copy with a note.
      </div>
    )
  }
  return (
    <div className="box err small" role="status">
      <strong>veraPDF found {result.errors.length} PDF/UA-1 error{result.errors.length === 1 ? '' : 's'}.</strong> Fix these before downloading a final copy, or download a draft copy with a note.
      <ul>{result.errors.slice(0, 8).map((e, i) => <li key={`${i}:${e}`}>{e}</li>)}</ul>
      {result.errors.length > 8 && <p className="muted">…and {result.errors.length - 8} more.</p>}
    </div>
  )
}
