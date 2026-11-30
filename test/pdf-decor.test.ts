import { test } from 'node:test'
import assert from 'node:assert/strict'
import { detectVectorRegions, maskToTransparentPng } from '../src/engine/pdf/decor.ts'
import { buildPdfEpub } from '../src/engine/pdfepub/build.ts'
import type { PdfBook, PLine } from '../src/engine/pdfepub/analyze.ts'
import { rulesFor } from '../src/engine/epub/imprint.ts'
import { text } from '../src/engine/zip.ts'

const TINY_JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9])
const TINY_PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 10, 73, 68, 65, 84, 120, 156, 99, 0, 1, 0, 0, 5, 0, 1, 13, 10, 45, 180, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130])

test('detectVectorRegions clusters title-page logo as meaningful and corner art as decoration while skipping crop marks', () => {
  const drawings = [
    // crop mark outside visible page (y < 0)
    { x0: 37, y0: -21, x1: 51, y1: -7 },
    // centred publisher logo at bottom of title page (vx0 = 30, pageWidth = 477 -> midX = 268.5)
    { x0: 247, y0: 559, x1: 283, y1: 588 },
    { x0: 213, y0: 594, x1: 221, y1: 602 },
    { x0: 223, y0: 594, x1: 231, y1: 602 },
    { x0: 235, y0: 594, x1: 255, y1: 602 },
    { x0: 260, y0: 594, x1: 295, y1: 602 },
    { x0: 298, y0: 594, x1: 323, y1: 614 },
    // top-left corner flourish
    { x0: 40, y0: 20, x1: 58, y1: 38 },
    { x0: 56, y0: 22, x1: 72, y1: 42 },
    { x0: 44, y0: 36, x1: 64, y1: 56 },
  ]
  const lines = [{ x0: 160, y0: 113, x1: 377, y1: 163 }]
  const titleRegs = detectVectorRegions(drawings, lines, [], 477, 684, { vx0: 30, isTitlePage: true })
  assert.equal(titleRegs.length, 2)
  assert.equal(titleRegs[0].kind, 'decoration')
  assert.equal(titleRegs[1].kind, 'meaningful')
  assert.equal(titleRegs[1].x0, 213)
  assert.equal(titleRegs[1].x1, 323)
  assert.equal(titleRegs[1].y0, 559)
  assert.equal(titleRegs[1].y1, 614)

  // On a non-title page, both regions are decoration
  const bodyRegs = detectVectorRegions(drawings, lines, [], 477, 684, { vx0: 30, isTitlePage: false })
  assert.ok(bodyRegs.every((r) => r.kind === 'decoration'))
})

test('maskToTransparentPng downsamples 1bpp ImageMask into a valid transparent PNG', () => {
  // 16x16 1-bit mask: top half painted (0x00), bottom half transparent (0xff)
  const mask = new Uint8Array(2 * 16)
  mask.fill(0x00, 0, 16)
  mask.fill(0xff, 16, 32)
  const png = maskToTransparentPng(mask, 16, 16, 8, '#2c2e35', 0.3)
  // Valid PNG signature
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10])
  // IHDR width=8, height=8
  const dv = new DataView(png.buffer, png.byteOffset, png.byteLength)
  assert.equal(dv.getUint32(16), 8)
  assert.equal(dv.getUint32(20), 8)
})

const mkLine = (page: number, t: string, x0: number, x1: number, y: number, size: number, font = 'BodyFont'): PLine => ({
  page, col: 0, key: `${font} ${size}`, text: t, x0, x1, y, base: y + size, size, font, marker: false,
  runs: [{ text: t, x0, x1, size, font, bold: false, italic: false }],
})

test('buildPdfEpub recovers title-page vector logo as <img> with publisher alt and contents mask border as CSS background', async () => {
  const maskData = new Uint8Array(2 * 16).fill(0xff)
  maskData[0] = 0x00 // painted top-left corner
  const mockPage = {
    getOperatorList: async () => ({ fnArray: [], argsArray: [] }),
    objs: { get: (_id: string, cb: (o: unknown) => void) => cb({ width: 16, height: 16, data: maskData }) },
    commonObjs: { get: (_id: string, cb: (o: unknown) => void) => cb(null) },
    cleanup: () => {},
  }
  const pages = [
    {
      index: 0, width: 477, height: 684, xOrigin: 30,
      lines: [
        mkLine(0, 'AN IMMUNE HERBAL', 160, 377, 113, 36, 'HeadFont'),
        mkLine(0, 'Matthew Wood', 179, 358, 342, 22, 'HeadFont'),
      ],
      images: [], fills: [], rules: { h: [], v: [] }, shades: [],
      drawings: [
        { x0: 247, y0: 559, x1: 283, y1: 588 },
        { x0: 213, y0: 594, x1: 255, y1: 602 },
        { x0: 260, y0: 594, x1: 323, y1: 614 },
      ],
    },
    {
      index: 1, width: 477, height: 684, xOrigin: 30,
      lines: [
        mkLine(1, 'Contents', 214, 323, 131, 28, 'HeadFont'),
        mkLine(1, '1 Inflammation 10', 170, 367, 231, 12, 'BodyFont'),
      ],
      images: [], fills: [], rules: { h: [], v: [] }, shades: [], drawings: [],
      masks: [{ id: 'mask_p1_1', x0: 55, y0: 24, x1: 481, y1: 659, color: '#2c2e35', alpha: 0.3, width: 16, height: 16 }],
    },
    {
      index: 2, width: 477, height: 684,
      lines: [
        mkLine(2, '1', 260, 277, 102, 25, 'NumFont'),
        mkLine(2, 'Inflammation', 170, 367, 132, 28, 'HeadFont'),
        mkLine(2, 'From the littlest cell to the biggest animal, inflammation defends.', 90, 447, 250, 12, 'BodyFont'),
        mkLine(2, 'This depends on oxidation and cellular repair across tissues.', 90, 447, 267, 12, 'BodyFont'),
        mkLine(2, 'We are nourished by oxidized food sources every single day.', 90, 447, 284, 12, 'BodyFont'),
      ],
      images: [], fills: [], rules: { h: [], v: [] }, shades: [], drawings: [],
    },
  ]
  const book = {
    doc: { getPage: async () => mockPage },
    pages,
    numbers: [1, 2, 10],
    styles: [
      { key: 'NumFont 25', role: 'chapter-number' as const, count: 1, samples: ['1'], unsure: false, reason: '' },
      { key: 'HeadFont 28', role: 'title' as const, count: 2, samples: ['Contents', 'Inflammation'], unsure: false, reason: '' },
      { key: 'HeadFont 36', role: 'title' as const, count: 1, samples: ['AN IMMUNE HERBAL'], unsure: false, reason: '' },
      { key: 'HeadFont 22', role: 'title' as const, count: 1, samples: ['Matthew Wood'], unsure: false, reason: '' },
      { key: 'BodyFont 12', role: 'body' as const, count: 4, samples: ['From the littlest'], unsure: false, reason: '' },
    ],
    bodyKey: 'BodyFont 12',
    bodySize: 12,
    lead: 17,
    step: 18,
    measure: 357,
    brand: '#333333',
    front: [0],
    titlePage: 0,
    contents: {
      pages: [1],
      centred: true,
      entries: [{ kind: 'entry' as const, text: 'Inflammation', page: 10, rawPage: '10', on: 1, lines: [pages[1].lines[1]] }],
    },
    meta: { title: 'An Immune Herbal', subtitle: '', authors: 'Matthew Wood', publisher: 'Healing Arts Press', language: 'en', printIsbn: '', eisbn: '', rights: '', certifiedBy: '', conformsTo: '' },
  } as unknown as PdfBook

  const res = await buildPdfEpub(
    book,
    { styles: book.styles, meta: book.meta, rules: rulesFor('en'), cover: { name: 'cover.jpg', data: TINY_JPG } },
    { image: async () => TINY_JPG, page: async () => TINY_PNG },
  )
  const titleHtml = text(res.files.get('OEBPS/title.xhtml')!)
  const tocHtml = text(res.files.get('OEBPS/toc.xhtml')!)
  const css = text(res.files.get('OEBPS/css/style.css')!)
  const opf = text(res.files.get('OEBPS/content.opf')!)

  // F: Title page vector logo recovered as real <img> with publisher alt
  assert.match(titleHtml, /<img[^>]*alt="Healing Arts Press"[^>]*src="images\/title-logo\.png"/)
  assert.ok(opf.includes('images/title-logo.png'))

  // E: Contents border rasterised as transparent PNG CSS background, in OPF manifest, NOT in pictures list
  assert.match(tocHtml, /<div class="toc-frame">/)
  assert.match(css, /\.toc-frame\s*\{[\s\S]*?background-image:url\('\.\.\/images\/toc-border\.png'\)/)
  assert.ok(opf.includes('images/toc-border.png'))
  assert.ok(!res.pictures.some((p) => p.path.includes('toc-border')))
})
