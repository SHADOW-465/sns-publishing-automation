// Shared by the herbal-g*.test.ts files: a synthetic print PDF (filler body pages plus pages a test draws) goes through the whole PDF → EPUB path.
import { PDFDocument, StandardFonts, type PDFFont, type PDFPage } from 'pdf-lib'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import { text } from '../src/engine/zip.ts'
import { analyzePdf } from '../src/engine/pdfepub/analyze.ts'
import { buildPdfEpub } from '../src/engine/pdfepub/build.ts'
import { rulesFor } from '../src/engine/epub/imprint.ts'
import { nodeRaster } from './raster-node.ts'

const COVER = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0))
export interface F { serif: PDFFont; bold: PDFFont; italic: PDFFont; sans: PDFFont }
const WORDS = 'the work of the field and the people who lived there shaped the history of the place for many years'.split(' ')

/** filler body pages 1..n (60 pt margin, 11 pt, 13 pt lead, 30 lines), then the pages `draw` adds; returns xhtml + css */
export async function epubOf(draw: (add: () => PDFPage, f: F) => void, filler = 6): Promise<{ html: string; css: string; files: Map<string, Uint8Array> }> {
  const doc = await PDFDocument.create()
  const f: F = { serif: await doc.embedFont(StandardFonts.TimesRoman), bold: await doc.embedFont(StandardFonts.HelveticaBold), italic: await doc.embedFont(StandardFonts.TimesRomanItalic), sans: await doc.embedFont(StandardFonts.Helvetica) }
  for (let i = 0; i < filler; i++) {
    const p = doc.addPage([400, 600])
    if (i === 0) p.drawText('Chapter One', { x: 60, y: 520, size: 24, font: f.bold })
    for (let l = 0; l < 30; l++) p.drawText(WORDS.slice(l % 5, l % 5 + 9).join(' ') + (l % 6 === 5 ? '.' : ''), { x: 60, y: 480 - l * 13, size: 11, font: f.serif })
    p.drawText(String(i + 1), { x: 195, y: 25, size: 9, font: f.serif })
  }
  draw(() => doc.addPage([400, 600]), f)
  const book = await analyzePdf(pdfjs, await doc.save(), nodeRaster)
  const r = await buildPdfEpub(book, { styles: book.styles, meta: { ...book.meta, title: 'T', authors: 'A. Autor', eisbn: '9780306406157', language: 'en' }, rules: rulesFor('none'), cover: { name: 'cover.png', data: COVER } }, nodeRaster)
  const html = [...r.files].filter(([p]) => p.endsWith('.xhtml')).map(([, d]) => text(d)).join('\n')
  const css = [...r.files].filter(([p]) => p.endsWith('.css')).map(([, d]) => text(d)).join('\n')
  return { html, css, files: r.files }
}

/** filler body pages 1..n (60 pt margin, 11 pt, 13 pt lead, 30 lines), then the pages `draw` adds; returns every xhtml joined */
export async function htmlOf(draw: (add: () => PDFPage, f: F) => void, filler = 6): Promise<string> {
  return (await epubOf(draw, filler)).html
}
