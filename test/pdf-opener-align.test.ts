import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildPdfEpub, openerHeadSpanStyle } from '../src/engine/pdfepub/build.ts'
import type { PdfBook, PLine } from '../src/engine/pdfepub/analyze.ts'
import { rulesFor } from '../src/engine/epub/imprint.ts'
import { setSettings, settings } from '../src/engine/settings.ts'
import { text } from '../src/engine/zip.ts'

const TINY_JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9])
const ORN_JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 2, 0, 2, 0, 0, 0xff, 0xd9])

const mkLine = (page: number, t: string, x0: number, x1: number, y: number, size: number, font = 'BodyFont', opts: { bold?: boolean; italic?: boolean } = {}): PLine => ({
  page, col: 0, key: `${font} ${size}`, text: t, x0, x1, y, base: y + size, size, font, marker: false,
  runs: [{ text: t, x0, x1, size, font, bold: !!opts.bold, italic: !!opts.italic }],
})

function makeOpenerBook(): PdfBook {
  const orn = { x0: 210, y0: 24, x1: 327, y1: 141, jpeg: ORN_JPG }
  const pages = [
    {
      index: 0, width: 477, height: 684,
      lines: [
        mkLine(0, 'INTRODUCTION', 216, 321, 108, 11, 'LabelFont', { bold: true }),
        mkLine(0, 'Immune Nation', 171, 366, 132, 28, 'HeadFont'),
        mkLine(0, 'What do we mean by the idea of our immune system? It pervades', 126, 411, 234, 11.5, 'BodyFont', { italic: true }),
        mkLine(0, 'our every cell. It is the memory of past responses and boundaries.', 126, 411, 251, 11.5, 'BodyFont', { italic: true }),
        mkLine(0, 'It is autonomic and primitive.', 126, 260, 268, 11.5, 'BodyFont', { italic: true }),
        mkLine(0, 'Andrew Lange, ND, Getting at the Root (2002)', 176, 411, 292, 10.5, 'AttrFont'),
        mkLine(0, 'It was originally my intention to write an account of viruses.', 90, 447, 340, 12, 'BodyFont'),
        mkLine(0, 'Then the topic became so large that I had to split the book.', 90, 447, 357, 12, 'BodyFont'),
        mkLine(0, 'One volume describes the immune system in detail for readers.', 90, 447, 374, 12, 'BodyFont'),
        mkLine(0, 'The second volume describes the herbs that support immunity.', 90, 447, 391, 12, 'BodyFont'),
        mkLine(0, 'Together they provide a complete holistic guide to practice.', 90, 447, 408, 12, 'BodyFont'),
      ],
      images: [orn], fills: [], rules: { h: [], v: [] }, shades: [], drawings: [],
    },
    {
      index: 1, width: 477, height: 684,
      lines: [
        mkLine(1, '6', 260, 277, 102, 25, 'NumFont'),
        mkLine(1, 'Strengthening the Periphery', 100, 437, 132, 28, 'HeadFont'),
        mkLine(1, 'I have been trained in ayurveda, which uses many oils on the skin,', 126, 411, 274, 11.5, 'BodyFont', { italic: true }),
        mkLine(1, 'so I think of the immune system and the skin as a continuum now,', 126, 411, 291, 11.5, 'BodyFont', { italic: true }),
        mkLine(1, 'both being the protective barrier.', 126, 280, 308, 11.5, 'BodyFont', { italic: true }),
        mkLine(1, 'Judy Lieblein, herbalist, Santa Fe, New Mexico', 172, 411, 332, 10.5, 'AttrFont'),
        mkLine(1, 'The preceding chapter emphasized the unity of the shell and core.', 90, 447, 380, 12, 'BodyFont'),
        mkLine(1, 'This polarity has been described in premodern health care a lot.', 90, 447, 397, 12, 'BodyFont'),
        mkLine(1, 'Homeopathy refers to governance from center to circumference.', 90, 447, 414, 12, 'BodyFont'),
        mkLine(1, 'Samuel Thomson talked about keeping the heat in the stomach.', 90, 447, 431, 12, 'BodyFont'),
        mkLine(1, 'Ayurveda describes the central agni fire and the outer shell.', 90, 447, 448, 12, 'BodyFont'),
      ],
      images: [orn], fills: [], rules: { h: [], v: [] }, shades: [], drawings: [],
    },
  ]
  return {
    doc: null as never,
    pages,
    numbers: [1, 118],
    styles: [
      { key: 'LabelFont 11', role: 'subhead' as const, count: 1, samples: ['INTRODUCTION'], unsure: false, reason: '' },
      { key: 'NumFont 25', role: 'chapter-number' as const, count: 1, samples: ['6'], unsure: false, reason: '' },
      { key: 'HeadFont 28', role: 'title' as const, count: 2, samples: ['Immune Nation', 'Strengthening the Periphery'], unsure: false, reason: '' },
      { key: 'BodyFont 11.5', role: 'text' as const, count: 6, samples: ['I have been trained'], unsure: false, reason: '' },
      { key: 'AttrFont 10.5', role: 'text' as const, count: 2, samples: ['Judy Lieblein'], unsure: false, reason: '' },
      { key: 'BodyFont 12', role: 'body' as const, count: 10, samples: ['The preceding chapter'], unsure: false, reason: '' },
    ],
    bodyKey: 'BodyFont 12',
    bodySize: 12,
    lead: 17,
    step: 18,
    measure: 357,
    brand: '#333333',
    front: [],
    meta: { title: 'Test Book', subtitle: '', authors: 'Author', publisher: 'Pub', language: 'en', printIsbn: '', eisbn: '', rights: '', certifiedBy: '', conformsTo: '' },
  } as unknown as PdfBook
}

test('PDF openers keep print centre alignment, label block line, ornament background, and epigraph/attribution alignment under chapter-title rename', async () => {
  const prev = settings()
  try {
    setSettings({ ...prev, markup: { ...prev.markup, 'chapter-title': { tag: 'h2', class: 'chapter-b' } } })
    const book = makeOpenerBook()
    const res = await buildPdfEpub(book, { styles: book.styles, meta: book.meta, rules: rulesFor('en'), cover: { name: 'cover.jpg', data: TINY_JPG } }, { page: async () => null } as never)
    const intro = text(res.files.get('OEBPS/intro.xhtml')!)
    const ch1 = text(res.files.get('OEBPS/chapter01.xhtml')!)
    const css = text(res.files.get('OEBPS/css/style.css')!)

    // A: chapter opener keeps al-center, opener-orn on span.ch-num, stacked span.ch-num under h2.chapter-b rename
    assert.match(ch1, /<h2 class="chapter-b al-center" id="chap1"><span class="ch-num opener-orn">6<\/span> <span class="ch2">Strengthening the Periphery<\/span>(?:<span[^>]*pagebreak[^>]*\/>)?<\/h2>/)
    assert.match(css, /h1\.ch-head1, h2\.chapter-b\s*\{[\s\S]*?text-align:center;/)
    assert.match(css, /span\.ch-num\s*\{[\s\S]*?display:block;/)
    assert.match(css, /h2\.al-center[\s\S]*?text-align:center;/)

    // C: INTRODUCTION keeps its own block line above Immune Nation with opener-orn on span.ch-label
    assert.match(intro, /<h1 class="ch-head al-center" id="intro"(?: style="[^"]*")?><span class="ch-label opener-orn" style="[^"]*font-size:39%;[^"]*"><strong>INTRODUCTION<\/strong><\/span> <span class="ch2">Immune Nation<\/span>(?:<span[^>]*pagebreak[^>]*\/>)?<\/h1>/)
    assert.match(css, /span\.ch-label\s*\{[\s\S]*?display:block;/)

    // D: repeating opener ornament is a CSS background on both intro and chapter first lines, never in pictures list
    assert.equal(res.pictures.length, 0)
    assert.match(css, /span\.ch-num\.opener-orn[\s\S]*?background-image:url\('\.\.\/images\/opener-ornament\.jpg'\)/)

    // B: indented epigraph keeps print justify alignment; attributions flush to extract right edge get al-right
    assert.match(ch1, /<p class="extract1 al-justify"><em>I have been trained/)
    assert.match(ch1, /<p class="noindent al-right">Judy Lieblein, herbalist, Santa Fe, New Mexico<\/p>/)
    assert.match(intro, /<p class="noindent al-right">Andrew Lange, ND, Getting at the Root \(2002\)<\/p>/)
  } finally {
    setSettings(prev)
  }
})

test('PDF chapter opener keeps print centre alignment with default settings', async () => {
  const prev = settings()
  try {
    setSettings({ ...prev, markup: {} })
    const book = makeOpenerBook()
    const res = await buildPdfEpub(book, { styles: book.styles, meta: book.meta, rules: rulesFor('en'), cover: { name: 'cover.jpg', data: TINY_JPG } }, { page: async () => null } as never)
    const ch1 = text(res.files.get('OEBPS/chapter01.xhtml')!)
    assert.match(ch1, /<h1 class="ch-head1 al-center" id="chap1"><span class="ch-num opener-orn">6<\/span> <span class="ch2">Strengthening the Periphery<\/span>(?:<span[^>]*pagebreak[^>]*\/>)?<\/h1>/)
  } finally {
    setSettings(prev)
  }
})

test('opener label line keeps print bold, sans-serif, letter-spacing, and cap-height size ratio', async () => {
  const prev = settings()
  try {
    setSettings({ ...prev, markup: {} })
    const pages = [
      {
        index: 0, width: 477, height: 684,
        lines: [
          mkLine(0, 'INTRODUCTION', 216, 321, 108, 11, 'GillSansMTPro-Bold', { bold: true }),
          mkLine(0, 'Immune Nation', 171, 366, 132, 28, 'AngieSansStd-Regular'),
          mkLine(0, 'Body line one with full text column width for alignment check.', 90, 447, 250, 12, 'GaramondPremrPro'),
          mkLine(0, 'Body line two with full text column width for alignment check.', 90, 447, 266, 12, 'GaramondPremrPro'),
        ],
        images: [], fills: [], rules: { h: [], v: [] }, shades: [], drawings: [],
      },
      {
        index: 1, width: 477, height: 684,
        lines: [
          mkLine(1, 'CHAPTER 1', 210, 310, 102, 12, 'Helvetica-Bold', { bold: true }),
          mkLine(1, 'First Steps', 171, 366, 132, 28, 'GaramondPremrPro'),
          mkLine(1, 'Body line one on chapter one with full column width here.', 90, 447, 250, 12, 'GaramondPremrPro'),
          mkLine(1, 'Body line two on chapter one with full column width here.', 90, 447, 266, 12, 'GaramondPremrPro'),
        ],
        images: [], fills: [], rules: { h: [], v: [] }, shades: [], drawings: [],
      },
    ]
    const book = {
      doc: null as never,
      pages,
      numbers: [7, 15],
      styles: [
        { key: 'GillSansMTPro-Bold 11', role: 'subhead' as const, count: 1, samples: ['INTRODUCTION'], unsure: false, reason: '' },
        { key: 'Helvetica-Bold 12', role: 'chapter-number' as const, count: 1, samples: ['CHAPTER 1'], unsure: false, reason: '' },
        { key: 'AngieSansStd-Regular 28', role: 'title' as const, count: 1, samples: ['Immune Nation'], unsure: false, reason: '' },
        { key: 'GaramondPremrPro 28', role: 'title' as const, count: 1, samples: ['First Steps'], unsure: false, reason: '' },
        { key: 'GaramondPremrPro 12', role: 'body' as const, count: 4, samples: ['Body'], unsure: false, reason: '' },
      ],
      bodyKey: 'GaramondPremrPro 12',
      bodySize: 12,
      brand: '#333333',
      front: [],
      meta: { title: 'Test Book', subtitle: '', authors: 'Author', publisher: 'Pub', language: 'en', printIsbn: '', eisbn: '', rights: '', certifiedBy: '', conformsTo: '' },
    } as unknown as PdfBook
    const res = await buildPdfEpub(book, { styles: book.styles, meta: book.meta, rules: rulesFor('en'), cover: { name: 'cover.jpg', data: TINY_JPG } }, { page: async () => null } as never)
    const intro = text(res.files.get('OEBPS/intro.xhtml')!)
    const ch1 = text(res.files.get('OEBPS/chapter01.xhtml')!)

    const labelMatch = intro.match(/<span class="ch-label" style="([^"]+)">/)
    assert.ok(labelMatch, `expected styled span.ch-label in intro:\n${intro}`)
    const labelStyle = labelMatch[1]
    assert.match(labelStyle, /font-family:(?:'[^']+',\s*)*sans-serif;/)
    assert.match(labelStyle, /font-weight:bold;/)
    assert.match(labelStyle, /letter-spacing:0\.\d+em;/)
    const pctMatch = labelStyle.match(/font-size:(\d+)%;/)
    assert.ok(pctMatch, `expected font-size in ${labelStyle}`)
    const pct = Number(pctMatch[1])
    const expectedRatioPct = (11 / 28) * 100
    assert.ok(Math.abs(pct - expectedRatioPct) / expectedRatioPct <= 0.1, `expected font-size within ±10% of ${expectedRatioPct.toFixed(1)}%, got ${pct}%`)

    // Chapter number in distinct bold sans font also keeps its font look
    const numMatch = ch1.match(/<span class="ch-num" style="([^"]+)">CHAPTER 1<\/span>/)
    assert.ok(numMatch, `expected styled span.ch-num in ch1:\n${ch1}`)
    assert.match(numMatch[1], /font-family:(?:'[^']+',\s*)*sans-serif;/)
    assert.match(numMatch[1], /font-weight:bold;/)
    assert.match(numMatch[1], /letter-spacing:0\.\d+em;/)
  } finally {
    setSettings(prev)
  }
})

test('digits-only chapter number uses font-size ratio without cap-factor shrink unless < 0.8', () => {
  const title33 = mkLine(0, 'The Thermoregulatory', 130, 405, 165, 33, 'AngieSansStd-Regular')
  // "5" at 36 pt vs title 33 pt: no shrink
  const num36 = mkLine(0, '5', 260, 278, 129, 36, 'GaramondPremrPro')
  const s36 = openerHeadSpanStyle(num36, title33, false)
  assert.doesNotMatch(s36, /font-size:/)

  // "5" at 28 pt serif vs title 33 pt sans (ratio 0.85 >= 0.8): no shrink (cap-factor would have shrunk to 80%)
  const num28 = mkLine(0, '5', 260, 278, 129, 28, 'GaramondPremrPro')
  const s28 = openerHeadSpanStyle(num28, title33, false)
  assert.doesNotMatch(s28, /font-size:/)

  // "5" at 20 pt vs title 33 pt (ratio 0.61 < 0.8): shrinks to 61%
  const num20 = mkLine(0, '5', 260, 278, 129, 20, 'GaramondPremrPro')
  const s20 = openerHeadSpanStyle(num20, title33, false)
  assert.match(s20, /font-size:61%;/)
})
