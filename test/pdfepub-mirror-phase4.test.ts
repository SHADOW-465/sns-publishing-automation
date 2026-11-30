import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import { text } from '../src/engine/zip.ts'
import { analyzePdf } from '../src/engine/pdfepub/analyze.ts'
import { buildPdfEpub } from '../src/engine/pdfepub/build.ts'
import { rulesFor } from '../src/engine/epub/imprint.ts'
import { nodeRaster } from './raster-node.ts'
import { setSettings, DEFAULT_SETTINGS } from '../src/engine/settings.ts'

const COVER = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0))
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, 0xff, 0xd9])

test('title page places images in y reading order with relative width and relative font sizes', async () => {
  setSettings({ ...DEFAULT_SETTINGS, titlePageAs: 'text' })
  const doc = await PDFDocument.create()
  const serif = await doc.embedFont(StandardFonts.TimesRoman)
  const bold = await doc.embedFont(StandardFonts.TimesRomanBold)
  const W = 450, H = 680
  // Page 1: title page with AN IMMUNE / HERBAL / subtitle / (image at y=280) / Author
  const tp = doc.addPage([W, H])
  tp.drawText('AN IMMUNE', { x: 140, y: 580, size: 28, font: bold })
  tp.drawText('HERBAL', { x: 115, y: 530, size: 48, font: bold })
  tp.drawText('THE HOLISTIC PRACTITIONER GUIDE TO IMMUNOLOGY', { x: 75, y: 460, size: 14, font: bold })
  tp.drawText('Matthew Wood', { x: 160, y: 300, size: 20, font: bold })
  // Page 2: body chapter so analyzePdf finds bodySize=12 and treats page 1 as titlePage
  const ch = doc.addPage([W, H])
  ch.drawText('1', { x: 215, y: 580, size: 24, font: bold })
  ch.drawText('Inflammation', { x: 160, y: 545, size: 26, font: bold })
  for (let i = 0; i < 12; i++) {
    ch.drawText('From the littlest cell to the biggest animal, the universal tool used by all organisms is inflammation.', { x: 60, y: 470 - i * 16, size: 12, font: serif })
  }
  const b = await analyzePdf(pdfjs, await doc.save(), nodeRaster)
  // inject a synthetic mid-page ornament image between subtitle (y~206) and author (y~360)
  b.front = [0]
  b.titlePage = 0
  const tpage = b.pages[0]
  tpage.images.push({ id: 'orn-1', x0: 150, y0: 270, x1: 300, y1: 290, crop: { l: 0, t: 0, r: 1, b: 1 }, jpeg: JPEG })
  const r = await buildPdfEpub(b, { styles: b.styles, meta: { ...b.meta, title: 'An Immune Herbal', authors: 'Matthew Wood', eisbn: '9780306406157', language: 'en-US' }, rules: rulesFor('en'), cover: { name: 'cover.png', data: COVER } }, nodeRaster)
  const titleHtml = text(r.files.get('OEBPS/title.xhtml')!)
  const subPos = titleHtml.indexOf('HOLISTIC')
  const imgPos = titleHtml.indexOf('images/title-1.jpg')
  const authPos = titleHtml.indexOf('Matthew Wood')
  assert.ok(subPos > 0 && imgPos > subPos && authPos > imgPos, `image must sit between subtitle and author: ${titleHtml}`)
  assert.match(titleHtml, /<img[^>]+style="width:\d+%;height:auto;"[^>]*src="images\/title-1\.jpg"/, 'image sized relative to text column')
  assert.doesNotMatch(titleHtml, /class="cv"[^>]*src="images\/title-1\.jpg"/, 'inline title art must not use full-page cv class')
  // HERBAL (48pt) font-size % must be much larger than subtitle (14pt)
  const herbalSz = Number(titleHtml.match(/font-size:(\d+)%[^>]*>(?:<[^>]+>)*HERBAL/)?.[1] ?? 0)
  const subSz = Number(titleHtml.match(/font-size:(\d+)%[^>]*>(?:<[^>]+>)*THE HOLISTIC/)?.[1] ?? 0)
  assert.ok(herbalSz >= 250 && subSz > 0 && herbalSz > subSz * 2, `HERBAL (${herbalSz}%) should be much larger than subtitle (${subSz}%)`)
})
