// "Page reader on this computer" on the Review step. The worker is made only when the person says go.
import { useEffect, useRef, useState } from 'react'
import { SIDE } from '../../engine/ai/detect-io.ts'
import { EGRET, PPV3 } from '../../engine/ai/models.ts'
import { askNativeVlmPage, detectNativePage, probeNativeDetector, probeNativeVlm, unloadNativeDetector, unloadNativeVlm } from '../../engine/ai/native.ts'
import type { FailStage, FromWorker, ToWorker } from '../../engine/ai/protocol.ts'
import type { PageDecision } from '../../engine/pdf/decision.ts'
import type { PageEvidence } from '../../engine/pdf/evidence.ts'
import { validate } from '../../engine/pdf/validate.ts'
import { withHeavyUiJob } from '../heavy-lock.ts'

const MAX_VLM_PAGES = 15

function lineTextOfEvidence(ev: PageEvidence): Map<string, string> {
  const m = new Map<string, string>()
  for (const b of ev.blocks) {
    if (b.kind !== 'text' || !b.lineIds?.length) continue
    const tokens = (b.text ?? '').trim().split(/\s+/).filter(Boolean)
    if (b.lineIds.length === 1 || tokens.length <= 1) {
      b.lineIds.forEach((id, i) => m.set(id, i === 0 ? (b.text ?? '') : ''))
      continue
    }
    const n = b.lineIds.length
    b.lineIds.forEach((id, i) => {
      const start = Math.floor((i * tokens.length) / n)
      const end = Math.floor(((i + 1) * tokens.length) / n)
      m.set(id, tokens.slice(start, end).join(' '))
    })
  }
  return m
}

const mb = (n: number) => Math.round(n / 1e6)

const WHY: Record<FailStage, string> = {
  runtime: 'the helper program could not be loaded',
  download: 'the download did not finish',
  hash: 'the downloaded file did not match what was expected',
  init: 'this computer could not run it',
  space: 'there is not enough free space or memory',
}

type State =
  | { s: 'idle' }
  | { s: 'download'; loaded: number; total: number }
  | { s: 'ready' }
  | { s: 'read'; page: number; of: number; fast?: boolean }
  | { s: 'failed'; why: FailStage }

/** `pages` is how the page reader reads a book: the pages to read, and a way to draw one. Without it the card only gets the reader ready. */
export default function PageReaderCard({ pages, hardPages, onBoxes, onDone, onVlmDecisions, onCancel }: {
  pages?: { list: number[]; bitmap: (n: number) => Promise<{ img: ImageBitmap; ptPerPx: number }> }
  hardPages?: { list: number[]; evOf: (n: number) => PageEvidence | undefined; pngOf: (n: number) => Promise<string> }
  onBoxes?: (page: number, boxes: Extract<FromWorker, { t: 'boxes' }>['boxes']) => void
  /** every page was read, with the tier the worker used */
  onDone?: (tier: 'egret' | 'ppv3') => void
  onVlmDecisions?: (decisions: PageDecision[]) => void
  onCancel?: () => void
}) {
  const [st, setSt] = useState<State>({ s: 'idle' })
  const [vlmAvailable, setVlmAvailable] = useState(false)
  const [vlmBusy, setVlmBusy] = useState<{ page: number; of: number } | null>(null)
  const [vlmNote, setVlmNote] = useState('')
  const w = useRef<Worker | undefined>(undefined)
  const active = useRef(0)
  const cancelRun = () => {
    active.current++
    w.current?.postMessage({ t: 'cancel' } satisfies ToWorker)
    w.current?.terminate()
    w.current = undefined
  }
  const stop = (userCancel = false) => {
    cancelRun()
    setVlmBusy(null)
    if (userCancel) onCancel?.()
  }
  useEffect(() => () => cancelRun(), [])
  useEffect(() => {
    let alive = true
    void probeNativeVlm().then((s) => {
      if (alive) setVlmAvailable(Boolean(s?.available))
    })
    return () => {
      alive = false
    }
  }, [])

  const start = async () => {
    stop()
    const myRun = active.current
    const native = await probeNativeDetector()
    if (active.current !== myRun) return
    if (native?.available && native.models.length) {
      const tier = native.models.includes('egret') ? 'egret' : native.models[0]
      if (!pages) {
        setSt({ s: 'ready' })
        return
      }
      let completed = false
      try {
        await withHeavyUiJob('page-reader', async () => {
          try {
            for (let i = 0; i < pages.list.length; i++) {
              if (active.current !== myRun) return
              const pageNum = pages.list[i]
              setSt({ s: 'read', page: i + 1, of: pages.list.length, fast: true })
              const { img, ptPerPx } = await pages.bitmap(pageNum)
              let rgba: Uint8ClampedArray
              let width: number
              let height: number
              try {
                if (active.current !== myRun) return
                width = img.width
                height = img.height
                const side = SIDE[tier]
                const canvas = new OffscreenCanvas(side, side)
                const ctx = canvas.getContext('2d')
                if (!ctx) throw new Error('2d context unavailable')
                ctx.drawImage(img, 0, 0, side, side)
                rgba = ctx.getImageData(0, 0, side, side).data
              } finally {
                img.close()
              }
              if (active.current !== myRun) return
              const res = await detectNativePage({ rgba, width, height, ptPerPx, tier })
              if (active.current !== myRun) return
              onBoxes?.(pageNum, res.boxes)
            }
            completed = active.current === myRun
          } finally {
            await unloadNativeDetector()
          }
        })
      } catch {
        if (active.current !== myRun) return
        stop()
        setSt({ s: 'failed', why: 'init' })
        return
      }
      if (active.current !== myRun) return
      if (completed) {
        setSt({ s: 'ready' })
        onDone?.(tier)
      }
      return
    }
    const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
    w.current = worker
    let next = 0
    let tier: 'egret' | 'ppv3' = 'egret'
    const ask = async () => {
      if (!pages || next >= pages.list.length) {
        setSt({ s: 'ready' })
        if (pages) onDone?.(tier)
        return
      }
      setSt({ s: 'read', page: next + 1, of: pages.list.length })
      const myRun = active.current
      try {
        const { img, ptPerPx } = await pages.bitmap(pages.list[next])
        if (active.current !== myRun) {
          img.close()
          return
        }
        worker.postMessage({ t: 'detect', page: pages.list[next], img, ptPerPx } satisfies ToWorker, [img])
      } catch {
        if (active.current !== myRun) return
        stop()
        setSt({ s: 'failed', why: 'init' })
      }
    }
    worker.onmessage = (e: MessageEvent<FromWorker>) => {
      if (w.current !== worker) return
      const m = e.data
      if (m.t === 'progress') setSt({ s: 'download', loaded: m.loaded, total: m.total })
      else if (m.t === 'ready') ((tier = m.backend === 'webgpu' ? 'ppv3' : 'egret'), void ask())
      else if (m.t === 'boxes') { onBoxes?.(m.page, m.boxes); next++; void ask() }
      else if (m.t === 'error') { stop(); setSt({ s: 'failed', why: m.stage }) }
      else if (m.t === 'cancelled') setSt({ s: 'idle' })
    }
    worker.onerror = () => { if (w.current !== worker) return; stop(); setSt({ s: 'failed', why: 'runtime' }) }
    setSt({ s: 'download', loaded: 0, total: EGRET.bytes })
    worker.postMessage({ t: 'load', tier: 'ppv3' } satisfies ToWorker)
  }

  const startVlm = async () => {
    if (!hardPages?.list.length) return
    stop()
    const myRun = active.current
    const batch = hardPages.list.slice(0, MAX_VLM_PAGES)
    setVlmNote('')
    const decisions: PageDecision[] = []
    let checked = 0
    let skipped = 0
    try {
      await withHeavyUiJob('local-vlm', async () => {
        try {
          await unloadNativeDetector()
          for (let i = 0; i < batch.length; i++) {
            if (active.current !== myRun) return
            const pageNum = batch[i]
            setVlmBusy({ page: i + 1, of: batch.length })
            const ev = hardPages.evOf(pageNum)
            if (!ev) {
              skipped++
              continue
            }
            const pngBase64 = await hardPages.pngOf(pageNum)
            if (active.current !== myRun) return
            const res = await askNativeVlmPage({ ev, pngBase64 })
            if (active.current !== myRun) return
            if (!res.ok) {
              skipped++
              continue
            }
            checked++
            const validOps = validate(ev, res.answer.ops, { lineText: lineTextOfEvidence(ev) }).ops.filter((op) => op.op !== 'none')
            if (validOps.length > 0) decisions.push({ page: pageNum, by: 'ai', ops: validOps })
          }
        } finally {
          await unloadNativeVlm()
        }
      })
    } catch {
      if (active.current !== myRun) return
      setVlmBusy(null)
      setVlmNote('Local page check could not start.')
      return
    }
    if (active.current !== myRun) return
    setVlmBusy(null)
    if (checked === 0 && skipped > 0) {
      setVlmNote('Local page model is unavailable right now.')
    } else if (decisions.length > 0) {
      setVlmNote(`Checked ${checked} hard page${checked === 1 ? '' : 's'} locally; updated ${decisions.length} page${decisions.length === 1 ? '' : 's'}.`)
      onVlmDecisions?.(decisions)
    } else {
      setVlmNote(`Checked ${checked} hard page${checked === 1 ? '' : 's'} locally; no layout changes needed.`)
    }
  }

  const vlmCount = hardPages ? Math.min(MAX_VLM_PAGES, hardPages.list.length) : 0
  const showVlmButton = vlmAvailable && vlmCount > 0 && !vlmBusy && st.s !== 'download' && st.s !== 'read'

  return (
    <section className="card" aria-live="polite">
      <h3>Page reader on this computer</h3>
      {st.s === 'idle' && (
        <>
          <p>This looks at each page with a small model that runs here. It needs a one-time download of about {mb(EGRET.bytes)}–{mb(PPV3.bytes)} MB. Your book is not sent anywhere.</p>
          <button type="button" disabled={!!vlmBusy} onClick={start}>Download and start</button>
        </>
      )}
      {st.s === 'download' && (
        <>
          <p>Downloading… {mb(st.loaded)} of {mb(st.total)} MB</p>
          <button type="button" onClick={() => { stop(true); setSt({ s: 'idle' }) }}>Cancel</button>
        </>
      )}
      {st.s === 'read' && (
        <>
          <p>Reading page {st.page} of {st.of}{st.fast ? ' (fast desktop mode)' : ''}</p>
          <button type="button" onClick={() => { stop(true); setSt({ s: 'idle' }) }}>Cancel</button>
        </>
      )}
      {st.s === 'ready' && <p>The page reader is ready.</p>}
      {st.s === 'failed' && <p>The page reader could not start ({WHY[st.why]}). Your book is built with the rules; nothing is lost.</p>}
      {showVlmButton && (
        <div className="row">
          <button type="button" onClick={startVlm}>Check {vlmCount} hard {vlmCount === 1 ? 'page' : 'pages'} locally</button>
        </div>
      )}
      {vlmBusy && (
        <div className="row">
          <p>Checking hard page {vlmBusy.page} of {vlmBusy.of} locally…</p>
          <button type="button" onClick={() => { stop(true); setVlmNote('Local page check cancelled.') }}>Cancel</button>
        </div>
      )}
      {!vlmBusy && vlmNote && <p className="muted">{vlmNote}</p>}
    </section>
  )
}
