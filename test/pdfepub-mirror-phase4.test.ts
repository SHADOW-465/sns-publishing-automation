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

test('stacked chapter opener has no underline rule and splits centred epigraph from right-aligned attribution', async () => {
  setSettings(DEFAULT_SETTINGS)
  const doc = await PDFDocument.create()
  const serif = await doc.embedFont(StandardFonts.TimesRoman)
  const italic = await doc.embedFont(StandardFonts.TimesRomanItalic)
  const W = 477, H = 684
  for (const [num, title] of [['1', 'Inflammation'], ['2', 'Immunity']] as const) {
    const p = doc.addPage([W, H])
    const bodyLine = 'From the littlest cell to the biggest animal, the universal tool used by all'
    const bodyW = serif.widthOfTextAtSize(bodyLine, 12)
    const epiText = 'The one who controls fever controls disease.'
    const epiW = italic.widthOfTextAtSize(epiText, 11.5)
    p.drawText(num, { x: 90 + bodyW / 2 - 6, y: H - 102, size: 25, font: serif })
    p.drawText(title, { x: 90 + bodyW / 2 - 70, y: H - 132, size: 28, font: serif })
    p.drawText(epiText, { x: 90 + (bodyW - epiW) / 2, y: H - 330, size: 11.5, font: italic })
    p.drawText('Attributed to Hippocrates', { x: 90 + bodyW - 140, y: H - 348, size: 10.5, font: serif })
    for (let i = 0; i < 10; i++) {
      p.drawText(bodyLine, { x: 90, y: H - 392 - i * 17, size: 12, font: serif })
    }
  }
  const b = await analyzePdf(pdfjs, await doc.save(), nodeRaster)
  const r = await buildPdfEpub(b, { styles: b.styles, meta: { ...b.meta, title: 'Test Book', authors: 'Author', eisbn: '9780306406157', language: 'en-US' }, rules: rulesFor('en'), cover: { name: 'cover.png', data: COVER } }, nodeRaster)
  const css = text(r.files.get('OEBPS/css/style.css')!)
  assert.match(css, /span\.ch-num\s*\{[^}]*display:\s*block/, 'stacked chapter number should be display:block')
  assert.doesNotMatch(css, /span\.ch2\s*\{[^}]*border-bottom/, 'stacked chapter title must not have template underline bar')
  const ch1 = text(r.files.get('OEBPS/chapter01.xhtml')!)
  assert.match(ch1, /<p class="noindent al-center"><em>The one who controls fever controls disease\.<\/em><\/p>/, `epigraph should be centred: ${ch1}`)
  assert.match(ch1, /<p class="noindent al-right">Attributed to Hippocrates<\/p>/, `attribution should be right-aligned on its own line: ${ch1}`)
})

test('shaded box headings stay in y reading order right before their own paragraphs', async () => {
  setSettings(DEFAULT_SETTINGS)
  const doc = await PDFDocument.create()
  const serif = await doc.embedFont(StandardFonts.TimesRoman)
  const bold = await doc.embedFont(StandardFonts.TimesRomanBold)
  const W = 477, H = 684
  const p = doc.addPage([W, H])
  p.drawText('1', { x: 230, y: H - 60, size: 22, font: bold })
  p.drawText('Vitamins', { x: 185, y: H - 90, size: 26, font: bold })
  // Intro paragraph above the first shaded box
  p.drawText('Introductory paragraph about preventive health care before any vitamin box appears.', { x: 90, y: H - 150, size: 12, font: serif })
  p.drawText('This sentence continues the introductory paragraph at the top of the page.', { x: 90, y: H - 167, size: 12, font: serif })
  // First shaded box: Vitamin A (at y ~ 220..244)
  const { rgb } = await import('pdf-lib')
  p.drawRectangle({ x: 90, y: H - 244, width: 357, height: 24, color: rgb(0.9, 0.9, 0.9) })
  p.drawText('Vitamin A', { x: 235, y: H - 236, size: 12, font: bold })
  // Paragraph belonging to Vitamin A
  p.drawText('Also known as beta-carotene, vitamin A helps maintain healthy skin and mucosa.', { x: 90, y: H - 270, size: 12, font: serif })
  p.drawText('Deficiency diminishes the activities of macrophages and neutrophils in the body.', { x: 90, y: H - 287, size: 12, font: serif })
  // Second shaded box: Vitamin B1 (at y ~ 340..364)
  p.drawRectangle({ x: 90, y: H - 364, width: 357, height: 24, color: rgb(0.9, 0.9, 0.9) })
  p.drawText('Vitamin B1', { x: 235, y: H - 356, size: 12, font: bold })
  // Paragraph belonging to Vitamin B1
  p.drawText('Thiamine is essential for carbohydrate metabolism and nervous system function.', { x: 90, y: H - 390, size: 12, font: serif })
  p.drawText('It supports cellular energy production throughout the tissues of the body.', { x: 90, y: H - 407, size: 12, font: serif })
  const b = await analyzePdf(pdfjs, await doc.save(), nodeRaster)
  const r = await buildPdfEpub(b, { styles: b.styles, meta: { ...b.meta, title: 'Vitamins Book', authors: 'Author', eisbn: '9780306406157', language: 'en-US' }, rules: rulesFor('en'), cover: { name: 'cover.png', data: COVER } }, nodeRaster)
  const ch1 = text(r.files.get('OEBPS/chapter01.xhtml')!)
  const iIntro = ch1.indexOf('Introductory paragraph')
  const iVitA = ch1.indexOf('Vitamin A')
  const iBeta = ch1.indexOf('beta-carotene')
  const iVitB1 = ch1.indexOf('Vitamin B1')
  const iThia = ch1.indexOf('Thiamine')
  assert.ok(iIntro > 0 && iVitA > iIntro && iBeta > iVitA && iVitB1 > iBeta && iThia > iVitB1,
    `boxes must appear in y-order before their own paragraphs (intro=${iIntro}, vitA=${iVitA}, beta=${iBeta}, vitB1=${iVitB1}, thia=${iThia}):\n${ch1}`)
})

test('isBoldFont recognises Smbd / SmbdIt semibold italic fonts (e.g. GaramondPremrPro-SmbdIt)', async () => {
  const { isBoldFont, isItalicFont } = await import('../src/engine/pdf/layout.ts')
  assert.equal(isBoldFont('GaramondPremrPro-SmbdIt'), true)
  assert.equal(isItalicFont('GaramondPremrPro-SmbdIt'), true)
  assert.equal(isBoldFont('GaramondPremrPro-Smbd'), true)
  assert.equal(isBoldFont('GaramondPremrPro-It'), false)
  assert.equal(isBoldFont('GaramondPremrPro'), false)
})

test('2-line centred italic verse quotation keeps its line breaks and centre alignment', async () => {
  setSettings(DEFAULT_SETTINGS)
  const doc = await PDFDocument.create()
  const serif = await doc.embedFont(StandardFonts.TimesRoman)
  const italic = await doc.embedFont(StandardFonts.TimesRomanItalic)
  const bold = await doc.embedFont(StandardFonts.TimesRomanBold)
  const W = 477, H = 684
  const p = doc.addPage([W, H])
  p.drawText('1', { x: 230, y: H - 60, size: 22, font: bold })
  p.drawText('Periphery', { x: 185, y: H - 90, size: 26, font: bold })
  const bodyLine = 'Prostaglandins are essential fatty acids that control the thickness or thinness of the'
  const bodyW = serif.widthOfTextAtSize(bodyLine, 12)
  const v1 = 'Sassafras root bark in the spring to thin the blood,'
  const v2 = 'sassafras leaf gumbo in the fall to thicken the blood.'
  p.drawText(v1, { x: 90 + (bodyW - italic.widthOfTextAtSize(v1, 11.5)) / 2, y: H - 150, size: 11.5, font: italic })
  p.drawText(v2, { x: 90 + (bodyW - italic.widthOfTextAtSize(v2, 11.5)) / 2, y: H - 167, size: 11.5, font: italic })
  for (let i = 0; i < 8; i++) {
    p.drawText(bodyLine, { x: 90, y: H - 210 - i * 17, size: 12, font: serif })
  }
  const b = await analyzePdf(pdfjs, await doc.save(), nodeRaster)
  const r = await buildPdfEpub(b, { styles: b.styles, meta: { ...b.meta, title: 'Herbs', authors: 'Author', eisbn: '9780306406157', language: 'en-US' }, rules: rulesFor('en'), cover: { name: 'cover.png', data: COVER } }, nodeRaster)
  const ch1 = text(r.files.get('OEBPS/chapter01.xhtml')!)
  assert.match(ch1, /<div class="poem al-center">/, `2-line italic verse should be a centred poem: ${ch1}`)
  assert.match(ch1, /<p class="verse al-center"><em>Sassafras root bark in the spring to thin the blood,<\/em><\/p>/, ch1)
  assert.match(ch1, /<p class="verse-end al-center"><em>sassafras leaf gumbo in the fall to thicken the blood\.<\/em><\/p>/, ch1)
})

test('lost-word check treats split source tokens ("expans ion") as matched when joined word ("expansion") is in EPUB', async () => {
  const { checkEpub } = await import('../src/engine/check/epub.ts')
  setSettings(DEFAULT_SETTINGS)
  const doc = await PDFDocument.create()
  const serif = await doc.embedFont(StandardFonts.TimesRoman)
  const bold = await doc.embedFont(StandardFonts.TimesRomanBold)
  const p = doc.addPage([450, 650])
  p.drawText('1', { x: 220, y: 580, size: 22, font: bold })
  p.drawText('Heat', { x: 195, y: 550, size: 26, font: bold })
  p.drawText('Thermal expansion in heat occurs rapidly.', { x: 70, y: 490, size: 12, font: serif })
  const b = await analyzePdf(pdfjs, await doc.save(), nodeRaster)
  const r = await buildPdfEpub(b, { styles: b.styles, meta: { ...b.meta, title: 'Test Book', authors: 'Author', eisbn: '9780306406157', language: 'en-US' }, rules: rulesFor('en'), cover: { name: 'cover.png', data: COVER } }, nodeRaster)
  const report = checkEpub(r.files, { words: ['heat', 'thermal', 'expans', 'ion', 'in', 'heat', 'occurs', 'rapidly'] })
  const lostFinding = report.groups.flatMap((c) => c.findings).find((f) => /source word|words of the source/i.test(f.msg))
  assert.ok(lostFinding && lostFinding.level === 'pass', `expected all source words matched, got: ${JSON.stringify(lostFinding)}`)
})
