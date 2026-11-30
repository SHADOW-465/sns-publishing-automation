import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { buildPdfEpub, detectOpenerOrnaments, imageWidthPct, pdfImgHtml } from '../src/engine/pdfepub/build.ts'
import { pageLayout } from '../src/engine/pdf/layout.ts'
import { sampleInkRatio } from '../src/engine/pdf/raster.ts'
import type { PdfBook, PLine } from '../src/engine/pdfepub/analyze.ts'
import { rulesFor } from '../src/engine/epub/imprint.ts'
import { text } from '../src/engine/zip.ts'
import { nodeRaster } from './raster-node.ts'

const TINY_JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9])
const OTHER_JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 2, 0, 2, 0, 0, 0xff, 0xd9])

const mkLine = (page: number, t: string, x0: number, x1: number, y: number, size: number, font = 'Serif'): PLine => ({
  page, col: 0, key: `${font} ${size}`, text: t, x0, x1, y, base: y + size, size, font, marker: false, runs: [{ text: t, x0, x1, size, font, bold: false, italic: false }],
})

test('imageWidthPct computes print % of text column and never upscales', () => {
  assert.equal(imageWidthPct(117, 357), 33)
  assert.equal(imageWidthPct(168, 357), 47)
  assert.equal(imageWidthPct(400, 357), 100)
  assert.equal(imageWidthPct(5, 357), 5)

  const small = pdfImgHtml('images/pg-1.jpg', { alt: 'Diagram', longDesc: '', decorative: false, source: 'typed', approved: true }, '', 'en', 47)
  assert.match(small.img, /style="max-width:47%;height:auto;"/)
  const full = pdfImgHtml('images/pg-2.jpg', { alt: 'Photo', longDesc: '', decorative: false, source: 'typed', approved: true }, '', 'en', 98)
  assert.doesNotMatch(full.img, /style=/)
})

test('detectOpenerOrnaments detects repeating opener art and excludes it from pictures needing alt text', async () => {
  const pages = [
    {
      index: 0, width: 477, height: 684,
      lines: [
        mkLine(0, '1', 261, 276, 102, 25, 'NumFont'),
        mkLine(0, 'Inflammation', 160, 377, 132, 28, 'HeadFont'),
        mkLine(0, 'Body paragraph one with enough words to establish column width here.', 90, 447, 220, 12, 'BodyFont'),
        mkLine(0, 'Second body line establishing the full width of the text column cleanly.', 90, 447, 236, 12, 'BodyFont'),
        mkLine(0, 'Third body line establishing the full width of the text column cleanly.', 90, 447, 252, 12, 'BodyFont'),
      ],
      images: [{ id: 'orn1', x0: 210, y0: 24, x1: 327, y1: 141, crop: { l: 0, t: 0, r: 1, b: 1 }, jpeg: TINY_JPG }],
      fills: [], rules: { h: [], v: [] }, shades: [], drawings: [],
    },
    {
      index: 1, width: 477, height: 684,
      lines: [
        mkLine(1, '2', 261, 276, 102, 25, 'NumFont'),
        mkLine(1, 'Keeping the Balance', 140, 397, 132, 28, 'HeadFont'),
        mkLine(1, 'Body paragraph two with enough words to establish column width here.', 90, 447, 220, 12, 'BodyFont'),
        mkLine(1, 'Second body line on page two with full text column width here.', 90, 447, 236, 12, 'BodyFont'),
        mkLine(1, 'Third body line on page two with full text column width here.', 90, 447, 252, 12, 'BodyFont'),
      ],
      images: [
        { id: 'orn2', x0: 210, y0: 24, x1: 327, y1: 141, crop: { l: 0, t: 0, r: 1, b: 1 }, jpeg: TINY_JPG },
        { id: 'fig1', x0: 150, y0: 320, x1: 330, y1: 480, crop: { l: 0, t: 0, r: 1, b: 1 }, jpeg: OTHER_JPG },
      ],
      fills: [], rules: { h: [], v: [] }, shades: [], drawings: [],
    },
  ]

  const roleOf = (l: PLine) => (l.font === 'NumFont' ? 'chapter-number' : l.font === 'HeadFont' ? 'title' : 'body') as 'chapter-number' | 'title' | 'body'
  const det = detectOpenerOrnaments(pages, roleOf, 357)
  assert.equal(det.assets.length, 1)
  assert.equal(det.byPage.size, 2)
  assert.equal(det.assets[0].heightEm, 4.68)
  assert.ok(det.assets[0].heightEm <= det.assets[0].padTopEm + 1, 'ornament height must fit within padTop + 1 line height')

  const book = {
    doc: null as never,
    pages,
    numbers: [1, 2],
    styles: [
      { key: 'NumFont 25', role: 'chapter-number' as const, count: 2, samples: ['1'], unsure: false, reason: '' },
      { key: 'HeadFont 28', role: 'title' as const, count: 2, samples: ['Inflammation'], unsure: false, reason: '' },
      { key: 'BodyFont 12', role: 'body' as const, count: 6, samples: ['Body'], unsure: false, reason: '' },
    ],
    bodySize: 12,
    brand: '#333333',
    front: [],
    meta: { title: 'Test Book', subtitle: '', authors: 'Author', publisher: 'Pub', language: 'en', printIsbn: '', eisbn: '', rights: '', certifiedBy: '', conformsTo: '' },
  } as unknown as PdfBook
  const res = await buildPdfEpub(book, { styles: book.styles, meta: book.meta, rules: rulesFor('en'), cover: { name: 'cover.jpg', data: TINY_JPG } }, { page: async () => null } as never)
  // Only the unique content figure (fig1) is in pictures; the 2 repeating ornaments are excluded
  assert.equal(res.pictures.length, 1)
  const ch1 = text(res.files.get('OEBPS/chapter01.xhtml')!)
  const ch2 = text(res.files.get('OEBPS/chapter02.xhtml')!)
  const css = text(res.files.get('OEBPS/css/style.css')!)
  assert.match(ch1, /<span class="ch-num opener-orn"/)
  assert.doesNotMatch(ch1, /<h1[^>]*\bopener-orn\b/)
  assert.doesNotMatch(ch1, /<figure class="img_cont">/)
  assert.match(ch2, /<span class="ch-num opener-orn"/)
  assert.match(ch2, /<img [^>]*style="max-width:50%;height:auto;"/)
  assert.match(css, /span\.ch-num\.opener-orn[\s\S]*?background-image:\s*url\('\.\.\/images\/opener-ornament\.jpg'\);[\s\S]*?background-size:\s*auto 4\.68em;/)
  assert.doesNotMatch(css, /opener-orn[\s\S]*?background-size:\s*\d+%/)
  assert.ok(res.files.has('OEBPS/images/opener-ornament.jpg'))
  assert.ok(text(res.files.get('OEBPS/content.opf')!).includes('images/opener-ornament.jpg'))
})

test('opener ornament sits behind first head line only (number or label) with overlap < first-line height', async () => {
  const orn = { id: 'flower', x0: 210, y0: 54, x1: 300, y1: 144, crop: { l: 0, t: 0, r: 1, b: 1 }, jpeg: TINY_JPG }
  const pages = [
    {
      index: 0, width: 477, height: 684,
      lines: [
        mkLine(0, 'INTRODUCTION', 216, 321, 132, 18, 'LabelFont'),
        mkLine(0, 'Immune Nation', 160, 377, 165, 33, 'HeadFont'),
        mkLine(0, 'Body line one on intro page with full column width for alignment.', 90, 447, 250, 12, 'BodyFont'),
        mkLine(0, 'Body line two on intro page with full column width for alignment.', 90, 447, 266, 12, 'BodyFont'),
      ],
      images: [orn], fills: [], rules: { h: [], v: [] }, shades: [], drawings: [],
    },
    {
      index: 1, width: 477, height: 684,
      lines: [
        mkLine(1, '5', 260, 278, 129, 36, 'NumFont'),
        mkLine(1, 'The Thermoregulatory', 130, 405, 165, 33, 'HeadFont'),
        mkLine(1, 'System', 220, 315, 198, 33, 'HeadFont'),
        mkLine(1, 'Body line one on chapter page with full column width for alignment.', 90, 447, 250, 12, 'BodyFont'),
        mkLine(1, 'Body line two on chapter page with full column width for alignment.', 90, 447, 266, 12, 'BodyFont'),
      ],
      images: [orn], fills: [], rules: { h: [], v: [] }, shades: [], drawings: [],
    },
  ]
  const roleOf = (l: PLine) => (l.font === 'NumFont' ? 'chapter-number' : l.font === 'HeadFont' ? 'title' : l.font === 'LabelFont' ? 'subhead' : 'body') as 'chapter-number' | 'title' | 'subhead' | 'body'
  const det = detectOpenerOrnaments(pages, roleOf, 357)
  assert.equal(det.assets.length, 1)
  const chInfo = det.byPage.get(1)!
  assert.ok(chInfo.overlap > 0 && chInfo.overlap < 1, `expected partial overlap on number, got ${chInfo.overlap}`)
  assert.ok(chInfo.overlap * 36 < 36, 'overlap in pt must be less than number height')
  assert.ok(chInfo.heightEm <= chInfo.padTopEm + 1, `ch ornament height ${chInfo.heightEm}em must fit in padTop ${chInfo.padTopEm}em + 1 line`)
  const introInfo = det.byPage.get(0)!
  assert.ok(introInfo.overlap > 0 && introInfo.overlap < 1, `expected partial overlap on label, got ${introInfo.overlap}`)
  assert.ok(introInfo.heightEm <= introInfo.padTopEm + 1, `intro ornament height ${introInfo.heightEm}em must fit in padTop ${introInfo.padTopEm}em + 1 line`)

  const book = {
    doc: null as never,
    pages,
    numbers: [7, 100],
    styles: [
      { key: 'LabelFont 18', role: 'subhead' as const, count: 1, samples: ['INTRODUCTION'], unsure: false, reason: '' },
      { key: 'NumFont 36', role: 'chapter-number' as const, count: 1, samples: ['5'], unsure: false, reason: '' },
      { key: 'HeadFont 33', role: 'title' as const, count: 3, samples: ['The Thermoregulatory'], unsure: false, reason: '' },
      { key: 'BodyFont 12', role: 'body' as const, count: 4, samples: ['Body'], unsure: false, reason: '' },
    ],
    bodySize: 12,
    brand: '#333333',
    front: [],
    meta: { title: 'Test Book', subtitle: '', authors: 'Author', publisher: 'Pub', language: 'en', printIsbn: '', eisbn: '', rights: '', certifiedBy: '', conformsTo: '' },
  } as unknown as PdfBook
  const res = await buildPdfEpub(book, { styles: book.styles, meta: book.meta, rules: rulesFor('en'), cover: { name: 'cover.jpg', data: TINY_JPG } }, { page: async () => null } as never)
  const intro = text(res.files.get('OEBPS/intro.xhtml')!)
  const ch1 = text(res.files.get('OEBPS/chapter01.xhtml')!)

  // Numbered chapter: opener-orn on span.ch-num only, NOT on h1 and NOT on span.ch2
  assert.match(ch1, /<span class="ch-num opener-orn"[^>]*>5<\/span>/)
  assert.doesNotMatch(ch1, /<h1[^>]*\bopener-orn\b/)
  assert.doesNotMatch(ch1, /<span class="ch2[^"]*\bopener-orn\b/)

  // Label + title page: opener-orn on span.ch-label only, NOT on h1 and NOT on span.ch2; per-page height in em, never %
  assert.match(intro, /<span class="ch-label opener-orn"[^>]*background-size:auto 5em;[^>]*>INTRODUCTION<\/span>/)
  assert.doesNotMatch(intro, /background-size:\s*\d+%/)
  assert.doesNotMatch(intro, /<h1[^>]*\bopener-orn\b/)
  assert.doesNotMatch(intro, /<span class="ch2[^"]*\bopener-orn\b/)
})

test('image painted under ExtGState ca 0.3 records alpha and rasterises at ~70%+ white', async () => {
  const OPS = { save: 1, restore: 2, transform: 3, setGState: 4, beginGroup: 5, endGroup: 6, paintImageXObject: 7 }
  const fakePage = {
    view: [0, 0, 400, 600],
    rotate: 0,
    getTextContent: async () => ({ items: [], styles: {} }),
    getOperatorList: async () => ({
      fnArray: [
        OPS.save,
        OPS.setGState,
        OPS.beginGroup,
        OPS.setGState,
        OPS.transform,
        OPS.paintImageXObject,
        OPS.endGroup,
        OPS.restore,
        OPS.save,
        OPS.transform,
        OPS.paintImageXObject,
        OPS.restore,
      ],
      argsArray: [
        [],
        [[['ca', 0.3], ['CA', 0.3]]],
        [{}],
        [[['ca', 1], ['CA', 1]]],
        [100, 0, 0, 100, 150, 400],
        ['img_tinted', 100, 100],
        [{}],
        [],
        [],
        [100, 0, 0, 100, 150, 200],
        ['img_solid', 100, 100],
        [],
      ],
    }),
  }
  const lay = await pageLayout({ OPS }, fakePage, 0)
  assert.equal(lay.images.length, 2)
  assert.ok(Math.abs((lay.images[0].alpha ?? 1) - 0.3) < 0.01, `expected alpha ~0.3, got ${lay.images[0].alpha}`)
  assert.equal(lay.images[1].alpha, undefined, 'full-ink image should leave alpha undefined')

  // Solid black 16x16 RGB image (kind 2)
  const black = { width: 16, height: 16, kind: 2, data: new Uint8Array(16 * 16 * 3) }
  const minLum = async (jpegBytes: Uint8Array) => {
    const img = await loadImage(Buffer.from(jpegBytes))
    const c = createCanvas(img.width, img.height)
    const ctx = c.getContext('2d')
    ctx.drawImage(img, 0, 0)
    const d = ctx.getImageData(0, 0, img.width, img.height).data
    let m = 255
    for (let i = 0; i < d.length; i += 4) m = Math.min(m, Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]))
    return m
  }
  const tintedJpg = await nodeRaster.image(black, { l: 0, t: 0, r: 1, b: 1 }, 64, lay.images[0].alpha)
  const solidJpg = await nodeRaster.image(black, { l: 0, t: 0, r: 1, b: 1 }, 64, lay.images[1].alpha)
  assert.ok(tintedJpg && solidJpg)
  const tintedMin = await minLum(tintedJpg)
  const solidMin = await minLum(solidJpg)
  assert.ok(tintedMin >= 170 && tintedMin <= 190, `expected ca=0.3 darkest pixel ~178 (70% white), got ${tintedMin}`)
  assert.ok(solidMin <= 15, `expected full-ink darkest pixel ~0, got ${solidMin}`)
})

test('opener ornament samples rendered page above first line: synthetic ink ratio 0.35 fades asset median to 255 - 0.35*(255 - orig)', async () => {
  // Original ornament: 64x64 with a dark grey (100) motif on white (255) background
  const origVal = 100
  const mkMotif = (val: number, w = 64, h = 64) => {
    const data = new Uint8ClampedArray(w * h * 4)
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const inside = x >= 16 && x < 48 && y >= 8 && y < h - 8
        const v = inside ? val : 255
        const i = (y * w + x) * 4
        data[i] = data[i + 1] = data[i + 2] = v
        data[i + 3] = 255
      }
    }
    return { width: w, height: h, kind: 3, data }
  }
  const origJpg = await nodeRaster.image(mkMotif(origVal), { l: 0, t: 0, r: 1, b: 1 }, 64)
  assert.ok(origJpg)

  // Synthetic rendered page slice (top 75% of the ornament, above first head line) at 0.35 effective opacity
  const expectedVal = Math.round(255 - 0.35 * (255 - origVal)) // 201
  const sliceCanvas = createCanvas(64, 48)
  const sctx = sliceCanvas.getContext('2d')
  sctx.fillStyle = '#ffffff'
  sctx.fillRect(0, 0, 64, 48)
  sctx.fillStyle = `rgb(${expectedVal},${expectedVal},${expectedVal})`
  sctx.fillRect(16, 8, 32, 40)
  const slicePng = new Uint8Array(await sliceCanvas.encode('png'))

  // Direct ratio check
  const decSlice = (await nodeRaster.decode!(slicePng))!
  const decOrig = (await nodeRaster.decode!(origJpg))!
  const ratio = sampleInkRatio(decSlice, decOrig, 48 / 64)
  assert.ok(ratio !== undefined && Math.abs(ratio - 0.35) < 0.04, `expected ink ratio ~0.35, got ${ratio}`)

  // End-to-end through buildPdfEpub
  const orn = { id: 'flower', x0: 210, y0: 54, x1: 300, y1: 144, crop: { l: 0, t: 0, r: 1, b: 1 }, jpeg: origJpg }
  const pages = [
    {
      index: 0, width: 477, height: 684,
      lines: [
        mkLine(0, '1', 260, 278, 129, 36, 'NumFont'),
        mkLine(0, 'First Chapter', 160, 377, 165, 33, 'HeadFont'),
        mkLine(0, 'Body line one with full column width for alignment.', 90, 447, 250, 12, 'BodyFont'),
      ],
      images: [orn], fills: [], rules: { h: [], v: [] }, shades: [], drawings: [],
    },
    {
      index: 1, width: 477, height: 684,
      lines: [
        mkLine(1, '2', 260, 278, 129, 36, 'NumFont'),
        mkLine(1, 'Second Chapter', 160, 377, 165, 33, 'HeadFont'),
        mkLine(1, 'Body line two with full column width for alignment.', 90, 447, 250, 12, 'BodyFont'),
      ],
      images: [orn], fills: [], rules: { h: [], v: [] }, shades: [], drawings: [],
    },
  ]
  const book = {
    doc: { getPage: async () => ({}) },
    pages,
    numbers: [1, 10],
    styles: [
      { key: 'NumFont 36', role: 'chapter-number' as const, count: 2, samples: ['1'], unsure: false, reason: '' },
      { key: 'HeadFont 33', role: 'title' as const, count: 2, samples: ['First Chapter'], unsure: false, reason: '' },
      { key: 'BodyFont 12', role: 'body' as const, count: 2, samples: ['Body'], unsure: false, reason: '' },
    ],
    bodySize: 12,
    brand: '#333333',
    front: [],
    meta: { title: 'Test Book', subtitle: '', authors: 'Author', publisher: 'Pub', language: 'en', printIsbn: '', eisbn: '', rights: '', certifiedBy: '', conformsTo: '' },
  } as unknown as PdfBook

  const fakeRaster = {
    ...nodeRaster,
    page: async () => slicePng,
  }
  const res = await buildPdfEpub(book, { styles: book.styles, meta: book.meta, rules: rulesFor('en'), cover: { name: 'cover.jpg', data: TINY_JPG } }, fakeRaster)
  const assetBytes = res.files.get('OEBPS/images/opener-ornament.jpg')!
  const decOut = (await nodeRaster.decode!(assetBytes))!
  const nonWhite: number[] = []
  for (let i = 0; i < decOut.data.length; i += 4) {
    const g = Math.round(0.299 * decOut.data[i] + 0.587 * decOut.data[i + 1] + 0.114 * decOut.data[i + 2])
    if (g < 245) nonWhite.push(g)
  }
  nonWhite.sort((a, b) => a - b)
  const median = nonWhite[Math.floor(nonWhite.length / 2)]
  assert.ok(Math.abs(median - expectedVal) <= 10, `expected faded asset median ~${expectedVal}, got ${median}`)
})
