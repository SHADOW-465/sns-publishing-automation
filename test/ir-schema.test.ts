import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  extractPlainText,
  validateIr,
  walkBlocks,
  type IrAsset,
  type IrBlock,
  type IrBook,
  type IrInline,
  type IrMeta,
  type IrSection,
} from '../src/engine/ir/index.ts'

function baseMeta(overrides: Partial<IrMeta> = {}): IrMeta {
  return {
    title: 'Sample Book',
    subtitle: 'A Subtitle',
    authors: 'Ada Lovelace',
    publisher: 'House Press',
    language: 'en',
    eisbn: '978-0-00-000000-0',
    printIsbn: '978-0-00-000000-1',
    rights: 'All rights reserved',
    certifiedBy: '',
    conformsTo: '',
    profile: 'accessible',
    subject: 'Publishing automation',
    keywords: 'epub, pdfua, ir',
    ...overrides,
  }
}

function sampleAsset(id: string, origin: IrAsset['origin'] = 'pdf'): IrAsset {
  return {
    id,
    data: new Uint8Array([1, 2, 3]),
    mime: 'image/png',
    width: 100,
    height: 80,
    origin,
    alt: 'Diagram',
    longDesc: '',
    decorative: false,
    altSource: 'spec',
    approved: true,
  }
}

function baseBook(overrides: Partial<IrBook> = {}): IrBook {
  return {
    version: 1,
    sourceKind: 'pdf',
    meta: baseMeta(),
    assets: {},
    notes: {},
    sections: [],
    styles: {},
    review: [],
    diagnostics: { droppedText: [] },
    ...overrides,
  }
}

describe('Canonical Book IR schema & validation', () => {
  it('validates multi-pipeline IrBooks covering all 12 block variants and all 7 inline variants', () => {
    const allInlines: IrInline[] = [
      { kind: 'anchor', id: 'start' },
      { kind: 'text', text: 'Lead ', marks: { bold: true, italic: true }, lang: 'en', lockIds: ['p1.b01'] },
      {
        kind: 'link',
        target: { kind: 'external', href: 'https://example.org' },
        altText: 'External reference',
        children: [{ kind: 'text', text: 'site', marks: { underline: true } }],
      },
      { kind: 'break' },
      { kind: 'noteRef', noteId: 'fn-1', label: '1' },
      { kind: 'pageBreak', label: '12', pdfPageIndex: 11 },
      { kind: 'math', mathml: '<math><mi>x</mi></math>' },
    ]

    const allBlocks: IrBlock[] = [
      {
        id: 'b-p1',
        kind: 'paragraph',
        variant: 'noindent',
        indentLevel: 0,
        spaceBefore: false,
        dropcap: 'L',
        inlines: allInlines,
        provenance: { blockLockIds: ['p1.b01'], pdfBox: [10, 20, 300, 40], sourcePage: '12', pdfPageIndex: 11 },
      },
      { id: 'b-h2', kind: 'heading', level: 2, hangMarker: '1.1', smallCapsSeries: false, inlines: [{ kind: 'text', text: 'Subhead' }] },
      {
        id: 'b-bq',
        kind: 'blockquote',
        insetLeftEm: 2,
        insetRightEm: 1,
        blocks: [{ id: 'b-bq-p', kind: 'paragraph', inlines: [{ kind: 'text', text: 'Quoted line.' }] }],
      },
      {
        id: 'b-verse',
        kind: 'verse',
        stanzas: [[[{ kind: 'text', text: 'Roses are red' }], [{ kind: 'text', text: 'Violets are blue' }]]],
      },
      {
        id: 'b-list',
        kind: 'list',
        ordered: true,
        style: 'number',
        start: 1,
        items: [
          {
            marker: '1.',
            blocks: [{ id: 'b-li-p', kind: 'paragraph', inlines: [{ kind: 'text', text: 'Item one' }] }],
            sublists: [
              {
                id: 'b-sublist',
                kind: 'list',
                ordered: false,
                style: 'bullet',
                items: [{ blocks: [{ id: 'b-subli-p', kind: 'paragraph', inlines: [{ kind: 'text', text: 'Nested item' }] }] }],
              },
            ],
          },
        ],
      },
      {
        id: 'b-table',
        kind: 'table',
        caption: [{ kind: 'text', text: 'Metrics' }],
        summary: 'Two-column table',
        colWidthsPct: [50, 50],
        colAligns: ['left', 'right'],
        head: [
          {
            cells: [
              { isHeader: true, scope: 'col', blocks: [{ id: 'b-th-1', kind: 'paragraph', inlines: [{ kind: 'text', text: 'Name' }] }] },
              { isHeader: true, scope: 'col', blocks: [{ id: 'b-th-2', kind: 'paragraph', inlines: [{ kind: 'text', text: 'Value' }] }] },
            ],
          },
        ],
        body: [
          {
            cells: [
              { isHeader: false, headers: ['col-1'], colspan: 1, rowspan: 1, blocks: [{ id: 'b-td-1', kind: 'paragraph', inlines: [{ kind: 'text', text: 'Alpha' }] }] },
              { isHeader: false, align: 'right', bgColor: '#f5f5f5', blocks: [{ id: 'b-td-2', kind: 'paragraph', inlines: [{ kind: 'text', text: '42' }] }] },
            ],
          },
        ],
        foot: [
          {
            cells: [
              { isHeader: false, colspan: 2, blocks: [{ id: 'b-tf-1', kind: 'paragraph', inlines: [{ kind: 'text', text: 'Total: 42' }] }] },
            ],
          },
        ],
      },
      {
        id: 'b-fig',
        kind: 'figure',
        assetId: 'fig-1',
        widthPct: 80,
        float: 'none',
        placement: 'inline',
        textOver: false,
        vector: false,
        caption: [{ id: 'b-fig-cap', kind: 'paragraph', variant: 'caption', inlines: [{ kind: 'text', text: 'Figure 1' }] }],
      },
      {
        id: 'b-aside',
        kind: 'aside',
        variant: 'sidebar',
        header: [{ kind: 'text', text: 'Note Box' }],
        blocks: [{ id: 'b-aside-p', kind: 'paragraph', inlines: [{ kind: 'text', text: 'Sidebar copy' }] }],
      },
      {
        id: 'b-toc',
        kind: 'toc',
        listKind: 'toc',
        centred: false,
        frameAssetId: 'frame-1',
        entries: [
          {
            level: 1,
            inlines: [{ kind: 'text', text: 'Chapter 1' }],
            pageLabel: '12',
            target: { kind: 'section', sectionId: 'ch01' },
          },
        ],
      },
      {
        id: 'b-idx',
        kind: 'indexEntry',
        level: 1,
        groupStart: true,
        inlines: [{ kind: 'text', text: 'Typography' }],
        locators: [{ pageLabel: '12', rangeEnd: '15', span: [12, 15] }],
      },
      { id: 'b-pb', kind: 'pageBreak', label: '13', pdfPageIndex: 12, fromSectionBreak: false },
      { id: 'b-raw', kind: 'raw', html: '<hr class="ornament"/>' },
    ]

    const section: IrSection = {
      id: 'ch01',
      stem: 'chapter01',
      type: 'chapter',
      navLabel: 'Chapter 1',
      navLevel: 1,
      firstPage: '12',
      leadPageMarks: ['11'],
      opener: {
        label: [{ kind: 'text', text: 'Chapter 1' }],
        title: [{ kind: 'text', text: 'Introduction' }],
        subtitle: [{ kind: 'text', text: 'Overview' }],
        headId: 'ch01-head',
        align: 'center',
      },
      blocks: allBlocks,
    }

    for (const sourceKind of ['pdf', 'indesign', 'word'] as const) {
      const book = baseBook({
        sourceKind,
        assets: {
          'fig-1': sampleAsset('fig-1', sourceKind === 'indesign' ? 'indesign' : sourceKind === 'word' ? 'docx' : 'pdf'),
          'frame-1': sampleAsset('frame-1', 'raster'),
        },
        notes: {
          'fn-1': {
            id: 'fn-1',
            sourceLabel: '1',
            kind: 'footnote',
            sourceSectionId: 'ch01',
            blocks: [{ id: 'fn-1-p', kind: 'paragraph', inlines: [{ kind: 'text', text: 'Footnote body.' }] }],
          },
        },
        sections: [section],
        styles: { cssText: 'body { margin: 0; }', usedClasses: ['noindent'] },
        diagnostics: { droppedText: [], printPageCount: 20, printPictures: 1, printTables: 1, smallCapsRuns: 0 },
        aiLock: { 'p1.b01': { n: 4, h: 'abc123' } },
        omittedBlocks: { 'p1.b02': 'running-head' },
      })
      assert.deepEqual(validateIr(book), [])
    }
  })

  it('catches empty section id and stem', () => {
    const book = baseBook({
      sections: [
        { id: '', stem: '  ', type: 'chapter', navLabel: 'Ch 1', blocks: [] },
      ],
    })
    const issues = validateIr(book)
    assert.ok(issues.some((i) => i.code === 'EMPTY_SECTION_ID' && i.level === 'error'))
    assert.ok(issues.some((i) => i.code === 'EMPTY_SECTION_STEM' && i.level === 'error'))
  })

  it('catches duplicate section ids and duplicate block ids across sections and notes', () => {
    const book = baseBook({
      notes: {
        n1: {
          id: 'n1',
          sourceLabel: '1',
          kind: 'footnote',
          blocks: [{ id: 'dup-blk', kind: 'paragraph', inlines: [{ kind: 'text', text: 'Note' }] }],
        },
      },
      sections: [
        {
          id: 'sec-1',
          stem: 'sec1',
          type: 'chapter',
          navLabel: 'One',
          blocks: [
            {
              id: 'b1',
              kind: 'blockquote',
              blocks: [{ id: 'dup-blk', kind: 'paragraph', inlines: [{ kind: 'text', text: 'Quote' }] }],
            },
          ],
        },
        {
          id: 'sec-1',
          stem: 'sec2',
          type: 'chapter',
          navLabel: 'Two',
          blocks: [{ id: 'b1', kind: 'paragraph', inlines: [{ kind: 'text', text: 'Para' }] }],
        },
      ],
    })

    const issues = validateIr(book)
    assert.equal(issues.filter((i) => i.code === 'DUPLICATE_SECTION_ID').length, 1)
    assert.equal(issues.filter((i) => i.code === 'DUPLICATE_BLOCK_ID').length, 2)
  })

  it('catches skipped heading levels in accessible profile (including opener title) and skips check in standard profile', () => {
    const skippedViaOpener = baseBook({
      meta: baseMeta({ profile: 'accessible' }),
      sections: [
        {
          id: 'ch1',
          stem: 'ch1',
          type: 'chapter',
          navLabel: 'Ch 1',
          opener: { title: [{ kind: 'text', text: 'Chapter One' }] },
          blocks: [{ id: 'h3', kind: 'heading', level: 3, inlines: [{ kind: 'text', text: 'Deep' }] }],
        },
      ],
    })
    assert.ok(validateIr(skippedViaOpener).some((i) => i.code === 'SKIPPED_HEADING_LEVEL' && i.blockId === 'h3'))

    const skippedViaStart = baseBook({
      meta: baseMeta({ profile: undefined }),
      sections: [
        {
          id: 'ch1',
          stem: 'ch1',
          type: 'chapter',
          navLabel: 'Ch 1',
          blocks: [{ id: 'h2', kind: 'heading', level: 2, inlines: [{ kind: 'text', text: 'No h1' }] }],
        },
      ],
    })
    assert.ok(validateIr(skippedViaStart).some((i) => i.code === 'SKIPPED_HEADING_LEVEL' && i.blockId === 'h2'))

    const standardBook = baseBook({
      meta: baseMeta({ profile: 'standard' }),
      sections: skippedViaOpener.sections,
    })
    assert.equal(validateIr(standardBook).filter((i) => i.code === 'SKIPPED_HEADING_LEVEL').length, 0)
  })

  it('catches broken noteRef, figure.assetId, and toc.frameAssetId references', () => {
    const book = baseBook({
      sections: [
        {
          id: 'ch1',
          stem: 'ch1',
          type: 'chapter',
          navLabel: 'Ch 1',
          opener: { title: [{ kind: 'noteRef', noteId: 'missing-opener-note', label: '*' }] },
          blocks: [
            {
              id: 'p1',
              kind: 'paragraph',
              inlines: [
                {
                  kind: 'link',
                  target: { kind: 'section', sectionId: 'ch1' },
                  children: [{ kind: 'noteRef', noteId: 'missing-note', label: '1' }],
                },
              ],
            },
            { id: 'fig1', kind: 'figure', assetId: 'missing-img' },
            { id: 'toc1', kind: 'toc', listKind: 'toc', frameAssetId: 'missing-frame', entries: [] },
          ],
        },
      ],
    })

    const issues = validateIr(book)
    assert.equal(issues.filter((i) => i.code === 'BROKEN_NOTE_REF').length, 2)
    assert.equal(issues.filter((i) => i.code === 'BROKEN_ASSET_REF').length, 2)
  })

  it('catches invalid table geometry and missing headers only in non-standard profiles', () => {
    const badTableBook = baseBook({
      meta: baseMeta({ profile: 'accessible' }),
      sections: [
        {
          id: 'ch1',
          stem: 'ch1',
          type: 'chapter',
          navLabel: 'Ch 1',
          blocks: [
            {
              id: 'tbl1',
              kind: 'table',
              head: [{ cells: [] }],
              body: [
                {
                  cells: [
                    { isHeader: false, colspan: 0, rowspan: -1, blocks: [] },
                  ],
                },
              ],
              foot: [{ cells: [] }],
            },
          ],
        },
      ],
    })

    const issues = validateIr(badTableBook)
    assert.equal(issues.filter((i) => i.code === 'EMPTY_TABLE_ROW').length, 2)
    assert.equal(issues.filter((i) => i.code === 'INVALID_TABLE_SPAN').length, 2)
    assert.equal(issues.filter((i) => i.code === 'TABLE_NO_HEADER').length, 1)

    const standardNoHeader = baseBook({
      meta: baseMeta({ profile: 'standard' }),
      sections: [
        {
          id: 'ch1',
          stem: 'ch1',
          type: 'chapter',
          navLabel: 'Ch 1',
          blocks: [
            {
              id: 'tbl2',
              kind: 'table',
              head: [],
              body: [{ cells: [{ isHeader: false, blocks: [] }] }],
            },
          ],
        },
      ],
    })
    assert.deepEqual(validateIr(standardNoHeader), [])
  })

  it('walkBlocks traverses all nested block containers in pre-order', () => {
    const blocks: IrBlock[] = [
      {
        id: 'bq',
        kind: 'blockquote',
        blocks: [{ id: 'bq-p', kind: 'paragraph', inlines: [] }],
      },
      {
        id: 'aside',
        kind: 'aside',
        blocks: [{ id: 'aside-p', kind: 'paragraph', inlines: [] }],
      },
      {
        id: 'fig',
        kind: 'figure',
        assetId: 'a1',
        caption: [{ id: 'fig-cap', kind: 'paragraph', inlines: [] }],
      },
      {
        id: 'list',
        kind: 'list',
        ordered: false,
        style: 'bullet',
        items: [
          {
            blocks: [{ id: 'li-p', kind: 'paragraph', inlines: [] }],
            sublists: [
              {
                id: 'sublist',
                kind: 'list',
                ordered: true,
                style: 'number',
                items: [{ blocks: [{ id: 'subli-p', kind: 'paragraph', inlines: [] }] }],
              },
            ],
          },
        ],
      },
      {
        id: 'tbl',
        kind: 'table',
        head: [{ cells: [{ isHeader: true, blocks: [{ id: 'th-p', kind: 'paragraph', inlines: [] }] }] }],
        body: [{ cells: [{ isHeader: false, blocks: [{ id: 'td-p', kind: 'paragraph', inlines: [] }] }] }],
        foot: [{ cells: [{ isHeader: false, blocks: [{ id: 'tf-p', kind: 'paragraph', inlines: [] }] }] }],
      },
    ]

    const visited: string[] = []
    walkBlocks(blocks, (b) => {
      if (b.id) visited.push(b.id)
    })

    assert.deepEqual(visited, [
      'bq',
      'bq-p',
      'aside',
      'aside-p',
      'fig',
      'fig-cap',
      'list',
      'li-p',
      'sublist',
      'subli-p',
      'tbl',
      'th-p',
      'td-p',
      'tf-p',
    ])
  })

  it('extractPlainText concatenates text verbatim across nested inline variants', () => {
    const inlines: IrInline[] = [
      { kind: 'anchor', id: 'a1' },
      { kind: 'text', text: '  Hello\u00A0world- ' },
      {
        kind: 'link',
        target: { kind: 'page', label: '10' },
        children: [{ kind: 'text', text: 'see' }, { kind: 'break' }, { kind: 'text', text: 'p.10' }],
      },
      { kind: 'pageBreak', label: '10', pdfPageIndex: 9 },
      { kind: 'noteRef', noteId: 'n1', label: '[1]' },
      { kind: 'math', mathml: '<math><mn>2</mn></math>' },
      { kind: 'text', text: '!' },
    ]

    assert.equal(extractPlainText(inlines), '  Hello\u00A0world- see p.10[1]!')
  })
})
