import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { strToU8 } from 'fflate'
import { canon, verifyAiLock } from '../src/engine/ai/lock.ts'
import { sha256 } from '../src/engine/ai/sha256.ts'
import { epubType, parseXml, xhtmlDoc } from '../src/engine/xml.ts'
import {
  collectIrLockText,
  dataBAttr,
  renderBlock,
  renderBookSections,
  renderInlines,
  renderSectionBody,
  verifyIrLock,
  type IrAsset,
  type IrBlock,
  type IrBook,
  type IrInline,
  type IrMeta,
  type IrSection,
} from '../src/engine/ir/index.ts'

function makeMeta(overrides: Partial<IrMeta> = {}): IrMeta {
  return {
    title: 'IR Test Book',
    subtitle: '',
    authors: 'Ada Lovelace',
    publisher: 'House Press',
    language: 'en',
    eisbn: '978-0-306-40615-7',
    printIsbn: '',
    rights: '',
    certifiedBy: '',
    conformsTo: '',
    profile: 'accessible',
    ...overrides,
  }
}

function makeAsset(id: string, overrides: Partial<IrAsset> = {}): IrAsset {
  return {
    id,
    data: new Uint8Array([1, 2, 3]),
    mime: 'image/png',
    width: 100,
    height: 80,
    origin: 'pdf',
    alt: 'Chart showing growth',
    longDesc: '',
    decorative: false,
    altSource: 'spec',
    approved: true,
    ...overrides,
  }
}

function fullIrBook(profile: 'accessible' | 'standard' = 'accessible'): IrBook {
  const allInlines: IrInline[] = [
    { kind: 'anchor', id: 'lead-anchor' },
    { kind: 'text', text: 'Lead ', marks: { bold: true, italic: true, smallCaps: true }, lang: 'fr' },
    {
      kind: 'link',
      target: { kind: 'external', href: 'https://example.org/?a=1&b=2' },
      altText: 'Example site',
      children: [{ kind: 'text', text: 'site', marks: { underline: true } }],
    },
    { kind: 'break' },
    { kind: 'noteRef', noteId: 'fn-1', label: '1' },
    { kind: 'pageBreak', label: '12', pdfPageIndex: 11 },
    { kind: 'math', mathml: '<math xmlns="http://www.w3.org/1998/Math/MathML"><mi>x</mi></math>' },
    { kind: 'text', text: ' & <end>', marks: { sup: true } },
  ]

  const blocks: IrBlock[] = [
    {
      id: 'p1',
      kind: 'paragraph',
      variant: 'noindent',
      dropcap: 'L',
      inlines: allInlines,
      provenance: { blockLockIds: ['p1.b01'] },
    },
    {
      id: 'h2',
      kind: 'heading',
      level: 2,
      hangMarker: '1.1',
      inlines: [{ kind: 'text', text: 'Heading & Title' }],
      provenance: { blockLockIds: ['p1.b02'] },
    },
    {
      id: 'bq',
      kind: 'blockquote',
      insetLeftEm: 2,
      blocks: [{ id: 'bq-p', kind: 'paragraph', variant: 'noindent', inlines: [{ kind: 'text', text: 'Quoted text.' }] }],
    },
    {
      id: 'verse',
      kind: 'verse',
      align: 'center',
      stanzas: [[[{ kind: 'text', text: 'Line one' }], [{ kind: 'text', text: 'Line two' }]]],
    },
    {
      id: 'list',
      kind: 'list',
      ordered: true,
      style: 'number',
      start: 3,
      items: [
        {
          blocks: [{ kind: 'paragraph', inlines: [{ kind: 'text', text: 'First item' }] }],
          sublists: [
            {
              kind: 'list',
              ordered: false,
              style: 'bullet',
              items: [{ blocks: [{ kind: 'paragraph', inlines: [{ kind: 'text', text: 'Nested item' }] }] }],
            },
          ],
        },
      ],
    },
    {
      id: 'tbl',
      kind: 'table',
      caption: [{ kind: 'text', text: 'Results' }],
      colWidthsPct: [60, 40],
      colAligns: ['left', 'right'],
      head: [
        {
          cells: [
            { isHeader: true, scope: 'col', blocks: [{ kind: 'paragraph', inlines: [{ kind: 'text', text: 'Item' }] }] },
            { isHeader: true, scope: 'col', blocks: [{ kind: 'paragraph', inlines: [{ kind: 'text', text: 'Count' }] }] },
          ],
        },
      ],
      body: [
        {
          cells: [
            { isHeader: false, blocks: [{ kind: 'paragraph', inlines: [{ kind: 'text', text: 'Apples' }] }] },
            { isHeader: false, align: 'right', blocks: [{ kind: 'paragraph', inlines: [{ kind: 'text', text: '10' }] }] },
          ],
        },
      ],
      foot: [
        {
          cells: [
            { isHeader: false, colspan: 2, blocks: [{ kind: 'paragraph', inlines: [{ kind: 'text', text: 'End of table' }] }] },
          ],
        },
      ],
    },
    {
      id: 'fig',
      kind: 'figure',
      assetId: 'fig-1',
      caption: [{ id: 'fig-cap', kind: 'paragraph', variant: 'caption', inlines: [{ kind: 'text', text: 'Figure 1' }] }],
    },
    {
      id: 'fig-dec',
      kind: 'figure',
      assetId: 'orn-1',
    },
    {
      id: 'aside',
      kind: 'aside',
      header: [{ kind: 'text', text: 'Tip' }],
      blocks: [{ kind: 'paragraph', inlines: [{ kind: 'text', text: 'Helpful note.' }] }],
    },
    {
      id: 'toc-blk',
      kind: 'toc',
      listKind: 'toc',
      entries: [
        { level: 1, inlines: [{ kind: 'text', text: 'Chapter 1' }], pageLabel: '12', target: { kind: 'section', sectionId: 'ch01' } },
      ],
    },
    {
      id: 'idx-blk',
      kind: 'indexEntry',
      level: 1,
      groupStart: true,
      inlines: [{ kind: 'text', text: 'Typography' }],
      locators: [{ pageLabel: '12', rangeEnd: '15' }],
    },
    { id: 'pb-blk', kind: 'pageBreak', label: '13' },
    { id: 'raw-blk', kind: 'raw', html: '<hr class="ornament"/>' },
  ]

  const section: IrSection = {
    id: 'ch01',
    stem: 'chapter01',
    type: 'chapter',
    navLabel: 'Chapter 1',
    opener: {
      label: [{ kind: 'text', text: 'Chapter 1' }],
      title: [{ kind: 'text', text: 'Introduction' }],
      subtitle: [{ kind: 'text', text: 'Subtitle' }],
      headId: 'ch01-head',
      align: 'center',
    },
    blocks,
  }

  return {
    version: 1,
    sourceKind: 'pdf',
    meta: makeMeta({ profile }),
    assets: {
      'fig-1': makeAsset('fig-1', { longDesc: 'Extended chart description.' }),
      'orn-1': makeAsset('orn-1', { decorative: true, alt: '' }),
    },
    notes: {
      'fn-1': {
        id: 'fn-1',
        sourceLabel: '1',
        kind: 'footnote',
        sourceSectionId: 'ch01',
        blocks: [{ kind: 'paragraph', inlines: [{ kind: 'text', text: 'Footnote text.' }] }],
      },
    },
    sections: [section],
    styles: {},
    review: [],
    diagnostics: { droppedText: [] },
  }
}

describe('IR XHTML renderer', () => {
  it('renders all 12 block variants and all 7 inline variants as well-formed Accessible EPUB 3 XHTML', () => {
    const book = fullIrBook('accessible')
    const sections = renderBookSections(book)
    assert.equal(sections.length, 1)
    const sec = sections[0]
    assert.equal(sec.file, 'chapter01.xhtml')
    assert.equal(sec.title, 'Introduction')

    const doc = parseXml(xhtmlDoc('xml:lang="en"', sec.title, 'css/style.css', sec.body))
    const sectionEl = doc.querySelector('section')
    assert.ok(sectionEl)
    assert.equal(epubType(sectionEl), 'chapter')
    assert.equal(sectionEl.getAttribute('role'), 'doc-chapter')
    assert.ok(doc.querySelector('div[lang], div')?.getAttribute('xml:lang') === 'en' || sec.body.includes('<div xml:lang="en">'))
    assert.ok(doc.querySelector('h1#ch01-head[role="heading"][aria-level="1"]'))
    assert.ok(doc.querySelector('h2#h2[role="heading"][aria-level="2"]'))
    assert.ok(doc.querySelector('figure.fig_group figcaption'))
    assert.ok(doc.querySelector('img[alt=""][role="presentation"]'))
    assert.ok(doc.querySelector('img[aria-describedby="fig-desc"]'))
    assert.ok(doc.querySelector('p#fig-desc.longdesc'))
    assert.ok(doc.querySelector('ol.num[start="3"] ul.bull'))
    assert.ok(doc.querySelector('blockquote.extract'))
    assert.ok(doc.querySelector('table.tbl thead th[scope="col"]'))
    assert.ok(doc.querySelector('table.tbl tbody td'))
    assert.ok(doc.querySelector('table.tbl tfoot td[colspan="2"]'))
    const noterefEl = doc.querySelector('a[role="doc-noteref"]')
    assert.ok(noterefEl && epubType(noterefEl) === 'noteref')
    const fnEl = doc.querySelector('div[role="doc-footnote"]')
    assert.ok(fnEl && epubType(fnEl) === 'footnote')
    const backEl = doc.querySelector('a[role="doc-backlink"]')
    assert.ok(backEl && epubType(backEl) === 'backlink')
    const pb12 = doc.querySelector('span#page-12[role="doc-pagebreak"]')
    assert.ok(pb12 && epubType(pb12) === 'pagebreak')
    const pb13 = doc.querySelector('span#page-13[role="doc-pagebreak"]')
    assert.ok(pb13 && epubType(pb13) === 'pagebreak')
    assert.ok(doc.querySelector('math mi'))
    assert.ok(sec.body.includes('https://example.org/?a=1&amp;b=2'))
    assert.ok(sec.body.includes('&amp; &lt;end&gt;'))
    assert.equal(doc.querySelector('p#p1 span.dropcap')?.textContent, 'L')
    assert.ok(doc.querySelector('p#p1')?.textContent?.startsWith('Lead '))

    // Deterministic output
    assert.deepEqual(renderBookSections(book), sections)
  })

  it('renders Standard EPUB 3 directly from IR without wrappers, roles, ARIA, or epub:type', () => {
    const book = fullIrBook('standard')
    const sections = renderBookSections(book)
    const body = sections[0].body

    // Well-formed XML
    const doc = parseXml(xhtmlDoc('', sections[0].title, 'css/style.css', body, true))

    assert.equal(body.includes('<section'), false)
    assert.equal(body.includes('xml:lang'), false)
    assert.equal(body.includes('role='), false)
    assert.equal(body.includes('aria-'), false)
    assert.equal(body.includes('epub:type='), false)

    assert.ok(doc.querySelector('p.h1#ch01-head'))
    assert.ok(doc.querySelector('p#h2'))
    assert.equal(doc.querySelectorAll('h1, h2, h3, h4, h5, h6').length, 0)
    assert.ok(body.includes('<b><i>ead </i></b>'))
    assert.ok(doc.querySelector('div.fig_group p.image_Container img'))
    assert.equal(doc.querySelectorAll('figure, figcaption').length, 0)
    assert.ok(doc.querySelector('div.top'))
    assert.equal(doc.querySelectorAll('blockquote').length, 0)
    assert.ok(doc.querySelector('p.num')?.textContent?.startsWith('3. '))
    assert.ok(doc.querySelector('p.bull2')?.textContent?.startsWith('• '))
    assert.equal(doc.querySelectorAll('ul, ol, li').length, 0)
    assert.ok(doc.querySelector('table.tbl tr td.tbl-h'))
    assert.equal(doc.querySelectorAll('thead, tbody, tfoot, th').length, 0)
    assert.ok(doc.querySelector('a#Page_12'))
    assert.ok(doc.querySelector('a#Page_13'))
    assert.ok(doc.querySelector('img[alt="image"]'))
    assert.ok(doc.querySelector('p#fn-1 a[href="#fnr-fn-1"]'))
  })

  it('honors StdOptions overrides in standard mode (inside page anchors, pg_{n}, semantic emphasis, altDecorative)', () => {
    const book = fullIrBook('standard')
    const body = renderSectionBody(book, book.sections[0], {
      mode: 'standard',
      std: {
        stdHeadings: 'headings',
        stdEmphasis: 'semantic',
        stdFigures: 'figure',
        stdLists: 'lists',
        stdQuotes: 'blockquote',
        stdTables: 'sections',
        stdNotes: 'roles',
        stdPageMarks: 'anchor',
        pageAnchorId: 'pg_{n}',
        pageAnchorPlace: 'inside',
        stdAlt: 'keep',
        altDecorative: 'word',
        stdWrappers: 'keep',
      },
    })
    const doc = parseXml(xhtmlDoc('', 't', 'css/style.css', body, true))
    const sectionEl = doc.querySelector('section')
    assert.ok(sectionEl && epubType(sectionEl) === 'chapter')
    assert.ok(doc.querySelector('h2#h2'))
    assert.ok(doc.querySelector('strong em'))
    assert.ok(doc.querySelector('figure.fig_group figcaption'))
    assert.ok(doc.querySelector('ol.num li'))
    assert.ok(doc.querySelector('blockquote.extract'))
    assert.ok(doc.querySelector('table.tbl thead th'))
    const noterefEl = doc.querySelector('sup a')
    assert.ok(noterefEl && epubType(noterefEl) === 'noteref')
    assert.ok(body.includes('<a id="pg_13"/>'))
    assert.ok(doc.querySelector('img[alt="Chart showing growth"]'))
  })

  it('places inside pageAnchor inside the following paragraph when pageAnchorPlace is inside', () => {
    const sec: IrSection = {
      id: 's1',
      stem: 's1',
      type: 'chapter',
      navLabel: 'S1',
      blocks: [
        { kind: 'pageBreak', label: '5' },
        { id: 'p1', kind: 'paragraph', inlines: [{ kind: 'text', text: 'Starts page five.' }] },
      ],
    }
    const body = renderSectionBody(sec, {
      mode: 'standard',
      std: { stdPageMarks: 'anchor', pageAnchorId: 'Page_{n}', pageAnchorPlace: 'inside' },
    })
    assert.equal(body, '<p id="p1"><a id="Page_5"/>Starts page five.</p>')
  })

  it('supports standalone renderInlines and renderBlock calls', () => {
    const inl = renderInlines([{ kind: 'text', text: 'Hi', marks: { bold: true } }], { mode: 'standard' })
    assert.equal(inl, '<b>Hi</b>')

    const blk = renderBlock(
      { kind: 'paragraph', inlines: [{ kind: 'text', text: 'Hello' }], provenance: { blockLockIds: ['p1.b01'] } },
      { emitBlockLock: true },
    )
    assert.equal(blk, '<p data-b="p1.b01">Hello</p>')
  })

  it('stamps data-b when emitBlockLock is true and passes verifyAiLock', () => {
    const book = fullIrBook('accessible')
    const p1Text = canon('Lead site1x & <end>')
    const h2Text = canon('Heading & Title')
    book.aiLock = {
      'p1.b01': { n: p1Text.length, h: sha256(p1Text) },
      'p1.b02': { n: h2Text.length, h: sha256(h2Text) },
    }

    const sections = renderBookSections(book, { emitBlockLock: true })
    assert.ok(sections[0].body.includes('data-b="p1.b01"'))
    assert.ok(sections[0].body.includes('data-b="p1.b02"'))

    // Note: hangMarker '1.1' is layout marker inside h2; remove hangMarker for strict lock check on h2 text
    const lockBook: IrBook = {
      ...book,
      sections: [
        {
          ...book.sections[0],
          blocks: book.sections[0].blocks.map((b) => (b.id === 'h2' && b.kind === 'heading' ? { ...b, hangMarker: undefined } : b)),
        },
      ],
    }
    const lockedSections = renderBookSections(lockBook, { emitBlockLock: true })
    const files = new Map([
      [`OEBPS/${lockedSections[0].file}`, strToU8(xhtmlDoc('xml:lang="en"', 'Ch 1', 'css/style.css', lockedSections[0].body))],
    ])
    const res = verifyAiLock(files, lockBook.aiLock!, ['p1.b01', 'p1.b02'])
    assert.deepEqual(res.mismatches, [])
    assert.deepEqual(res.missing, [])
    assert.equal(res.matched, 2)
  })
})

describe('IR provenance & lock verification', () => {
  it('dataBAttr formats data-b attribute or empty string', () => {
    assert.equal(dataBAttr(undefined), '')
    assert.equal(dataBAttr({}), '')
    assert.equal(dataBAttr({ blockLockIds: [] }), '')
    assert.equal(dataBAttr({ blockLockIds: ['p1.b01'] }), ' data-b="p1.b01"')
    assert.equal(dataBAttr({ blockLockIds: ['p1.b01', 'p1.b02'] }), ' data-b="p1.b01 p1.b02"')
  })

  it('collectIrLockText and verifyIrLock handle single, split, merged, inline lockIds, and omitted blocks', () => {
    const a = canon('First part.')
    const b = canon('Second part.')
    const c = canon('Opener Title')
    const d = canon('Footnote words')
    const omittedText = canon('Running Head')

    const book: IrBook = {
      version: 1,
      sourceKind: 'pdf',
      meta: makeMeta(),
      assets: {},
      notes: {
        fn1: {
          id: 'fn1',
          sourceLabel: '1',
          kind: 'footnote',
          provenance: { blockLockIds: ['p2.b01'] },
          blocks: [{ kind: 'paragraph', inlines: [{ kind: 'text', text: 'Footnote words' }] }],
        },
      },
      sections: [
        {
          id: 'ch1',
          stem: 'ch1',
          type: 'chapter',
          navLabel: 'Ch 1',
          opener: {
            title: [{ kind: 'text', text: 'Opener Title', lockIds: ['p1.b00'] }],
          },
          blocks: [
            // Merged block sharing two lockIds without per-inline lockIds
            {
              kind: 'paragraph',
              inlines: [{ kind: 'text', text: 'First part. Second part.' }],
              provenance: { blockLockIds: ['p1.b01', 'p1.b02'] },
            },
          ],
        },
      ],
      styles: {},
      review: [],
      diagnostics: { droppedText: [] },
      aiLock: {
        'p1.b00': { n: c.length, h: sha256(c) },
        'p1.b01': { n: a.length, h: sha256(a) },
        'p1.b02': { n: b.length, h: sha256(b) },
        'p2.b01': { n: d.length, h: sha256(d) },
        'p1.b99': { n: omittedText.length, h: sha256(omittedText) },
        'p1.b88': { n: 5, h: sha256('Missing') },
      },
      omittedBlocks: {
        'p1.b99': 'running-head',
      },
    }

    const collected = collectIrLockText(book)
    assert.equal(canon(collected.get('p1.b00') ?? ''), c)
    assert.equal(canon(collected.get('p1.b01') ?? ''), a)
    assert.equal(canon(collected.get('p1.b02') ?? ''), b)
    assert.equal(canon(collected.get('p2.b01') ?? ''), d)

    const res = verifyIrLock(book)
    assert.equal(res.checked, 4)
    assert.equal(res.matched, 4)
    assert.deepEqual(res.mismatches, [])
    assert.deepEqual(res.omitted, ['p1.b99'])
    assert.deepEqual(res.missing, ['p1.b88'])
  })

  it('verifyIrLock flags mismatches when text letters change', () => {
    const orig = canon('Hello world')
    const book: IrBook = {
      version: 1,
      sourceKind: 'pdf',
      meta: makeMeta(),
      assets: {},
      notes: {},
      sections: [
        {
          id: 'ch1',
          stem: 'ch1',
          type: 'chapter',
          navLabel: 'Ch 1',
          blocks: [
            {
              kind: 'paragraph',
              inlines: [{ kind: 'text', text: 'Hello xorld' }],
              provenance: { blockLockIds: ['p1.b01'] },
            },
          ],
        },
      ],
      styles: {},
      review: [],
      diagnostics: { droppedText: [] },
      aiLock: {
        'p1.b01': { n: orig.length, h: sha256(orig) },
      },
    }

    const res = verifyIrLock(book)
    assert.equal(res.checked, 1)
    assert.equal(res.matched, 0)
    assert.deepEqual(res.mismatches, ['p1.b01'])
  })
})
