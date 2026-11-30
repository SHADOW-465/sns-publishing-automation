// Accessible PDF: a paragraph is one P tag. Synthetic books only (FIX_PROPOSAL_ALIGNMENT, groups 1-3).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import { analyzeUa, buildUa } from '../src/engine/pdfua/index.ts'
import { nodeRaster } from './raster-node.ts'
import { readTags } from './read-tags.ts'

const PARAS = [
  ['The river crosses the plain and the old road follows it down to the sea', 'where the fishermen kept their boats drawn up on the shingle all winter,', 'and nobody walked there after dark because the tide came in so fast.'],
  ['In spring the farmers drove their carts to the market in the old town', 'and sold their cheese and their apples to the people from the coast,', 'who paid in silver and went home before the evening bells had rung.'],
]

test('a page whose crop box does not start at 0: every line is tagged in its own paragraph', async () => {
  const doc = await PDFDocument.create()
  const font = await doc.embedFont(StandardFonts.TimesRoman)
  {
    const page = doc.addPage([480, 700])
    page.setCropBox(15, 15, 449, 665)
    let y = 600
    for (const p of PARAS) {
      for (const t of p) page.drawText(t, { x: 50, y, size: 11, font }), (y -= 15)
      y -= 15
    }
  }
  const a = await analyzeUa(pdfjs, nodeRaster, { main: new Uint8Array(await doc.save()), extras: [] })
  const r = await buildUa(a, { styles: a.styles, meta: { ...a.meta, isbn: '' }, alt: {}, cropToTrim: false, sourceName: 'crop.pdf' })
  assert.equal(r.stats.unmatchedText, 0)
  const ps = (await readTags(r.pdf, 1, 1)).filter((t) => /^p1 +P:/.test(t)).map((t) => t.replace(/^p1 +P: /, ''))
  assert.deepEqual(ps, PARAS.map((p) => p.join(' ').slice(0, 110)))
})
