import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFString, StandardFonts } from 'pdf-lib'
import type { PdfBook, PLine } from '../src/engine/pdfepub/analyze.ts'
import { buildStructure, type Figure, type SNode, type UaRole } from '../src/engine/pdfua/structure.ts'
import { planPages, writeUa } from '../src/engine/pdfua/write.ts'
import { irTableToSNode, uaStructureToIr, validateIr, type IrTableBlock } from '../src/engine/ir/index.ts'

const line = (
  text: string,
  x0: number,
  x1: number,
  y: number,
  size: number,
  key: string,
  bold = false,
  page = 0,
): PLine => ({
  runs: [{ text, x0, x1, font: bold ? 'Helvetica-Bold' : 'Helvetica', size, bold, italic: false }],
  x0,
  x1,
  y,
  base: y + size * 0.8,
  size,
  font: bold ? 'Helvetica-Bold' : 'Helvetica',
  text,
  marker: false,
  key,
  page,
  col: 40,
})

const PNG_1X1 = Uint8Array.from(
  Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'),
)

test('buildStructure + writeUa emit full PDF/UA-1 Table > Caption, THead, TBody, TR, TH(Scope, ID), TD(Headers, ColSpan, RowSpan)', async () => {
  const H = 560
  const capLine = line('Table 1. Quarterly Summary', 40, 210, 152, 10, 'Helvetica 10')
  const cells: PLine[] = [
    // Row 0: column headers (bold)
    line('Metric', 48, 95, 184, 10, 'Helvetica-Bold 10', true),
    line('Q1', 148, 170, 184, 10, 'Helvetica-Bold 10', true),
    line('Q2', 248, 270, 184, 10, 'Helvetica-Bold 10', true),
    // Row 1: bold row header + colspan=2 cell (no vertical rule at x=240 in row 1)
    line('Revenue', 48, 100, 204, 10, 'Helvetica-Bold 10', true),
    line('Merged Q1+Q2', 160, 260, 204, 10, 'Helvetica 10'),
    // Row 2: bold row header + regular cell + rowspan=2 cell (no horizontal rule at y=240 in col 2)
    line('Cost', 48, 80, 224, 10, 'Helvetica-Bold 10', true),
    line('100', 148, 175, 224, 10, 'Helvetica 10'),
    line('Combined', 248, 310, 234, 10, 'Helvetica 10'),
    // Row 3: bold row header + regular cell
    line('Profit', 48, 85, 244, 10, 'Helvetica-Bold 10', true),
    line('50', 148, 170, 244, 10, 'Helvetica 10'),
  ]
  const body = line('Discussion of the quarterly financial metrics follows below.', 40, 360, 300, 11, 'Helvetica 11')

  const rules = {
    h: [
      { a: 40, b: 340, p: 180 },
      { a: 40, b: 340, p: 200 },
      { a: 40, b: 340, p: 220 },
      { a: 40, b: 240, p: 240 }, // gap in col 2 -> rowspan=2 for cell (2,2)
      { a: 40, b: 340, p: 260 },
    ],
    v: [
      { a: 180, b: 260, p: 40 },
      { a: 180, b: 260, p: 140 },
      { a: 180, b: 200, p: 240 }, // gap in row 1 -> colspan=2 for cell (1,1)
      { a: 220, b: 260, p: 240 },
      { a: 180, b: 260, p: 340 },
    ],
  }

  const book = {
    pages: [
      {
        index: 0,
        width: 420,
        height: H,
        lines: [capLine, ...cells, body],
        images: [],
        fills: [],
        rules,
        shades: [],
      },
    ],
    front: [],
    lead: 14,
    step: 18,
    bodySize: 11,
    numbers: [1],
  } as unknown as PdfBook

  const roles = new Map<string, UaRole>([
    ['Helvetica 11', 'P'],
    ['Helvetica 10', 'P'],
    ['Helvetica-Bold 10', 'P'],
  ])

  const st = buildStructure(book, roles, new Map())
  const table = st.nodes.find((n) => n.tag === 'Table')
  assert.ok(table, 'Table element exists')
  assert.deepEqual(
    table!.kids.map((k) => k.tag),
    ['Caption', 'THead', 'TBody'],
  )
  assert.equal(table!.kids[0].text, 'Table 1. Quarterly Summary')
  assert.ok(!st.nodes.some((n) => n.tag === 'P' && n.lines.includes(capLine)), 'table caption not double-tagged as P')

  const thead = table!.kids[1]
  assert.equal(thead.kids.length, 1)
  const headCells = thead.kids[0].kids
  assert.deepEqual(headCells.map((c) => c.tag), ['TH', 'TH', 'TH'])
  assert.deepEqual(headCells.map((c) => c.scope), ['Column', 'Column', 'Column'])
  assert.deepEqual(headCells.map((c) => c.cellId), ['tbl-0-0-r0-c0', 'tbl-0-0-r0-c1', 'tbl-0-0-r0-c2'])

  const tbody = table!.kids[2]
  assert.equal(tbody.kids.length, 3)

  // Row 1: row header + colspan=2 TD
  const r1 = tbody.kids[0].kids
  assert.deepEqual(r1.map((c) => c.tag), ['TH', 'TD'])
  assert.equal(r1[0].scope, 'Row')
  assert.equal(r1[0].cellId, 'tbl-0-0-r1-c0')
  assert.equal(r1[1].colSpan, 2)
  assert.deepEqual(r1[1].headers, ['tbl-0-0-r0-c1', 'tbl-0-0-r0-c2', 'tbl-0-0-r1-c0'])

  // Row 2: row header + normal TD + rowspan=2 TD
  const r2 = tbody.kids[1].kids
  assert.deepEqual(r2.map((c) => c.tag), ['TH', 'TD', 'TD'])
  assert.equal(r2[0].scope, 'Row')
  assert.equal(r2[0].cellId, 'tbl-0-0-r2-c0')
  assert.equal(r2[1].headers, undefined)
  assert.equal(r2[2].rowSpan, 2)
  assert.deepEqual(r2[2].headers, ['tbl-0-0-r0-c2', 'tbl-0-0-r2-c0', 'tbl-0-0-r3-c0'])

  // Row 3: row header + normal TD
  const r3 = tbody.kids[2].kids
  assert.deepEqual(r3.map((c) => c.tag), ['TH', 'TD'])
  assert.equal(r3[0].scope, 'Row')
  assert.equal(r3[0].cellId, 'tbl-0-0-r3-c0')

  // Emit PDF bytes and inspect StructElem dictionaries directly
  const doc = await PDFDocument.create()
  const page = doc.addPage([420, H])
  const font = await doc.embedFont(StandardFonts.Helvetica)
  const bold = await doc.embedFont(StandardFonts.HelveticaBold)
  for (const l of book.pages[0].lines) {
    page.drawText(l.text, { x: l.x0, y: H - l.base, size: l.size, font: l.runs[0].bold ? bold : font })
  }
  for (const r of rules.h) {
    page.drawLine({ start: { x: r.a, y: H - r.p }, end: { x: r.b, y: H - r.p } })
  }
  for (const r of rules.v) {
    page.drawLine({ start: { x: r.p, y: H - r.a }, end: { x: r.p, y: H - r.b } })
  }

  const bytes = new Uint8Array(await doc.save())
  const plan = await planPages(bytes)
  const out = writeUa(plan, book, st, { title: 'Table Probe', author: 'A', lang: 'en', subject: '', keywords: '' }, { cropToTrim: false })
  const pdfBytes = await out.pdf
  const raw = new TextDecoder('latin1').decode(pdfBytes)

  assert.match(raw, /\/S \/Table\b/)
  assert.match(raw, /\/S \/Caption\b/)
  assert.match(raw, /\/S \/THead\b/)
  assert.match(raw, /\/S \/TBody\b/)
  assert.match(raw, /\/S \/TH\b/)
  assert.match(raw, /\/S \/TD\b/)
  assert.match(raw, /\/Scope \/Column\b/)
  assert.match(raw, /\/Scope \/Row\b/)
  assert.match(raw, /\/ID \(tbl-0-0-r0-c0\)/)
  assert.match(raw, /\/ID \(tbl-0-0-r1-c0\)/)
  assert.match(raw, /\/ColSpan 2\b/)
  assert.match(raw, /\/RowSpan 2\b/)
  assert.match(raw, /\/Headers\s*\[/)

  // Also parse the PDF StructTreeRoot with pdf-lib to verify exact dictionary fields
  const written = await PDFDocument.load(pdfBytes)
  const structElems: PDFDict[] = []
  for (const [, obj] of written.context.enumerateIndirectObjects()) {
    if (obj instanceof PDFDict && obj.get(PDFName.of('Type')) === PDFName.of('StructElem')) {
      structElems.push(obj)
    }
  }
  const byTag = (tag: string) => structElems.filter((d) => d.get(PDFName.of('S')) === PDFName.of(tag))
  assert.equal(byTag('Table').length, 1)
  assert.equal(byTag('THead').length, 1)
  assert.equal(byTag('TBody').length, 1)
  assert.equal(byTag('Caption').length, 1)
  assert.equal(byTag('TH').length, 6)

  const thIds = byTag('TH').map((d) => (d.get(PDFName.of('ID')) as PDFString)?.decodeText())
  assert.deepEqual(thIds.sort(), [
    'tbl-0-0-r0-c0',
    'tbl-0-0-r0-c1',
    'tbl-0-0-r0-c2',
    'tbl-0-0-r1-c0',
    'tbl-0-0-r2-c0',
    'tbl-0-0-r3-c0',
  ])

  const spannedColTd = byTag('TD').find((d) => {
    const a = d.lookupMaybe(PDFName.of('A'), PDFDict)
    return (a?.get(PDFName.of('ColSpan')) as PDFNumber | undefined)?.asNumber() === 2
  })
  assert.ok(spannedColTd, 'colspan=2 TD struct element exists')
  const colHeaders = spannedColTd!
    .lookupMaybe(PDFName.of('A'), PDFDict)!
    .lookupMaybe(PDFName.of('Headers'), PDFArray)!
    .asArray()
    .map((x) => (x as PDFString).decodeText())
  assert.deepEqual(colHeaders, ['tbl-0-0-r0-c1', 'tbl-0-0-r0-c2', 'tbl-0-0-r1-c0'])
})

test('buildStructure wraps all rows in TBody when table has no header row', () => {
  const cells: PLine[] = [
    line('A1', 48, 80, 184, 10, 'Helvetica 10'),
    line('B1', 158, 190, 184, 10, 'Helvetica 10'),
    line('A2', 48, 80, 204, 10, 'Helvetica 10'),
    line('B2', 158, 190, 204, 10, 'Helvetica 10'),
  ]
  const book = {
    pages: [
      {
        index: 0,
        width: 420,
        height: 560,
        lines: cells,
        images: [],
        fills: [],
        rules: {
          h: [180, 200, 220].map((p) => ({ a: 40, b: 260, p })),
          v: [40, 150, 260].map((p) => ({ a: 180, b: 220, p })),
        },
        shades: [],
      },
    ],
    front: [],
    lead: 14,
    step: 18,
    bodySize: 11,
    numbers: [1],
  } as unknown as PdfBook

  const roles = new Map<string, UaRole>([['Helvetica 10', 'P']])
  const st = buildStructure(book, roles, new Map())
  const table = st.nodes.find((n) => n.tag === 'Table')
  assert.ok(table)
  assert.deepEqual(table!.kids.map((k) => k.tag), ['TBody'])
  assert.equal(table!.kids[0].kids.length, 2)
})

test('irTableToSNode converts IrTableBlock with caption, head, body, foot, scope, spans, headers, and pdfLines', () => {
  let id = 0
  const mk = (tag: string): SNode => ({ id: id++, tag, kids: [], lines: [] })
  const owned = new Map<PLine, SNode>()
  const own = (l: PLine, n: SNode) => {
    n.lines.push(l)
    owned.set(l, n)
  }

  const hLine1 = line('Item', 40, 100, 100, 10, 'Helvetica-Bold 10', true)
  const hLine2 = line('Val1', 120, 160, 100, 10, 'Helvetica-Bold 10', true)
  const hLine3 = line('Val2', 180, 220, 100, 10, 'Helvetica-Bold 10', true)
  const rLine = line('Total', 40, 90, 120, 10, 'Helvetica-Bold 10', true)
  const dLine = line('Merged', 120, 200, 120, 10, 'Helvetica 10')
  const fLine1 = line('Note', 40, 80, 140, 10, 'Helvetica 10')
  const fLine2 = line('All', 120, 200, 140, 10, 'Helvetica 10')

  const irTable: IrTableBlock = {
    kind: 'table',
    caption: [{ kind: 'text', text: 'Table 2. Totals' }],
    head: [
      {
        cells: [
          { isHeader: true, scope: 'col', blocks: [{ kind: 'paragraph', inlines: [{ kind: 'text', text: 'Item' }] }], provenance: { pdfLines: [hLine1] } },
          { isHeader: true, scope: 'col', blocks: [{ kind: 'paragraph', inlines: [{ kind: 'text', text: 'Val1' }] }], provenance: { pdfLines: [hLine2] } },
          { isHeader: true, scope: 'col', blocks: [{ kind: 'paragraph', inlines: [{ kind: 'text', text: 'Val2' }] }], provenance: { pdfLines: [hLine3] } },
        ],
      },
    ],
    body: [
      {
        cells: [
          { isHeader: true, scope: 'row', blocks: [{ kind: 'paragraph', inlines: [{ kind: 'text', text: 'Total' }] }], provenance: { pdfLines: [rLine] } },
          { isHeader: false, colspan: 2, blocks: [{ kind: 'paragraph', inlines: [{ kind: 'text', text: 'Merged' }] }], provenance: { pdfLines: [dLine] } },
        ],
      },
    ],
    foot: [
      {
        cells: [
          { isHeader: false, blocks: [{ kind: 'paragraph', inlines: [{ kind: 'text', text: 'Note' }] }], provenance: { pdfLines: [fLine1] } },
          { isHeader: false, colspan: 2, headers: ['custom-h'], blocks: [{ kind: 'paragraph', inlines: [{ kind: 'text', text: 'All' }] }], provenance: { pdfLines: [fLine2] } },
        ],
      },
    ],
  }

  const sTable = irTableToSNode(irTable, mk, own, 'tbl-0-1')
  assert.equal(sTable.tag, 'Table')
  assert.deepEqual(sTable.kids.map((k) => k.tag), ['Caption', 'THead', 'TBody', 'TFoot'])
  assert.equal(sTable.kids[0].text, 'Table 2. Totals')

  const theadTr = sTable.kids[1].kids[0]
  assert.deepEqual(theadTr.kids.map((c) => c.cellId), ['tbl-0-1-r0-c0', 'tbl-0-1-r0-c1', 'tbl-0-1-r0-c2'])
  assert.deepEqual(theadTr.kids.map((c) => c.scope), ['Column', 'Column', 'Column'])

  const tbodyTr = sTable.kids[2].kids[0]
  assert.equal(tbodyTr.kids[0].tag, 'TH')
  assert.equal(tbodyTr.kids[0].scope, 'Row')
  assert.equal(tbodyTr.kids[0].cellId, 'tbl-0-1-r1-c0')
  assert.equal(tbodyTr.kids[1].tag, 'TD')
  assert.equal(tbodyTr.kids[1].colSpan, 2)
  assert.deepEqual(tbodyTr.kids[1].headers, ['tbl-0-1-r0-c1', 'tbl-0-1-r0-c2', 'tbl-0-1-r1-c0'])

  const tfootTr = sTable.kids[3].kids[0]
  assert.deepEqual(tfootTr.kids[1].headers, ['custom-h'])
  assert.equal(owned.get(dLine), tbodyTr.kids[1])
  assert.equal(owned.get(hLine1), theadTr.kids[0])
})

test('uaStructureToIr builds a valid IrBook preserving sections, headings, lists, tables, figures/assets, notes, TOC, and pdfLines', () => {
  const h1 = line('Chapter 1', 40, 140, 50, 20, 'H 20', true, 0)
  const p1 = line('Introductory paragraph.', 40, 240, 90, 11, 'B 11', false, 0)
  const cap = line('Table 1. Data', 40, 140, 140, 10, 'B 10', false, 0)
  const th1 = line('Key', 48, 80, 165, 10, 'HB 10', true, 0)
  const th2 = line('Val', 158, 190, 165, 10, 'HB 10', true, 0)
  const td1 = line('Alpha', 48, 90, 185, 10, 'B 10', false, 0)
  const td2 = line('42', 158, 175, 185, 10, 'B 10', false, 0)
  const bulletLbl = line('•', 40, 48, 220, 11, 'B 11', false, 0)
  const bulletBody = line('First bullet item.', 58, 200, 220, 11, 'B 11', false, 0)
  const figCap = line('Figure 1. Sample graphic', 40, 200, 360, 9, 'C 9', false, 0)
  const noteLine = line('1 Footnote explanation.', 40, 220, 480, 9, 'N 9', false, 0)
  const tocLine = line('Chapter 1 1', 40, 300, 50, 11, 'B 11', false, 1)

  const fig: Figure = {
    page: 0,
    box: { x0: 40, y0: 210, x1: 160, y1: 310 },
    lines: [],
    caption: 'Figure 1. Sample graphic',
    image: PNG_1X1,
    vector: false,
  }

  let nextId = 0
  const mk = (tag: string, lines: PLine[] = [], extra: Partial<SNode> = {}): SNode => ({
    id: nextId++,
    tag,
    kids: [],
    lines,
    ...extra,
  })

  const root = mk('Document')
  const tocSect = mk('Sect')
  const tocNode = mk('TOC')
  tocNode.kids.push(mk('TOCI', [tocLine], { text: 'Chapter 1 1' }))
  tocSect.kids.push(tocNode)

  const chapSect = mk('Sect')
  const h1Node = mk('H1', [h1], { text: 'Chapter 1' })
  const pNode = mk('P', [p1])
  const listNode = mk('L')
  const liNode = mk('LI')
  liNode.kids.push(mk('Lbl', [bulletLbl], { text: '•' }), mk('LBody', [bulletBody]))
  listNode.kids.push(liNode)

  const tableNode = mk('Table')
  tableNode.kids.push(
    mk('Caption', [cap], { text: 'Table 1. Data' }),
    (() => {
      const thead = mk('THead')
      const tr = mk('TR')
      tr.kids.push(
        mk('TH', [th1], { scope: 'Column', cellId: 'tbl-0-0-r0-c0', text: 'Key' }),
        mk('TH', [th2], { scope: 'Column', cellId: 'tbl-0-0-r0-c1', text: 'Val' }),
      )
      thead.kids.push(tr)
      return thead
    })(),
    (() => {
      const tbody = mk('TBody')
      const tr = mk('TR')
      tr.kids.push(mk('TD', [td1], { text: 'Alpha' }), mk('TD', [td2], { text: '42' }))
      tbody.kids.push(tr)
      return tbody
    })(),
  )

  const figNode = mk('Figure', [], { figure: fig, alt: 'A 1x1 sample graphic' })
  fig.node = figNode
  const figCapNode = mk('Caption', [figCap], { text: 'Figure 1. Sample graphic' })
  const noteNode = mk('Note', [noteLine], { text: '1 Footnote explanation.' })

  chapSect.kids.push(h1Node, pNode, listNode, tableNode, figNode, figCapNode, noteNode)
  root.kids.push(tocSect, chapSect)

  const book = {
    pages: [
      { index: 0, width: 420, height: 560, lines: [h1, p1, cap, th1, th2, td1, td2, bulletLbl, bulletBody, figCap, noteLine], images: [], fills: [] },
      { index: 1, width: 420, height: 560, lines: [tocLine], images: [], fills: [] },
    ],
    front: [],
    lead: 14,
    step: 18,
    bodySize: 11,
    numbers: [1, 2],
    labels: ['1', '2'],
  } as unknown as PdfBook

  const st = {
    root,
    owner: new Map(),
    figures: [fig],
    headings: [h1Node],
    nodes: [],
    tocEntries: [],
    hidden: [],
    splits: [],
    refused: [],
    risk: new Map(),
  }

  const ir = uaStructureToIr(book, st, { title: 'Test Book', language: 'en', profile: 'accessible' })
  assert.equal(ir.version, 1)
  assert.equal(ir.sourceKind, 'pdf')
  assert.equal(ir.meta.title, 'Test Book')
  assert.equal(ir.sections.length, 2)
  assert.equal(Object.keys(ir.assets).length, 1)
  assert.equal(Object.keys(ir.notes).length, 1)

  const issues = validateIr(ir)
  assert.deepEqual(
    issues.filter((i) => i.level === 'error'),
    [],
    `unexpected IR validation errors: ${JSON.stringify(issues)}`,
  )

  const chap = ir.sections[1]
  assert.equal(chap.blocks[0].kind, 'heading')
  assert.deepEqual(chap.blocks[0].provenance?.pdfLines, [h1])
  assert.equal(chap.blocks[1].kind, 'paragraph')
  assert.deepEqual(chap.blocks[1].provenance?.pdfLines, [p1])
  assert.equal(chap.blocks[2].kind, 'list')
  assert.equal(chap.blocks[3].kind, 'table')
  const tbl = chap.blocks[3]
  if (tbl.kind === 'table') {
    assert.equal(tbl.head.length, 1)
    assert.equal(tbl.body.length, 1)
    assert.equal(tbl.head[0].cells[0].isHeader, true)
    assert.equal(tbl.head[0].cells[0].scope, 'col')
    assert.deepEqual(tbl.head[0].cells[0].provenance?.pdfLines, [th1])
  }
  assert.equal(chap.blocks[4].kind, 'figure')
  if (chap.blocks[4].kind === 'figure') {
    assert.ok(ir.assets[chap.blocks[4].assetId])
    assert.equal(ir.assets[chap.blocks[4].assetId].alt, 'A 1x1 sample graphic')
    assert.ok(chap.blocks[4].caption?.length)
  }
})
