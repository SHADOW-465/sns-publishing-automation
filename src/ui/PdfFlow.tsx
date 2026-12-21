import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { type Picked } from './FileDrop.tsx'
import { BookDetails, remember, useObjectUrls } from './shared.tsx'
import { plainError } from './plain-words.ts'
import { StepNav, Help, Status, Outline, runEpubcheck, runAccessibility, type A11yResult } from './wizard.tsx'
import { SimpleSteps } from './SimpleSteps.tsx'
import { ProgressCard } from './ProgressCard.tsx'
import { CANCEL_MESSAGE, useJob, type JobPatch } from './use-job.ts'
import { withHeavyUiJob } from './heavy-lock.ts'
import { useUndo } from './use-undo.ts'
import { useHouseSettings } from './use-settings.ts'
const PageReaderCard = lazy(() => import('./ai/PageReaderCard.tsx'))
import { PublisherRules, SpecStep } from './SpecStep.tsx'
import type { ValidatorResult } from '../engine/check/gate.ts'
import { reviewList, blockingItems, acceptable } from '../engine/review/confidence.ts'
import type { PrintPage } from '../engine/pdf/pages.ts'
import { browserRaster } from './raster-browser.ts'
import { PDF_ROLES, PDF_ROLE_HELP, type PdfBook, type PdfProfile, type PdfRole, type PdfStyleInfo } from '../engine/pdfepub/analyze.ts'
import type { PdfBuildResult } from '../engine/pdfepub/build.ts'
import { rulesFor, type CopyrightRules } from '../engine/epub/imprint.ts'
import { checkEpub, type CheckReport } from '../engine/check/epub.ts'
import { epubFileName, type BookMeta } from '../engine/epub/package.ts'
import type { SectionType } from '../engine/epub/locale.ts'
import { ALT_SOURCE_LABEL, isPlaceholderAlt, type SpecPicture } from '../engine/epub/alt.ts'
import { draftPictureAlts, mimeOf, visionConfig } from '../engine/epub/alt-ai.ts'
import { readRequirements } from '../engine/spec/requirements.ts'
import type { WordBook } from '../engine/wordepub/read.ts'
import { chosenClient, jobChoice, profileFor } from './job-choice.ts'
import { PublisherSuggestion } from './PublisherSuggestion.tsx'
import { lockFor, reapplyEdits, resetEditing, sessionFor } from '../engine/editor/state.ts'
import { setLabelContext } from '../engine/review/training.ts'
import { recheckBook } from './recheck.ts'
import { zipEpub } from '../engine/zip.ts'
import { launchFile, type FileRole, type FlowLaunch } from './smart-drop.ts'
import { AUTOSAVE_MS, beginBook, bookGeneration, clearSession, collectInputs, filesForRole, isPlain, saveNote, saveSession, stringList, type SavedSession } from './autosave.ts'
import { settings, setSettings, houseSettings } from '../engine/settings.ts'
import { ReviewBoard } from './ReviewBoard.tsx'
import { buildQc, type Resolution } from '../engine/review/qc.ts'
import type { PageDecision } from '../engine/pdf/decision.ts'
import { layoutItemsByPage, resolvePage, rulesOfBook } from '../engine/ai/resolve.ts'
import type { DetBox } from '../engine/ai/protocol.ts'
import { buildFixItems } from './fix-items.ts'
import { applyHtmlFix, bookMetaPatch, findBlock, firstLineAction, headingRoleFor, matchStyleKey, repackEpub, samePicture, sectionIndexFor, stampSectionTypes, type FixAction } from './fix-actions.ts'
import { GatedDownload } from './GatedDownload.tsx'
import { plainCard } from './plain-cards.ts'
import { openSpec, applyBookDetailsToSpec, applySpec, type Spec } from '../engine/spec/session.ts'
import { specHash } from '../engine/spec/layers.ts'
import { collectGate, uiStages, type ExportGate } from '../engine/check/exportgate.ts'
import { outputViolations, defaultFor } from '../engine/output/standards.ts'
import { structureNeeds, detailNeeds, targetId, keepStylePatch, fixItemsToNeeds, type Need } from './needs.ts'
import { highlightNeeds } from './NeedsDialog.ts'
import { useReviewNotes, ReviewSummary } from './ReviewNotes.tsx'
import { aiDetails, frontMatterText } from '../engine/review/ai-fix.ts'
import { decideDetails, decideStructure, leftNote, missingDetails, reviewNotes, whereOfItem, withLeft, type DecisionNote } from '../engine/review/decisions.ts'
import { placeholderCover } from '../engine/epub/placeholder-cover.ts'
import { ruleById } from '../engine/spec/rules.ts'
import type { GateOverride } from '../engine/check/exportgate.ts'
import { flowUiState } from './ui-state.ts'
import { useBookTimer } from './book-timer.ts'
import { BookTimer } from './BookTimer.tsx'

// Print PDF, or a Word manuscript read from its heading styles, → EPUB 3. A .docx is the source when
// one is attached; otherwise the print PDF is. The cover is a JPG or PNG. The vision key stays in Settings.

type AiDraft = { alt: string; longDesc?: string; approved: boolean; decorative?: boolean }
/** values for the next build that were set a moment ago (state set in the same click is not seen by the build yet) */
type Over = { alt?: Record<string, string>; ai?: Record<string, AiDraft>; pictures?: SpecPicture[]; meta?: BookMeta; fix?: Record<string, unknown>; styles?: PdfStyleInfo[]; types?: Record<number, SectionType> }

const emptyMeta = (b: { title: string; authors: string; publisher: string; language: string }): BookMeta => ({
  title: b.title,
  subtitle: '',
  authors: b.authors,
  publisher: b.publisher,
  language: b.language || 'en',
  eisbn: '',
  printIsbn: '',
  rights: '',
  certifiedBy: '',
  conformsTo: '',
})

type PdfSnap = {
  meta: BookMeta
  wordBook?: WordBook
  book?: PdfBook
  styles: PdfStyleInfo[]
  rules: CopyrightRules
  pdf?: Picked
  docx?: Picked
  cover?: Picked
  bookDetails?: Picked
  layout?: PrintPage[]
  navs: Record<number, string>
}

type PdfEdit = {
  meta?: BookMeta
  styles: PdfStyleInfo[]
  alt: Record<string, string>
  ai: Record<string, AiDraft>
  navs: Record<number, string>
  types: Record<number, SectionType>
  ignored: Set<string>
  result?: PdfBuildResult
  report?: CheckReport
  gate?: ExportGate
}

export function PdfFlow({ launch, onBackToAdd, restore }: { launch?: FlowLaunch; onBackToAdd?: () => void; restore?: { session: SavedSession; files: Map<string, Uint8Array> } }) {
  const [step, setStep] = useState<0 | 1 | 2>(1)
  const [rulesOpen, setRulesOpen] = useState(false)
  const pending = useRef<PdfSnap | undefined>(undefined)
  const seenLaunch = useRef(0)
  const seenRestore = useRef('')
  const holdSave = useRef(false)
  const bookGen = useRef(0)
  const saveWarn = useRef(false)
  const saveTimer = useRef(0)
  const [savedAt, setSavedAt] = useState<string>()
  const [saveTick, setSaveTick] = useState(0)
  const [timerKey, setTimerKey] = useState(0)
  const [pdf, setPdf] = useState<Picked>()
  const [docx, setDocx] = useState<Picked>()
  const [cover, setCover] = useState<Picked>()
  const [bookDetails, setBookDetails] = useState<Picked>()
  const jobCtrl = useJob()
  const busy = jobCtrl.job.active ? jobCtrl.job.title : undefined
  const [error, setError] = useState<string>()
  const [notice, setNotice] = useState<string>()
  const [book, setBook] = useState<PdfBook>()
  const [wordBook, setWordBook] = useState<WordBook>()
  const [styles, setStyles] = useState<PdfStyleInfo[]>([])
  const [meta, setMeta] = useState<BookMeta>()
  useEffect(() => setLabelContext({ client: chosenClient(), book: meta?.eisbn || meta?.title }), [meta?.eisbn, meta?.title])
  const [rules, setRules] = useState<CopyrightRules>(rulesFor('en'))
  const [result, setResult] = useState<PdfBuildResult>()
  const [report, setReport] = useState<CheckReport>()
  const [ec, setEc] = useState<ValidatorResult | null>()
  const [a11y, setA11y] = useState<A11yResult | null>()
  const [gate, setGate] = useState<ExportGate>()
  const [alt, setAlt] = useState<Record<string, string>>({})
  const [ai, setAi] = useState<Record<string, AiDraft>>({})
  const [specPictures, setSpecPictures] = useState<SpecPicture[]>([])
  const [stale, setStale] = useState(true)
  const [layout, setLayout] = useState<PrintPage[]>()
  const [navs, setNavs] = useState<Record<number, string>>({})
  const [types, setTypes] = useState<Record<number, SectionType>>({})
  const [ignoredIds, setIgnoredIds] = useState<Set<string>>(() => new Set())
  /** checks the page reader closed, by qcKey; each can be undone from the Review board */
  const [resolved, setResolved] = useState<Record<string, Resolution>>({})
  const aiDecisions = useRef<PageDecision[]>([])
  const hybridBoxes = useRef<{ tier: 'egret' | 'ppv3'; pages: Record<number, DetBox[]> } | undefined>(undefined)
  const resolvedMap = useMemo(() => new Map(Object.entries(resolved)), [resolved])
  const [jumpToId, setJumpToId] = useState<{ id: string; seq: number }>()
  const [decideReq, setDecideReq] = useState(0)
  const [acked, setAcked] = useState<Set<string>>(new Set())
  /** settings the tool set to fit the kind of e-book chosen (Fix with AI); they apply to this book's builds only */
  const [fixedSettings, setFixedSettings] = useState<Record<string, unknown>>({})
  const [spec, setSpec] = useState<Spec>()
  const rn = useReviewNotes()
  const undo = useUndo<PdfEdit>()
  const burst = useRef<{ label: string; at: number } | undefined>(undefined)
  // One burst of typing is a single undo step, so a word does not fill the stack.
  const pushUndo = (label: string) => {
    const now = Date.now()
    if (burst.current?.label === label && now - burst.current.at < 1500) {
      burst.current = { label, at: now }
      return
    }
    burst.current = { label, at: now }
    undo.push(label, { meta, styles, alt, ai, navs, types, ignored: ignoredIds, result, report, gate })
  }
  const onUndo = () => {
    const entry = undo.undo()
    if (!entry) return
    burst.current = undefined
    const s = entry.state
    setMeta(s.meta)
    setStyles(s.styles)
    setAlt(s.alt)
    setAi(s.ai)
    setNavs(s.navs)
    setTypes(s.types)
    setIgnoredIds(new Set(s.ignored))
    setResult(s.result)
    setReport(s.report)
    setGate(s.gate)
    setNotice('Undid: ' + entry.label)
    setStale(true)
  }
  const scCache = useRef<{ key: string; words: string[] } | undefined>(undefined)

  const onCancelJob = () => {
    jobCtrl.cancel()
    setNotice(CANCEL_MESSAGE)
  }

  type RunCtx = { runId: number; signal: AbortSignal; update: (patch: JobPatch) => void; check: () => void }
  /** a failed job shows its error and returns undefined: the person can try again or go on anyway */
  const run = async <T,>(
    label: string,
    fn: (ctx: RunCtx) => Promise<T>,
    opts?: Omit<JobPatch, 'title'>,
  ): Promise<T | undefined> => {
    const { runId, signal } = jobCtrl.start(label, opts)
    setError(undefined)
    const check = () => {
      if (!jobCtrl.isCurrent(runId) || signal.aborted) throw new DOMException('Cancelled', 'AbortError')
    }
    const update = (patch: JobPatch) => jobCtrl.update(runId, patch)
    await new Promise((r) => setTimeout(r, 30))
    try {
      return await withHeavyUiJob(label, async () => {
        check()
        const res = await fn({ runId, signal, update, check })
        check()
        return res
      })
    } catch (e) {
      if (!jobCtrl.isCurrent(runId) || signal.aborted || (e instanceof Error && e.name === 'AbortError')) return undefined
      console.error(label, e)
      setError(plainError((e as Error).message, label.replace(/…$/, '')))
      return undefined
    } finally {
      jobCtrl.finish(runId)
    }
  }

  const onAnalyse = (src?: { pdf?: Picked; docx?: Picked; cover?: Picked; bookDetails?: Picked }) => {
    const pdfNow = src && 'pdf' in src ? src.pdf : pdf
    const docxNow = src && 'docx' in src ? src.docx : docx
    const coverNow = src && 'cover' in src ? src.cover : cover
    const detailsNow = src && 'bookDetails' in src ? src.bookDetails : bookDetails
    return run(docxNow ? 'Reading the Word manuscript' : 'Reading the print pages', async ({ update, check }) => {
      setResult(undefined)
      resetEditing()
      setLayout(undefined)
      setAlt({})
      setAi({})
      setSpecPictures([])
      setNavs({})
      setTypes({})
      setIgnoredIds(new Set())
      setResolved({})
      readerBoxes.current = {}
      hybridBoxes.current = undefined
      setAcked(new Set())
      setFixedSettings({})
      rn.clear()
      setStale(true)
      if (docxNow) {
        const { readWordBook } = await import('../engine/wordepub/read.ts')
        check()
        const wb = readWordBook(docxNow.data)
        const savedRules = remember<CopyrightRules>('copyright', chosenClient())
        const rulesNow = savedRules ?? rulesFor(wb.language)
        setWordBook(wb)
        hybridBoxes.current = undefined
        setBook(undefined)
        setStyles([])
        setRules(rulesNow)
        const base = emptyMeta(wb)
        if (jobChoice()?.client?.trim() && !wb.publisher.trim()) base.publisher = chosenClient()
        const chosen = profileFor(jobChoice()?.output)
        const metaNow = chosen ? { ...base, profile: chosen } : base
        setMeta(metaNow)
        setNotice(wb.toc.length ? `Read ${wb.toc.length} contents entries. Chapters follow that list.` : 'No contents list in the manuscript: every Heading 1 starts a chapter.')
        pending.current = { meta: metaNow, wordBook: wb, book: undefined, styles: [], rules: rulesNow, pdf: pdfNow, docx: docxNow, cover: coverNow, bookDetails: detailsNow, layout: undefined, navs: {} }
        return true
      }
      if (!pdfNow) return
      const { pdfjs } = await import('./pdf.ts')
      check()
      const { analyzePdf } = await import('../engine/pdfepub/analyze.ts')
      check()
      const b = await analyzePdf(pdfjs, pdfNow.data, browserRaster, {}, (done, total) => {
        check()
        update({ step: 1, totalSteps: 4, title: 'Reading the print pages', detail: `Page ${done} of ${total} (text, fonts and pictures)`, done, total })
      }, { splitSpreads: true })
      check()
      const clientName = chosenClient()
      const saved = remember<PdfProfile>('pdfprofile', clientName)
      const savedRules = remember<CopyrightRules>('copyright', clientName)
      const stylesNow = b.styles.map((s) => (saved?.[s.key] ? { ...s, role: saved[s.key], unsure: false, reason: 'from saved publisher settings' } : s))
      const rulesNow = savedRules ?? rulesFor(b.meta.language)
      setWordBook(undefined)
      setStyles(stylesNow)
      setRules(rulesNow)
      setNotice(saved ? `Applied the settings saved for “${clientName}”.` : undefined)
      hybridBoxes.current = undefined
      setBook(b)
      const nextMeta = { ...b.meta }
      if (jobChoice()?.client?.trim() && !b.meta.publisher.trim()) nextMeta.publisher = clientName
      const chosen = profileFor(jobChoice()?.output)
      const metaNow = chosen ? { ...nextMeta, profile: chosen } : nextMeta
      setMeta(metaNow)
      pending.current = { meta: metaNow, wordBook: undefined, book: b, styles: stylesNow, rules: rulesNow, pdf: pdfNow, docx: undefined, cover: coverNow, bookDetails: detailsNow, layout: undefined, navs: {} }
      return true
    }, { step: 1, totalSteps: 4 })
  }

  /** a layout edit made the book on screen a new file: show it at once, then run every download check on it again */
  const onLayoutEdit = (files: Map<string, Uint8Array>) => {
    const built = result
    if (!built) return
    const epub = zipEpub(files)
    setResult({ ...built, files, epub })
    setGate(undefined) // the checks of the old file no longer describe this one
    void run('Checking the edited e-book…', async (ctx) => {
      if (spec) applySpec(spec)
      try {
        const r = await recheckBook({ files, epub, source: { ...built.source, printLayout: layout }, review: built.review }, { epubcheck: runEpubcheck, accessibility: runAccessibility }, (title, done, total) => ctx.update({ title, step: done, totalSteps: total, done, total }), ctx.check)
        setReport(r.report)
        setEc(r.ec)
        setA11y(r.a11y as A11yResult | null)
        setGate(r.gate)
      } finally {
        setSettings(houseSettings())
      }
    }, { step: 1, totalSteps: 3, done: 0, total: 3 })
  }
  const outputKind = (meta?.profile ?? settings().defaultProfile) === 'standard' ? 'standard-epub' as const : 'accessible-epub' as const
  /** the publisher picked on Step 1, then this book's Book_Details file, are the rules this build follows */
  const rebuild = async (then?: number, over?: Over, ctx?: RunCtx) => {
    const snap = pending.current
    pending.current = undefined
    const metaNow = over?.meta ?? snap?.meta ?? meta!
    const outputKind = (metaNow.profile ?? settings().defaultProfile) === 'standard' ? 'standard-epub' as const : 'accessible-epub' as const
    let sp = await openSpec({ client: chosenClient(), series: '', book: metaNow.eisbn || metaNow.title, kind: outputKind })
    ctx?.check()
    const detailsNow = snap ? snap.bookDetails : bookDetails
    if (detailsNow && sp.layers.find((l) => l.level === 'book')?.bookDetails?.source !== detailsNow.name) {
      const bd = readRequirements(detailsNow.name, detailsNow.data).bookDetails
      if (!bd) throw new Error(`“${detailsNow.name}” is not a Book_Details file: it has no NAV-NCX sheet with a “Chapter Name” column.`)
      sp = await applyBookDetailsToSpec(sp, 'book', bd, 'reviewer')
      ctx?.check()
    }
    setSpec(sp)
    try {
      applySpec(sp)
      const extra = { ...fixedSettings, ...over?.fix }
      if (Object.keys(extra).length) setSettings({ ...settings(), ...extra })
      await rebuildBook(then, over, snap, ctx)
    } finally {
      setSettings(houseSettings())
    }
  }
  const rebuildBook = async (then?: number, over?: Over, bag?: PdfSnap, ctx?: RunCtx) => {
    ctx?.check()
    setGate(undefined)
    const altNow = over?.alt ?? alt
    const aiNow = over?.ai ?? ai
    const picsNow = over?.pictures ?? specPictures
    const metaNow = over?.meta ?? bag?.meta ?? meta!
    const wordBookNow = bag ? bag.wordBook : wordBook
    const bookNow = bag ? bag.book : book
    const stylesNow = over?.styles ?? bag?.styles ?? styles
    const rulesNow = bag?.rules ?? rules
    const pdfNow = bag ? bag.pdf : pdf
    const coverNow = bag ? bag.cover : cover
    const navsNow = bag?.navs ?? navs
    let coverImg = coverNow ?? placeholderCover() // no cover must not stop the export: a plain one is used and the review notes say so
    if (bookNow && coverNow && /\.pdf$/i.test(coverNow.name)) {
      ctx?.update({ step: 1, totalSteps: 4, title: 'Cutting the front cover out of the cover PDF', detail: undefined, done: undefined, total: undefined })
      const { pdfjs } = await import('./pdf.ts')
      ctx?.check()
      const { coverFromSpread } = await import('../engine/pdfepub/cover.ts')
      ctx?.check()
      coverImg = { name: 'cover.jpg', data: await coverFromSpread(pdfjs, coverNow.data, bookNow.pages[0], browserRaster, []) }
      ctx?.check()
    }
    ctx?.update({ step: 1, totalSteps: 4, title: 'Building the e-book', detail: undefined, done: 1, total: 4 })
    await new Promise((r) => setTimeout(r, 30))
    ctx?.check()
    let r: PdfBuildResult
    let lay = bag ? bag.layout : layout
    if (wordBookNow) {
      const { buildWordEpub } = await import('../engine/wordepub/build.ts')
      ctx?.check()
      let printPages: { n: string; text: string }[] | undefined
      let smallCapWords: string[] | undefined
      if (pdfNow && (settings().wordPagesFromPdf || settings().wordSmallCapsFromPdf)) {
        const { printPagesOf, pdfjs } = await import('./pdf.ts')
        ctx?.check()
        if (settings().wordPagesFromPdf) {
          if (!lay) {
            setLayout((lay = await printPagesOf(pdfNow.data, (done, total) => {
              ctx?.check()
              ctx?.update({ step: 1, totalSteps: 4, title: 'Reading the print pages', detail: `Page ${done} of ${total}`, done, total })
            })))
            ctx?.check()
          }
          printPages = lay.filter((p) => !p.blank && !p.bare && p.text.trim().length >= 24).map((p) => ({ n: p.n, text: p.text }))
        }
        if (settings().wordSmallCapsFromPdf) {
          const key = `${pdfNow.name}:${pdfNow.data.byteLength}`
          if (scCache.current?.key !== key) {
            ctx?.update({ step: 1, totalSteps: 4, title: 'Reading small caps from the print PDF', detail: undefined, done: undefined, total: undefined })
            const { smallCapTokensOf } = await import('../engine/pdf/layout.ts')
            ctx?.check()
            scCache.current = { key, words: await smallCapTokensOf(pdfjs, pdfNow.data) }
            ctx?.check()
          }
          smallCapWords = scCache.current.words
        }
      }
      r = buildWordEpub(wordBookNow, { meta: metaNow, cover: { name: coverImg.name, data: coverImg.data }, alt: altNow, pictures: picsNow, ai: aiNow, sectionNav: navsNow, printPages, smallCapWords })
    } else {
      const { buildPdfEpub } = await import('../engine/pdfepub/build.ts')
      ctx?.check()
      const hybrid = houseSettings().pageReader
      r = await buildPdfEpub(bookNow!, {
        styles: stylesNow, meta: metaNow, rules: rulesNow, cover: coverImg, alt: altNow, pictures: picsNow, ai: aiNow, sectionNav: navsNow,
        decisions: aiDecisions.current,
        ...(hybrid && hybridBoxes.current ? { boxes: hybridBoxes.current, structure: 'hybrid' as const } : { structure: 'rules' as const }),
      }, browserRaster)
      ctx?.check()
    }
    const typeNow = over?.types ?? types
    let built = r
    if (Object.keys(typeNow).length) {
      const files = stampSectionTypes(r.files, 'OEBPS/', r.sections, typeNow)
      const touched = [...files.keys()].some((k) => files.get(k) !== r.files.get(k))
      const sections = r.sections.map((s, i) => (typeNow[i] ? { ...s, type: typeNow[i] } : s))
      built = touched ? { ...r, files, sections, epub: repackEpub(files) } : { ...r, sections }
    }
    // layout edits made in the editor are replayed onto the rebuilt files; the rebuilt words are the new baseline
    const re = reapplyEdits(built)
    built = re.result
    if (re.skipped.length) setNotice(`${re.skipped.length} layout edit${re.skipped.length === 1 ? '' : 's'} could not be re-applied because that text changed in the rebuild.`)
    setResult(built)
    // `alt` stays the reviewer's own text. Copying the resolved description in here would make the
    // next build treat a spec row, an image-file text, or an AI draft as something the reviewer typed.
    if (pdfNow && !lay) {
      const { printPagesOf } = await import('./pdf.ts')
      ctx?.check()
      setLayout((lay = await printPagesOf(pdfNow.data, (done, total) => {
        ctx?.check()
        ctx?.update({ step: 2, totalSteps: 4, title: 'Reading the print pages', detail: `Page ${done} of ${total}`, done, total })
      })))
      ctx?.check()
    }
    ctx?.update({ step: 2, totalSteps: 4, title: 'Checking the e-book', detail: undefined, done: 2, total: 4 })
    const rep = checkEpub(built.files, { ...built.source, printLayout: lay })
    ctx?.check()
    setReport(rep)
    ctx?.update({ step: 3, totalSteps: 4, title: 'Running EPUBCheck', detail: undefined, done: 3, total: 4 })
    const ecNow = await runEpubcheck(built.epub)
    ctx?.check()
    setEc(ecNow)
    ctx?.update({ step: 4, totalSteps: 4, title: 'Checking accessibility', detail: undefined, done: 4, total: 4 })
    const a11yNow = await runAccessibility(built.epub)
    ctx?.check()
    setA11y(a11yNow)
    // VAL-001: every guard and EPUBCheck, before any download
    setGate(collectGate({ report: rep, review: built.review, stages: uiStages(built.files, settings(), ecNow, a11yNow) }))
    setStale(false)
    if (bookNow) remember('pdfprofile', chosenClient(), Object.fromEntries(stylesNow.map((s) => [s.key, s.role])))
    remember('copyright', chosenClient(), rulesNow)
    if (then === 1 || then === 2) setStep(then)
  }
  const house = useHouseSettings()
  /** The page reader (off by default): layout-check pages first, then the rest. Boxes come back here; agreed roles close checks and anything that changes a role is rebuilt and gated. */
  const readerBoxes = useRef<Record<number, DetBox[]>>({})
  const buildAnd = (then?: number, over?: Over) => run('Building the e-book', (ctx) => rebuild(then, over, ctx), { step: 1, totalSteps: 4, done: 0, total: 4 })
  const setRole = (key: string, role: PdfRole) => (pushUndo('Changed heading'), setStyles((s) => s.map((x) => (x.key === key ? { ...x, role, unsure: false } : x))), setStale(true))

  const ready = !!book || !!wordBook
  const structureReview = result && meta
    ? reviewList({
        styles: styles.map((s) => ({ ...s, outClass: '', role: 'p' as const, unsure: s.unsure, reason: s.reason, evidence: undefined, action: undefined })),
        sources: {},
        meta,
        sections: result.sections.map((s, i) => ({ type: types[i] ?? s.type, nav: (navs[i] ?? '').trim() || s.nav })),
        notes: [],
        noteFindings: book?.notes,
      })
    : undefined
  const blocking = structureReview ? blockingItems(structureReview.items, acked) : []
  const sectionsNow = (result?.sections ?? []).map((s, i) => ({ nav: (navs[i] ?? '').trim() || s.nav, file: s.file, type: types[i] ?? s.type }))
  const structureBlock = structureNeeds(blocking, acceptable, (it) => whereOfItem(it, sectionsNow))
  /** Fix with AI on the Structure step: keep the tool's best reading of every unsure item. Nothing changes in the book. */
  const fixStructure = () => {
    const d = decideStructure(blocking, { roleOf: (k) => styles.find((x) => x.key === k)?.role, typeOf: (i) => result?.sections[i]?.type, valueOf: (f) => (meta as unknown as Record<string, string> | undefined)?.[f], sections: sectionsNow })
    setStyles((ss) => ss.map((x) => (d.keepStyles.includes(x.key) ? { ...x, unsure: false, reason: 'kept as read by the reviewer' } : x)))
    setAcked((a) => new Set([...a, ...d.ack]))
    return { notes: d.notes }
  }
  const todo = result ? result.pictures.filter((p) => needsPictureDescription(p, alt)) : []
  const pendingAi = result ? result.pictures.filter((p) => p.source === 'ai' && !p.approved && (p.decorative || (!!p.alt.trim() && !isPlaceholderAlt(p.alt)))) : []
  // picture drafting uses the same switch as the online fix. A saved key does not turn it on.
  const visionOn = settings().cloudFix
  const outputProblems = meta ? outputViolations(outputKind, { ...settings(), ...fixedSettings }) : []
  const outputErrors = outputProblems.filter((p) => p.level === 'error')
  const fileOf = (path: string) => path.replace('images/', '')
  const noAlt = 'no description yet'
  const unapproved = 'AI description not approved yet'
  const pictureNeed = (path: string, why: string): Need => ({ id: 'alt:' + path, label: `Picture ${fileOf(path)}: ${why}`, group: 'picture', kind: 'choice', target: targetId('alt:' + path), where: `picture file ${fileOf(path)}` })
  const outputNeed = (p: { message: string; ruleId?: string }, i: number): Need => ({ id: 'output:' + i, label: p.message, group: 'setting', kind: 'choice', where: p.ruleId ? `rule ${p.ruleId}` : undefined })
  const coverNeed: Need = { id: 'cover:missing', label: 'No cover image was added: a plain placeholder cover is used', group: 'cover image', kind: 'choice', where: 'Files › Cover image' }
  const buildNeeds: Need[] = [...(meta ? detailNeeds(meta) : []), ...(cover ? [] : [coverNeed]), ...outputErrors.map(outputNeed)]
  const pictureNeeds: Need[] = [...todo.map((p) => pictureNeed(p.path, noAlt)), ...pendingAi.filter((p) => !todo.includes(p)).map((p) => pictureNeed(p.path, unapproved))]
  /** Fix with AI before the build: title from the file name, a standard value for a setting that does not fit, a placeholder cover. */
  const fixBuild = async (): Promise<{ notes: DecisionNote[]; over: Over }> => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const lines: string[] = book ? book.pages.slice(0, 10).flatMap((p) => (p.lines ?? []).map((l) => l?.text ?? '')) : (wordBook?.blocks ?? []).slice(0, 300).map((x) => String((x as any).text ?? ''))
    const ai = await aiDetails(meta!, frontMatterText(lines))
    const d = decideDetails(ai.meta, (docx ?? pdf)?.name)
    const notes = [...ai.notes, ...d.notes]
    if (d.meta !== meta) (setMeta(d.meta), setStale(true))
    const fix = { ...fixedSettings }
    for (const p of outputErrors.filter((x) => x.ruleId)) {
      const key = ruleById.get(p.ruleId!)?.key
      const v = defaultFor(outputKind, p.ruleId!).value
      if (!key || v === undefined) continue
      fix[key] = v
      notes.push({ step: 'Book details', item: p.message, chosen: `Set rule ${p.ruleId} to ${String(v)}, the value the ${outputKind === 'standard-epub' ? 'Standard' : 'Accessible'} EPUB standard asks for.`, how: 'guess', where: `rule ${p.ruleId}` })
    }
    setFixedSettings(fix)
    if (!cover) notes.push({ step: 'Book details', item: coverNeed.label, chosen: 'A plain placeholder cover was used. Add the real cover before publishing.', how: 'guess', where: coverNeed.where })
    return { notes, over: { meta: d.meta, fix } }
  }
  /** asks the vision model for the pictures given; nothing is set here. With the switch off, no request is made. */
  const draftNext = async (paths: string[], ctx?: RunCtx) => {
    if (!settings().cloudFix) return undefined
    const targets = result!.pictures.filter((p) => paths.includes(p.path))
    const drafted = await draftPictureAlts(
      targets.map((p) => {
        const bytes = result!.files.get(`OEBPS/${p.path}`) ?? new Uint8Array()
        return { id: p.path, bytes, mime: mimeOf(p.path, bytes), caption: p.caption, nearby: '' }
      }),
      meta?.language || wordBook?.language || book?.meta.language || 'en',
      visionConfig(),
      (done, total) => {
        ctx?.check()
        ctx?.update({ detail: `Picture ${done} of ${total}`, done, total })
      },
    )
    ctx?.check()
    const next = { ...ai }
    for (const d of drafted) if (d.alt || d.longDesc || d.decorative) next[d.id] = { alt: d.alt, longDesc: d.longDesc, decorative: d.decorative, approved: false }
    return { next, drafted }
  }
  /** Fix with AI on the pictures: the vision model describes the ones without a description only when the online helper is on, and every AI draft is approved. */
  const fixPictures = (): Promise<{ notes: DecisionNote[]; over: Over } | undefined> =>
    run('Deciding the pictures', async (ctx) => {
      if (!result) return { notes: [], over: {} }
      let next = { ...ai }
      if (visionOn && todo.length) {
        const r = await draftNext(todo.map((p) => p.path), ctx)
        ctx.check()
        if (r) {
          next = r.next
          const failed = r.drafted.find((d) => d.error)
          if (failed) setNotice(failed.error)
        }
      }
      const notes: DecisionNote[] = []
      for (const p of result.pictures.filter((x) => todo.includes(x) || pendingAi.includes(x))) {
        const need = pictureNeed(p.path, todo.includes(p) ? noAlt : unapproved)
        const cur = next[p.path]
        const text = cur?.alt || p.alt
        const has = !!cur?.decorative || p.decorative || (!!text.trim() && !isPlaceholderAlt(text))
        if (has && (cur || p.source === 'ai')) {
          next[p.path] = { alt: text, longDesc: cur?.longDesc || p.longDesc, decorative: cur?.decorative ?? p.decorative, approved: true }
          notes.push({ step: 'Pictures', item: need.label, chosen: next[p.path].decorative ? 'The picture AI marked it decorative; accepted without a person reading it.' : `The picture AI wrote “${text}”; accepted without a person reading it.`, how: 'ai', where: need.where })
        } else notes.push({ ...leftNote('Pictures', need), chosen: 'The picture AI gave no description. Left without one.' })
      }
      setAi(next)
      setStale(true)
      return { notes, over: { ai: next } }
    })
  /** What is still unsure when the file is made, written next to what was decided on the way. */
  const leftNow = (): DecisionNote[] => [
    ...(structureReview?.items ?? []).filter((it) => !acked.has(it.id) && !it.id.startsWith('note:')).map((it) => leftNote('Structure', { label: it.title, where: whereOfItem(it, sectionsNow) })),
    ...todo.map((p) => ({ ...leftNote('Pictures', pictureNeed(p.path, noAlt)), chosen: 'Left without a description.' })),
    ...pendingAi.filter((p) => !todo.includes(p)).map((p) => ({ ...leftNote('Pictures', pictureNeed(p.path, unapproved)), chosen: p.decorative ? 'The picture AI marked it decorative. Please check.' : `The picture AI wrote “${p.alt}”. Please check it before publishing.`, how: 'ai' as const })),
    ...outputErrors.map((p, i) => leftNote('Book details', outputNeed(p, i))),
    ...(cover ? [] : [{ step: 'Book details', item: coverNeed.label, chosen: 'A plain placeholder cover was used. Add the real cover before publishing.', how: 'left' as const, where: coverNeed.where }]),
  ]
  const readerItems = () => {
    if (!result || !report || !book?.evidence) return undefined
    const sections = buildQc({ files: result.files, base: 'OEBPS/', report, review: result.review, ec, a11y, left: leftNow() })
    const rules = rulesOfBook(book.evidence, styles)
    const open = sections.flatMap((s) => s.items).map((i) => ({ rule: i.rule ?? '', kind: i.kind, file: i.file ?? '', page: i.page, msg: i.msg }))
    return { rules, byPage: layoutItemsByPage(open, book.evidence, rules) }
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const readerPages = useMemo(() => {
    if (!(pdf && house.pageReader && book?.evidence && result && report)) return undefined
    const sharedDoc = book.doc
    return {
      list: (() => {
        const first = [...(readerItems()?.byPage.keys() ?? [])].sort((a, b) => a - b)
        return [...first, ...book.evidence.map((e) => e.page).filter((p) => !first.includes(p))]
      })(),
      bitmap: async (n: number) => {
        let tmpDoc: { getPage(n: number): Promise<any>; destroy?(): Promise<void> } | undefined
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        let page: any
        try {
          let doc = sharedDoc
          if (!doc) {
            const { pdfjs } = await import('./pdf.ts')
            tmpDoc = await pdfjs.getDocument({ data: pdf.data.slice() }).promise
            doc = tmpDoc
          }
          page = await doc.getPage(n)
          const v1 = page.getViewport({ scale: 1 })
          const k = 800 / Math.max(v1.width, v1.height)
          const c = new OffscreenCanvas(Math.round(v1.width * k), Math.round(v1.height * k))
          await page.render({ canvasContext: c.getContext('2d') as never, viewport: page.getViewport({ scale: k }), canvas: c as never }).promise
          const img = await createImageBitmap(c)
          return { img, ptPerPx: 1 / k }
        } finally {
          try { page?.cleanup?.() } catch { /* ignore */ }
          try { await tmpDoc?.destroy?.() } catch { /* ignore */ }
        }
      },
    }
  }, [house.pageReader, pdf, book, result, report, ec, a11y, styles])
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const hardPages = useMemo(() => {
    if (!(house.pageReader && book?.evidence && book.doc && result && report)) return undefined
    const list = [...(readerItems()?.byPage.keys() ?? [])].sort((a, b) => a - b)
    const evidenceByPage = new Map(book.evidence.map((e) => [e.page, e]))
    const sharedDoc = book.doc
    return {
      list,
      evOf: (n: number) => evidenceByPage.get(n),
      pngOf: async (n: number) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        let page: any
        try {
          page = await sharedDoc.getPage(n)
          const v1 = page.getViewport({ scale: 1 })
          const k = 800 / Math.max(v1.width, v1.height)
          const c = new OffscreenCanvas(Math.max(1, Math.round(v1.width * k)), Math.max(1, Math.round(v1.height * k)))
          const ctx = c.getContext('2d')
          if (!ctx) throw new Error('2d context unavailable')
          ctx.fillStyle = '#fff'
          ctx.fillRect(0, 0, c.width, c.height)
          await page.render({ canvasContext: ctx as never, viewport: page.getViewport({ scale: k }), canvas: c as never, intent: 'print' }).promise
          const blob = await c.convertToBlob({ type: 'image/png' })
          const bytes = new Uint8Array(await blob.arrayBuffer())
          const parts: string[] = []
          for (let i = 0; i < bytes.length; i += 0x8000) {
            parts.push(String.fromCharCode(...bytes.subarray(i, Math.min(i + 0x8000, bytes.length))))
          }
          return btoa(parts.join(''))
        } finally {
          try { page?.cleanup?.() } catch { /* ignore */ }
        }
      },
    }
  }, [house.pageReader, book, result, report, ec, a11y, styles])
  const applyReader = (tier: 'egret' | 'ppv3') => {
    const r = readerItems()
    if (!r || !book?.evidence) return
    const pages: Record<number, DetBox[]> = {}
    const closed: Record<string, Resolution> = {}
    for (const e of book.evidence) {
      const boxes = readerBoxes.current[e.page]
      if (!boxes) continue
      pages[e.page] = boxes
      const out = resolvePage({ ev: e, boxes, tier, rules: r.rules, items: r.byPage.get(e.page) })
      for (const x of out.resolutions) closed[x.key] = x.resolution
      rn.add(out.notes)
    }
    readerBoxes.current = {}
    if (Object.keys(closed).length) (pushUndo('Page reader'), setResolved((o) => ({ ...o, ...closed })))
    if (Object.keys(pages).length) {
      hybridBoxes.current = { tier, pages }
      buildAnd() // hybrid structure: AI labels decide block roles, rules back up, text lock verifies every block
    }
  }
  const notesText = (o?: GateOverride) => reviewNotes({ file: epubFileName(meta!), kind: outputKind === 'standard-epub' ? 'Standard EPUB' : 'Accessible EPUB', notes: withLeft(rn.notes, leftNow()), missing: missingDetails(meta!), gate, override: o })
  /** Fix with AI at the end: the structure and the pictures are decided, then the file is built and checked again */
  const onFixAction = (action: FixAction) => {
    if (action.type === 'ignore') {
      pushUndo('Kept as it is')
      setIgnoredIds((s) => new Set(s).add(action.item.id))
      setNotice('Kept as it is.')
      return
    }
    if (action.type === 'join-word' || action.type === 'strip-soft-hyphen') {
      const file = action.item.preview?.file
      if (!result || !file) {
        setNotice('This problem does not name a page, so nothing was changed.')
        return
      }
      const fixed = applyHtmlFix(result.files, 'OEBPS/', file, action)
      if (!fixed.changed) {
        setNotice(fixed.note)
        return
      }
      pushUndo(action.type === 'join-word' ? 'Joined split word' : 'Removed hidden dash')
      const built = result
      void run('Checking the e-book…', async () => {
        const epub = repackEpub(fixed.files)
        setResult({ ...built, files: fixed.files, epub })
        const rep = checkEpub(fixed.files, { ...built.source, printLayout: layout })
        setReport(rep)
        setGate(collectGate({ report: rep, review: built.review, stages: uiStages(fixed.files, settings(), ec, a11y) }))
        setNotice(fixed.note)
      })
      return
    }
    if (action.type === 'set-first-line') {
      // a layout edit like Edit layout's: kept in the editing session, so a rebuild replays it and Undo in Edit layout takes it back
      const file = action.item.preview?.file
      const snippet = action.item.preview?.snippet
      const at = result && file && snippet ? findBlock(result.files, 'OEBPS/', file, snippet) : undefined
      if (!result || !at) {
        setNotice('That paragraph could not be found on its page, so nothing was changed. Use Edit layout to change it.')
        return
      }
      try {
        const s = sessionFor(result.files)
        s.apply(at.path, at.block, firstLineAction(result.files, action.want), action.want === 'flush' ? 'Remove first-line indent' : 'Add first-line indent')
        onLayoutEdit(s.files)
        setNotice(action.want === 'flush' ? 'The paragraph now starts at the margin, as in print.' : 'The paragraph now has a first-line indent, as in print.')
      } catch (e) {
        setNotice((e as Error).message)
      }
      return
    }
    if (!meta) return
    if (action.type === 'set-book-detail') {
      const patch = bookMetaPatch(action.field, action.value)
      if (!patch.ok) {
        setNotice(patch.message)
        return
      }
      const next = { ...meta, ...patch.patch }
      pushUndo('Changed book details')
      setMeta(next)
      setNotice('Book details saved. Updating the check…')
      void buildAnd(undefined, { meta: next })
      return
    }
    if (action.type === 'set-heading') {
      const role = headingRoleFor('pdf', action.role)
      const key = matchStyleKey(action.item, styles)
      if (!key || !(PDF_ROLES as readonly string[]).includes(role)) {
        setNotice('This card does not name a style. Set it in the Structure list under this check.')
        return
      }
      const next = styles.map((s) => (s.key === key ? { ...s, role: role as PdfRole, unsure: false } : s))
      pushUndo('Changed heading')
      setStyles(next)
      setNotice(`“${key}” is now ${action.role}. Updating the check…`)
      void buildAnd(undefined, { styles: next })
      return
    }
    if (action.type === 'set-section-type') {
      const i = sectionIndexFor(action.item, sectionsNow)
      if (i < 0 || !result) {
        setNotice('This card does not name a part. Choose it in the Structure list under this check.')
        return
      }
      const next = { ...types, [i]: action.sectionType as SectionType }
      pushUndo('Changed section type')
      setTypes(next)
      setNotice('Section updated. Updating the check…')
      void buildAnd(undefined, { types: next })
      return
    }
    const src = String(action.item.payload?.src ?? action.item.preview?.imgSrc ?? '')
    const pic = result?.pictures.find((p) => samePicture(p.path, src))
    if (!pic) {
      setNotice('That picture is not in this book. Open All pictures under this check.')
      return
    }
    if (action.type === 'set-picture-words' && !action.text.trim()) {
      setNotice('Type what the picture shows, or choose Decoration (skip).')
      return
    }
    if (action.type === 'mark-decorative') {
      const next = { ...ai, [pic.path]: { alt: '', decorative: true, approved: true } }
      pushUndo('Marked picture as decoration')
      setAi(next)
      setNotice('Marked as decoration. Updating the check…')
      void buildAnd(undefined, { ai: next })
      return
    }
    const nextAlt = { ...alt, [pic.path]: action.text.trim() }
    pushUndo('Changed picture words')
    setAlt(nextAlt)
    setNotice('Picture words saved. Updating the check…')
    void buildAnd(undefined, { alt: nextAlt })
  }
  const fixAll = async () => {
    rn.add(fixStructure().notes)
    const p = await fixPictures()
    if (!p) return
    rn.add(p.notes)
    await buildAnd(undefined, p.over)
  }

  const draftPictures = (paths: string[]) => {
    if (!visionOn) {
      setNotice('Turn on the optional online helper in Settings to draft picture words.')
      return
    }
    if (paths.length === 0) {
      setNotice('Every picture already has picture words.')
      return
    }
    return run(paths.length === 1 ? 'Drafting a description' : 'Drafting picture descriptions', async (ctx) => {
      if (!result) return
      const draftedNow = await draftNext(paths, ctx)
      ctx.check()
      if (!draftedNow) {
        setNotice('Turn on the optional online helper in Settings to draft picture words.')
        return
      }
      const { next, drafted } = draftedNow
      setAi(next)
      const failed = drafted.filter((d) => d.error)
      setNotice(failed[0]?.error ?? `Drafted ${drafted.filter((d) => d.alt || d.decorative).length} description(s). Each one needs approval.`)
      await rebuild(undefined, { ai: next }, ctx)
    })
  }

  const approve = (paths: string[]) => {
    if (!result) return
    const next = { ...ai }
    for (const id of paths) {
      const cur = next[id]
      const pic = result.pictures.find((p) => p.path === id)
      next[id] = { alt: cur?.alt || pic?.alt || '', longDesc: cur?.longDesc || pic?.longDesc, decorative: cur?.decorative ?? pic?.decorative, approved: true }
    }
    setAi(next)
    buildAnd(undefined, { ai: next })
  }

  const loadPictureSheet = (file: File) =>
    run('Reading the picture sheet', async (ctx) => {
      const { pictures } = readRequirements(file.name, new Uint8Array(await file.arrayBuffer()))
      ctx.check()
      if (!pictures?.length) {
        setNotice('That file has no picture-description sheet. It needs a file-name column and an alt-text column.')
        return
      }
      setSpecPictures(pictures)
      setNotice(`Loaded ${pictures.length} picture description${pictures.length === 1 ? '' : 's'} from ${file.name}. A typed description still wins.`)
      await rebuild(undefined, { pictures }, ctx)
    })

  const onGo = (i: 0 | 1 | 2) => {
    if (i === 0) {
      onBackToAdd?.()
      return
    }
    if (i === 2 && (stale || !result)) {
      void buildAnd(2)
      return
    }
    setStep(i)
  }
  const kick = useRef<(src: { pdf?: Picked; docx?: Picked; cover?: Picked; bookDetails?: Picked }) => Promise<void>>(async () => {})
  kick.current = async (src) => {
    const ok = await onAnalyse(src)
    if (ok) await buildAnd(1)
  }
  const timer = useBookTimer({ active: step === 1 && !!result, bookKey: timerKey })
  const draft = useRef<() => { session: SavedSession; files: Map<string, Uint8Array> } | null>(() => null)
  draft.current = () => {
    if ((!docx && !pdf) || !bookGen.current || bookGen.current !== bookGeneration()) return null
    const items: { name: string; role: FileRole; data: Uint8Array }[] = []
    if (docx) items.push({ name: docx.name, role: 'word', data: docx.data })
    if (pdf) items.push({ name: pdf.name, role: 'pdf', data: pdf.data })
    if (cover) items.push({ name: cover.name, role: 'cover', data: cover.data })
    if (bookDetails) items.push({ name: bookDetails.name, role: 'bookDetails', data: bookDetails.data })
    const choice = jobChoice()
    const bundle = collectInputs(items)
    const anchor = docx ?? pdf
    const session: SavedSession = {
      version: 1,
      savedAt: new Date().toISOString(),
      route: 'word',
      step,
      title: meta?.title.trim() || anchor?.name || 'Untitled book',
      client: choice?.client ?? meta?.publisher ?? '',
      output: choice?.output ?? 'accessible-epub',
      clientWritesAlt: choice?.clientWritesAlt ?? false,
      fileMeta: bundle.fileMeta,
      edits: {
        meta, styles, alt, ai, navs, types, rules, fixedSettings, specPictures, resolved, acked: [...acked],
        undo: undo.entries.map((e) => ({
          label: e.label,
          at: e.at,
          state: { meta: e.state.meta, styles: e.state.styles, alt: e.state.alt, ai: e.state.ai, navs: e.state.navs, types: e.state.types, ignored: [...e.state.ignored] },
        })),
      },
      ignoredIds: [...ignoredIds],
      notes: rn.notes,
      ...(timer.elapsedSec > 0 ? { editSeconds: timer.elapsedSec } : {}),
    }
    return { session, files: bundle.files }
  }
  const applySaved = (session: SavedSession) => {
    const edits = session.edits
    if (isPlain(edits.meta)) setMeta(edits.meta as unknown as BookMeta)
    if (Array.isArray(edits.styles)) setStyles(edits.styles as PdfStyleInfo[])
    if (isPlain(edits.alt)) setAlt(edits.alt as Record<string, string>)
    if (isPlain(edits.ai)) setAi(edits.ai as Record<string, AiDraft>)
    if (isPlain(edits.navs)) setNavs(edits.navs as Record<number, string>)
    if (isPlain(edits.types)) setTypes(edits.types as Record<number, SectionType>)
    if (isPlain(edits.rules)) setRules(edits.rules as unknown as CopyrightRules)
    if (isPlain(edits.fixedSettings)) setFixedSettings(edits.fixedSettings)
    if (Array.isArray(edits.specPictures)) setSpecPictures(edits.specPictures as SpecPicture[])
    if (Array.isArray(edits.acked)) setAcked(new Set(stringList(edits.acked)))
    setResolved(isPlain(edits.resolved) ? (edits.resolved as unknown as Record<string, Resolution>) : {})
    setIgnoredIds(new Set(session.ignoredIds))
    rn.clear()
    rn.add(session.notes)
    undo.clear()
    if (Array.isArray(edits.undo)) {
      for (const entry of edits.undo) {
        if (!isPlain(entry) || typeof entry.label !== 'string' || !isPlain(entry.state)) continue
        const state = entry.state as { meta?: BookMeta; styles?: PdfStyleInfo[]; alt?: Record<string, string>; ai?: Record<string, AiDraft>; navs?: Record<number, string>; types?: Record<number, SectionType>; ignored?: unknown }
        undo.push(entry.label, {
          meta: state.meta,
          styles: state.styles ?? [],
          alt: state.alt ?? {},
          ai: state.ai ?? {},
          navs: state.navs ?? {},
          types: state.types ?? {},
          ignored: new Set(stringList(state.ignored)),
        })
      }
    }
    setStep(session.step)
    setStale(true)
    setSavedAt(session.savedAt)
    timer.setElapsedSec(session.editSeconds ?? 0)
  }
  useEffect(() => {
    if (!launch || seenLaunch.current === launch.id) return
    seenLaunch.current = launch.id
    seenRestore.current = `launch:${launch.id}`
    holdSave.current = false
    bookGen.current = beginBook()
    setTimerKey((k) => k + 1)
    void clearSession()
    undo.clear()
    burst.current = undefined
    const docxNow = launchFile(launch.items, 'word')
    const pdfNow = launchFile(launch.items, 'pdf')
    const coverNow = launchFile(launch.items, 'cover')
    const detailsNow = launchFile(launch.items, 'bookDetails')
    setDocx(docxNow)
    setPdf(pdfNow)
    setCover(coverNow)
    setBookDetails(detailsNow)
    setBook(undefined)
    setWordBook(undefined)
    setMeta(undefined)
    setResult(undefined)
    setReport(undefined)
    setGate(undefined)
    setEc(undefined)
    setA11y(undefined)
    setError(undefined)
    setNotice(undefined)
    setStale(true)
    setIgnoredIds(new Set())
    setStep(1)
    setRulesOpen(false)
    if (docxNow || pdfNow) void kick.current({ pdf: pdfNow, docx: docxNow, cover: coverNow, bookDetails: detailsNow })
  }, [launch])
  useEffect(() => {
    if (!restore || restore.session.route !== 'word') return
    const token = restore.session.savedAt
    if (seenRestore.current === token) return
    seenRestore.current = token
    holdSave.current = true
    bookGen.current = beginBook()
    setTimerKey((k) => k + 1)
    undo.clear()
    burst.current = undefined
    const docxNow = filesForRole(restore.session, restore.files, 'word')[0]
    const pdfNow = filesForRole(restore.session, restore.files, 'pdf')[0]
    const coverNow = filesForRole(restore.session, restore.files, 'cover')[0]
    const detailsNow = filesForRole(restore.session, restore.files, 'bookDetails')[0]
    const missing = restore.session.fileMeta.some((m) => !restore.files.has(m.id))
    setDocx(docxNow)
    setPdf(pdfNow)
    setCover(coverNow)
    setBookDetails(detailsNow)
    setBook(undefined)
    setWordBook(undefined)
    setMeta(undefined)
    setResult(undefined)
    setReport(undefined)
    setGate(undefined)
    setEc(undefined)
    setA11y(undefined)
    setError(undefined)
    setStale(true)
    setIgnoredIds(new Set())
    setStep(restore.session.step)
    setRulesOpen(false)
    setSavedAt(restore.session.savedAt)
    const session = restore.session
    void (async () => {
      try {
        if (docxNow || pdfNow) await kick.current({ pdf: pdfNow, docx: docxNow, cover: coverNow, bookDetails: detailsNow })
      } catch {
        setNotice('The book could not be read again. Your saved edits are still here.')
      }
      if (seenRestore.current !== token) return
      applySaved(session)
      setNotice(missing || (!docxNow && !pdfNow) ? 'The saved book file is not in this browser. Add it again. Your edits are still here.' : 'Restored your saved edits. The check will catch up when you go on.')
      holdSave.current = false
      setSaveTick((n) => n + 1)
    })()
  }, [restore])
  useEffect(() => {
    if (holdSave.current || (!docx && !pdf) || !bookGen.current || bookGen.current !== bookGeneration()) return
    saveTimer.current = window.setTimeout(() => {
      const built = draft.current()
      if (!built) return
      void saveSession(built.session, built.files).then((r) => {
        const note = saveNote(r)
        if (note) {
          if (!saveWarn.current) { saveWarn.current = true; setNotice(note) }
        } else saveWarn.current = false
        if (r.ok) setSavedAt(built.session.savedAt)
      })
    }, AUTOSAVE_MS)
    return () => window.clearTimeout(saveTimer.current)
  }, [step, timer.pausedByUser, docx, pdf, cover, bookDetails, meta, styles, alt, ai, navs, types, rules, fixedSettings, specPictures, ignoredIds, resolved, acked, rn.notes, undo.entries, saveTick])
  const onSaveClose = () => {
    window.clearTimeout(saveTimer.current)
    const built = draft.current()
    if (!built) { onBackToAdd?.(); return }
    void saveSession(built.session, built.files).then((r) => {
      if (r.ok) setSavedAt(built.session.savedAt)
      const note = saveNote(r)
      if (note) setNotice(note)
      onBackToAdd?.()
    })
  }

  const showInlineProgress = step === 1 && !result && jobCtrl.job.active
  const jobStep = jobCtrl.job.step && jobCtrl.job.totalSteps ? { current: jobCtrl.job.step, total: jobCtrl.job.totalSteps } : undefined
  const jobProgress = jobCtrl.job.done !== undefined && jobCtrl.job.total !== undefined ? { done: jobCtrl.job.done, total: jobCtrl.job.total } : undefined
  const clientWritesAlt = jobChoice()?.clientWritesAlt ?? settings().clientWritesAlt
  const step2Items = step === 1 && result && report
    ? buildFixItems({
        sections: buildQc({ files: result.files, base: 'OEBPS/', report, review: result.review, ec, a11y, left: leftNow() }),
        bookSections: sectionsNow,
        clientWritesAlt,
        ignoredIds,
        resolved: resolvedMap,
      }).items
    : []
  const step2Needs = fixItemsToNeeds(step2Items)
  const onStep2GoTo = (need: Need) => {
    const id = need.fixItemId ?? need.id
    setJumpToId((prev) => ({ id, seq: (prev?.seq ?? 0) + 1 }))
  }
  const onStep2QuickAction = (need: Need) => {
    const item = step2Items.find((i) => i.id === (need.fixItemId ?? need.id))
    if (!item || !need.quickAction) return
    if (need.quickAction.kind === 'decorative') onFixAction({ type: 'mark-decorative', item })
    else onFixAction({ type: 'ignore', item })
  }

  return (
    <div className="flow" data-ui-state={flowUiState({ busy: !!busy, error: !!error, ready: !!result })} data-step={step}>
      <SimpleSteps
        at={step}
        canCheck={!!ready}
        canDownload={!!ready}
        onGo={onGo}
        timer={result ? <BookTimer elapsedSec={timer.elapsedSec} running={timer.running} onTogglePause={timer.togglePause} onReset={() => { timer.reset(); setSaveTick((n) => n + 1) }} /> : undefined}
        undoCount={undo.count}
        undoLabel={undo.lastLabel}
        onUndo={onUndo}
        savedAt={savedAt}
        onSaveClose={docx || pdf ? onSaveClose : undefined}
      />
      <Status busy={showInlineProgress ? undefined : busy} error={error} notice={notice} progress={jobProgress} step={jobStep} detail={jobCtrl.job.detail} onCancel={jobCtrl.job.canCancel ? onCancelJob : undefined} />
      {meta && <PublisherSuggestion texts={[meta.publisher, ...(book?.imprintPage === undefined ? [] : book.pages[book.imprintPage]?.lines.filter((l) => l.imprint).map((l) => l.text) ?? [])]} onConfirm={() => setStale(true)} />}

      {step === 1 && (
        <section className="card">
          <h2>2. Check and fix</h2>
          {house.pageReader && (readerPages || hardPages) && <Suspense fallback={null}><PageReaderCard key={pdf ? `${pdf.name}:${pdf.data.byteLength}` : 'none'} pages={readerPages} hardPages={hardPages} onBoxes={(p, b) => (readerBoxes.current[p] = b)} onDone={applyReader} onVlmDecisions={(ds) => { aiDecisions.current = ds; buildAnd() }} onCancel={() => { readerBoxes.current = {} }} /></Suspense>}
          {result && report ? (
            <>
              {result.structure && (() => {
                const s = result.structure.summary
                return <p className="muted">Page reader checked {s.blocks} blocks: {s.agreed} matched, {s.aiChanged} refined, {s.rulesKept} kept by rules.</p>
              })()}
              <ReviewBoard onFilesChange={onLayoutEdit} files={result.files} report={report} review={result.review} ec={ec} a11y={a11y} left={leftNow()} sections={sectionsNow} printPdf={pdf?.data} printPages={layout} onAddPrintPdf={() => onBackToAdd?.()} ignoredIds={ignoredIds} resolved={resolvedMap} onUndoResolved={(key) => setResolved(({ [key]: _gone, ...rest }) => rest)} onFixAction={onFixAction} jumpToId={jumpToId} onOpenDecide={() => setDecideReq((n) => n + 1)} />
            </>
          ) : busy ? (
            <ProgressCard title={jobCtrl.job.title} detail={jobCtrl.job.detail} step={jobCtrl.job.step} totalSteps={jobCtrl.job.totalSteps} done={jobCtrl.job.done} total={jobCtrl.job.total} onCancel={jobCtrl.job.canCancel ? onCancelJob : undefined} />
          ) : (
            <p className="muted">Add a book on step 1. The check will show up here.</p>
          )}
          <Help title="Word manuscript or print PDF?">
            <ul>
              <li><strong>Word</strong> — the chapters are the Heading 1 styles (Überschrift 1, Titre 1, and the same styles in other languages) that the book’s own contents list names. Lists, tables and page breaks are kept. A paragraph marked “run on”, or one that continues a sentence, joins the line above.</li>
              <li><strong>Print PDF</strong> — used when there is no Word file. Text, fonts, pictures and page numbers are read from the published pages. Attach it beside a Word file only to compare those pages afterwards.</li>
              <li><strong>Cover</strong> — a JPG or PNG. The manuscript does not include the final cover.</li>
            </ul>
            {settings().cloudFix
              ? 'Optional online helper is ON (see Settings): text or pictures are sent online only when you ask for a suggestion.'
              : 'Everything stays on this computer.'}
          </Help>
        </section>
      )}

      {step === 1 && ready && meta && (
        <details className="flow-fold bulk-drawer">
          <summary>Edit all book details {detailNeeds(meta).length > 0 ? <span className="count-pill warn">{detailNeeds(meta).length} to fill</span> : <span className="count-pill ok">complete</span>}</summary>
          <BookDetails
            meta={meta}
            onChange={(m) => (pushUndo('Changed book details'), setMeta(m), setStale(true))}
            certifyBlocked={pendingAi.length > 0}
            note={wordBook ? 'Title and author are read from the Word file. The e-book ISBN is not in the manuscript — type it in.' : 'Read from the title pages and the imprint. Fields in red need a look. Type in the e-book ISBN.'}
          />
          {book && (
            <section className="card">
              <h2>Copyright page</h2>
              <p className="muted">
                Built from the print imprint: print-only lines (printer, legal deposit) are removed and the print ISBN is replaced by the e-book ISBN. These lines are added
                for the e-book ({'{year}'} and {'{author}'} are filled in). Leave empty to keep the print wording.
              </p>
              <div className="form">
                <label>
                  <span>E-book notice</span>
                  <input value={rules.ebookNotice} onChange={(e) => (setRules({ ...rules, ebookNotice: e.target.value }), setStale(true))} />
                </label>
                <label>
                  <span>Copyright line</span>
                  <input value={rules.copyrightLine} onChange={(e) => (setRules({ ...rules, copyrightLine: e.target.value }), setStale(true))} />
                </label>
              </div>
              <label className="alt" style={{ marginTop: 10 }}>
                <span>Rights statement (replaces the print “no part of this publication…” paragraph)</span>
                <textarea rows={4} value={rules.rightsStatement} onChange={(e) => (setRules({ ...rules, rightsStatement: e.target.value }), setStale(true))} />
              </label>
            </section>
          )}
          {outputProblems.length > 0 && (
            <ul className="review">
              {outputProblems.map((p) => (
                <li key={p.message} className={p.level}>{p.message}</li>
              ))}
            </ul>
          )}
          <StepNav
            onNext={() => buildAnd()}
            next="Build the e-book"
            nextDisabled={!!busy}
            onMyself={!cover && buildNeeds.every((n) => n === coverNeed) ? () => onBackToAdd?.() : undefined}
            {...rn.choices('Book details', buildNeeds, fixBuild, (over) => buildAnd(undefined, over))}
          >
            {outputErrors.length ? 'Some settings do not fit this kind of e-book.' : !cover ? 'No cover yet: a plain one is used until you add it in step 1.' : ''}
          </StepNav>
        </details>
      )}

      {step === 1 && meta && (
        <PublisherRules>
          <div className="rules-drawer bulk-drawer">
            <button type="button" className="ghost" onClick={() => setRulesOpen((v) => !v)}>Change publisher rules</button>
            {rulesOpen && (
              <SpecStep
                ctx={{ client: chosenClient(), series: spec?.ctx.series ?? '', book: meta.eisbn || meta.title, kind: outputKind }}
                spec={spec}
                onSpec={(s) => (setSpec(s), setStale(true))}
                onDecided={() => (setRulesOpen(false), buildAnd())}
                onBack={() => setRulesOpen(false)}
                onNotes={rn.add}
              />
            )}
          </div>
        </PublisherRules>
      )}

      {step === 1 && ready && result && (
        <details className="flow-fold">
          <summary>Structure <span className="count-pill">{result.sections.length} parts</span></summary>
          <p className="muted">
            The book as a reader will get it, in order, with its printed pages. Click a line to see it. Look for parts with the wrong label, missing titles or chapters
            that are far too short.
          </p>
          {stale && (
            <p className="note warnbox">
              Settings changed. <button onClick={() => buildAnd()}>Rebuild</button>
            </p>
          )}
          {structureReview && structureReview.items.length > 0 && (
            <section className="check-first" aria-label="Check these first">
              <h3>Check these first</h3>
              <ol>
                {structureReview.items.map((it) => (
                  <li key={it.id} id={targetId(it.id)}>
                    <span className={`flag ${it.confidence}`}>{it.confidence === 'low' ? 'not sure' : 'please look'}</span> <span className="muted small">{Math.round(it.score * 100)}%</span> <strong>{it.title}</strong>
                    <div className="muted small">{it.why}</div>
                  </li>
                ))}
              </ol>
            </section>
          )}
          <Outline sections={result.sections} files={result.files} titles={navs} onTitle={(i, t) => (pushUndo('Changed section title'), setNavs({ ...navs, [i]: t }), setStale(true))} />
          {book && (
            <details className="advanced">
              <summary>Advanced: what each font and size is used for ({styles.filter((s) => s.unsure).length} guesses to confirm)</summary>
              <p className="muted small">
                {book.pages.length} pages · body text {book.bodyKey} · line spacing {book.lead}pt · paragraph indent {book.step}pt · brand colour{' '}
                <span style={{ background: book.brand, color: '#fff', padding: '0 6px', borderRadius: 4 }}>{book.brand}</span>
              </p>
              <div className="table-wrap">
                <table className="styles">
                  <thead>
                    <tr>
                      <th>Font and size</th>
                      <th>Lines</th>
                      <th>Example</th>
                      <th>Used for</th>
                    </tr>
                  </thead>
                  <tbody>
                    {styles.map((s) => (
                      <tr key={s.key} className={s.unsure ? 'unsure' : ''}>
                        <td>
                          <code>{s.key}</code>
                          {s.unsure && <span className="flag">check</span>}
                          <div className="why">{s.reason}</div>
                        </td>
                        <td className="num">{s.count}</td>
                        <td className="sample">{s.samples[0]}</td>
                        <td>
                          <select value={s.role} onChange={(e) => setRole(s.key, e.target.value as PdfRole)}>
                            {PDF_ROLES.map((r) => (
                              <option key={r} value={r}>
                                {PDF_ROLE_HELP[r]}
                              </option>
                            ))}
                          </select>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="row">
                <button onClick={() => buildAnd()} disabled={!!busy}>Rebuild with these settings</button>
              </div>
            </details>
          )}
          <StepNav onNext={() => buildAnd()} {...rn.choices('Structure', structureBlock, fixStructure, () => buildAnd())} />
        </details>
      )}

      {step === 1 && result && (
        <details className="flow-fold bulk-drawer">
          <summary>All pictures ({result.pictures.length}) {todo.length > 0 && <span className="count-pill warn">{todo.length} need words</span>}</summary>
        <Pictures
          result={result}
          alt={alt}
          setAlt={(a) => (pushUndo('Changed picture words'), setAlt(a), setStale(true))}
          onBack={() => onBackToAdd?.()}
          onNext={() => buildAnd()}
          choices={rn.choices('Pictures', pictureNeeds, fixPictures, (over) => buildAnd(undefined, over))}
          busy={!!busy}
          todo={todo.length}
          pending={pendingAi.length}
          visionOn={visionOn}
          onDraft={() => draftPictures(todo.map((p) => p.path))}
          onDraftOne={(path) => draftPictures([path])}
          onApprove={(path) => approve([path])}
          onApproveAll={() => approve(pendingAi.map((p) => p.path))}
          onSheet={loadPictureSheet}
        />
        </details>
      )}

      {step === 1 && result && (
        <div className="stepnav-download">
          <StepNav
            onNext={() => (stale || !result ? buildAnd(2) : setStep(2))}
            next="Next: Download"
            nextDisabled={!!busy}
            openRequest={decideReq}
            onGoTo={onStep2GoTo}
            onQuickAction={onStep2QuickAction}
            onMyself={() => { if (step2Needs[0]) onStep2GoTo(step2Needs[0]); setTimeout(() => highlightNeeds(step2Needs), 0) }}
            {...rn.choices('Check and fix', step2Needs, async () => { await fixAll(); return { notes: [], over: true } }, (fixed) => (fixed ? setStep(2) : stale || !result ? buildAnd(2) : setStep(2)))}
          />
        </div>
      )}

      {step === 2 && result && report && meta && (
        <section className="card">
          <h2>3. Download</h2>
          {stale && (
            <p className="note warnbox">
              Settings changed since this check. <button onClick={() => buildAnd()}>Build and check again</button>
            </p>
          )}
          <div className="row">
            <GatedDownload textLock={() => lockFor(result.files)} gate={stale ? undefined : gate} data={result.epub} name={epubFileName(meta)} type="application/epub+zip" label="Download EPUB" notes={notesText} onFix={fixAll} onBackToFix={() => setStep(1)} busy={!!busy} clientWritesAlt={jobChoice()?.clientWritesAlt ?? settings().clientWritesAlt} editSeconds={timer.elapsedSec} ctx={{ client: chosenClient(), book: meta.eisbn || meta.title, specHash: spec ? specHash(spec.resolved.settings) : undefined }} />
          </div>
          {gate && gate.fixes.length + gate.checks.length > 0 && (
            <details className="flow-fold">
              <summary>Open issues summary ({gate.fixes.length + gate.checks.length})</summary>
              <ul className="open-issues-list">
                {[...gate.fixes, ...gate.checks].map((issue, i) => {
                  const card = plainCard(issue.msg)
                  return (
                    <li key={i} className={i < gate.fixes.length ? 'err' : 'warn'}>
                      <strong>{card.title}</strong>
                      {card.body && <span> — {card.body}</span>}
                    </li>
                  )
                })}
              </ul>
              <button type="button" onClick={() => setStep(1)}>Go back to Check &amp; fix</button>
            </details>
          )}
          <ReviewSummary defaultOpen={false} notes={withLeft(rn.notes, leftNow())} missing={missingDetails(meta)} build={{ file: epubFileName(meta), kind: 'EPUB' }} />
          <details className="flow-fold">
            <summary>Peek inside the finished book ({result.sections.length} parts)</summary>
            <Outline sections={result.sections} files={result.files} />
          </details>
          <Help title="What happens after download?">
            Run EPUBCheck (file validity) and Ace by DAISY (accessibility) as the final check before delivery, and look through the book in a reader such as Apple Books
            or Thorium.
          </Help>
        </section>
      )}
    </div>
  )
}

/** What the description box shows: the reviewer's text when they have typed, otherwise the resolved one. */
function shownDescription(p: { path: string; alt: string; decorative: boolean }, alt: Record<string, string>): string {
  return Object.prototype.hasOwnProperty.call(alt, p.path) ? alt[p.path] : p.decorative ? '' : p.alt
}

/** A decorative picture is finished. A real AI draft is waiting for approval, not missing. Placeholders still count as missing. */
function needsPictureDescription(p: { path: string; alt: string; decorative: boolean; caption: string }, alt: Record<string, string>): boolean {
  if (Object.prototype.hasOwnProperty.call(alt, p.path)) {
    const typed = alt[p.path].trim()
    if (!typed) return !p.decorative && (!p.alt.trim() || isPlaceholderAlt(p.alt) || p.alt.trim() === p.caption.trim())
    return isPlaceholderAlt(typed) || typed === p.caption.trim()
  }
  if (p.decorative) return false
  const text = p.alt.trim()
  return !text || isPlaceholderAlt(text) || text === p.caption.trim()
}

function Pictures({ result, alt, setAlt, onBack, onNext, choices, busy, todo, pending, visionOn, onDraft, onDraftOne, onApprove, onApproveAll, onSheet }: {
  result: PdfBuildResult
  alt: Record<string, string>
  setAlt: (a: Record<string, string>) => void
  onBack: () => void
  onNext: () => void
  /** Fix with AI / Continue anyway for the pictures that still need a description */
  choices: { needs: Need[]; onFix: () => void; onContinueAnyway: () => void }
  busy: boolean
  todo: number
  pending: number
  visionOn: boolean
  onDraft: () => void
  onDraftOne: (path: string) => void
  onApprove: (path: string) => void
  onApproveAll: () => void
  onSheet: (file: File) => void
}) {
  const [filter, setFilter] = useState<'todo' | 'all'>(todo ? 'todo' : 'all')
  const urls = useObjectUrls(useMemo(() => result.pictures.map((p) => [p.path, result.files.get(`OEBPS/${p.path}`)!] as [string, Uint8Array]), [result]))
  const needs = (p: PdfBuildResult['pictures'][number]) => needsPictureDescription(p, alt) || (p.source === 'ai' && !p.approved)
  const shown = filter === 'todo' ? result.pictures.filter(needs) : result.pictures
  return (
    <section className="card">
      <h2>4. Describe the pictures</h2>
      <p className="muted">
        People who cannot see the pictures hear this description instead (“alt text”). The caption is shown beside the picture and is not reused as the description. {todo} of {result.pictures.length} still
        need a real description — what the picture shows, in a sentence or two.
      </p>
            {pending > 0 && (
        <p className="note warnbox">
          {pending} AI draft{pending === 1 ? '' : 's'} need approval before this book can be marked as certified. They are counted as items to check, not as missing descriptions.
        </p>
      )}
      <div className="row">
        {visionOn ? (
          <button onClick={onDraft} disabled={!!busy} title="Asks the vision model only for pictures that have no description">
            Draft the missing descriptions
          </button>
        ) : (
          <p className="muted">The optional online helper is off. Switch it on in Settings to draft picture descriptions.</p>
        )}
        {pending > 0 && <button onClick={onApproveAll} disabled={busy}>Approve all reviewed</button>}
        <label className="button">
          Load picture descriptions
          <input type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) onSheet(f) }} />
        </label>
        <label>
          <input type="radio" checked={filter === 'todo'} onChange={() => setFilter('todo')} /> Needs a description ({todo})
        </label>
        <label>
          <input type="radio" checked={filter === 'all'} onChange={() => setFilter('all')} /> All ({result.pictures.length})
        </label>
      </div>
      <div className="images pics">
        {shown.map((p) => {
          const openDraft = p.source === 'ai' && !p.approved
          return (
            <div key={p.path} id={targetId('alt:' + p.path)} className={`img-row ${needsPictureDescription(p, alt) ? 'todo' : ''} ${openDraft ? 'pending' : ''}`}>
              <img src={urls.get(p.path)} alt="" loading="lazy" />
              <div>
                <code>{p.path.replace('images/', '')}</code>
                {p.alt || p.decorative ? <span className={`src-badge ${p.source}${openDraft ? ' pending' : ''}`}>{ALT_SOURCE_LABEL[p.source]}{openDraft ? ' · needs approval' : ''}</span> : null}
                {p.caption && <div className="why">Caption: {p.caption}</div>}
                {p.longDesc && <div className="why">Long description: {p.longDesc}</div>}
                {p.decorative && !(alt[p.path] ?? '').trim() ? (
                  <div className="why">A screen reader skips this picture. Type a description below to treat it as content instead.</div>
                ) : null}
                <label className="alt">
                  <span>Picture words</span>
                  <textarea rows={2} value={shownDescription(p, alt)} placeholder={p.decorative ? '(decorative — leave empty)' : ''} onChange={(e) => setAlt({ ...alt, [p.path]: e.target.value })} />
                </label>
                {openDraft && <button onClick={() => onApprove(p.path)} disabled={busy}>Approve</button>}
                {visionOn && <button className="ghost" onClick={() => onDraftOne(p.path)} disabled={busy}>Draft again</button>}
              </div>
            </div>
          )
        })}
      </div>
      <StepNav onBack={onBack} onNext={onNext} next="Build and check" nextDisabled={busy} {...choices}>
        {todo ? `${todo} picture(s) still need a description.` : ''}
      </StepNav>
    </section>
  )
}
