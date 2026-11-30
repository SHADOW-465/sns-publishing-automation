import { useEffect, useRef, useState } from 'react'
import { Icon } from './icons.tsx'

// PDF user space starts at the bottom-left and y points up. CSS percentages start at the top-left.
export function pdfBoxToPercent(
  box: { x0: number; y0: number; x1: number; y1: number },
  pageWidth: number,
  pageHeight: number,
): { left: number; top: number; width: number; height: number } | null {
  if (!(pageWidth > 0) || !(pageHeight > 0)) return null
  const left = (box.x0 / pageWidth) * 100
  const top = ((pageHeight - box.y1) / pageHeight) * 100
  const width = ((box.x1 - box.x0) / pageWidth) * 100
  const height = ((box.y1 - box.y0) / pageHeight) * 100
  if (!Number.isFinite(left + top + width + height)) return null
  const clamp = (n: number) => Math.min(100, Math.max(0, n))
  const l = clamp(left)
  const t = clamp(top)
  const r = clamp(left + width)
  const b = clamp(top + height)
  if (!(r > l) || !(b > t)) return null
  return { left: l, top: t, width: r - l, height: b - t }
}

type PdfTask = { promise: Promise<{ numPages: number; getPage: (i: number) => Promise<unknown> }>; destroy: () => void }

const labelOf = (i: number, pageLabels?: (string | number)[]) => {
  const lab = pageLabels?.[i]
  return lab === undefined || lab === '' ? String(i + 1) : String(lab)
}

export function PdfPagePreview({ pdfData, pageIndex, totalPages, pageLabels, highlightBox, highlightTone = 'red', pageBanner, onPageChange }: {
  pdfData: Uint8Array
  pageIndex: number
  totalPages: number
  pageLabels?: (string | number)[]
  highlightBox?: { x0: number; y0: number; x1: number; y1: number }
  highlightTone?: 'red' | 'amber'
  pageBanner?: string
  onPageChange: (nextIndex: number) => void
}) {
  const [img, setImg] = useState<string>()
  const [pageSize, setPageSize] = useState<{ w: number; h: number }>()
  const [fail, setFail] = useState(false)
  const [docPages, setDocPages] = useState(0)
  const [edgeHint, setEdgeHint] = useState('')
  const doc = useRef<{ key: Uint8Array; task: PdfTask } | undefined>(undefined)
  useEffect(() => {
    setEdgeHint('')
  }, [pageIndex])
  useEffect(() => () => {
    doc.current?.task.destroy()
    doc.current = undefined
  }, [])
  useEffect(() => {
    let url = ''
    let live = true
    setImg(undefined)
    setPageSize(undefined)
    setFail(false)
    ;(async () => {
      try {
        const { pdfjs } = await import('./pdf.ts')
        const { browserRaster } = await import('./raster-browser.ts')
        let holder = doc.current
        if (!holder || holder.key !== pdfData) {
          holder?.task.destroy()
          holder = { key: pdfData, task: pdfjs.getDocument({ data: pdfData.slice() }) as PdfTask }
          doc.current = holder
        }
        const pdf = await holder.task.promise
        if (!live || doc.current !== holder) return
        if (totalPages <= 0) setDocPages(pdf.numPages)
        const index = Math.min(Math.max(0, pageIndex), Math.max(0, pdf.numPages - 1))
        const page = (await pdf.getPage(index + 1)) as { getViewport: (o: { scale: number }) => { width: number; height: number } }
        const vp = page.getViewport({ scale: 1 })
        const jpg = await browserRaster.page(page, 1100)
        if (!live || doc.current !== holder) return
        setPageSize({ w: vp.width, h: vp.height })
        url = URL.createObjectURL(new Blob([jpg as BlobPart], { type: 'image/jpeg' }))
        setImg(url)
      } catch {
        if (live) setFail(true)
      }
    })()
    return () => {
      live = false
      if (url) URL.revokeObjectURL(url)
    }
  }, [pdfData, pageIndex, totalPages])
  const pageCount = totalPages > 0 ? totalPages : docPages
  const list = Array.from({ length: Math.max(0, pageCount) }, (_, i) => i)
  const at = list.length === 0 ? -1 : Math.min(list.length - 1, Math.max(0, Math.trunc(pageIndex)))
  const hl = highlightBox && pageSize ? pdfBoxToPercent(highlightBox, pageSize.w, pageSize.h) : null
  const shown = labelOf(Math.max(0, at), pageLabels)
  return (
    <div className="pdf-preview-wrap">
      <div className="row" style={{ marginTop: 0 }}>
        <button
          type="button"
          onClick={() => {
            if (at <= 0) setEdgeHint('Already on the first page.')
            else {
              setEdgeHint('')
              onPageChange(at - 1)
            }
          }}
        >
          <Icon name="left" size={16} /> Previous
        </button>
        <label className="small">
          Page{' '}
          <select aria-label="PDF page" value={at < 0 ? '' : at} onChange={(e) => (setEdgeHint(''), onPageChange(Number(e.target.value)))}>
            {list.map((i) => (
              <option key={i} value={i}>{labelOf(i, pageLabels)}</option>
            ))}
          </select>
        </label>
        <button
          type="button"
          onClick={() => {
            if (at < 0 || at >= list.length - 1) setEdgeHint('Already on the last page.')
            else {
              setEdgeHint('')
              onPageChange(at + 1)
            }
          }}
        >
          Next <Icon name="right" size={16} />
        </button>
        {edgeHint && <span className="muted small" role="status">{edgeHint}</span>}
      </div>
      <div className="pdf-page-stage">
        {fail ? <p className="muted small">This page could not be drawn. Try another page.</p> : img ? <img src={img} alt={`PDF page ${shown}`} /> : <p className="muted small">Rendering…</p>}
        {hl && <span className={`pdf-hl-box ${highlightTone}`} style={{ left: `${hl.left}%`, top: `${hl.top}%`, width: `${hl.width}%`, height: `${hl.height}%` }} aria-hidden="true" />}
        {pageBanner && <p className="pdf-hl-banner">{pageBanner}</p>}
      </div>
    </div>
  )
}
