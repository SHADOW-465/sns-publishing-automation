// Coordinate math for the Accessible PDF highlight, plus a source check that the preview pane stays.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createServer, type ViteDevServer } from 'vite'
import react from '@vitejs/plugin-react'

const server: ViteDevServer = await createServer({ configFile: false, plugins: [react()], server: { middlewareMode: true }, appType: 'custom', optimizeDeps: { noDiscovery: true }, logLevel: 'error' })
test.after(async () => { await server.close() })
const { pdfBoxToPercent } = await server.ssrLoadModule('/src/ui/PdfPagePreview.tsx') as typeof import('../src/ui/PdfPagePreview.tsx')

const box = { x0: 60, y0: 400, x1: 300, y1: 600 }

test('pdfBoxToPercent converts PDF user space into CSS percentages', () => {
  assert.deepEqual(pdfBoxToPercent(box, 600, 800), { left: 10, top: 25, width: 40, height: 25 })
})

test('pdfBoxToPercent clamps a box that hangs off the page', () => {
  assert.deepEqual(pdfBoxToPercent({ x0: -60, y0: 700, x1: 120, y1: 900 }, 600, 800), { left: 0, top: 0, width: 20, height: 12.5 })
})

test('pdfBoxToPercent returns null when the page or the box has no area', () => {
  assert.equal(pdfBoxToPercent({ x0: 0, y0: 900, x1: 100, y1: 1000 }, 600, 800), null)
  assert.equal(pdfBoxToPercent({ x0: 10, y0: 10, x1: 10, y1: 40 }, 600, 800), null)
  assert.equal(pdfBoxToPercent(box, 0, 800), null)
  assert.equal(pdfBoxToPercent(box, 600, 0), null)
  assert.equal(pdfBoxToPercent(box, -5, 800), null)
})

test('ReviewBoard renders PdfPagePreview inside the two-column check for Accessible PDF', () => {
  const board = readFileSync(new URL('../src/ui/ReviewBoard.tsx', import.meta.url), 'utf8')
  const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8')
  const flow = readFileSync(new URL('../src/ui/PdfUaFlow.tsx', import.meta.url), 'utf8')
  assert.match(board, /<div className="qc-grid">[\s\S]*<aside className="qc-pane"[\s\S]*pdf\?\.pdfData[\s\S]*<PdfPagePreview/)
  assert.match(board, /className="qc-pane"/)
  assert.doesNotMatch(board, /\{pdf \? \(\s*<div className="qc-sections">\{list\}<\/div>/)
  assert.match(css, /\.pdf-preview-wrap/)
  assert.match(css, /\.pdf-page-stage/)
  assert.match(css, /\.pdf-hl-box\.red/)
  assert.match(css, /\.pdf-hl-box\.amber/)
  assert.match(css, /\.pdf-hl-banner/)
  assert.match(flow, /pdfData: result\.pdf/)
  assert.match(flow, /totalPages: a\?\.book\.pages\.length/)
  assert.match(flow, /pageLabels: a\?\.book\.numbers/)
  assert.match(flow, /figures: a\?\.figures\.map\(\(f\) => \(\{ key: f\.key, page: f\.page, box: f\.box \}\)\)/)
})
