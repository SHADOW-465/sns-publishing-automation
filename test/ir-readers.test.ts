import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { DetBox } from '../src/engine/ai/protocol.ts'
import { lockOfBook } from '../src/engine/ai/lock.ts'
import type { BookMeta } from '../src/engine/epub/package.ts'
import { StyleSheet } from '../src/engine/indesign/css.ts'
import type { ImageChoice } from '../src/engine/indesign/build.ts'
import type { Export, StyleInfo } from '../src/engine/indesign/read.ts'
import { pageEvidence, type EvidencePage } from '../src/engine/pdf/evidence.ts'
import type { Line, PageLayout } from '../src/engine/pdf/layout.ts'
import type { PdfBook, PLine, PdfStyleInfo } from '../src/engine/pdfepub/analyze.ts'
import type { WordBook } from '../src/engine/wordepub/read.ts'
import { parseXml, xhtmlDoc } from '../src/engine/xml.ts'
import {
  indesignToIr,
  pdfBookToIr,
  renderBookSections,
  validateIr,
  verifyIrLock,
  wordBookToIr,
  type IrBook,
} from '../src/engine/ir/index.ts'

// 100x80 PNG header bytes for imageSize() / imageMime()
const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x64, 0x00, 0x00, 0x00, 0x50,
  0x08, 0x02, 0x00, 0x00, 0x00,
])

function makeMeta(overrides: Partial<BookMeta> = {}): BookMeta {
  return {
    title: 'Sample Monograph',
    subtitle: 'A Test Edition',
    authors: 'Ada Lovelace',
    publisher: 'House Press',
    language: 'en',
    eisbn: '978-0-306-40615-7',
    printIsbn: '978-0-306-40615-8',
    rights: '© 2026 House Press',
    certifiedBy: '',
    conformsTo: '',
    profile: 'accessible',
    ...overrides,
  }
}

function assertValidXhtmlSections(ir: IrBook): void {
  const accSections = renderBookSections(ir, { mode: 'accessible' })
  assert.ok(accSections.length > 0, 'accessible sections should be non-empty')
  for (const sec of accSections) {
    const doc = parseXml(xhtmlDoc(`xml:lang="${ir.meta.language || 'en'}"`, sec.title, 'css/style.css', sec.body))
    assert.ok(doc.querySelector('section'), `accessible section ${sec.file} should render <section>`)
  }

  const stdSections = renderBookSections(ir, { mode: 'standard' })
  assert.equal(stdSections.length, accSections.length)
  for (const sec of stdSections) {
    const doc = parseXml(xhtmlDoc('', sec.title, 'css/style.css', sec.body, true))
    assert.equal(sec.body.includes('<section'), false, `standard section ${sec.file} should omit <section> wrapper`)
  }
}

function makePdfLine(
  text: string,
  opts: Partial<PLine> & { x0: number; x1: number; y: number; size?: number; bold?: boolean; italic?: boolean; sc?: boolean; sup?: boolean } = { x0: 72, x1: 420, y: 100 },
): PLine {
  const size = opts.size ?? 11
  const base = opts.base ?? opts.y + size
  const bold = !!opts.bold
  const italic = !!opts.italic
  const font = opts.font ?? (bold ? 'WarnockPro-Bold' : italic ? 'WarnockPro-It' : 'WarnockPro-Regular')
  const runs: Line['runs'] = opts.runs ?? [
    {
      text,
      x0: opts.x0,
      x1: opts.x1,
      font,
      size,
      bold,
      italic,
      ...(opts.sc ? { sc: true } : {}),
      ...(opts.sup ? { sup: true } : {}),
    },
  ]
  return {
    runs,
    x0: opts.x0,
    x1: opts.x1,
    y: opts.y,
    base,
    size,
    font,
    text,
    marker: opts.marker ?? false,
    key: opts.key ?? `${font} ${size}`,
    page: opts.page ?? 0,
    col: opts.col ?? opts.x0,
    ...(opts.lead ? { lead: opts.lead } : {}),
    ...(opts.forced ? { forced: opts.forced } : {}),
  }
}

describe('Canonical Book IR readers', () => {
  it('wordBookToIr converts WordBook metadata, TOC-gated headings, nested lists, tables, images, and all WordInline variants', () => {
    const wordBook: WordBook = {
      title: 'Word Monograph',
      authors: 'Ada Lovelace',
      publisher: 'House Press',
      language: 'en',
      toc: ['chapter one', 'chapter two'],
      tocLines: ['Chapter One .... 1', 'Chapter Two .... 5'],
      tocEntries: [
        { level: 1, text: 'Chapter One' },
        { level: 1, text: 'Chapter Two' },
      ],
      blocks: [
        { role: 'body', level: 0, ordered: false, runOn: false, inlines: [{ t: 'text', text: 'Word Monograph' }], text: 'Word Monograph' },
        { role: 'body', level: 0, ordered: false, runOn: false, inlines: [{ t: 'text', text: '© 2026 House Press. ISBN 978-0-306-40615-7' }], text: '© 2026 House Press. ISBN 978-0-306-40615-7' },
        { role: 'tocmark' },
        {
          role: 'heading',
          level: 1,
          ordered: false,
          runOn: false,
          inlines: [{ t: 'text', text: 'Chapter One' }],
          text: 'Chapter One',
        },
        {
          role: 'heading',
          level: 1,
          ordered: false,
          runOn: false,
          inlines: [{ t: 'text', text: 'Unlisted Level 1 Heading' }],
          text: 'Unlisted Level 1 Heading',
        },
        {
          role: 'body',
          level: 0,
          ordered: false,
          runOn: false,
          inlines: [
            { t: 'text', text: '', id: 'bm-start' },
            { t: 'text', text: 'Bold ', bold: true },
            { t: 'text', text: 'italic ', italic: true },
            { t: 'text', text: 'small', smallCaps: true },
            { t: 'text', text: ' CAPS', caps: true },
            { t: 'text', text: '2', sup: true },
            { t: 'text', text: 'O', sub: true },
            { t: 'br', text: ' ' },
            { t: 'text', text: 'Visit ' },
            { t: 'text', text: 'site', href: 'https://example.org' },
            { t: 'text', text: ' or ' },
            { t: 'text', text: 'bookmark', href: '#bm-start' },
            { t: 'page', text: '2' },
          ],
          text: 'Bold italic small CAPS2O Visit site or bookmark',
        },
        {
          role: 'body',
          level: 0,
          ordered: false,
          runOn: true,
          inlines: [{ t: 'text', text: 'continued sentence.' }],
          text: 'continued sentence.',
        },
        { role: 'list', level: 0, ordered: false, runOn: false, inlines: [{ t: 'text', text: 'Outer bullet' }], text: 'Outer bullet' },
        { role: 'list', level: 1, ordered: true, runOn: false, inlines: [{ t: 'text', text: 'Nested step 1' }], text: 'Nested step 1' },
        { role: 'list', level: 1, ordered: true, runOn: false, inlines: [{ t: 'text', text: 'Nested step 2' }], text: 'Nested step 2' },
        { role: 'list', level: 0, ordered: false, runOn: false, inlines: [{ t: 'text', text: 'Second outer bullet' }], text: 'Second outer bullet' },
        {
          role: 'table',
          caption: 'Metric summary',
          header: [true, false],
          rows: [
            [[{ t: 'text', text: 'Name' }], [{ t: 'text', text: 'Value' }]],
            [[{ t: 'text', text: 'Alpha' }], [{ t: 'text', text: '42' }]],
          ],
          text: 'Metric summary\nName Value\nAlpha 42',
        },
        { role: 'image', name: 'chart.png', data: PNG_BYTES },
        {
          role: 'heading',
          level: 1,
          ordered: false,
          runOn: false,
          inlines: [{ t: 'text', text: 'Chapter Two' }],
          text: 'Chapter Two',
        },
        {
          role: 'body',
          level: 0,
          ordered: false,
          runOn: false,
          inlines: [{ t: 'text', text: 'Closing chapter body.' }],
          text: 'Closing chapter body.',
        },
      ],
    }

    const ir = wordBookToIr(wordBook, {
      meta: makeMeta({ title: 'Word Monograph' }),
      cover: { name: 'cover.png', data: PNG_BYTES },
      alt: { 'images/chart.png': 'Bar chart showing metric Alpha at 42' },
    })

    assert.equal(ir.sourceKind, 'word')
    assert.deepEqual(validateIr(ir).filter((i) => i.level === 'error'), [])

    // Frontmatter split into title + copyright, plus toc, chapter 1, chapter 2
    assert.deepEqual(
      ir.sections.map((s) => s.type),
      ['title', 'copyright', 'toc', 'chapter', 'chapter'],
    )

    // TOC entries link to chapters
    const tocBlock = ir.sections[2].blocks.find((b) => b.kind === 'toc')
    assert.ok(tocBlock && tocBlock.kind === 'toc')
    assert.equal(tocBlock.entries.length, 2)
    assert.deepEqual(tocBlock.entries[0].target, { kind: 'section', sectionId: ir.sections[3].id })

    // Unlisted level-1 heading stayed inside chapter 1 as h2
    const ch1 = ir.sections[3]
    const subhead = ch1.blocks.find((b) => b.kind === 'heading')
    assert.ok(subhead && subhead.kind === 'heading')
    assert.equal(subhead.level, 2)

    // Nested list check
    const listBlk = ch1.blocks.find((b) => b.kind === 'list')
    assert.ok(listBlk && listBlk.kind === 'list')
    assert.equal(listBlk.ordered, false)
    assert.equal(listBlk.items.length, 2)
    assert.equal(listBlk.items[0].sublists?.length, 1)
    assert.equal(listBlk.items[0].sublists?.[0].ordered, true)
    assert.equal(listBlk.items[0].sublists?.[0].items.length, 2)

    // Table + Asset check
    const tblBlk = ch1.blocks.find((b) => b.kind === 'table')
    assert.ok(tblBlk && tblBlk.kind === 'table')
    assert.equal(tblBlk.head.length, 1)
    assert.equal(tblBlk.body.length, 1)
    assert.equal(ir.assets['images/chart.png']?.alt, 'Bar chart showing metric Alpha at 42')
    assert.equal(ir.assets['images/chart.png']?.origin, 'docx')

    assertValidXhtmlSections(ir)
  })

  it('indesignToIr converts Export with styles, MathML, xref/external links, footnotes/endnotes, DOM tables, nested lists, and images', () => {
    const css = new StyleSheet(`
      p.Body { font-size: 1em; text-indent: 1em; }
      p.Quote { font-size: 0.9em; margin-left: 24px; font-style: italic; }
      span.Italic { font-style: italic; }
      span.Bold { font-weight: bold; }
      span.SC { font-variant: small-caps; }
      span.Sup { vertical-align: super; }
      td.CellHead { background-color: #eeeeee; font-weight: bold; }
      td.CellNum { text-align: right; }
    `)

    const html = `<!DOCTYPE html>
      <html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
      <body>
        <p class="Title">Sample Monograph</p>
        <p class="Imprint">© 2026 House Press. ISBN 978-0-306-40615-7</p>
        <p class="TOC-Head">Contents</p>
        <p class="TOC-Item">Chapter 1. Foundations\t1</p>
        <p class="Part-Label">Part I</p>
        <p class="Part-Title">Core Ideas</p>
        <p class="Chap-Label">Chapter 1</p>
        <p class="Chap-Title" id="chap-1-head">Foundations</p>
        <p class="Subhead">Overview</p>
        <p class="Body" id="p-intro">Text with <span class="Italic">italic</span>, <span class="Bold">bold</span>, <span class="SC">sc</span>, <math xmlns="http://www.w3.org/1998/Math/MathML"><mi>E</mi><mo>=</mo><mi>m</mi><msup><mi>c</mi><mn>2</mn></msup></math>, <a href="https://example.org">ext</a>, <a href="#p-intro">back</a>, foot<a epub:type="noteref" href="#fn1">1</a> and end<a epub:type="noteref" href="#en1">2</a>.</p>
        <p class="Quote">An indented <span class="Italic">italic</span> quote.</p>
        <ul>
          <li class="Bull">First bullet<ul><li class="Bull2">Nested bullet</li></ul></li>
          <li class="Bull">Second bullet</li>
        </ul>
        <table class="DataTable" id="t1">
          <thead><tr><th class="CellHead" scope="col" colspan="2">Summary</th></tr></thead>
          <tbody><tr><td>Item</td><td class="CellNum">99</td></tr></tbody>
        </table>
        <p class="DropMe">Print only artifact</p>
        <img src="OEBPS/images/diagram.png" alt="Diagram" />
        <p class="Caption">Figure 1. Architecture</p>
        <aside epub:type="footnote" id="fn1"><p>1. Footnote body.</p></aside>
        <aside epub:type="endnotes"><ol><li id="en1">2. Endnote body.</li></ol></aside>
      </body></html>`

    const doc = new DOMParser().parseFromString(html, 'application/xhtml+xml')
    const pEls = Array.from(doc.querySelectorAll('p'))
    const ul = doc.querySelector('body > ul')!
    const outerLis = Array.from(ul.children).filter((c) => c.tagName.toLowerCase() === 'li')
    const nestedLi = outerLis[0].querySelector('ul > li')!
    const outerLi0Clone = outerLis[0].cloneNode(true) as Element
    outerLi0Clone.querySelector('ul')?.remove()

    const tableEl = doc.querySelector('table')!
    const imgEl = doc.querySelector('img')!
    const fnEl = doc.querySelector('#fn1')!
    const enEl = doc.querySelector('#en1')!

    const pBlock = (el: Element, key: string, page = '1') => ({
      t: 'p' as const,
      el,
      key,
      classes: (el.getAttribute('class') ?? '').split(/\s+/).filter(Boolean),
      text: (el.textContent ?? '').replace(/\s+/g, ' ').trim(),
      page,
    })

    const ex: Export = {
      opfPath: 'OEBPS/content.opf',
      lang: 'en',
      opfTitle: 'Sample Monograph',
      opfCreators: ['Ada Lovelace'],
      css,
      blocks: [
        pBlock(pEls[0], 'Title', 'i'),
        pBlock(pEls[1], 'Imprint', 'ii'),
        pBlock(pEls[2], 'TOC-Head', 'iii'),
        pBlock(pEls[3], 'TOC-Item', 'iii'),
        pBlock(pEls[4], 'Part-Label', '1'),
        pBlock(pEls[5], 'Part-Title', '1'),
        pBlock(pEls[6], 'Chap-Label', '1'),
        pBlock(pEls[7], 'Chap-Title', '1'),
        pBlock(pEls[8], 'Subhead', '1'),
        pBlock(pEls[9], 'Body', '1'),
        pBlock(pEls[10], 'Quote', '1'),
        { t: 'p', el: outerLi0Clone, key: 'Bull', classes: ['Bull'], text: 'First bullet', page: '1', list: { ordered: false, depth: 0 } },
        { t: 'p', el: nestedLi, key: 'Bull2', classes: ['Bull2'], text: 'Nested bullet', page: '1', list: { ordered: false, depth: 1 } },
        { t: 'p', el: outerLis[1], key: 'Bull', classes: ['Bull'], text: 'Second bullet', page: '1', list: { ordered: false, depth: 0 } },
        { t: 'table', el: tableEl, page: '2' },
        pBlock(pEls[11], 'DropMe', '2'),
        { t: 'img', src: imgEl.getAttribute('src')!, page: '2', alt: 'Diagram', frame: 'flow' },
        pBlock(pEls[12], 'Caption', '2'),
      ],
      footnotes: new Map([
        ['fn1', fnEl],
        ['en1', enEl],
      ]),
      endnotes: new Set(['en1']),
      images: new Map([['OEBPS/images/diagram.png', PNG_BYTES]]),
      links: { used: new Map(), unreadable: new Map() },
      nav: [{ text: 'Foundations', level: 1 }],
    }

    const styles: StyleInfo[] = [
      { key: 'Title', count: 1, samples: ['Sample Monograph'], role: 'p', outClass: 'title', unsure: false, reason: '' },
      { key: 'Imprint', count: 1, samples: [], role: 'imprint', outClass: 'copy1', unsure: false, reason: '' },
      { key: 'TOC-Head', count: 1, samples: [], role: 'section-title', outClass: 'toc-head', unsure: false, reason: '' },
      { key: 'TOC-Item', count: 1, samples: [], role: 'toc', outClass: 'toc_1', unsure: false, reason: '' },
      { key: 'Part-Label', count: 1, samples: [], role: 'part-label', outClass: 'part-num', unsure: false, reason: '' },
      { key: 'Part-Title', count: 1, samples: [], role: 'part-title', outClass: 'part-title', unsure: false, reason: '' },
      { key: 'Chap-Label', count: 1, samples: [], role: 'chapter-label', outClass: 'ch-num', unsure: false, reason: '' },
      { key: 'Chap-Title', count: 1, samples: [], role: 'chapter-title', outClass: 'ch-title', unsure: false, reason: '' },
      { key: 'Subhead', count: 1, samples: [], role: 'h2', outClass: 'sec1', unsure: false, reason: '' },
      { key: 'Body', count: 1, samples: [], role: 'p', outClass: 'indent', unsure: false, reason: '' },
      { key: 'Quote', count: 1, samples: [], role: 'p', outClass: 'extract', unsure: false, reason: '' },
      { key: 'Bull', count: 2, samples: [], role: 'bullet', outClass: 'bull', unsure: false, reason: '' },
      { key: 'Bull2', count: 1, samples: [], role: 'bullet', outClass: 'bull2', unsure: false, reason: '' },
      { key: 'DropMe', count: 1, samples: [], role: 'drop', outClass: 'drop', unsure: false, reason: '' },
      { key: 'Caption', count: 1, samples: [], role: 'p', outClass: 'caption1', unsure: false, reason: '' },
    ]

    const images: ImageChoice[] = [
      {
        src: 'OEBPS/images/diagram.png',
        placement: 'inline',
        alt: 'System architecture diagram',
        longDesc: 'Detailed components and flows.',
        decorative: false,
        source: 'spec',
        approved: true,
        userSet: true,
        caption: 'Figure 1. Architecture',
        nearby: '',
        layers: { fileAlt: '', fileLong: '', decorativeHint: false, aiAlt: '', aiLong: '' },
        spec: null,
        width: 100,
        height: 80,
      },
    ]

    const ir = indesignToIr(ex, { styles, meta: makeMeta(), images, cover: { name: 'cover.png', data: PNG_BYTES } })

    assert.equal(ir.sourceKind, 'indesign')
    assert.equal(ir.styles.styleSheet, css)
    assert.deepEqual(validateIr(ir).filter((i) => i.level === 'error'), [])
    assert.ok(ir.diagnostics.droppedText.includes('Print only artifact'))

    // Notes: 1 footnote + 1 endnote, plus auto-created notes section
    assert.equal(ir.notes.fn1?.kind, 'footnote')
    assert.equal(ir.notes.en1?.kind, 'endnote')
    assert.ok(ir.sections.some((s) => s.type === 'notes'))

    // Part -> Chapter parent linkage
    const partSec = ir.sections.find((s) => s.type === 'part')
    const chapSec = ir.sections.find((s) => s.type === 'chapter')
    assert.ok(partSec && chapSec)
    assert.equal(chapSec.parentSectionId, partSec.id)

    // Inline math, links, noteRefs, nested list, DOM table, figure
    const introPara = chapSec.blocks.find((b) => b.id === 'p-intro')
    assert.ok(introPara && introPara.kind === 'paragraph')
    assert.ok(introPara.inlines.some((i) => i.kind === 'math'))
    assert.ok(introPara.inlines.some((i) => i.kind === 'link' && i.target.kind === 'external'))
    assert.ok(introPara.inlines.some((i) => i.kind === 'link' && i.target.kind === 'anchor'))
    assert.ok(introPara.inlines.some((i) => i.kind === 'noteRef' && i.noteId === 'fn1'))
    assert.ok(introPara.inlines.some((i) => i.kind === 'noteRef' && i.noteId === 'en1'))

    const tbl = chapSec.blocks.find((b) => b.kind === 'table')
    assert.ok(tbl && tbl.kind === 'table')
    assert.equal(tbl.head[0]?.cells[0]?.colspan, 2)
    assert.equal(tbl.head[0]?.cells[0]?.scope, 'col')
    assert.equal(tbl.body[0]?.cells[1]?.className, 'CellNum')

    const lst = chapSec.blocks.find((b) => b.kind === 'list')
    assert.ok(lst && lst.kind === 'list')
    assert.equal(lst.items[0].sublists?.length, 1)

    const fig = chapSec.blocks.find((b) => b.kind === 'figure')
    assert.ok(fig && fig.kind === 'figure')
    assert.equal(ir.assets[fig.assetId]?.longDesc, 'Detailed components and flows.')

    assertValidXhtmlSections(ir)
  })

  it('pdfBookToIr converts PdfBook with dual IrProvenance, hybrid/decisions, tables, footnotes, images, and passes verifyIrLock', () => {
    // Page 0: title page
    const p0Title = makePdfLine('Sample Monograph', { page: 0, x0: 150, x1: 350, y: 200, size: 24, bold: true })
    const p0Author = makePdfLine('Ada Lovelace', { page: 0, x0: 180, x1: 320, y: 260, size: 14 })

    // Page 1: body chapter with running head, folio, chapter number, title, subhead, body + footnote ref, table, figure, and footnote at foot
    const p1Head = makePdfLine('Sample Monograph', { page: 1, x0: 160, x1: 340, y: 28, size: 9 })
    const p1Folio = makePdfLine('1', { page: 1, x0: 480, x1: 490, y: 28, size: 9 })
    const p1ChNum = makePdfLine('Chapter 1', { page: 1, x0: 72, x1: 160, y: 72, size: 16, bold: true })
    const p1ChTitle = makePdfLine('Origins', { page: 1, x0: 72, x1: 180, y: 100, size: 22, bold: true })
    const p1Sub = makePdfLine('Early Notes', { page: 1, x0: 72, x1: 190, y: 140, size: 13, bold: true })
    const p1Body1 = makePdfLine('Opening sentence with hy-', { page: 1, x0: 72, x1: 420, y: 170, size: 11 })
    const p1Body2: PLine = makePdfLine('phenation and note1', {
      page: 1,
      x0: 72,
      x1: 300,
      y: 185,
      size: 11,
      runs: [
        { text: 'phenation and note', x0: 72, x1: 285, font: 'WarnockPro-Regular', size: 11, bold: false, italic: false },
        { text: '1', x0: 286, x1: 292, font: 'WarnockPro-Regular', size: 7, bold: false, italic: false, sup: true },
      ],
    })
    const p1BodyToFlip = makePdfLine('Promoted by hybrid detector', { page: 1, x0: 72, x1: 300, y: 220, size: 11 })

    // Ruled table on page 1 (y: 260..320)
    const tH0 = makePdfLine('Col A', { page: 1, x0: 80, x1: 140, y: 268, size: 10, bold: true })
    const tH1 = makePdfLine('Col B', { page: 1, x0: 260, x1: 320, y: 268, size: 10, bold: true })
    const tC0 = makePdfLine('Row 1', { page: 1, x0: 80, x1: 140, y: 298, size: 10 })
    const tC1 = makePdfLine('123', { page: 1, x0: 280, x1: 320, y: 298, size: 10 })

    // Caption + Footnote on page 1
    const p1Caption = makePdfLine('Figure 1. Sample plot', { page: 1, x0: 72, x1: 220, y: 470, size: 9, italic: true })
    const p1Foot = makePdfLine('1 Footnote explanation here.', { page: 1, x0: 72, x1: 300, y: 690, size: 8 })

    const page0EvidenceInput: EvidencePage = {
      width: 540,
      height: 750,
      lines: [p0Title, p0Author],
      images: [],
    }
    const page1EvidenceInput: EvidencePage = {
      width: 540,
      height: 750,
      lines: [p1Head, p1Folio, p1ChNum, p1ChTitle, p1Sub, p1Body1, p1Body2, p1BodyToFlip, tH0, tH1, tC0, tC1, p1Caption, p1Foot],
      images: [{ x0: 72, y0: 360, x1: 272, y1: 460 }],
    }

    const ev0 = pageEvidence(page0EvidenceInput, { page: 1, printed: 'i', bodySize: 11 })
    const ev1 = pageEvidence(page1EvidenceInput, { page: 2, printed: '1', bodySize: 11 })
    const lock = lockOfBook([ev0, ev1], [page0EvidenceInput, page1EvidenceInput])

    const pages: PdfBook['pages'] = [
      {
        index: 0,
        src: 0,
        width: 540,
        height: 750,
        lines: [p0Title, p0Author],
        images: [],
        fills: [],
      },
      {
        index: 1,
        src: 1,
        width: 540,
        height: 750,
        lines: [p1ChNum, p1ChTitle, p1Sub, p1Body1, p1Body2, p1BodyToFlip, tH0, tH1, tC0, tC1, p1Caption, p1Foot],
        furniture: [p1Head, p1Folio],
        images: [{ id: 'im1', x0: 72, y0: 360, x1: 272, y1: 460, crop: { l: 0, t: 0, r: 1, b: 1 }, jpeg: PNG_BYTES }],
        fills: [],
        rules: {
          h: [
            { a: 72, b: 420, p: 260 },
            { a: 72, b: 420, p: 288 },
            { a: 72, b: 420, p: 320 },
          ],
          v: [
            { a: 260, b: 320, p: 72 },
            { a: 260, b: 320, p: 250 },
            { a: 260, b: 320, p: 420 },
          ],
        },
      } as Omit<PageLayout, 'lines'> & { lines: PLine[]; furniture?: PLine[] },
    ]

    const styles: PdfStyleInfo[] = [
      { key: 'WarnockPro-Bold 24', count: 1, samples: ['Sample Monograph'], role: 'title', unsure: false, reason: '' },
      { key: 'WarnockPro-Regular 14', count: 1, samples: ['Ada Lovelace'], role: 'text', unsure: false, reason: '' },
      { key: 'WarnockPro-Bold 16', count: 1, samples: ['Chapter 1'], role: 'chapter-number', unsure: false, reason: '' },
      { key: 'WarnockPro-Bold 22', count: 1, samples: ['Origins'], role: 'title', unsure: false, reason: '' },
      { key: 'WarnockPro-Bold 13', count: 1, samples: ['Early Notes'], role: 'subhead', unsure: false, reason: '' },
      { key: 'WarnockPro-Regular 11', count: 3, samples: ['Opening sentence'], role: 'body', unsure: false, reason: '' },
      { key: 'WarnockPro-Bold 10', count: 2, samples: ['Col A'], role: 'text', unsure: false, reason: '' },
      { key: 'WarnockPro-Regular 10', count: 2, samples: ['Row 1'], role: 'text', unsure: false, reason: '' },
      { key: 'WarnockPro-It 9', count: 1, samples: ['Figure 1'], role: 'caption', unsure: false, reason: '' },
      { key: 'WarnockPro-Regular 8', count: 1, samples: ['1 Footnote'], role: 'text', unsure: false, reason: '' },
    ]

    const book: PdfBook = {
      pdfjs: null,
      doc: null,
      pages,
      numbers: [0, 1],
      labels: ['i', '1'],
      styles,
      meta: makeMeta(),
      front: [0],
      titlePage: 0,
      brand: '#1a4b6e',
      bodyKey: 'WarnockPro-Regular 11',
      bodySize: 11,
      lead: 15,
      step: 12,
      notes: [],
      evidence: [ev0, ev1],
      lock,
    }

    // Supply hybrid DetBox promoting p1BodyToFlip to paragraph_title (ppv3 cls 17, high confidence)
    const hybridBoxes: Record<number, DetBox[]> = {
      2: [{ cls: 17, bbox: [72, 220, 300, 231], score: 0.92 }],
    }

    const ir = pdfBookToIr(book, {
      styles,
      meta: makeMeta(),
      rules: { ebookNotice: '', copyrightLine: '', rightsStatement: '' },
      cover: { name: 'cover.png', data: PNG_BYTES },
      alt: { 'images/pg-2-1.png': 'Sample scatter plot' },
      boxes: { tier: 'ppv3', pages: hybridBoxes },
    })

    assert.equal(ir.sourceKind, 'pdf')
    assert.deepEqual(validateIr(ir).filter((i) => i.level === 'error'), [])

    // Verify sections: title + chapter 1
    assert.deepEqual(ir.sections.map((s) => s.type), ['title', 'chapter'])
    const ch1 = ir.sections[1]
    assert.ok(ch1.opener?.label && ch1.opener?.title)

    // Hybrid box promoted p1BodyToFlip to a heading block
    const headings = ch1.blocks.filter((b) => b.kind === 'heading')
    assert.ok(headings.length >= 2, 'should include both Early Notes subhead and hybrid-promoted heading')

    // Dual provenance on paragraph block
    const bodyPara = ch1.blocks.find((b) => b.kind === 'paragraph' && b.inlines.some((i) => i.kind === 'noteRef'))
    assert.ok(bodyPara && bodyPara.kind === 'paragraph')
    assert.ok(bodyPara.provenance?.pdfLines?.length)
    assert.ok(bodyPara.provenance?.pdfBox?.length === 4)
    assert.equal(bodyPara.provenance?.pdfPageIndex, 1)
    assert.equal(bodyPara.provenance?.sourcePage, '1')
    assert.ok(bodyPara.provenance?.blockLockIds?.length)

    // Table with head, colAligns, and cell pdfLines provenance
    const tbl = ch1.blocks.find((b) => b.kind === 'table')
    assert.ok(tbl && tbl.kind === 'table')
    assert.equal(tbl.head.length, 1)
    assert.equal(tbl.body.length, 1)
    assert.equal(tbl.colAligns?.[1], 'right')
    assert.ok(tbl.body[0].cells[0].provenance?.pdfLines?.length)

    // Figure + Asset
    const fig = ch1.blocks.find((b) => b.kind === 'figure')
    assert.ok(fig && fig.kind === 'figure')
    assert.equal(ir.assets[fig.assetId]?.alt, 'Sample scatter plot')
    assert.ok(fig.caption?.length)

    // Footnote extracted into IrBook.notes
    assert.ok(ir.notes['fn-1'])
    assert.equal(ir.notes['fn-1'].sourceSectionId, ch1.id)

    // Omitted blocks recorded for running head and folio
    assert.ok(ir.omittedBlocks && Object.values(ir.omittedBlocks).includes('running-head'))
    assert.ok(ir.omittedBlocks && Object.values(ir.omittedBlocks).includes('folio'))

    // verifyIrLock passes cleanly with 0 mismatches and 0 missing
    const lockRes = verifyIrLock(ir)
    assert.deepEqual(lockRes.mismatches, [])
    assert.deepEqual(lockRes.missing, [])
    assert.ok(lockRes.matched > 0)
    assert.equal(lockRes.omitted.length, 2)

    assertValidXhtmlSections(ir)
  })
})
