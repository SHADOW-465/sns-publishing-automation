// Pictures: side-wrapped images float beside their text; labelled figures bake inner labels and omit them from flow.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import { text } from '../src/engine/zip.ts'
import { analyzePdf } from '../src/engine/pdfepub/analyze.ts'
import { buildPdfEpub } from '../src/engine/pdfepub/build.ts'
import { rulesFor } from '../src/engine/epub/imprint.ts'
import { nodeRaster } from './raster-node.ts'

const COVER = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0))
const IMG_PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAADklEQVQI12NgGAWjAAQAAAEAAQEBvW2PAAAAAElFTkSuQmCC'), (c) => c.charCodeAt(0))
const WORDS = 'the work of the field and the people who lived there shaped the history of the place for many years'.split(' ')

test('side-wrapped image gets figure.float-right and raster with 2 inner labels omits them from flow', async () => {
  const doc = await PDFDocument.create()
  const serif = await doc.embedFont(StandardFonts.TimesRoman)
  const bold = await doc.embedFont(StandardFonts.HelveticaBold)
  const img = await doc.embedPng(IMG_PNG)
  for (let i = 0; i < 6; i++) {
    const p = doc.addPage([400, 600])
    if (i === 0) p.drawText('Chapter One', { x: 60, y: 520, size: 24, font: bold })
    for (let l = 0; l < 30; l++) p.drawText(WORDS.slice(l % 5, l % 5 + 9).join(' ') + (l % 6 === 5 ? '.' : ''), { x: 60, y: 480 - l * 13, size: 11, font: serif })
    p.drawText(String(i + 1), { x: 195, y: 25, size: 9, font: serif })
  }
  // page 7: narrow side image on the right with wrapped text on the left
  const p7 = doc.addPage([400, 600])
  p7.drawText('Text wrapped beside the', { x: 60, y: 490, size: 11, font: serif })
  p7.drawText('picture on the right side', { x: 60, y: 477, size: 11, font: serif })
  p7.drawText('stays in one paragraph.', { x: 60, y: 464, size: 11, font: serif })
  p7.drawImage(img, { x: 260, y: 450, width: 90, height: 60 })
  // page 8: labelled figure (large raster with 2 smaller labels inside its bbox)
  const p8 = doc.addPage([400, 600])
  p8.drawImage(img, { x: 80, y: 300, width: 220, height: 140 })
  p8.drawText('warm', { x: 120, y: 380, size: 9, font: serif })
  p8.drawText('cold', { x: 220, y: 340, size: 9, font: serif })
  p8.drawText('Body text continues below the labelled diagram.', { x: 60, y: 260, size: 11, font: serif })

  const book = await analyzePdf(pdfjs, await doc.save(), nodeRaster)
  const r = await buildPdfEpub(book, { styles: book.styles, meta: { ...book.meta, title: 'T', authors: 'A. Autor', eisbn: '9780306406157', language: 'en' }, rules: rulesFor('none'), cover: { name: 'cover.png', data: COVER } }, nodeRaster)
  const h = [...r.files].filter(([p]) => p.endsWith('.xhtml')).map(([, d]) => text(d)).join('\n')
  assert.match(h, /<figure[^>]*class="float-right"/)
  assert.doesNotMatch(h, />warm</)
  assert.doesNotMatch(h, />cold</)
  assert.match(h, /Body text continues below the labelled diagram\./)
})
