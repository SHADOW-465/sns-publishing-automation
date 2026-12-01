// "Page reader on this computer" on the Review step. The worker is made only when the person says go.
import { useEffect, useRef, useState } from 'react'
import { EGRET, PPV3 } from '../../engine/ai/models.ts'
import type { FailStage, FromWorker, ToWorker } from '../../engine/ai/protocol.ts'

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
  | { s: 'read'; page: number; of: number }
  | { s: 'failed'; why: FailStage }

/** `pages` is how the page reader reads a book: the pages to read, and a way to draw one. Without it the card only gets the reader ready. */
export default function PageReaderCard({ pages, onBoxes, onDone }: {
  pages?: { list: number[]; bitmap: (n: number) => Promise<{ img: ImageBitmap; ptPerPx: number }> }
  onBoxes?: (page: number, boxes: Extract<FromWorker, { t: 'boxes' }>['boxes']) => void
  /** every page was read, with the tier the worker used */
  onDone?: (tier: 'egret' | 'ppv3') => void
}) {
  const [st, setSt] = useState<State>({ s: 'idle' })
  const w = useRef<Worker | undefined>(undefined)
  const stop = () => { w.current?.postMessage({ t: 'cancel' } satisfies ToWorker); w.current?.terminate(); w.current = undefined }
  useEffect(() => () => stop(), [])

  const start = () => {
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
      const { img, ptPerPx } = await pages.bitmap(pages.list[next])
      worker.postMessage({ t: 'detect', page: pages.list[next], img, ptPerPx } satisfies ToWorker, [img])
    }
    worker.onmessage = (e: MessageEvent<FromWorker>) => {
      const m = e.data
      if (m.t === 'progress') setSt({ s: 'download', loaded: m.loaded, total: m.total })
      else if (m.t === 'ready') ((tier = m.backend === 'webgpu' ? 'ppv3' : 'egret'), void ask())
      else if (m.t === 'boxes') { onBoxes?.(m.page, m.boxes); next++; void ask() }
      else if (m.t === 'error') { stop(); setSt({ s: 'failed', why: m.stage }) }
      else if (m.t === 'cancelled') setSt({ s: 'idle' })
    }
    worker.onerror = () => { stop(); setSt({ s: 'failed', why: 'runtime' }) }
    setSt({ s: 'download', loaded: 0, total: EGRET.bytes })
    worker.postMessage({ t: 'load', tier: 'ppv3' } satisfies ToWorker)
  }

  return (
    <section className="card" aria-live="polite">
      <h3>Page reader on this computer</h3>
      {st.s === 'idle' && (
        <>
          <p>This looks at each page with a small model that runs here. It needs a one-time download of about {mb(EGRET.bytes)}–{mb(PPV3.bytes)} MB. Your book is not sent anywhere.</p>
          <button type="button" onClick={start}>Download and start</button>
        </>
      )}
      {st.s === 'download' && (
        <>
          <p>Downloading… {mb(st.loaded)} of {mb(st.total)} MB</p>
          <button type="button" onClick={stop}>Cancel</button>
        </>
      )}
      {st.s === 'read' && (
        <>
          <p>Reading page {st.page} of {st.of}</p>
          <button type="button" onClick={() => { stop(); setSt({ s: 'idle' }) }}>Cancel</button>
        </>
      )}
      {st.s === 'ready' && <p>The page reader is ready.</p>}
      {st.s === 'failed' && <p>The page reader could not start ({WHY[st.why]}). Your book is built with the rules; nothing is lost.</p>}
    </section>
  )
}
