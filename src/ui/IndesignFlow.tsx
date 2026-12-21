import { useEffect, useMemo, useRef, useState } from 'react'
import { type Picked } from './FileDrop.tsx'
import { BookDetails, download, remember, useObjectUrls } from './shared.tsx'
import { StepNav, Help, Status, Outline, runEpubcheck, runAccessibility, type A11yResult } from './wizard.tsx'
import { SimpleSteps } from './SimpleSteps.tsx'
import { ProgressCard } from './ProgressCard.tsx'
import { CANCEL_MESSAGE, useJob, type JobPatch } from './use-job.ts'
import { useUndo } from './use-undo.ts'
import { useHouseSettings } from './use-settings.ts'
import type { ValidatorResult } from '../engine/check/gate.ts'
import { unzip, text, zipEpub } from '../engine/zip.ts'
import { analyzeSteps, build, usePdfPictures, type Analysis, type BuildResult, type ImageChoice } from '../engine/indesign/build.ts'
import { ALT_SOURCE_LABEL, decorativeReason, isPlaceholderAlt, matchSpecPicture, needsLongDescription, settleAlt } from '../engine/epub/alt.ts'
import { draftPictureAlts, mimeOf, visionConfig } from '../engine/epub/alt-ai.ts'
import { ROLES, ROLE_HELP, type Profile, type Role, type StyleInfo } from '../engine/indesign/read.ts'
import { checkEpub, type CheckReport } from '../engine/check/epub.ts'
import { isbn13Valid, epubFileName, type BookMeta } from '../engine/epub/package.ts'
import type { SectionType } from '../engine/epub/locale.ts'
import type { PrintPage } from '../engine/pdf/pages.ts'
import { PublisherRules, SpecStep } from './SpecStep.tsx'
import { ReviewBoard } from './ReviewBoard.tsx'
import { buildQc } from '../engine/review/qc.ts'
import { buildFixItems } from './fix-items.ts'
import { applyHtmlFix, bookMetaPatch, findBlock, firstLineAction, headingRoleFor, matchStyleKey, repackEpub, sectionIndexFor, samePicture, type FixAction } from './fix-actions.ts'
import { GatedDownload } from './GatedDownload.tsx'
import { plainCard } from './plain-cards.ts'
import { openSpec, applySpec, setRule, saveStyleRule, migrateProfile, applyBookDetailsToSpec, type Spec } from '../engine/spec/session.ts'
import { readRequirements } from '../engine/spec/requirements.ts'
import { collectGate, uiStages, type ExportGate, type GateOverride } from '../engine/check/exportgate.ts'
import { CheckFirst } from './CheckFirst.tsx'
import { exportPictures, missingPictures, pdfRenderer, readPdfPictures } from '../engine/indesign/pdfpictures.ts'
import { browserRaster } from './raster-browser.ts'
import { reviewList, blockingItems, acceptable, acceptAllIds } from '../engine/review/confidence.ts'
import { structureNeeds, detailNeeds, targetId, keepStylePatch, fixItemsToNeeds, type Need } from './needs.ts'
import { highlightNeeds } from './NeedsDialog.ts'
import { useReviewNotes, ReviewSummary } from './ReviewNotes.tsx'
import { aiDetails, frontMatterText } from '../engine/review/ai-fix.ts'
import { decideDetails, decideStructure, leftNote, missingDetails, reviewNotes, whereOfItem, withLeft, type DecisionNote } from '../engine/review/decisions.ts'
import { defaultFor } from '../engine/output/standards.ts'
import { actorName } from './SpecStep.tsx'
import { setSettings, houseSettings, settings } from '../engine/settings.ts'
import { outputViolations } from '../engine/output/standards.ts'
import { chosenClient, jobChoice, profileFor } from './job-choice.ts'
import { PublisherSuggestion } from './PublisherSuggestion.tsx'
import { lockFor, reapplyEdits, resetEditing, sessionFor } from '../engine/editor/state.ts'
import { setLabelContext } from '../engine/review/training.ts'
import { recheckBook } from './recheck.ts'
import { launchFile, type FileRole, type FlowLaunch } from './smart-drop.ts'
import { AUTOSAVE_MS, beginBook, bookGeneration, clearSession, collectInputs, filesForRole, isPlain, saveNote, saveSession, stringList, type SavedSession } from './autosave.ts'
import { specHash } from '../engine/spec/layers.ts'
import type { Decision } from '../engine/spec/store.ts'
import { flowUiState } from './ui-state.ts'
import { useBookTimer } from './book-timer.ts'
import { BookTimer } from './BookTimer.tsx'

const toProfile = (styles: StyleInfo[]): Profile => Object.fromEntries(styles.map((s) => [s.key, { role: s.role, outClass: s.outClass }]))

// InDesign EPUB export → finished, accessible EPUB 3. Three steps: Add book, Check & fix, Download.

type InSnap = {
  analysis: Analysis
  styles: StyleInfo[]
  meta: BookMeta
  images: ImageChoice[]
  printPages?: PrintPage[]
  cover?: Picked
  bookDetails?: Picked
  types: Record<number, SectionType>
  navs: Record<number, string>
}

type InEdit = {
  meta?: BookMeta
  styles: StyleInfo[]
  images: ImageChoice[]
  types: Record<number, SectionType>
  navs: Record<number, string>
  ignored: Set<string>
  result?: BuildResult
  report?: CheckReport
  gate?: ExportGate
}

export function IndesignFlow({ launch, onBackToAdd, restore }: { launch?: FlowLaunch; onBackToAdd?: () => void; restore?: { session: SavedSession; files: Map<string, Uint8Array> } }) {
  const [step, setStep] = useState<0 | 1 | 2>(1)
  const [rulesOpen, setRulesOpen] = useState(false)
  const pending = useRef<InSnap | undefined>(undefined)
  const seenLaunch = useRef(0)
  const seenRestore = useRef('')
  const holdSave = useRef(false)
  const bookGen = useRef(0)
  const saveWarn = useRef(false)
  const saveTimer = useRef(0)
  const [savedAt, setSavedAt] = useState<string>()
  const [saveTick, setSaveTick] = useState(0)
  const [timerKey, setTimerKey] = useState(0)
  const [exp, setExp] = useState<Picked>()
  const [cover, setCover] = useState<Picked>()
  const [pdf, setPdf] = useState<Picked>()
  const [bookDetails, setBookDetails] = useState<Picked>()
  const jobCtrl = useJob()
  const busy = jobCtrl.job.active ? jobCtrl.job.title : undefined
  const [error, setError] = useState<string>()
  const [notice, setNotice] = useState<string>()
  const [analysis, setAnalysis] = useState<Analysis>()
  const [printPages, setPrintPages] = useState<PrintPage[]>()
  const [styles, setStyles] = useState<StyleInfo[]>([])
  const [meta, setMeta] = useState<BookMeta>()
  useEffect(() => setLabelContext({ client: chosenClient(), book: meta?.eisbn || meta?.title }), [meta?.eisbn, meta?.title])
  const [images, setImages] = useState<ImageChoice[]>([])
  const [acked, setAcked] = useState<Set<string>>(new Set())
  const [result, setResult] = useState<BuildResult>()
  const [report, setReport] = useState<CheckReport>()
  const [ec, setEc] = useState<ValidatorResult | null>()
  const [a11y, setA11y] = useState<A11yResult | null>()
  const [gate, setGate] = useState<ExportGate>()
  const [stale, setStale] = useState(true)
  const [types, setTypes] = useState<Record<number, SectionType>>({})
  const [navs, setNavs] = useState<Record<number, string>>({})
  const [ignoredIds, setIgnoredIds] = useState<Set<string>>(() => new Set())
  const [jumpToId, setJumpToId] = useState<{ id: string; seq: number }>()
  const [decideReq, setDecideReq] = useState(0)
  const [spec, setSpec] = useState<Spec>()
  const [decision, setDecision] = useState<Decision>()
  const rn = useReviewNotes()
  const undo = useUndo<InEdit>()
  const burst = useRef<{ label: string; at: number } | undefined>(undefined)
  // One burst of typing is a single undo step, so a word does not fill the stack.
  const pushUndo = (label: string) => {
    const now = Date.now()
    if (burst.current?.label === label && now - burst.current.at < 1500) {
      burst.current = { label, at: now }
      return
    }
    burst.current = { label, at: now }
    undo.push(label, { meta, styles, images, types, navs, ignored: ignoredIds, result, report, gate })
  }
  const onUndo = () => {
    const entry = undo.undo()
    if (!entry) return
    burst.current = undefined
    const s = entry.state
    setMeta(s.meta)
    setStyles(s.styles)
    setImages(s.images)
    setTypes(s.types)
    setNavs(s.navs)
    setIgnoredIds(new Set(s.ignored))
    setResult(s.result)
    setReport(s.report)
    setGate(s.gate)
    setNotice('Undid: ' + entry.label)
    setStale(true)
  }

  const thumbs = useObjectUrls(useMemo(() => [...(analysis?.ex.images ?? [])], [analysis]))

  const onCancelJob = () => {
    jobCtrl.cancel()
    setNotice(CANCEL_MESSAGE)
  }

  type RunCtx = { runId: number; signal: AbortSignal; update: (patch: JobPatch) => void; check: () => void }
  /** a failed job shows its error and returns undefined: the person can try again or go on anyway */
  const run = async <T,>(
    label: string,
    fn: (ctx: RunCtx) => Promise<T> | T,
    opts?: Omit<JobPatch, 'title'>,
  ): Promise<T | undefined> => {
    const { runId, signal } = jobCtrl.start(label, opts)
    setError(undefined)
    const check = () => {
      if (!jobCtrl.isCurrent(runId) || signal.aborted) throw new DOMException('Cancelled', 'AbortError')
    }
    const update = (patch: JobPatch) => jobCtrl.update(runId, patch)
    await new Promise((r) => setTimeout(r, 30)) // let the status card paint
    try {
      check()
      const res = await fn({ runId, signal, update, check })
      check()
      return res
    } catch (e) {
      if (!jobCtrl.isCurrent(runId) || signal.aborted || (e instanceof Error && e.name === 'AbortError')) return undefined
      setError((e as Error).message)
      return undefined
    } finally {
      jobCtrl.finish(runId)
    }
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
        const r = await recheckBook({ files, epub, source: built.source, review: built.review }, { epubcheck: runEpubcheck, accessibility: runAccessibility }, (title, done, total) => ctx.update({ title, step: done, totalSteps: total, done, total }), ctx.check)
        setReport(r.report)
        setEc(r.ec)
        setA11y(r.a11y as A11yResult | null)
        setGate(r.gate)
      } finally {
        setSettings(houseSettings())
      }
    }, { step: 1, totalSteps: 3, done: 0, total: 3 })
  }
  const onAnalyse = (src?: { exp: Picked; cover?: Picked; pdf?: Picked; bookDetails?: Picked }) => {
    const pdfNow = src && 'pdf' in src ? src.pdf : pdf
    const totalSteps = pdfNow ? 4 : 2
    return run('Reading the InDesign export', async ({ update, check }) => {
      const expNow = src?.exp ?? exp
      const coverNow = src && 'cover' in src ? src.cover : cover
      const detailsNow = src && 'bookDetails' in src ? src.bookDetails : bookDetails
      if (!expNow) return
      const files = unzip(expNow.data)
      let a = await analyzeSteps(files, {}, [], (label) => {
        check()
        update({ title: label, step: 1, totalSteps })
      })
      check()
      // the publisher picked on Step 1 drives the client rules; the name in the book is the fallback
      const clientName = chosenClient()
      const sp0 = await openSpec({ client: clientName, series: '', book: a.meta.title })
      check()
      applySpec(sp0)
      try {
        a = await analyzeSteps(files, {}, [], (label) => {
          check()
          update({ title: label, step: 1, totalSteps })
        })
      } finally {
        setSettings(houseSettings())
      }
      check()
      // style settings an older version kept in this browser move into the client's rules once (they have provenance there)
      const saved = remember<Profile>('profile', clientName)
      if (saved && Object.keys(saved).length) {
        const moved = await migrateProfile(sp0, saved, actorName())
        check()
        remember('profile', clientName, {})
        applySpec(moved)
        try {
          a = await analyzeSteps(files, {}, [], (label) => {
            check()
            update({ title: label, step: 1, totalSteps })
          })
        } finally {
          setSettings(houseSettings())
        }
        check()
        setNotice(`Moved the style settings saved in this browser for “${clientName}” into the client’s rules.`)
      } else setNotice(undefined)
      if (jobChoice()?.client?.trim() && !a.meta.publisher.trim()) a.meta.publisher = clientName
      setAnalysis(a)
      setStyles(a.styles)
      const chosen = profileFor(jobChoice()?.output)
      const metaNow = chosen ? { ...a.meta, profile: chosen } : a.meta
      setMeta(metaNow)
      setImages(a.images)
      setResult(undefined)
      resetEditing()
      setTypes({})
      setNavs({})
      setIgnoredIds(new Set())
      setSpec(undefined) // a new book: its spec is opened (and decided) again
      rn.clear()
      setDecision(undefined)
      setStale(true)
      let pagesNow: PrintPage[] | undefined
      if (pdfNow) {
        update({ step: 2, totalSteps, title: 'Reading the print pages', detail: undefined, done: undefined, total: undefined })
        const { printPagesOf } = await import('./pdf.ts') // pdf.js is large: load it only when needed
        check()
        const pp = await printPagesOf(pdfNow.data, (done, total) => {
          check()
          update({ step: 2, totalSteps, title: 'Reading the print pages', detail: `Page ${done} of ${total}`, done, total })
        })
        check()
        pagesNow = pp
        setPrintPages(pp)
        // pictures come from the print PDF, not from InDesign (client image spec); missing or grey-placeholder ones too (IMG-009)
        if (exportPictures(a.ex).length) {
          update({ step: 3, totalSteps, title: 'Taking pictures from the print PDF', detail: undefined, done: undefined, total: undefined })
          const { pdfjs } = await import('./pdf.ts')
          check()
          // page by page, each page released before the next: a 70 MB book is never in memory whole
          const pics = await readPdfPictures(pdfjs, pdfNow.data, browserRaster, pp, (done, total) => {
            check()
            update({ step: 3, totalSteps, title: 'Taking pictures from the print PDF', detail: `Page ${done} of ${total}`, done, total })
          })
          check()
          await usePdfPictures(a, pics, [], {
            printPages: pp,
            render: pdfRenderer(pdfjs, pdfNow.data, browserRaster),
            onRender: (done, total) => {
              check()
              update({ step: 3, totalSteps, title: 'Drawing missing pictures from the print PDF', detail: `Picture ${done} of ${total}`, done, total })
            },
          })
          check()
          rn.add(a.pictureNotes)
          setAnalysis({ ...a })
          setImages(a.images)
        }
      } else {
        setPrintPages(undefined)
        // no print PDF to take pictures from: InDesign's grey placeholders are still listed, never placed silently
        if (missingPictures(a.ex).length) {
          await usePdfPictures(a, [])
          check()
          rn.add(a.pictureNotes)
          setAnalysis({ ...a })
        }
      }
      pending.current = { analysis: a, styles: a.styles, meta: metaNow, images: a.images, printPages: pagesNow, cover: coverNow, bookDetails: detailsNow, types: {}, navs: {} }
      return true
    }, { step: 1, totalSteps })
  }

  /** builds the EPUB (fast) and runs the quality check on it */
  const rebuild = (then?: number, over?: { images?: ImageChoice[]; spec?: Spec; styles?: StyleInfo[]; meta?: BookMeta; types?: Record<number, SectionType> }) => {
    const snap = pending.current
    pending.current = undefined
    const analysisNow = snap?.analysis ?? analysis
    const stylesNow = over?.styles ?? snap?.styles ?? styles
    const metaNow = over?.meta ?? snap?.meta ?? meta
    const imagesNow = over?.images ?? snap?.images ?? images
    const pagesNow = snap ? snap.printPages : printPages
    const coverNow = snap ? snap.cover : cover
    const detailsNow = snap ? snap.bookDetails : bookDetails
    const typesNow = over?.types ?? snap?.types ?? types
    const navsNow = snap?.navs ?? navs
    return run('Building the e-book preview', async ({ update, check }) => {
      if (!analysisNow || !metaNow) return
      // the publisher picked on Step 1 is applied quietly; Change publisher rules can revise it
      let sp = over?.spec ?? (snap ? undefined : spec) ?? (await openSpec({ client: chosenClient(), series: '', book: metaNow.eisbn || metaNow.title }))
      check()
      // the client's Book_Details file is a book-layer setting, read by the spec loader and recorded in the log
      if (detailsNow && sp.layers.find((l) => l.level === 'book')?.bookDetails?.source !== detailsNow.name) {
        const bd = readRequirements(detailsNow.name, detailsNow.data).bookDetails
        if (!bd) throw new Error(`“${detailsNow.name}” is not a Book_Details file: it has no NAV-NCX sheet with a “Chapter Name” column.`)
        sp = await applyBookDetailsToSpec(sp, 'book', bd, actorName() || 'reviewer')
        check()
      }
      if (sp !== spec) setSpec(sp)
      applySpec(sp)
      setGate(undefined)
      try {
        update({ step: 1, totalSteps: 4, title: 'Building the e-book preview', detail: 'Large books can take a minute or two', done: 1, total: 4 })
        await new Promise((r) => setTimeout(r, 30))
        check()
        const built0 = build(analysisNow, { styles: stylesNow, meta: metaNow, images: imagesNow, cover: coverNow ? { name: coverNow.name, data: coverNow.data } : undefined, printPages: pagesNow, sectionTypes: typesNow, sectionNav: navsNow })
        check()
        // layout edits made in the editor are replayed onto the rebuilt files; the rebuilt words are the new baseline
        const re = reapplyEdits(built0)
        const r = re.result
        if (re.skipped.length) setNotice(`${re.skipped.length} layout edit${re.skipped.length === 1 ? '' : 's'} could not be re-applied because that text changed in the rebuild.`)
        setResult(r)
        update({ step: 2, totalSteps: 4, title: 'Checking the e-book', detail: undefined, done: 2, total: 4 })
        await new Promise((r) => setTimeout(r, 30))
        check()
        const rep = checkEpub(r.files, r.source)
        check()
        setReport(rep)
        update({ step: 3, totalSteps: 4, title: 'Running EPUBCheck', detail: undefined, done: 3, total: 4 })
        const ecNow = await runEpubcheck(r.epub)
        check()
        setEc(ecNow)
        update({ step: 4, totalSteps: 4, title: 'Checking accessibility', detail: undefined, done: 4, total: 4 })
        const a11yNow = await runAccessibility(r.epub)
        check()
        setA11y(a11yNow)
        // VAL-001: every guard and EPUBCheck, before any download
        setGate(collectGate({ report: rep, review: r.review, stages: uiStages(r.files, settings(), ecNow, a11yNow) }))
      } finally {
        setSettings(houseSettings()) // other workflows keep building with the house settings
      }
      setStale(false)
      if (then === 1 || then === 2) setStep(then)
    }, { step: 1, totalSteps: 4, detail: 'Large books can take a minute or two', done: 0, total: 4 })
  }
  const changed = <T,>(set: (v: T) => void) => (v: T) => (pushUndo('Changed book details'), set(v), setStale(true))

  const setStyle = (key: string, patch: Partial<StyleInfo>) => (pushUndo(patch.role ? 'Changed heading' : 'Changed style'), setStyles((s) => s.map((x) => (x.key === key ? { ...x, ...patch, unsure: false, confidence: 1 } : x))), setStale(true))
  /** "for this client": write the decision to the client layer so the next book of the publisher needs no review */
  const rememberFor = async (key: string, scope: 'book' | 'client') => {
    const st = styles.find((x) => x.key === key)
    if (!st) return
    const clientName = chosenClient()
    if (scope === 'client' && !clientName) return setNotice('Choose a publisher first (Step 1, or confirm the suggestion), then this can be remembered for every book of that publisher.')
    const sp = spec ?? (await openSpec({ client: clientName, series: '', book: meta!.eisbn || meta!.title }))
    setSpec(await saveStyleRule(sp, scope, key, st.role, st.outClass, actorName()))
    setNotice(`“${key}” is remembered for ${scope === 'client' ? `every ${clientName} book` : 'this book'}.`)
  }
  const setImage = (im: ImageChoice, patch: Partial<ImageChoice>) => (pushUndo(patch.decorative === true ? 'Marked picture as decoration' : patch.decorative === false ? 'Changed picture decoration' : patch.alt !== undefined || patch.longDesc !== undefined ? 'Changed picture words' : 'Changed picture'), setImages(images.map((x) => (x === im ? { ...x, ...patch } : x))), setStale(true))
  const applyPictures = (pics: { file: string; alt: string; decorative: boolean; longDesc: string }[]) => {
    setImages(images.map((im) => settleAlt({ ...im, spec: matchSpecPicture(im.src, pics) ?? im.spec })))
    setNotice(`Filled picture descriptions from the spec where the file name matched.`)
    setStale(true)
  }
  const importProfile = async (f: Picked) => {
    const p = JSON.parse(new TextDecoder().decode(f.data)) as Profile
    setStyles((s) => s.map((x) => (p[x.key] ? { ...x, ...p[x.key], unsure: false, reason: 'from imported profile' } : x)))
    setStale(true)
  }

  // a rule changed from the "Check these first" list: this book only, or every book of the publisher
  const onRule = (id: string, level: 'book' | 'client', v: string | number | boolean | string[]) =>
    run('Applying the rule…', async () => {
      const sp = spec ?? (await openSpec({ client: chosenClient(), series: '', book: meta!.eisbn || meta!.title }))
      const next = await setRule(sp, level, id, v, actorName() || 'reviewer')
      setSpec(next)
      setStale(true)
    })

  const liveSections = (result?.sections ?? []).map((s, i) => ({ ...s, type: types[i] ?? s.type, nav: (navs[i] ?? '').trim() || s.nav }))
  const structureInput = result && analysis && meta
    ? {
        styles, sources: analysis.sources, meta, notes: result.review, noteFindings: analysis.notes, pictures: result.pictures,
        sections: liveSections.map((x) => ({ ...x, preview: text(result.files.get('OEBPS/' + x.file) ?? new Uint8Array()).replace(/^[\s\S]*<body>/, '').replace(/<\/?(?:span|b|i|sup|sub|a)\b[^>]*>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 70) })),
      }
    : undefined
  const structureReview = structureInput ? reviewList(structureInput) : { items: [], sure: 0, auto: 0, banner: [] as string[] }
  // anything under 0.6 is listed as unsure; it never holds the step: Fix with AI keeps the tool's best reading, I'll fix it myself
  // shows the item, Continue anyway leaves it (build messages and an untitled part are not decisions: a picture-only page has no title on purpose)
  const blocking = blockingItems(structureReview.items, acked)
  const sectionsNow = liveSections.map((s) => ({ nav: s.nav, file: s.file }))
  const structureBlock = structureNeeds(blocking, acceptable, (it) => whereOfItem(it, sectionsNow))
  const acceptAll = () => {
    const d = decideStructure(blocking.filter(acceptable), { roleOf: () => undefined, typeOf: (i) => liveSections[i]?.type, valueOf: () => undefined, sections: sectionsNow })
    setAcked((s) => new Set([...s, ...d.ack]))
    rn.add(d.notes)
  }
  /** Fix with AI on the Structure step: keep the tool's best reading of every unsure style, part, picture and note */
  const fixStructure = () => {
    const d = decideStructure(blocking, { roleOf: (k) => styles.find((x) => x.key === k)?.role, typeOf: (i) => liveSections[i]?.type, valueOf: (f) => (meta as unknown as Record<string, string> | undefined)?.[f], sections: sectionsNow })
    // the role stays what it was, so the build does not change: only the "unsure" marks go
    setStyles((ss) => ss.map((x) => (d.keepStyles.includes(x.key) ? { ...x, ...keepStylePatch(x.role), unsure: false, confidence: 1 } : x)))
    setAcked((s) => new Set([...s, ...d.ack]))
    return { notes: d.notes }
  }
  const fileNeeds: Need[] = exp ? [] : [{ id: 'file:export', label: 'Add the InDesign EPUB export (the .epub, a .zip, or the unzipped folder)', group: 'InDesign export', kind: 'choice' }]
  const outputKind = (meta?.profile ?? settings().defaultProfile) === 'standard' ? 'standard-epub' as const : 'accessible-epub' as const
  const outputProblems = outputViolations(outputKind, spec?.resolved.settings ?? settings())
  const outputErrors = outputProblems.filter((p) => p.level === 'error')
  const inline = images.filter((i) => i.placement !== 'drop')
  const needAlt = inline.filter((i) => !i.decorative && (!i.alt.trim() || isPlaceholderAlt(i.alt)))
  const pendingAi = inline.filter((i) => i.source === 'ai' && !i.approved)
  // picture drafting uses the same switch as the online fix. A saved key does not turn it on.
  useHouseSettings()
  const visionOn = settings().cloudFix
  const fileOf = (im: ImageChoice) => im.src.split('/').pop()!
  const pictureNeed = (im: ImageChoice, why: string): Need => ({ id: 'alt:' + im.src, label: `Picture ${fileOf(im)}: ${why}`, group: 'picture', kind: 'choice', target: targetId('alt:' + im.src), where: `picture file ${fileOf(im)}` })
  const outputNeed = (p: { message: string; ruleId?: string }, i: number): Need => ({ id: 'output:' + i, label: p.message, group: 'setting', kind: 'choice', where: p.ruleId ? `rule ${p.ruleId}` : undefined })
  const noAlt = 'no description yet'
  const unapproved = 'AI description not approved yet'
  const pictureNeeds: Need[] = [...outputErrors.map(outputNeed), ...needAlt.map((im) => pictureNeed(im, noAlt)), ...pendingAi.filter((im) => !needAlt.includes(im)).map((im) => pictureNeed(im, unapproved))]
  /** asks the vision model for the pictures given; returns the new list (nothing is set here) and what happened to each. With the switch off, no request is made. */
  const draftFor = async (targets: ImageChoice[], list: ImageChoice[], ctx?: RunCtx) => {
    if (!settings().cloudFix) return undefined
    const drafted = await draftPictureAlts(
      targets.map((im) => {
        const bytes = analysis!.ex.images.get(im.src) ?? new Uint8Array()
        return { id: im.src, bytes, mime: mimeOf(im.src, bytes), caption: im.caption, nearby: im.nearby }
      }),
      meta?.language || analysis?.meta.language || 'en',
      visionConfig(),
      (done, total) => {
        ctx?.check()
        ctx?.update({ detail: `Picture ${done} of ${total}`, done, total })
      },
    )
    ctx?.check()
    const byId = new Map(drafted.map((d) => [d.id, d]))
    const next = list.map((im) => {
      const d = byId.get(im.src)
      if (!d || (!d.alt && !d.longDesc && !d.decorative)) return im
      return settleAlt({ ...im, userSet: false, approved: false, layers: { ...im.layers, aiAlt: d.alt, aiLong: d.longDesc, aiDecorative: d.decorative } })
    })
    return { next, drafted }
  }
  const draftImages = (targets: ImageChoice[]) => {
    if (!visionOn) {
      setNotice('Turn on the optional online helper in Settings to draft picture words.')
      return
    }
    if (targets.length === 0) {
      setNotice('Every picture already has picture words.')
      return
    }
    return run(targets.length === 1 ? 'Drafting a description' : 'Drafting picture descriptions', async (ctx) => {
      const draftedNow = await draftFor(targets, images, ctx)
      ctx.check()
      if (!draftedNow) {
        setNotice('Turn on the optional online helper in Settings to draft picture words.')
        return
      }
      const { next, drafted } = draftedNow
      setImages(next)
      setStale(true)
      const failed = drafted.filter((d) => d.error)
      const kept = drafted.filter((d) => d.alt || d.decorative).length
      setNotice(failed[0]?.error ?? `Drafted ${kept} description(s). Each one needs approval.`)
    })
  }
  /** Fix with AI on the pictures: the vision model describes the ones without a description only when the online helper is on, every AI draft is
   *  approved, and a setting that breaks the chosen kind of e-book takes the standard's own value. What cannot be decided is written as left. */
  const fixPictures = (): Promise<{ notes: DecisionNote[]; over: { images: ImageChoice[]; spec?: Spec } } | undefined> =>
    run('Deciding the pictures', async (ctx) => {
      const notes: DecisionNote[] = []
      let list = images
      if (visionOn && needAlt.length) {
        const draftedNow = await draftFor(needAlt, list, ctx)
        ctx.check()
        if (draftedNow) {
          list = draftedNow.next
          const failed = draftedNow.drafted.find((d) => d.error)
          if (failed) setNotice(failed.error)
        }
      }
      list = list.map((im) => (im.placement !== 'drop' && im.source === 'ai' && !im.approved ? { ...im, approved: true } : im))
      for (const before of inline) {
        const wasMissing = needAlt.includes(before)
        if (!wasMissing && !pendingAi.includes(before)) continue
        const im = list.find((x) => x.src === before.src)!
        const need = pictureNeed(before, wasMissing ? noAlt : unapproved)
        if (im.decorative || (!!im.alt.trim() && !isPlaceholderAlt(im.alt))) {
          notes.push({ step: 'Pictures', item: need.label, chosen: im.decorative ? 'The picture AI marked it decorative; accepted without a person reading it.' : `The picture AI wrote “${im.alt}”; accepted without a person reading it.`, how: 'ai', where: need.where })
        } else notes.push({ ...leftNote('Pictures', need), chosen: 'The picture AI gave no description. Left without one.' })
      }
      let sp = spec ?? (await openSpec({ client: chosenClient(), series: '', book: meta!.eisbn || meta!.title }))
      for (const p of outputErrors.filter((x) => x.ruleId)) {
        const v = defaultFor(outputKind, p.ruleId!).value
        if (v === undefined) continue
        sp = await setRule(sp, 'book', p.ruleId!, v, actorName() || 'reviewer')
        notes.push({ step: 'Pictures', item: p.message, chosen: `Set rule ${p.ruleId} to ${String(v)}, the value the ${outputKind === 'standard-epub' ? 'Standard' : 'Accessible'} EPUB standard asks for.`, how: 'guess', where: `rule ${p.ruleId}` })
      }
      setImages(list)
      setSpec(sp)
      setStale(true)
      return { notes, over: { images: list, spec: sp } }
    })
  /** What is still unsure when the file is made, written next to what was decided on the way. */
  const leftNow = (forBoard = false): DecisionNote[] => [
    ...structureReview.items.filter((it) => !acked.has(it.id) && !it.id.startsWith('note:')).map((it) => leftNote('Structure', { label: it.title, where: whereOfItem(it, sectionsNow) })),
    ...needAlt.map((im) => ({ ...leftNote('Pictures', pictureNeed(im, noAlt)), chosen: 'Left without a description.' })),
    ...pendingAi.filter((im) => !needAlt.includes(im)).map((im) => leftNote('Pictures', pictureNeed(im, unapproved))),
    ...outputErrors.map((p, i) => leftNote('Pictures', outputNeed(p, i))),
    ...(cover || (forBoard && result?.review.some((r) => /No cover uploaded/i.test(r.msg))) ? [] : [{ step: 'Files', item: 'No cover image was added', chosen: 'The placeholder cover from InDesign was kept.', how: 'left' as const, where: 'Files › Cover image' }]),
  ]
  const notesText = (o?: GateOverride) => reviewNotes({ file: epubFileName(meta!), kind: outputKind === 'standard-epub' ? 'Standard EPUB' : 'Accessible EPUB', notes: withLeft(rn.notes, leftNow()), missing: missingDetails(meta!), gate, override: o })
  const detailBlock = meta ? detailNeeds(meta) : []
  const fixDetails = async () => {
    const ai = await aiDetails(meta!, frontMatterText((analysis?.ex.blocks ?? []).flatMap((b) => (b.t === 'p' ? [b.text] : []))))
    const d = decideDetails(ai.meta, exp?.name)
    if (d.meta !== meta) (setMeta(d.meta), setStale(true))
    return { notes: [...ai.notes, ...d.notes] }
  }
  /** Fix with AI at the end: everything still unsure is decided, and the file is built and checked again */
  const fixAll = async () => {
    const s = fixStructure()
    rn.add(s.notes)
    const p = await fixPictures()
    if (!p) return
    rn.add(p.notes)
    await rebuild(undefined, p.over)
  }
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
        const rep = checkEpub(fixed.files, built.source)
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
      void rebuild(undefined, { meta: next })
      return
    }
    if (action.type === 'set-heading') {
      const role = headingRoleFor('indesign', action.role)
      const key = matchStyleKey(action.item, styles)
      if (!key || !(ROLES as readonly string[]).includes(role)) {
        setNotice('This card does not name a style. Set it in the Structure list under this check.')
        return
      }
      const next = styles.map((s) => (s.key === key ? { ...s, role: role as Role, unsure: false, confidence: 1 } : s))
      pushUndo('Changed heading')
      setStyles(next)
      setNotice(`“${key}” is now ${action.role}. Updating the check…`)
      void rebuild(undefined, { styles: next })
      return
    }
    if (action.type === 'set-section-type') {
      const i = sectionIndexFor(action.item, liveSections)
      if (i < 0) {
        setNotice('This card does not name a part. Choose it in the Structure list under this check.')
        return
      }
      const next = { ...types, [i]: action.sectionType as SectionType }
      pushUndo('Changed section type')
      setTypes(next)
      setNotice('Section updated. Updating the check…')
      void rebuild(undefined, { types: next })
      return
    }
    const src = String(action.item.payload?.src ?? action.item.preview?.imgSrc ?? '')
    const im = images.find((x) => samePicture(x.src, src))
    if (!im) {
      setNotice('That picture is not in this book. Open All pictures under this check.')
      return
    }
    if (action.type === 'set-picture-words' && !action.text.trim()) {
      setNotice('Type what the picture shows, or choose Decoration (skip).')
      return
    }
    const next = images.map((x) => (x.src === im.src
      ? action.type === 'mark-decorative'
        ? { ...x, decorative: true, alt: '', userSet: true, source: 'typed' as const, approved: true }
        : { ...x, alt: action.text.trim(), decorative: false, userSet: true, source: 'typed' as const, approved: true }
      : x))
    pushUndo(action.type === 'mark-decorative' ? 'Marked picture as decoration' : 'Changed picture words')
    setImages(next)
    setNotice(action.type === 'mark-decorative' ? 'Marked as decoration. Updating the check…' : 'Picture words saved. Updating the check…')
    void rebuild(undefined, { images: next })
  }
  const ready = !!result
  const onGo = (i: 0 | 1 | 2) => {
    if (i === 0) {
      onBackToAdd?.()
      return
    }
    if (i === 2 && (stale || !result)) {
      void rebuild(2)
      return
    }
    setStep(i)
  }
  const kick = useRef<(src: { exp: Picked; cover?: Picked; pdf?: Picked; bookDetails?: Picked }) => Promise<void>>(async () => {})
  kick.current = async (src) => {
    const ok = await onAnalyse(src)
    if (ok) await rebuild(1)
  }
  const timer = useBookTimer({ active: step === 1 && !!result, bookKey: timerKey })
  const draft = useRef<() => { session: SavedSession; files: Map<string, Uint8Array> } | null>(() => null)
  draft.current = () => {
    if (!exp || !bookGen.current || bookGen.current !== bookGeneration()) return null
    const items: { name: string; role: FileRole; data: Uint8Array }[] = []
    items.push({ name: exp.name, role: 'indesign', data: exp.data })
    if (cover) items.push({ name: cover.name, role: 'cover', data: cover.data })
    if (pdf) items.push({ name: pdf.name, role: 'pdf', data: pdf.data })
    if (bookDetails) items.push({ name: bookDetails.name, role: 'bookDetails', data: bookDetails.data })
    const choice = jobChoice()
    const bundle = collectInputs(items)
    const session: SavedSession = {
      version: 1,
      savedAt: new Date().toISOString(),
      route: 'indd',
      step,
      title: meta?.title.trim() || exp.name || 'Untitled book',
      client: choice?.client ?? meta?.publisher ?? '',
      output: choice?.output ?? 'accessible-epub',
      clientWritesAlt: choice?.clientWritesAlt ?? false,
      fileMeta: bundle.fileMeta,
      edits: {
        meta, styles, images, types, navs, acked: [...acked],
        undo: undo.entries.map((e) => ({
          label: e.label,
          at: e.at,
          state: { meta: e.state.meta, styles: e.state.styles, images: e.state.images, types: e.state.types, navs: e.state.navs, ignored: [...e.state.ignored] },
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
    if (Array.isArray(edits.styles)) setStyles(edits.styles as StyleInfo[])
    if (Array.isArray(edits.images)) setImages(edits.images as ImageChoice[])
    if (isPlain(edits.types)) setTypes(edits.types as Record<number, SectionType>)
    if (isPlain(edits.navs)) setNavs(edits.navs as Record<number, string>)
    if (Array.isArray(edits.acked)) setAcked(new Set(stringList(edits.acked)))
    setIgnoredIds(new Set(session.ignoredIds))
    rn.clear()
    rn.add(session.notes)
    undo.clear()
    if (Array.isArray(edits.undo)) {
      for (const entry of edits.undo) {
        if (!isPlain(entry) || typeof entry.label !== 'string' || !isPlain(entry.state)) continue
        const state = entry.state as { meta?: BookMeta; styles?: StyleInfo[]; images?: ImageChoice[]; types?: Record<number, SectionType>; navs?: Record<number, string>; ignored?: unknown }
        undo.push(entry.label, {
          meta: state.meta,
          styles: state.styles ?? [],
          images: state.images ?? [],
          types: state.types ?? {},
          navs: state.navs ?? {},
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
    const expNow = launchFile(launch.items, 'indesign')
    const coverNow = launchFile(launch.items, 'cover')
    const pdfNow = launchFile(launch.items, 'pdf')
    const detailsNow = launchFile(launch.items, 'bookDetails')
    setExp(expNow)
    setCover(coverNow)
    setPdf(pdfNow)
    setBookDetails(detailsNow)
    setAnalysis(undefined)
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
    if (expNow) void kick.current({ exp: expNow, cover: coverNow, pdf: pdfNow, bookDetails: detailsNow })
  }, [launch])
  useEffect(() => {
    if (!restore || restore.session.route !== 'indd') return
    const token = restore.session.savedAt
    if (seenRestore.current === token) return
    seenRestore.current = token
    holdSave.current = true
    bookGen.current = beginBook()
    setTimerKey((k) => k + 1)
    undo.clear()
    burst.current = undefined
    const expNow = filesForRole(restore.session, restore.files, 'indesign')[0]
    const coverNow = filesForRole(restore.session, restore.files, 'cover')[0]
    const pdfNow = filesForRole(restore.session, restore.files, 'pdf')[0]
    const detailsNow = filesForRole(restore.session, restore.files, 'bookDetails')[0]
    const missing = restore.session.fileMeta.some((m) => !restore.files.has(m.id))
    setExp(expNow)
    setCover(coverNow)
    setPdf(pdfNow)
    setBookDetails(detailsNow)
    setAnalysis(undefined)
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
        if (expNow) await kick.current({ exp: expNow, cover: coverNow, pdf: pdfNow, bookDetails: detailsNow })
      } catch {
        setNotice('The book could not be read again. Your saved edits are still here.')
      }
      if (seenRestore.current !== token) return
      applySaved(session)
      setNotice(missing || !expNow ? 'The saved book file is not in this browser. Add it again. Your edits are still here.' : 'Restored your saved edits. The check will catch up when you go on.')
      holdSave.current = false
      setSaveTick((n) => n + 1)
    })()
  }, [restore])
  useEffect(() => {
    if (holdSave.current || !exp || !bookGen.current || bookGen.current !== bookGeneration()) return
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
  }, [step, timer.pausedByUser, exp, cover, pdf, bookDetails, meta, styles, images, types, navs, ignoredIds, acked, rn.notes, undo.entries, saveTick])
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
        sections: buildQc({ files: result.files, base: 'OEBPS/', report, review: result.review, ec, a11y, left: leftNow(true) }),
        bookSections: liveSections,
        clientWritesAlt,
        ignoredIds,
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
        onSaveClose={exp ? onSaveClose : undefined}
      />
      <Status busy={showInlineProgress ? undefined : busy} error={error} notice={notice} progress={jobProgress} step={jobStep} detail={jobCtrl.job.detail} onCancel={jobCtrl.job.canCancel ? onCancelJob : undefined} />
      {meta && <PublisherSuggestion texts={[meta.publisher]} onConfirm={() => (setSpec(undefined), setStale(true))} />}

      {step === 1 && (
        <section className="card">
          <h2>2. Check and fix</h2>
          {result && report ? (
            <ReviewBoard onFilesChange={onLayoutEdit} files={result.files} report={report} review={result.review} ec={ec} a11y={a11y} left={leftNow(true)} sections={liveSections} printPdf={pdf?.data} printPages={printPages} onAddPrintPdf={() => onBackToAdd?.()} ignoredIds={ignoredIds} onFixAction={onFixAction} jumpToId={jumpToId} onOpenDecide={() => setDecideReq((n) => n + 1)} />
          ) : busy ? (
            <ProgressCard title={jobCtrl.job.title} detail={jobCtrl.job.detail} step={jobCtrl.job.step} totalSteps={jobCtrl.job.totalSteps} done={jobCtrl.job.done} total={jobCtrl.job.total} onCancel={jobCtrl.job.canCancel ? onCancelJob : undefined} />
          ) : (
            <p className="muted">Add a book on step 1. The check will show up here.</p>
          )}
          <Help title="Why these files?">
            <ul>
              <li><strong>InDesign export</strong> — the book text. InDesign’s export has leftovers (file names as titles, empty links, unneeded bold/italic, missing page numbers) that people used to fix by hand.</li>
              <li><strong>Cover</strong> — the export only has a placeholder cover.</li>
              <li><strong>Book_Details</strong> — the client’s workbook for this book. Each file takes the name, epub:type and role of its row; a row that matches nothing is reported.</li>
              <li><strong>Print PDF</strong> — e-books carry the printed page numbers (“go to page 45”), so classes and citations match the paper book. The PDF lets the tool put back any InDesign dropped and check all of them.</li>
            </ul>
            {settings().cloudFix
              ? 'Optional online helper is ON (see Settings): text or pictures are sent online only when you ask for a suggestion.'
              : 'Everything stays on this computer.'}
          </Help>
        </section>
      )}

      {step === 1 && analysis && meta && (
        <details className="flow-fold bulk-drawer">
          <summary>Edit all book details {detailBlock.length > 0 ? <span className="count-pill warn">{detailBlock.length} to fill</span> : <span className="count-pill ok">complete</span>}</summary>
          <BookDetails meta={meta} onChange={changed(setMeta)} sources={analysis.sources} certifyBlocked={images.some((i) => i.source === 'ai' && !i.approved)} note="Read from the book’s own title and copyright pages. Fields in red need a look. The e-book ISBN is never in the InDesign file — type it in." />
          <Help title="Where are these used?">
            Stores (Apple Books, Amazon, Google Play), library systems and reading apps show these details, and screen readers announce the title and language.
            The language decides the voice a screen reader uses. The print ISBN names the paper edition the page numbers come from.
          </Help>
          <StepNav onNext={() => rebuild()} nextDisabled={!!busy} {...rn.choices('Book details', detailBlock, fixDetails, () => rebuild())}>
            {!isbn13Valid(meta.eisbn) ? 'The e-book ISBN is still missing — you can add it later.' : ''}
          </StepNav>
        </details>
      )}

      {step === 1 && analysis && meta && (
        <PublisherRules>
          {/* collapsed until the person asks; the one-click fixes live on the cards above */}
          <div className="rules-drawer bulk-drawer">
            <button type="button" className="ghost" onClick={() => setRulesOpen((v) => !v)}>Change publisher rules</button>
            {rulesOpen && (
              <SpecStep
                ctx={{ client: chosenClient(), series: spec?.ctx.series ?? '', book: meta.eisbn || meta.title }}
                spec={spec}
                pictures={images.map((im) => ({ file: im.src.split('/').pop()!, alt: im.decorative ? '' : im.alt, decorative: im.decorative, longDesc: im.longDesc }))}
                onPictures={applyPictures}
                onSpec={(s) => (setSpec(s), setStale(true))}
                onNotes={rn.add}
                onDecided={(d) => (setDecision(d), setRulesOpen(false), rebuild())}
                onBack={() => setRulesOpen(false)}
              />
            )}
          </div>
        </PublisherRules>
      )}

      {step === 1 && analysis && result && (
        <details className="flow-fold">
          <summary>Structure <span className="count-pill">{result.sections.length} parts</span></summary>
          <p className="muted">
            This is the book as a reader will get it: each line is one part of the e-book, in reading order, with its printed pages. Click a line to see it. If a
            part has the wrong label (a dedication marked as a chapter), change it in its drop-down and update the preview. Also look for missing titles or chapters
            that are far too short.
          </p>
          <div className="row">
            <button onClick={() => rebuild()} disabled={!!busy}>Update the preview</button>
            <span className="muted small">{stale ? 'The preview is behind your changes.' : 'The preview matches the choices above.'}</span>
          </div>
          {structureInput && (
          <CheckFirst
            input={structureInput}
            review={structureReview}
            setStyle={setStyle}
            onType={(i, t) => (pushUndo('Changed section type'), setTypes({ ...types, [i]: t as SectionType }), setStale(true))}
            onMeta={() => setStep(1)}
            spec={spec}
            onRule={onRule}
            standard={(meta?.profile ?? settings().defaultProfile) === 'standard'}
            acked={acked}
            onAck={(id) => setAcked((s) => new Set([...s, id]))}
          />
          )}
          <Outline sections={result.sections.map((s, i) => ({ ...s, type: types[i] ?? s.type }))} files={result.files} titles={navs} onTitle={(i, t) => (pushUndo('Changed section title'), setNavs({ ...navs, [i]: t }), setStale(true))} onType={(i, t) => (pushUndo('Changed section type'), setTypes({ ...types, [i]: t as SectionType }), setStale(true))} />
          <details className="advanced">
            <summary>Advanced: how the InDesign styles are read ({styles.filter((s) => s.unsure).length} guesses to confirm)</summary>
            <p className="muted small">
              Each InDesign paragraph style and what it becomes. The structure above comes from this table. If a part is wrong, change the meaning of its style here and update
              the preview. Choices are remembered for this publisher.
            </p>
            <StyleTable styles={styles} setStyle={setStyle} onScope={rememberFor} />
            <div className="row">
              <button onClick={() => download(JSON.stringify(toProfile(styles), null, 2), `${meta?.publisher || 'publisher'}-styles.json`, 'application/json')}>Save settings to a file</button>
              <label className="button">
                Load settings from a file
                <input type="file" accept=".json" hidden onChange={async (e) => { const f = e.target.files?.[0]; if (f) await importProfile({ name: f.name, data: new Uint8Array(await f.arrayBuffer()) }) }} />
              </label>
              <button onClick={() => rebuild()} disabled={!!busy}>Update the preview</button>
            </div>
          </details>
          <StepNav onNext={() => rebuild()} nextDisabled={!!busy} onAcceptAll={acceptAll} autoOpen {...rn.choices('Structure', structureBlock, fixStructure, () => rebuild())} />
        </details>
      )}

      {step === 1 && analysis && (
        <details className="flow-fold bulk-drawer">
          <summary>All pictures ({images.length}) {needAlt.length > 0 && <span className="count-pill warn">{needAlt.length} need words</span>}</summary>
          <p className="muted">
            People who cannot see the pictures hear this description instead (“alt text”). Say what the picture shows, in about {settings().altMaxChars} characters, and do not repeat the caption.
            Tick “decorative” only for ornaments that carry no information: those get an empty description so a screen reader skips them.
          </p>
                    {pendingAi.length > 0 && (
            <p className="note warnbox">
              {pendingAi.length} AI draft{pendingAi.length === 1 ? '' : 's'} need approval before this book can be marked as certified. They are counted as items to check, not as missing descriptions.
            </p>
          )}
          <div className="row">
            {visionOn ? (
              <button onClick={() => draftImages(needAlt)} disabled={!!busy} title="Asks the vision model only for pictures that have no description">
                Draft the missing descriptions
              </button>
            ) : (
              <p className="muted">The optional online helper is off. Switch it on in Settings to draft picture descriptions.</p>
            )}
            {pendingAi.length > 0 && <button onClick={() => (setImages(images.map((im) => (im.source === 'ai' && !im.approved ? { ...im, approved: true } : im))), setStale(true))}>Approve all reviewed</button>}
          </div>
          {images.length === 0 && <p className="muted">This book has no pictures besides the cover.</p>}
          <div className="images">
            {images.map((im) => {
              const chart = needsLongDescription(im.src, im.caption, im.alt)
              return (
              <div key={im.src} id={targetId('alt:' + im.src)} className={`img-row ${im.placement !== 'drop' && !im.decorative && (!im.alt.trim() || isPlaceholderAlt(im.alt)) ? 'todo' : ''} ${im.source === 'ai' && !im.approved ? 'pending' : ''}`}>
                <img src={thumbs.get(im.src)} alt="" />
                <div>
                  <code>{im.src.split('/').pop()}</code> <span className="muted small">{im.width}×{im.height}</span>
                  <span className={`src-badge ${im.source}${im.source === 'ai' && !im.approved ? ' pending' : ''}`}>{ALT_SOURCE_LABEL[im.source]}{im.source === 'ai' && !im.approved ? ' · needs approval' : ''}</span>
                  <select value={im.placement} onChange={(e) => setImage(im, { placement: e.target.value as ImageChoice['placement'] })}>
                    <option value="inline">Keep where it is in the text</option>
                    <option value="logo">Publisher logo on the title page</option>
                    <option value="drop">Leave out (back cover, print-only)</option>
                  </select>
                  {im.placement !== 'drop' && (
                    <>
                      {im.caption && <p className="caption-note"><span className="muted">Caption: </span>{im.caption}</p>}
                      <label className="alt">
                        <span>Picture words</span>
                        <textarea rows={2} value={im.alt} disabled={im.decorative} placeholder="e.g. Black-and-white photo of … at …, 1968" onChange={(e) => setImage(im, { alt: e.target.value, userSet: true, source: 'typed', approved: true, decorative: false })} />
                      </label>
                      {!im.decorative && im.alt.trim().length > settings().altMaxChars && <p className="muted small">About {settings().altMaxChars} characters is easier to follow. This one is {im.alt.trim().length}.</p>}
                      <label className={`alt ${chart ? 'needed' : ''}`}>
                        <span>Long description {chart ? <strong>needed for this chart or map</strong> : <span className="muted">for a chart or map</span>}</span>
                        <textarea rows={chart ? 4 : 2} value={im.longDesc} disabled={im.decorative} placeholder="Only when the short description is not enough" onChange={(e) => setImage(im, { longDesc: e.target.value, userSet: true, source: 'typed', approved: true })} />
                      </label>
                      <label className="small">
                        <input type="checkbox" checked={!!im.decorative} onChange={(e) => setImage(im, { decorative: e.target.checked, userSet: true, source: 'typed', approved: true, alt: e.target.checked ? '' : im.alt })} /> Decoration (skip)
                      </label>
                      {im.source === 'decorative' && (
                        <p className="muted small">{decorativeReason({ name: im.src, width: im.width, height: im.height }) ?? 'Suggested as decorative.'} Untick this if the picture carries information.</p>
                      )}
                      {im.source === 'ai' && !im.approved && <button onClick={() => setImage(im, { approved: true })}>Approve</button>}
                      {visionOn && <button className="ghost" onClick={() => draftImages([im])} disabled={!!busy}>Draft again</button>}
                    </>
                  )}
                </div>
              </div>
              )
            })}
          </div>
          {outputProblems.length > 0 && (
            <ul className="review">
              {outputProblems.map((p) => (
                <li key={p.message} className={p.level === 'error' ? 'error' : 'warn'}>{p.message}</li>
              ))}
            </ul>
          )}
          <StepNav onNext={() => rebuild()} next="Build and check" nextDisabled={!!busy} autoOpen={outputErrors.length > 0} {...rn.choices('Pictures', pictureNeeds, fixPictures, (over) => rebuild(undefined, over))}>
            {outputErrors.length ? 'Some settings do not fit this kind of e-book.' : needAlt.length ? `${needAlt.length} picture(s) still need a description.` : ''}
          </StepNav>
        </details>
      )}

      {step === 1 && result && (
        <div className="stepnav-download">
          <StepNav
            onNext={() => (stale || !result ? rebuild(2) : setStep(2))}
            next="Next: Download"
            nextDisabled={!!busy}
            openRequest={decideReq}
            onGoTo={onStep2GoTo}
            onQuickAction={onStep2QuickAction}
            onMyself={() => { if (step2Needs[0]) onStep2GoTo(step2Needs[0]); setTimeout(() => highlightNeeds(step2Needs), 0) }}
            {...rn.choices('Check and fix', step2Needs, async () => { await fixAll(); return { notes: [], over: true } }, (fixed) => (fixed ? setStep(2) : stale || !result ? rebuild(2) : setStep(2)))}
          />
        </div>
      )}

      {step === 2 && analysis && result && report && meta && (
        <section className="card">
          <h2>3. Download</h2>
          {stale && (
            <p className="note warnbox">
              Settings changed since this check. <button onClick={() => rebuild()}>Build and check again</button>
            </p>
          )}
          <div className="row">
            <GatedDownload textLock={() => lockFor(result.files)} gate={stale ? undefined : gate} data={result.epub} name={epubFileName(meta)} type="application/epub+zip" label="Download EPUB" notes={notesText} onFix={fixAll} onBackToFix={() => setStep(1)} busy={!!busy} clientWritesAlt={jobChoice()?.clientWritesAlt ?? settings().clientWritesAlt} editSeconds={timer.elapsedSec} ctx={{ client: chosenClient(), book: meta.eisbn || meta.title, specHash: spec ? specHash(spec.resolved.settings) : undefined }} />
            <button onClick={() => rebuild()} disabled={!!busy}>Build and check again</button>
          </div>
          {decision && spec && (
            <p className={decision.action === 'accepted' && decision.specHash === specHash(spec.resolved.settings) ? 'note small' : 'note warnbox'}>
              Built with spec {specHash(spec.resolved.settings)}:{' '}
              {decision.action === 'accepted' ? `accepted by ${decision.actor} on ${new Date(decision.at).toLocaleString()}` : `not accepted (${decision.actor} continued without accepting)`}
              {decision.specHash !== specHash(spec.resolved.settings) ? ' — the rules changed after that decision; open Change publisher rules to accept them.' : '.'}
            </p>
          )}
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
            The built-in check covers the common problems. For delivery, run EPUBCheck (file validity) and Ace by DAISY (accessibility) once more — the stores run the same
            validator — and look through the book in a reader such as Apple Books or Thorium.
          </Help>
        </section>
      )}
    </div>
  )
}

function StyleTable({ styles, setStyle, onScope }: { styles: StyleInfo[]; setStyle: (key: string, patch: Partial<StyleInfo>) => void; onScope: (key: string, scope: 'book' | 'client') => void }) {
  return (
    <div className="table-wrap">
      <table className="styles">
        <thead>
          <tr>
            <th>InDesign style</th>
            <th>Uses</th>
            <th>Example</th>
            <th>Becomes</th>
            <th>CSS class</th>
            <th>Remember for</th>
          </tr>
        </thead>
        <tbody>
          {styles.map((s) => (
            <tr key={s.key} className={s.unsure ? 'unsure' : ''}>
              <td>
                <code>{s.key}</code>
                {s.unsure && <span className="flag">check</span>}
                <div className="why">{s.reason}</div>
                {s.evidence && (
                  <div className="chips">
                    {s.evidence.map((e, i) => (
                      <span key={i} className="badge info" title={e.note}>{e.signal}</span>
                    ))}
                    <meter min={0} max={1} low={0.6} high={0.85} optimum={1} value={s.confidence ?? 1} aria-label={`Confidence ${Math.round((s.confidence ?? 1) * 100)}%`} />
                  </div>
                )}
              </td>
              <td className="num">{s.count}</td>
              <td className="sample">{s.samples[0] ?? <em>(empty)</em>}</td>
              <td>
                <select value={s.role} onChange={(e) => setStyle(s.key, { role: e.target.value as Role })} title={ROLE_HELP[s.role]}>
                  {ROLES.map((r) => (
                    <option key={r} value={r}>
                      {ROLE_HELP[r]}
                    </option>
                  ))}
                </select>
              </td>
              <td>
                <input className="cls" value={s.outClass} onChange={(e) => setStyle(s.key, { outClass: e.target.value.replace(/[^\w-]/g, '') })} />
              </td>
              <td>
                <select value="" onChange={(e) => e.target.value && onScope(s.key, e.target.value as 'book' | 'client')} aria-label={`Remember the meaning of ${s.key} for`}>
                  <option value="">…</option>
                  <option value="book">This book</option>
                  <option value="client">This client</option>
                </select>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
