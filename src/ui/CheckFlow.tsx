import { useEffect, useRef, useState } from 'react'
import { ReviewBoard } from './ReviewBoard.tsx'
import { FileDrop, type Picked } from './FileDrop.tsx'
import { launchFile, type FlowLaunch } from './smart-drop.ts'
import { Status, Outline, Help } from './wizard.tsx'
import { CANCEL_MESSAGE, useJob } from './use-job.ts'
import { GateBanner } from './gate-banner.tsx'
import type { PrintPage } from '../engine/pdf/pages.ts'
import { checkEpubBytes, type CheckReport } from '../engine/check/epub.ts'
import { gate, httpValidator, type GateReport } from '../engine/check/gate.ts'
import { iframeAxe } from '../engine/check/axe.ts'
import { settings } from '../engine/settings.ts'
import { unzip, type Files } from '../engine/zip.ts'
import type { SectionType } from '../engine/epub/locale.ts'
import { spineOf } from './spine.ts'
import { flowUiState } from './ui-state.ts'

export { spineOf }

// Check any EPUB — one made here, by a supplier, or by hand — with the same quality report the
// build steps use. With the print PDF, every printed page is also checked for a page marker.

export function CheckFlow({ launch, onBackToAdd }: { launch?: FlowLaunch; onBackToAdd?: () => void }) {
  const [epub, setEpub] = useState<Picked>()
  const [pdf, setPdf] = useState<Picked>()
  const jobCtrl = useJob()
  const busy = jobCtrl.job.active ? jobCtrl.job.title : undefined
  const [error, setError] = useState<string>()
  const [hint, setHint] = useState<string>()
  const [out, setOut] = useState<{ verdict: GateReport; report: CheckReport; files: Files; base: string; sections: { file: string; type: SectionType; nav: string }[]; layout?: PrintPage[] }>()

  const onCancelJob = () => {
    jobCtrl.cancel()
    setHint(CANCEL_MESSAGE)
  }

  const onCheck = async (epubNow = epub, pdfNow = pdf) => {
    if (!epubNow) {
      setHint('Drop an e-book (.epub) above first, then press Check.')
      return
    }
    setHint(undefined)
    setError(undefined)
    const totalSteps = pdfNow ? 3 : 2
    const { runId, signal } = jobCtrl.start(pdfNow ? 'Reading the print pages' : 'Checking the EPUB', { step: 1, totalSteps })
    const check = () => {
      if (!jobCtrl.isCurrent(runId) || signal.aborted) throw new DOMException('Cancelled', 'AbortError')
    }
    await new Promise((r) => setTimeout(r, 30))
    try {
      check()
      let layout: PrintPage[] | undefined
      if (pdfNow) {
        const { printPagesOf } = await import('./pdf.ts')
        check()
        layout = await printPagesOf(pdfNow.data, (done, total) => {
          check()
          jobCtrl.update(runId, { step: 1, totalSteps, title: 'Reading the print pages', detail: `Page ${done} of ${total}`, done, total })
        })
        check()
      }
      jobCtrl.update(runId, { step: pdfNow ? 2 : 1, totalSteps, title: 'Checking the EPUB', detail: undefined, done: undefined, total: undefined })
      const report = checkEpubBytes(epubNow.data, { printPages: layout?.filter((p) => !p.blank).map((p) => p.n), printLayout: layout })
      check()
      const files = unzip(epubNow.data)
      // conformance is for books built here, not for any EPUB dropped in; EPUBCheck and Ace come from the local service when it is there
      // (without EPUBCheck the verdict is never green); axe-core checks every page here in the browser
      jobCtrl.update(runId, { step: totalSteps, totalSteps, title: 'Running EPUBCheck and accessibility checks', detail: undefined, done: undefined, total: undefined })
      const verdict = await gate(epubNow.data, settings(), { conformance: false, validator: httpValidator('/api/epubcheck'), ace: httpValidator('/api/ace'), axe: iframeAxe })
      check()
      setOut({ verdict, report, files, ...spineOf(files), layout })
    } catch (e) {
      if (!jobCtrl.isCurrent(runId) || signal.aborted || (e instanceof Error && e.name === 'AbortError')) return
      setError((e as Error).message)
    } finally {
      jobCtrl.finish(runId)
    }
  }
  const checkRef = useRef(onCheck)
  checkRef.current = onCheck
  const seen = useRef(0)
  useEffect(() => {
    if (!launch || seen.current === launch.id) return
    seen.current = launch.id
    const epubNow = launchFile(launch.items, 'indesign')
    const pdfNow = launchFile(launch.items, 'pdf')
    setEpub(epubNow)
    setPdf(pdfNow)
    setOut(undefined)
    setHint(undefined)
    if (epubNow) void checkRef.current(epubNow, pdfNow)
  }, [launch])

  return (
    <div className="flow" data-ui-state={flowUiState({ busy: !!busy, error: !!error, ready: !!out })}>
      <section className="card">
        <h2>Check an EPUB</h2>
        <p className="muted">
          Drop any EPUB — made here, by a supplier or by hand — to see whether it is valid, accessible and complete before it goes to the stores. Add the print PDF to
          also check that every printed page has its page marker.
        </p>
        <div className="drops">
          <FileDrop label="EPUB" hint="the e-book to check" accept=".epub" value={epub} onPick={(f) => (setEpub(f), setOut(undefined), setHint(undefined))} required />
          <FileDrop label="Print PDF" hint="to check the page numbers" accept="application/pdf" value={pdf} onPick={setPdf} />
        </div>
        <Help title="What is checked?">
          <ul>
            <li><strong>Valid EPUB file</strong> — the rules of EPUBCheck, which every store runs: zip layout, package, file types, links, well-formed pages.</li>
            <li><strong>Accessibility</strong> — the rules of Ace by DAISY: language, headings, picture descriptions, navigation, page list, accessibility metadata.</li>
            <li><strong>Content</strong> — empty or duplicated text, very short chapters, and page markers against the print PDF.</li>
            <li><strong>Book details</strong> — title, author, publisher, ISBN and cover size as stores show them.</li>
          </ul>
          In the app on your computer, EPUBCheck runs on the file, and so does Ace by DAISY where it is installed (an optional extra). Otherwise, and in the web copy, the pages are checked with axe-core, the engine inside Ace.
        </Help>
        <div className="row">
          <button className="primary" disabled={!!busy} onClick={() => onCheck()}>
            Check
          </button>
          {onBackToAdd && <button type="button" className="ghost" onClick={onBackToAdd}>Add a different book</button>}
        </div>
        {hint && <p className="note small" role="status">{hint}</p>}
      </section>
      <Status
        busy={busy}
        error={error}
        progress={jobCtrl.job.done !== undefined && jobCtrl.job.total !== undefined ? { done: jobCtrl.job.done, total: jobCtrl.job.total } : undefined}
        step={jobCtrl.job.step && jobCtrl.job.totalSteps ? { current: jobCtrl.job.step, total: jobCtrl.job.totalSteps } : undefined}
        detail={jobCtrl.job.detail}
        onCancel={jobCtrl.job.canCancel ? onCancelJob : undefined}
      />
      {out && (
        <section className="card">
          <h2>Report</h2>
          {out.verdict.verdict === 'amber' && (
            <GateBanner verdict={out.verdict.verdict} problems={out.verdict.stages.reduce((n, g) => n + g.errors.length, 0)} notes={gateNotes(out.verdict)} hideTech />
          )}
          <ReviewBoard
            files={out.files}
            base={out.base}
            report={out.report}
            sections={out.sections}
            ec={{ errors: out.verdict.stages.filter((g) => g.id !== 'structure').flatMap((g) => g.errors), warnings: [] }}
            extraTech={gateNotes(out.verdict)}
            printPdf={pdf?.data}
            printPages={out.layout}
          />
          {out.sections.length > 0 && (
            <details className="flow-fold">
              <summary>Browse all chapters ({out.sections.length})</summary>
              <Outline sections={out.sections} files={out.files} base={out.base} />
            </details>
          )}
        </section>
      )}
    </div>
  )
}

/** Checker names and the raw error lines, shown only after Tech details is opened. */
function gateNotes(v: GateReport): string[] {
  const lines = [...v.notes]
  for (const g of v.stages) {
    if (g.id === 'structure' || g.errors.length === 0) continue
    lines.push(`${g.title}: ${g.errors.length} error${g.errors.length === 1 ? '' : 's'}`)
    lines.push(...g.errors.slice(0, 8))
    if (g.errors.length > 8) lines.push(`…and ${g.errors.length - 8} more.`)
  }
  return lines
}
