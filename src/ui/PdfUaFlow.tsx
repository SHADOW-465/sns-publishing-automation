import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { type Picked } from './FileDrop.tsx'
import { remember, useObjectUrls } from './shared.tsx'
import { GatedDownload } from './GatedDownload.tsx'
import { plainCard } from './plain-cards.ts'
import { collectPdfGate, type ExportGate, type VerapdfResult } from '../engine/check/exportgate.ts'
import { Help, Status, StepNav, VerapdfBox, runVerapdf } from './wizard.tsx'
import { SimpleSteps } from './SimpleSteps.tsx'
import { ProgressCard } from './ProgressCard.tsx'
import { CANCEL_MESSAGE, useJob, type JobPatch } from './use-job.ts'
import { useUndo } from './use-undo.ts'
import { useHouseSettings } from './use-settings.ts'
import { PublisherRules, SpecStep } from './SpecStep.tsx'
import { targetId, fixItemsToNeeds, type Need } from './needs.ts'
import { highlightNeeds } from './NeedsDialog.ts'
import { useReviewNotes, ReviewSummary } from './ReviewNotes.tsx'
import { ReviewBoard } from './ReviewBoard.tsx'
import { buildPdfQc } from '../engine/review/qc.ts'
import { buildFixItems } from './fix-items.ts'
import { headingRoleFor, matchStyleKey, samePicture, validateEisbnInput, type FixAction } from './fix-actions.ts'
import { leftNote, reviewNotes, withLeft, type DecisionNote } from '../engine/review/decisions.ts'
import type { GateOverride } from '../engine/check/exportgate.ts'
import { browserRaster } from './raster-browser.ts'
import { UA_ROLES, UA_ROLE_HELP, type UaRole, type UaStyle } from '../engine/pdfua/structure.ts'
import { specForFigures, type UaAnalysis } from '../engine/pdfua/index.ts'
import { settings } from '../engine/settings.ts'
import { draftUaPictures } from './ua-draft.ts'
import { readRequirements } from '../engine/spec/requirements.ts'
import { chosenClient, jobChoice } from './job-choice.ts'
import { PublisherSuggestion } from './PublisherSuggestion.tsx'
import { launchFile, launchFiles, type FileRole, type FlowLaunch } from './smart-drop.ts'
import { AUTOSAVE_MS, beginBook, bookGeneration, clearSession, collectInputs, filesForRole, isPlain, saveNote, saveSession, stringList, type SavedSession } from './autosave.ts'
import type { Spec } from '../engine/spec/session.ts'
import { InstructionCard, loadApplied } from './InstructionCard.tsx'
import { actorName } from './SpecStep.tsx'
import { conflictNotes } from '../engine/spec/precedence.ts'
import { instructionNotes, knobsOf, type AppliedInstruction } from '../engine/spec/instruction.ts'
import type { ReviewItem } from '../engine/epub/package.ts'
import { flowUiState } from './ui-state.ts'
import { useBookTimer } from './book-timer.ts'
import { BookTimer } from './BookTimer.tsx'

// Print PDF → accessible PDF (PDF/UA-1). The PDF is re-tagged from scratch; the reviewer checks
// text styles and picture descriptions, then runs PAC on the download as the final check.

type Built = { pdf: Uint8Array; review: ReviewItem[]; stats: Record<string, number>; fileName: string; gate: ExportGate; client: string }

type UaSnap = {
  a: UaAnalysis
  styles: UaStyle[]
  meta: UaAnalysis['meta']
  pdf: Picked
  cover?: Picked
  altDocx?: Picked
  plates?: Picked
  extras: Picked[]
  alt: Record<string, string>
  decorative: Record<string, boolean>
  spec: Record<string, { alt: string; longDesc?: string; decorative?: boolean }>
  ai: Record<string, { alt: string; longDesc?: string; approved?: boolean; decorative?: boolean }>
}

type UaEdit = {
  meta?: UaAnalysis['meta']
  styles: UaStyle[]
  alt: Record<string, string>
  decorative: Record<string, boolean>
  ai: UaSnap['ai']
  ignored: Set<string>
  result?: Built
}

export function PdfUaFlow({ launch, onBackToAdd, restore }: { launch?: FlowLaunch; onBackToAdd?: () => void; restore?: { session: SavedSession; files: Map<string, Uint8Array> } }) {
  const [step, setStep] = useState<0 | 1 | 2>(1)
  const [rulesOpen, setRulesOpen] = useState(false)
  const pending = useRef<UaSnap | undefined>(undefined)
  const seenLaunch = useRef(0)
  const seenRestore = useRef('')
  const holdSave = useRef(false)
  const bookGen = useRef(0)
  const saveWarn = useRef(false)
  const saveTimer = useRef(0)
  const [savedAt, setSavedAt] = useState<string>()
  const [saveTick, setSaveTick] = useState(0)
  const [timerKey, setTimerKey] = useState(0)
  const [houseSpec, setHouseSpec] = useState<Spec>()
  const [pdf, setPdf] = useState<Picked>()
  const [cover, setCover] = useState<Picked>()
  const [altDocx, setAltDocx] = useState<Picked>()
  const [extras, setExtras] = useState<Picked[]>([])
  const [plates, setPlates] = useState<Picked | undefined>()
  const jobCtrl = useJob()
  const busy = jobCtrl.job.active ? jobCtrl.job.title : undefined
  const [error, setError] = useState<string>()
  const [a, setA] = useState<UaAnalysis>()
  const [styles, setStyles] = useState<UaStyle[]>([])
  const [meta, setMeta] = useState<UaAnalysis['meta']>()
  const [alt, setAlt] = useState<Record<string, string>>({})
  const [decorative, setDecorative] = useState<Record<string, boolean>>({})
  const [spec, setSpec] = useState<Record<string, { alt: string; longDesc?: string; decorative?: boolean }>>({})
  const [ai, setAi] = useState<Record<string, { alt: string; longDesc?: string; approved?: boolean; decorative?: boolean }>>({})
  const [ignoredIds, setIgnoredIds] = useState<Set<string>>(() => new Set())
  const [jumpToId, setJumpToId] = useState<{ id: string; seq: number }>()
  const [decideReq, setDecideReq] = useState(0)
  const [crop, setCrop] = useState(true)
  const [result, setResult] = useState<Built>()
  const [verapdf, setVerapdf] = useState<VerapdfResult | null | undefined>(undefined)
  const [notice, setNotice] = useState<string>()
  const [stale, setStale] = useState(false)
  const rn = useReviewNotes()
  const [instruction, setInstruction] = useState<AppliedInstruction>()
  const undo = useUndo<UaEdit>()
  const burst = useRef<{ label: string; at: number } | undefined>(undefined)
  // One burst of typing is a single undo step, so a word does not fill the stack.
  const pushUndo = (label: string) => {
    const now = Date.now()
    if (burst.current?.label === label && now - burst.current.at < 1500) {
      burst.current = { label, at: now }
      return
    }
    burst.current = { label, at: now }
    undo.push(label, { meta, styles, alt, decorative, ai, ignored: ignoredIds, result })
  }
  const onUndo = () => {
    const entry = undo.undo()
    if (!entry) return
    burst.current = undefined
    const s = entry.state
    setMeta(s.meta)
    setStyles(s.styles)
    setAlt(s.alt)
    setDecorative(s.decorative)
    setAi(s.ai)
    setIgnoredIds(new Set(s.ignored))
    setResult(s.result)
    setVerapdf(undefined)
    setNotice('Undid: ' + entry.label)
    setStale(true)
  }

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

  const onAnalyse = (src?: { pdf?: Picked; cover?: Picked; altDocx?: Picked; plates?: Picked; extras?: Picked[] }) => {
    const pdfNow = src && 'pdf' in src ? src.pdf : pdf
    const coverNow = src && 'cover' in src ? src.cover : cover
    const altDocxNow = src && 'altDocx' in src ? src.altDocx : altDocx
    const platesNow = src && 'plates' in src ? src.plates : plates
    const extrasNow = src && 'extras' in src ? src.extras ?? [] : extras
    if (!pdfNow) return Promise.resolve(undefined)
    return run('Reading the print pages', async ({ update, check }) => {
      const { pdfjs } = await import('./pdf.ts')
      check()
      const { analyzeUa } = await import('../engine/pdfua/index.ts')
      check()
      const inputs = {
        main: pdfNow.data,
        plates: platesNow?.data,
        extras: extrasNow.map((x) => x.data),
        cover: coverNow ? { data: coverNow.data, png: /\.png$/i.test(coverNow.name) } : undefined,
        altDocx: altDocxNow?.data,
      }
      const r = await analyzeUa(pdfjs, browserRaster, inputs, (done, total, stage) => {
        check()
        const name = stage ?? 'Reading the print pages'
        update({
          step: 1,
          totalSteps: 3,
          title: name,
          detail: total ? `Page ${done} of ${total}` : undefined,
          done: total ? done : undefined,
          total: total || undefined,
        })
      })
      check()
      const clientName = chosenClient()
      const saved = remember<Record<string, UaRole>>('uaprofile', clientName)
      const stylesNow = r.styles.map((s) => (saved?.[s.key] ? { ...s, role: saved[s.key], reason: 'from saved publisher profile' } : s))
      setStyles(stylesNow)
      setNotice(saved ? `Applied the saved settings for “${clientName}”.` : undefined)
      setMeta(r.meta)
      const altNow = Object.fromEntries(r.figures.map((f) => [f.key, f.alt]))
      setAlt(altNow)
      setDecorative({})
      setIgnoredIds(new Set())
      setSpec({})
      setAi({})
      rn.clear()
      setA(r)
      setResult(undefined)
      setVerapdf(undefined)
      pending.current = { a: r, styles: stylesNow, meta: r.meta, pdf: pdfNow, cover: coverNow, altDocx: altDocxNow, plates: platesNow, extras: extrasNow, alt: altNow, decorative: {}, spec: {}, ai: {} }
      return true
    }, { step: 1, totalSteps: 3 })
  }

  type Over = { meta?: UaAnalysis['meta']; alt?: Record<string, string>; decorative?: Record<string, boolean>; ai?: typeof ai; styles?: UaStyle[] }
  const onBuild = (over?: Over, then?: 1 | 2) => {
    const snap = pending.current
    pending.current = undefined
    const analysed = snap?.a ?? a
    const stylesNow = over?.styles ?? snap?.styles ?? styles
    const pdfNow = snap?.pdf ?? pdf
    const metaSnap = snap?.meta
    const altSnap = snap?.alt
    const decorativeSnap = snap?.decorative
    const aiSnap = snap?.ai
    const specFromState = spec
    const specSnap = snap?.spec
    return run('Tagging the PDF', async ({ update, check }) => {
      const a = analysed
      const styles = stylesNow
      const pdf = pdfNow
      const spec = specSnap ?? specFromState
      const metaNow = over?.meta ?? metaSnap ?? meta!
      const altNow = over?.alt ?? altSnap ?? alt
      const decorativeNow = over?.decorative ?? decorativeSnap ?? decorative
      const aiNow = over?.ai ?? aiSnap ?? ai
      const { buildUa } = await import('../engine/pdfua/index.ts')
      check()
      const { openSpec } = await import('../engine/spec/session.ts')
      check()
      const { uaOptionsFrom } = await import('../engine/pdfua/structure.ts')
      check()
      // the client's layers, then the Accessible PDF defaults, give the options (heading level, bookmarks, logos, links)
      const book = metaNow.isbn || metaNow.title
      const instructionNow = instruction ?? loadApplied(book)
      const clientName = chosenClient()
      const uaSpec = await openSpec({ client: clientName, series: '', book, kind: 'accessible-pdf', ...(instructionNow ? { instruction: instructionNow } : {}) })
      check()
      // the instruction's directives that have a setting here (caption_style); the rest are in REVIEW_NOTES as hints
      const captionStyle = instructionNow && knobsOf(instructionNow.compiled).captionStyle
      const options = { ...uaOptionsFrom(uaSpec.resolved.settings), ...(captionStyle ? { captionStyle } : {}) }
      rn.add(conflictNotes(uaSpec.resolved))
      if (instructionNow) rn.add(instructionNotes({ compiled: instructionNow.compiled, refused: instructionNow.refused, resolved: uaSpec.resolved }))
      const built = await buildUa(a!, {
        styles, meta: metaNow, alt: altNow, spec, ai: aiNow, decorative: decorativeNow, cropToTrim: crop, sourceName: pdf!.name, options,
        onProgress: (done, total, stage) => {
          check()
          const name = stage ?? 'Tagging the PDF'
          update({
            step: 2,
            totalSteps: 3,
            title: name,
            detail: total ? `Page ${done} of ${total}` : undefined,
            done: total ? done : undefined,
            total: total || undefined,
          })
        },
      })
      check()
      // VAL-001: the Matterhorn checks run again on the written file before any download
      const { checkUa } = await import('../engine/pdfua/check.ts')
      check()
      update({ step: 3, totalSteps: 3, title: 'Checking the PDF', detail: undefined, done: undefined, total: undefined })
      const checked = await checkUa(built.pdf)
      check()
      let vp: VerapdfResult | null = null
      try {
        vp = await runVerapdf(built.pdf)
      } catch {
        vp = null
      }
      check()
      setVerapdf(vp)
      setResult({ ...built, gate: collectPdfGate(checked, built.review, vp), client: clientName })
      setStale(false)
      if (clientName) remember('uaprofile', clientName, Object.fromEntries(styles.map((s) => [s.key, s.role])))
      if (then === 2) setStep(2)
    }, { step: 2, totalSteps: 3 })
  }

  const pickExtras = async (files: FileList | null) =>
    setExtras(await Promise.all([...(files ?? [])].map(async (f) => ({ name: f.name, data: new Uint8Array(await f.arrayBuffer()) }))))
  const setRole = (key: string, role: UaRole) => (pushUndo('Changed heading'), setStyles((s) => s.map((x) => (x.key === key ? { ...x, role } : x))))
  const set = (k: keyof UaAnalysis['meta'], v: string) => (pushUndo('Changed book details'), setMeta({ ...meta!, [k]: v }))
  const loadSheet = (file: File) =>
    run('Reading the picture sheet…', async () => {
      if (!a) return
      const { pictures } = readRequirements(file.name, new Uint8Array(await file.arrayBuffer()))
      if (!pictures?.length) {
        setNotice('That file has no picture-description sheet. It needs a file-name column and an alt-text column.')
        return
      }
      const matched = specForFigures(a.figures.map((f) => ({ key: f.key, caption: f.caption })), pictures)
      setSpec(matched)
      const n = Object.keys(matched).length
      setNotice(`Loaded ${pictures.length} picture description${pictures.length === 1 ? '' : 's'}. ${n} match a caption on this PDF. A typed description still wins.`)
    })

  // picture drafting uses the same switch as the online fix. A saved key does not turn it on.
  useHouseSettings()
  const visionOn = settings().cloudFix
  /** asks the vision model for the pictures given; nothing is set here. With the switch off, no request is made. */
  const draftNext = async (keys: string[], ctx?: RunCtx) => {
    const r = await draftUaPictures(a!.figures, keys, meta?.lang || 'en', (done, total) => {
      ctx?.check()
      ctx?.update({ detail: `Picture ${done} of ${total}`, done, total })
    })
    ctx?.check()
    if (!r.ok) return r
    const next = { ...ai }
    for (const d of r.drafted) if (d.alt || d.longDesc || d.decorative) next[d.id] = { alt: d.alt, longDesc: d.longDesc, decorative: d.decorative, approved: false }
    return { ok: true as const, next, drafted: r.drafted }
  }
  const draftFigures = (keys: string[]) => {
    if (!visionOn) {
      setNotice('Turn on the optional online helper in Settings to draft picture words.')
      return
    }
    if (keys.length === 0) {
      setNotice('Every picture already has picture words.')
      return
    }
    return run(keys.length === 1 ? 'Drafting a description' : 'Drafting picture descriptions', async (ctx) => {
      if (!a) return
      const r = await draftNext(keys, ctx)
      ctx.check()
      if (!r.ok) {
        setNotice(r.reason === 'off' ? 'Turn on the optional online helper in Settings to draft picture words.' : 'Those pictures have no preview to send to the vision model.')
        return
      }
      setAi(r.next)
      const failed = r.drafted.filter((d) => d.error)
      setNotice(failed[0]?.error ?? `Drafted ${r.drafted.filter((d) => d.alt || d.decorative).length} description(s). Approve each one before it is treated as final. A chart’s long description is added to the PDF description.`)
    })
  }

  const pageOf = (page: number) => a?.book.numbers[page] ?? `PDF page ${page + 1}`
  const figNeed = (f: UaAnalysis['figures'][number], why: string): Need => ({ id: 'alt:' + f.key, label: `Picture on page ${pageOf(f.page)}: ${why}`, group: 'picture', kind: 'choice', target: targetId('alt:' + f.key), where: `page ${pageOf(f.page)}` })
  const noAlt = 'no description yet'
  const unapproved = 'AI description not approved yet'
  const todoFigs = a ? a.figures.filter((f) => !decorative[f.key] && !alt[f.key]?.trim()) : []
  const pendingFigs = a ? a.figures.filter((f) => ai[f.key] && !ai[f.key].approved && !todoFigs.includes(f)) : []
  const buildNeeds: Need[] = meta
    ? [
        ...(!meta.title.trim() ? [{ id: 'meta:title', label: 'The title is missing', group: 'book title', kind: 'choice' as const, target: 'ua-meta-title', where: 'Book details › Title' }] : []),
        ...(!meta.lang.trim() ? [{ id: 'meta:lang', label: 'The language is missing', group: 'language', kind: 'choice' as const, target: 'ua-meta-lang', where: 'Book details › Language' }] : []),
        ...todoFigs.map((f) => figNeed(f, noAlt)),
        ...pendingFigs.map((f) => figNeed(f, unapproved)),
      ]
    : []
  /** Fix with AI: a missing title takes the file name and a missing language the one the text is in (or English); the vision model describes the pictures
   *  without a description only when the online helper is on; every AI draft is approved. What cannot be decided is written as left. */
  const fixBuild = (): Promise<{ notes: DecisionNote[]; over: Over } | undefined> =>
    run('Deciding the open items', async (ctx) => {
      const notes: DecisionNote[] = []
      let m = meta!
      if (!m.title.trim()) {
        const t = pdf!.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim()
        m = { ...m, title: t }
        notes.push({ step: 'Build', item: 'The title is missing', chosen: `Used the file name: “${t}”`, how: 'guess', where: 'Book details › Title' })
      }
      if (!m.lang.trim()) {
        const l = a!.book.meta.language || 'en'
        m = { ...m, lang: l }
        notes.push({ step: 'Build', item: 'The language is missing', chosen: `Set to “${l}”${a!.book.meta.language ? ', the language the text is in' : ', the default'}`, how: 'guess', where: 'Book details › Language' })
      }
      let next = { ...ai }
      if (visionOn && todoFigs.length) {
        const r = await draftNext(todoFigs.map((f) => f.key), ctx)
        ctx.check()
        if (r.ok) {
          next = r.next
          const failed = r.drafted.find((d) => d.error)
          if (failed) setNotice(failed.error)
        }
      }
      const altNow = { ...alt }
      const decNow = { ...decorative }
      for (const f of [...todoFigs, ...pendingFigs]) {
        const d = next[f.key]
        const need = figNeed(f, todoFigs.includes(f) ? noAlt : unapproved)
        if (d && (d.decorative || d.alt?.trim())) {
          if (d.decorative) decNow[f.key] = true
          else altNow[f.key] = d.alt
          next[f.key] = { ...d, approved: true }
          notes.push({ step: 'Build', item: need.label, chosen: d.decorative ? 'The picture AI marked it decorative; accepted without a person reading it.' : `The picture AI wrote “${d.alt}”; accepted without a person reading it.`, how: 'ai', where: need.where })
        } else notes.push({ ...leftNote('Build', need), chosen: 'The picture AI gave no description. Left without one.' })
      }
      setMeta(m)
      setAlt(altNow)
      setDecorative(decNow)
      setAi(next)
      return { notes, over: { meta: m, alt: altNow, decorative: decNow, ai: next } }
    })
  const leftNow = (): DecisionNote[] => [
    ...buildNeeds.map((n) => leftNote('Build', n)),
  ]
  const notesText = (o?: GateOverride) =>
    reviewNotes({ file: result!.fileName, kind: 'Accessible PDF', notes: withLeft(rn.notes, leftNow()), missing: [...(meta?.title.trim() ? [] : ['Title: not given.']), ...(meta?.lang.trim() ? [] : ['Language: not given.'])], gate: result!.gate, override: o })
  /** Fix with AI on the finished PDF: decide what can be decided, then tag the PDF again */
  const onFixAction = (action: FixAction) => {
    if (action.type === 'ignore') {
      pushUndo('Kept as it is')
      setIgnoredIds((s) => new Set(s).add(action.item.id))
      setNotice('Kept as it is.')
      return
    }
    if (action.type === 'join-word' || action.type === 'strip-soft-hyphen' || action.type === 'set-first-line') {
      setNotice('Split words, hidden dashes and first-line indents are fixed on the e-book pages. This PDF keeps the printed line. Use Skip / Keep as is if it can stay.')
      return
    }
    if (action.type === 'set-book-detail') {
      if (!meta) return
      const field = action.field
      if (field === 'isbn' || field === 'eisbn') {
        const v = validateEisbnInput(action.value)
        if (!v.valid) {
          setNotice(v.message)
          return
        }
        const next = { ...meta, isbn: action.value.trim() }
        pushUndo('Changed book details')
        setMeta(next)
        setNotice('Book details saved. Updating the check…')
        void onBuild({ meta: next })
        return
      }
      const value = action.value.trim()
      if (!value) {
        setNotice('Type the new text, then press Save.')
        return
      }
      const key = field === 'author' || field === 'authors' ? 'author' : field === 'language' || field === 'lang' ? 'lang' : 'title'
      const next = { ...meta, [key]: value }
      pushUndo('Changed book details')
      setMeta(next)
      setNotice('Book details saved. Updating the check…')
      void onBuild({ meta: next })
      return
    }
    if (action.type === 'set-heading' || action.type === 'set-section-type') {
      const plain = action.type === 'set-heading'
        ? action.role
        : action.sectionType === 'chapter' || action.sectionType === 'title'
          ? 'Chapter title'
          : action.sectionType === 'other'
            ? 'Normal text'
            : 'Sub-heading'
      const role = headingRoleFor('ua', plain)
      const key = matchStyleKey(action.item, styles)
      if (!key || !(UA_ROLES as readonly string[]).includes(role)) {
        setNotice('This card does not name a style. Set it in the Text styles list under this check.')
        return
      }
      const next = styles.map((s) => (s.key === key ? { ...s, role: role as UaRole } : s))
      pushUndo(action.type === 'set-heading' ? 'Changed heading' : 'Changed section type')
      setStyles(next)
      setNotice(`“${key}” is now ${plain}. Updating the check…`)
      void onBuild({ styles: next })
      return
    }
    const src = String(action.item.payload?.src ?? action.item.preview?.imgSrc ?? '')
    const figs = a?.figures ?? []
    const page = action.item.preview?.page
    const todo = figs.filter((f) => !decorative[f.key] && !alt[f.key]?.trim())
    const fig = figs.find((f) => samePicture(f.key, src) || (!!src && f.caption.includes(src)))
      ?? (page ? figs.find((f) => String(a!.book.numbers[f.page] ?? f.page + 1) === page) : undefined)
      ?? (todo.length === 1 ? todo[0] : undefined)
    if (!fig) {
      setNotice('That picture is not in this book. Open All pictures under this check.')
      return
    }
    if (action.type === 'mark-decorative') {
      const next = { ...decorative, [fig.key]: true }
      pushUndo('Marked picture as decoration')
      setDecorative(next)
      setNotice('Marked as decoration. Updating the check…')
      void onBuild({ decorative: next })
      return
    }
    if (!action.text.trim()) {
      setNotice('Type what the picture shows, or choose Decoration (skip).')
      return
    }
    const next = { ...alt, [fig.key]: action.text.trim() }
    pushUndo('Changed picture words')
    setAlt(next)
    setNotice('Picture words saved. Updating the check…')
    void onBuild({ alt: next })
  }
  const fixAll = async () => {
    const f = await fixBuild()
    if (!f) return
    rn.add(f.notes)
    await onBuild(f.over)
  }

  const ready = !!result
  const onGo = (i: 0 | 1 | 2) => {
    if (i === 0) {
      onBackToAdd?.()
      return
    }
    if (i === 2 && !result) {
      void onBuild(undefined, 2)
      return
    }
    setStep(i)
  }
  const kick = useRef<(src: { pdf: Picked; cover?: Picked; altDocx?: Picked; plates?: Picked; extras: Picked[] }) => Promise<void>>(async () => {})
  kick.current = async (src) => {
    const ok = await onAnalyse(src)
    if (ok) await onBuild()
  }
  const timer = useBookTimer({ active: step === 1 && !!result, bookKey: timerKey })
  const draft = useRef<() => { session: SavedSession; files: Map<string, Uint8Array> } | null>(() => null)
  draft.current = () => {
    if (!pdf || !bookGen.current || bookGen.current !== bookGeneration()) return null
    const items: { name: string; role: FileRole; data: Uint8Array }[] = [{ name: pdf.name, role: 'pdf', data: pdf.data }]
    if (cover) items.push({ name: cover.name, role: 'cover', data: cover.data })
    if (plates) items.push({ name: plates.name, role: 'plates', data: plates.data })
    if (altDocx) items.push({ name: altDocx.name, role: 'pictureWords', data: altDocx.data })
    for (const extra of extras) items.push({ name: extra.name, role: 'extra', data: extra.data })
    const choice = jobChoice()
    const bundle = collectInputs(items)
    const session: SavedSession = {
      version: 1,
      savedAt: new Date().toISOString(),
      route: 'pdfua',
      step,
      title: meta?.title.trim() || pdf.name || 'Untitled book',
      client: choice?.client ?? '',
      output: choice?.output ?? 'accessible-pdf',
      clientWritesAlt: choice?.clientWritesAlt ?? false,
      fileMeta: bundle.fileMeta,
      edits: {
        meta, styles, alt, decorative, spec, ai, crop,
        undo: undo.entries.map((e) => ({
          label: e.label,
          at: e.at,
          state: { meta: e.state.meta, styles: e.state.styles, alt: e.state.alt, decorative: e.state.decorative, ai: e.state.ai, ignored: [...e.state.ignored] },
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
    if (isPlain(edits.meta)) setMeta(edits.meta as unknown as UaAnalysis['meta'])
    if (Array.isArray(edits.styles)) setStyles(edits.styles as UaStyle[])
    if (isPlain(edits.alt)) setAlt(edits.alt as Record<string, string>)
    if (isPlain(edits.decorative)) setDecorative(edits.decorative as Record<string, boolean>)
    if (isPlain(edits.spec)) setSpec(edits.spec as Record<string, { alt: string; longDesc?: string; decorative?: boolean }>)
    if (isPlain(edits.ai)) setAi(edits.ai as UaSnap['ai'])
    if (typeof edits.crop === 'boolean') setCrop(edits.crop)
    setIgnoredIds(new Set(session.ignoredIds))
    rn.clear()
    rn.add(session.notes)
    undo.clear()
    if (Array.isArray(edits.undo)) {
      for (const entry of edits.undo) {
        if (!isPlain(entry) || typeof entry.label !== 'string' || !isPlain(entry.state)) continue
        const state = entry.state as { meta?: UaAnalysis['meta']; styles?: UaStyle[]; alt?: Record<string, string>; decorative?: Record<string, boolean>; ai?: UaSnap['ai']; ignored?: unknown }
        undo.push(entry.label, {
          meta: state.meta,
          styles: state.styles ?? [],
          alt: state.alt ?? {},
          decorative: state.decorative ?? {},
          ai: state.ai ?? {},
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
    setStale(false)
    const pdfNow = launchFile(launch.items, 'pdf')
    const coverNow = launchFile(launch.items, 'cover')
    const platesNow = launchFile(launch.items, 'plates')
    const words = launchFile(launch.items, 'pictureWords')
    const altNow = words && /\.docx$/i.test(words.name) ? words : undefined
    const extrasNow = launchFiles(launch.items, 'extra')
    setPdf(pdfNow)
    setCover(coverNow)
    setPlates(platesNow)
    setAltDocx(altNow)
    setExtras(extrasNow)
    setA(undefined)
    setMeta(undefined)
    setResult(undefined)
    setVerapdf(undefined)
    setError(undefined)
    setNotice(undefined)
    setIgnoredIds(new Set())
    setStep(1)
    setRulesOpen(false)
    if (pdfNow) void kick.current({ pdf: pdfNow, cover: coverNow, altDocx: altNow, plates: platesNow, extras: extrasNow })
  }, [launch])
  useEffect(() => {
    if (!restore || restore.session.route !== 'pdfua') return
    const token = restore.session.savedAt
    if (seenRestore.current === token) return
    seenRestore.current = token
    holdSave.current = true
    bookGen.current = beginBook()
    setTimerKey((k) => k + 1)
    undo.clear()
    burst.current = undefined
    const pdfNow = filesForRole(restore.session, restore.files, 'pdf')[0]
    const coverNow = filesForRole(restore.session, restore.files, 'cover')[0]
    const platesNow = filesForRole(restore.session, restore.files, 'plates')[0]
    const words = filesForRole(restore.session, restore.files, 'pictureWords')[0]
    const altNow = words && /\.docx$/i.test(words.name) ? words : undefined
    const extrasNow = filesForRole(restore.session, restore.files, 'extra')
    const missing = restore.session.fileMeta.some((m) => !restore.files.has(m.id))
    setPdf(pdfNow)
    setCover(coverNow)
    setPlates(platesNow)
    setAltDocx(altNow)
    setExtras(extrasNow)
    setA(undefined)
    setMeta(undefined)
    setResult(undefined)
    setVerapdf(undefined)
    setError(undefined)
    setStale(true)
    setIgnoredIds(new Set())
    setStep(restore.session.step)
    setRulesOpen(false)
    setSavedAt(restore.session.savedAt)
    const session = restore.session
    void (async () => {
      try {
        if (pdfNow) await kick.current({ pdf: pdfNow, cover: coverNow, altDocx: altNow, plates: platesNow, extras: extrasNow })
      } catch {
        setNotice('The book could not be read again. Your saved edits are still here.')
      }
      if (seenRestore.current !== token) return
      applySaved(session)
      setNotice(missing || !pdfNow ? 'The saved book file is not in this browser. Add it again. Your edits are still here.' : 'Restored your saved edits. The check will catch up when you go on.')
      holdSave.current = false
      setSaveTick((n) => n + 1)
    })()
  }, [restore])
  useEffect(() => {
    if (holdSave.current || !pdf || !bookGen.current || bookGen.current !== bookGeneration()) return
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
  }, [step, timer.pausedByUser, pdf, cover, plates, altDocx, extras, meta, styles, alt, decorative, spec, ai, crop, ignoredIds, rn.notes, undo.entries, saveTick])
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
  const step2Items = step === 1 && result
    ? buildFixItems({
        sections: buildPdfQc({ review: result.review, left: leftNow() }),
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
        onSaveClose={pdf ? onSaveClose : undefined}
      />
      <Status busy={showInlineProgress ? undefined : busy} error={error} notice={notice} progress={jobProgress} step={jobStep} detail={jobCtrl.job.detail} onCancel={jobCtrl.job.canCancel ? onCancelJob : undefined} />
      {a && <PublisherSuggestion texts={[a.book.meta.publisher, ...(a.book.imprintPage === undefined ? [] : a.book.pages[a.book.imprintPage]?.lines.filter((l) => l.imprint).map((l) => l.text) ?? [])]} onConfirm={() => setStale(true)} />}

      {step === 1 && (
        <section className="card">
          <h2>2. Check and fix</h2>
          <p className="muted">
            Makes your print PDF easy for screen readers to read aloud in order, with chapter bookmarks, picture words, and hidden decorations.
          </p>
          {result ? (
            <>
              <VerapdfBox result={verapdf} />
              <ReviewBoard pdf={{ stats: result.stats, review: result.review, left: leftNow(), pdfData: result.pdf, totalPages: a?.book.pages.length, pageLabels: a?.book.numbers, figures: a?.figures.map((f) => ({ key: f.key, page: f.page, box: f.box })) }} ignoredIds={ignoredIds} onFixAction={onFixAction} jumpToId={jumpToId} onOpenDecide={() => setDecideReq((n) => n + 1)} />
            </>
          ) : busy ? (
            <ProgressCard title={jobCtrl.job.title} detail={jobCtrl.job.detail} step={jobCtrl.job.step} totalSteps={jobCtrl.job.totalSteps} done={jobCtrl.job.done} total={jobCtrl.job.total} onCancel={jobCtrl.job.canCancel ? onCancelJob : undefined} />
          ) : (
            <p className="muted">Add a book on step 1. The check will show up here.</p>
          )}
        <Help title="What are these files for?">
          <ul>
            <li><strong>Print PDF</strong> — the book to make accessible.</li>
            <li><strong>Cover image</strong> — added as page 1, as publishers deliver it.</li>
            <li><strong>Picture words (Word)</strong> — descriptions of the pictures, if someone wrote them; they are matched to the pictures by label (“Abb. 3”) or order.</li>
            <li><strong>Plates</strong> — the plate section when it is a PDF of its own: it is added after the book, tagged with it and gets a “Plate” bookmark.</li>
            <li><strong>Extra PDFs</strong> — plates or inserts printed separately, appended at the end.</li>
          </ul>
          {settings().cloudFix
            ? 'Optional online helper is ON (see Settings): text or pictures are sent online only when you ask for a suggestion.'
            : 'Everything stays on this computer.'}{' '}
          Open the downloaded PDF in your accessibility checker for a final sign-off.
        </Help>
        </section>
      )}

      {step === 1 && a && meta && (
        <details className="flow-fold bulk-drawer">
          <summary>Edit all book details {(!meta.title.trim() || !meta.lang.trim()) ? <span className="count-pill warn">{(!meta.title.trim() ? 1 : 0) + (!meta.lang.trim() ? 1 : 0)} to fill</span> : <span className="count-pill ok">complete</span>}</summary>
          <section className="card">
            <h2>Book details</h2>
            <p className="muted">Pre-filled from the title pages. The title is shown in the reader’s window bar; the language tells screen readers how to pronounce the text.</p>
            <div className="form">
              {(
                [
                  ['title', 'Title'],
                  ['author', 'Author(s)'],
                  ['lang', 'Language', 'e.g. en, de, en-GB'],
                  ['subject', 'Subject'],
                  ['keywords', 'Keywords'],
                  ['isbn', 'E-book ISBN', 'optional — added to the file name'],
                ] as [keyof UaAnalysis['meta'], string, string?][]
              ).map(([k, label, hint]) => (
                <label key={k} id={`ua-meta-${k}`} className={(k === 'title' || k === 'lang') && !meta[k] ? 'bad' : ''}>
                  <span>{label}</span>
                  <input value={meta[k]} placeholder={hint} onChange={(e) => set(k, e.target.value)} />
                </label>
              ))}
            </div>
            <label className="row small">
              <input type="checkbox" checked={crop} onChange={(e) => setCrop(e.target.checked)} /> Hide the printer’s marks (crop pages to the trimmed size)
            </label>
          </section>
        </details>
      )}

      {step === 1 && a && meta && (
        <PublisherRules>
          <div className="rules-drawer bulk-drawer">
            <button type="button" className="ghost" onClick={() => setRulesOpen((v) => !v)}>Change publisher rules</button>
            {rulesOpen && (
              <SpecStep
                ctx={{ client: chosenClient(), series: '', book: meta.isbn || meta.title, kind: 'accessible-pdf' }}
                spec={houseSpec}
                onSpec={setHouseSpec}
                onDecided={() => (setRulesOpen(false), onBuild())}
                onBack={() => setRulesOpen(false)}
                onNotes={rn.add}
              />
            )}
          </div>
        </PublisherRules>
      )}

      {step === 1 && a && (
        <details className="flow-fold">
          <summary>Text styles <span className="count-pill">{styles.length} styles</span></summary>
          <section className="card">
            <h2>Text styles</h2>
            <p className="muted">
              Each font and size in the PDF and the tag it gets. Headings define the bookmarks and the document outline; decoration is skipped by screen readers.
              Choices are remembered for this publisher.
            </p>
            <div className="table-wrap">
              <table className="styles">
                <thead>
                  <tr>
                    <th>Font and size</th>
                    <th>Lines</th>
                    <th>Example</th>
                    <th>Tag</th>
                  </tr>
                </thead>
                <tbody>
                  {styles.map((s) => (
                    <tr key={s.key}>
                      <td>
                        <code>{s.key}</code>
                        <div className="why">{s.reason}</div>
                      </td>
                      <td className="num">{s.count}</td>
                      <td className="sample">{s.samples[0]}</td>
                      <td>
                        <select value={s.role} onChange={(e) => setRole(s.key, e.target.value as UaRole)}>
                          {UA_ROLES.map((r) => (
                            <option key={r} value={r}>
                              {UA_ROLE_HELP[r]}
                            </option>
                          ))}
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </details>
      )}

      {step === 1 && a && (
        <details className="flow-fold bulk-drawer">
          <summary>All pictures ({a.figures.length}) {todoFigs.length > 0 && <span className="count-pill warn">{todoFigs.length} need words</span>}</summary>
          <Figures
            a={a}
            alt={alt}
            setAlt={(next) => (pushUndo('Changed picture words'), setAlt(next))}
            decorative={decorative}
            setDecorative={(next) => (pushUndo(Object.keys(next).some((k) => next[k] && !decorative[k]) ? 'Marked picture as decoration' : 'Changed picture decoration'), setDecorative(next))}
            ai={ai}
            busy={!!busy}
            visionOn={visionOn}
            onDraft={() => draftFigures(a.figures.filter((f) => !decorative[f.key] && !alt[f.key]?.trim()).map((f) => f.key))}
            onDraftOne={(key) => draftFigures([key])}
            onAccept={(key) => {
              const d = ai[key]
              if (!d) return
              pushUndo(d.decorative ? 'Marked picture as decoration' : 'Changed picture words')
              if (d.decorative) setDecorative({ ...decorative, [key]: true })
              else if (d.alt) setAlt({ ...alt, [key]: d.alt })
              setAi({ ...ai, [key]: { ...d, approved: true } })
            }}
            onSheet={(file) => loadSheet(file)}
          />
        </details>
      )}

      {step === 1 && a && meta && (
        <InstructionCard book={meta.isbn || meta.title} pages={a.book.pages.length} actor={actorName()} applied={instruction ?? loadApplied(meta.isbn || meta.title)} onApplied={setInstruction} />
      )}

      {step === 1 && a && meta && (
        <section className="card">
          <h2>Build</h2>
          <StepNav onNext={() => onBuild()} next={result ? 'Rebuild accessible PDF' : 'Build accessible PDF'} nextDisabled={!!busy} {...rn.choices('Build', buildNeeds, fixBuild, (over) => onBuild(over))} />
        </section>
      )}

      {step === 1 && result && (
        <div className="stepnav-download">
          <StepNav
            onNext={() => (stale || !result ? onBuild(undefined, 2) : setStep(2))}
            next="Next: Download"
            nextDisabled={!!busy}
            openRequest={decideReq}
            onGoTo={onStep2GoTo}
            onQuickAction={onStep2QuickAction}
            onMyself={() => { if (step2Needs[0]) onStep2GoTo(step2Needs[0]); setTimeout(() => highlightNeeds(step2Needs), 0) }}
            {...rn.choices('Check and fix', step2Needs, async () => { await fixAll(); return { notes: [], over: true } }, (fixed) => (fixed ? setStep(2) : stale || !result ? onBuild(undefined, 2) : setStep(2)))}
          />
        </div>
      )}

      {step === 2 && result && <UaResult result={result} verapdf={verapdf} notes={notesText} onFix={fixAll} onBackToFix={() => setStep(1)} busy={!!busy} stale={stale} editSeconds={timer.elapsedSec} onRebuild={() => void onBuild()} summary={<ReviewSummary defaultOpen={false} notes={withLeft(rn.notes, leftNow())} build={{ file: result.fileName, kind: 'PDF' }} />} />}
    </div>
  )
}

function Figures({ a, alt, setAlt, decorative, setDecorative, ai, busy, visionOn, onDraft, onDraftOne, onAccept, onSheet }: {
  a: UaAnalysis
  alt: Record<string, string>
  setAlt: (x: Record<string, string>) => void
  decorative: Record<string, boolean>
  setDecorative: (x: Record<string, boolean>) => void
  ai: Record<string, { alt: string; longDesc?: string; approved?: boolean; decorative?: boolean }>
  busy: boolean
  visionOn: boolean
  onDraft: () => void
  onDraftOne: (key: string) => void
  onAccept: (key: string) => void
  onSheet: (file: File) => void
}) {
  const [filter, setFilter] = useState<'todo' | 'all'>('todo')
  const urls = useObjectUrls(useMemo(() => a.figures.filter((f) => f.thumb).map((f) => [f.key, f.thumb!] as [string, Uint8Array]), [a]))
  const todo = a.figures.filter((f) => !decorative[f.key] && !alt[f.key]?.trim())
  const shown = filter === 'todo' ? todo : a.figures
  const label = (page: number) => a.book.numbers[page] ?? `PDF page ${page + 1}`
  return (
    <section className="card">
      <h2>Pictures</h2>
      <p className="muted">
        Every useful picture and chart needs picture words so screen readers can describe it. {a.figures.length - todo.length} of {a.figures.length} were filled in from the Word file or marked as decoration
        {a.altUnused.length ? `; ${a.altUnused.length} description(s) from it matched no picture (listed below)` : ''}. A typed description wins over the spec sheet.
      </p>
      <label className="alt">
        <span>Picture descriptions (spec sheet)</span>
        <input type="file" accept=".xlsx,.xls,.csv" onChange={(e) => { const f = e.target.files?.[0]; if (f) onSheet(f); e.target.value = '' }} />
      </label>
            <div className="row">
        {visionOn ? (
          <button onClick={onDraft} disabled={!!busy}>Draft the missing descriptions</button>
        ) : (
          <p className="muted">The optional online helper is off. Switch it on in Settings to draft picture descriptions.</p>
        )}
        <label>
          <input type="radio" checked={filter === 'todo'} onChange={() => setFilter('todo')} /> Needs a description ({todo.length})
        </label>
        <label>
          <input type="radio" checked={filter === 'all'} onChange={() => setFilter('all')} /> All ({a.figures.length})
        </label>
      </div>
      <div className="images pics">
        {shown.map((f) => (
          <div key={f.key} id={targetId('alt:' + f.key)} className="img-row">
            {urls.get(f.key) ? <img src={urls.get(f.key)} alt="" loading="lazy" /> : <div className="muted small">no preview</div>}
            <div>
              <code>
                page {label(f.page)} · {f.vector ? 'chart / drawing' : 'image'}
              </code>
              {f.caption && <div className="why">Caption: {f.caption}</div>}
              {ai[f.key] && !ai[f.key].approved && (
                <div className="why">
                  {ai[f.key].decorative
                    ? 'Draft: decorative. Approving hides it from the reading order.'
                    : `Draft: ${ai[f.key].alt || '(empty)'}`}
                  {ai[f.key].longDesc ? ` Long description: ${ai[f.key].longDesc}` : ''}
                  {' '}
                  <button onClick={() => onAccept(f.key)} disabled={busy}>Approve</button>
                </div>
              )}
              <label>
                <input
                  type="checkbox"
                  checked={!!decorative[f.key]}
                  onChange={(e) => setDecorative({ ...decorative, [f.key]: e.target.checked })}
                />{' '}
                Decoration (skip)
              </label>
              <label className="alt">
                <span>Picture words</span>
                <textarea rows={2} disabled={!!decorative[f.key]} value={alt[f.key] ?? ''} onChange={(e) => setAlt({ ...alt, [f.key]: e.target.value })} />
              </label>
              {visionOn && <button className="ghost" onClick={() => onDraftOne(f.key)} disabled={busy}>Draft again</button>}
            </div>
          </div>
        ))}
      </div>
      {a.altUnused.length > 0 && (
        <details>
          <summary>Unmatched descriptions from the Word file</summary>
          <ul className="small">
            {a.altUnused.map((u, i) => (
              <li key={i}>
                {u.label && <strong>{u.label}: </strong>}
                {u.text}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  )
}

function UaResult({ result, verapdf, notes, onFix, onBackToFix, busy, summary, stale, onRebuild, editSeconds }: { result: Built; verapdf?: VerapdfResult | null; notes: (o?: GateOverride) => string; onFix: () => Promise<void>; onBackToFix: () => void; busy: boolean; summary: ReactNode; stale?: boolean; onRebuild?: () => void; editSeconds?: number }) {
  const openCount = result.gate.fixes.length + result.gate.checks.length
  return (
    <section className="card">
      <h2>3. Download</h2>
      {stale && onRebuild ? (
        <p className="note warnbox">
          Settings changed since this check. <button type="button" onClick={onRebuild}>Build and check again</button>
        </p>
      ) : null}
      <VerapdfBox result={stale ? undefined : verapdf} />
      <GatedDownload gate={stale ? undefined : result.gate} data={result.pdf} name={result.fileName} type="application/pdf" label={`Download ${result.fileName}`} notes={notes} onFix={onFix} onBackToFix={onBackToFix} busy={busy} clientWritesAlt={jobChoice()?.clientWritesAlt ?? settings().clientWritesAlt} editSeconds={editSeconds} ctx={{ client: result.client, book: result.fileName }} />
      {openCount > 0 && (
        <details className="flow-fold">
          <summary>Open issues summary ({openCount})</summary>
          <ul className="open-issues-list">
            {[...result.gate.fixes, ...result.gate.checks].map((issue, i) => {
              const card = plainCard(issue.msg)
              return (
                <li key={i} className={i < result.gate.fixes.length ? 'err' : 'warn'}>
                  <strong>{card.title}</strong>
                  {card.body && <span> — {card.body}</span>}
                </li>
              )
            })}
          </ul>
          <button type="button" onClick={onBackToFix}>Go back to Check &amp; fix</button>
        </details>
      )}
      {summary}
      <p className="muted small">Open the downloaded PDF in your accessibility checker for a final sign-off.</p>
    </section>
  )
}
