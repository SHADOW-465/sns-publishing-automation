import { imageMime, imageSize } from '../../epub/image.ts'
import { labelsFor, sectionTypeOf, type SectionType } from '../../epub/locale.ts'
import type { BookMeta } from '../../epub/package.ts'
import { pageTop } from '../../pdf/layout.ts'
import type { PdfBook, PLine } from '../../pdfepub/analyze.ts'
import { DEFAULT_TYPOGRAPHY } from '../../pdfepub/css.ts'
import type { Figure, SNode, Structure } from '../../pdfua/structure.ts'
import type {
  IrAsset,
  IrBlock,
  IrBook,
  IrFigureBlock,
  IrHeadingBlock,
  IrInline,
  IrListBlock,
  IrListItem,
  IrMarks,
  IrMeta,
  IrNote,
  IrParagraphBlock,
  IrProvenance,
  IrSection,
  IrTableBlock,
  IrTableCell,
  IrTableRow,
  IrTocBlock,
  IrTocEntry,
} from '../types.ts'
import { extractPlainText } from '../validate.ts'

const SUSPENDED_WORD = /^(?:and|or|to|nor|und|oder|bzw|sowie|bis|y|o|u|ni|et|ou|e|en|of|mit|ohne|wie|als|de|con|sin|para|por)$/i
const ORDERED_MARKER_RE = /^\(?(?:\d{1,3}|[ivxlcdm]{1,6}|[a-z])[.)]$/i

function blockPlainText(blocks: IrBlock[]): string {
  const parts: string[] = []
  for (const b of blocks) {
    switch (b.kind) {
      case 'paragraph':
      case 'heading':
      case 'indexEntry':
        parts.push(extractPlainText(b.inlines).trim())
        break
      case 'blockquote':
      case 'aside':
        parts.push(blockPlainText(b.blocks))
        break
      case 'list':
        for (const it of b.items) parts.push(blockPlainText(it.blocks))
        break
      case 'verse':
        for (const st of b.stanzas) {
          for (const ln of st) parts.push(extractPlainText(ln).trim())
        }
        break
      case 'table':
        if (b.caption) parts.push(extractPlainText(b.caption).trim())
        break
      case 'toc':
        for (const e of b.entries) parts.push(extractPlainText(e.inlines).trim())
        break
      default:
        break
    }
  }
  return parts.filter(Boolean).join(' ')
}

function collectBlockPdfLines(blocks: IrBlock[], out: PLine[], seen: Set<PLine>): void {
  const add = (ls?: PLine[]) => {
    if (!ls) return
    for (const l of ls) {
      if (!seen.has(l)) {
        seen.add(l)
        out.push(l)
      }
    }
  }
  for (const b of blocks) {
    add(b.provenance?.pdfLines)
    switch (b.kind) {
      case 'blockquote':
      case 'aside':
        collectBlockPdfLines(b.blocks, out, seen)
        break
      case 'figure':
        if (b.caption) collectBlockPdfLines(b.caption, out, seen)
        break
      case 'list':
        for (const it of b.items) {
          add(it.provenance?.pdfLines)
          collectBlockPdfLines(it.blocks, out, seen)
          if (it.sublists) collectBlockPdfLines(it.sublists, out, seen)
        }
        break
      case 'table':
        for (const r of [...b.head, ...b.body, ...(b.foot ?? [])]) {
          add(r.provenance?.pdfLines)
          for (const c of r.cells) {
            add(c.provenance?.pdfLines)
            collectBlockPdfLines(c.blocks, out, seen)
          }
        }
        break
      default:
        break
    }
  }
}

function cellPdfLines(cell: IrTableCell): PLine[] {
  const out: PLine[] = []
  const seen = new Set<PLine>()
  if (cell.provenance?.pdfLines) {
    for (const l of cell.provenance.pdfLines) {
      if (!seen.has(l)) {
        seen.add(l)
        out.push(l)
      }
    }
  }
  collectBlockPdfLines(cell.blocks, out, seen)
  return out
}

/**
 * Convert a canonical `IrTableBlock` into a PDF/UA-1 `SNode` tree
 * (`Table > Caption?, THead?, TBody?, TFoot?`) with `TH(Scope, ID)` and `TD(Headers, ColSpan, RowSpan)`.
 */
export function irTableToSNode(
  table: IrTableBlock,
  mk: (tag: string) => SNode,
  own: (l: PLine, n: SNode) => void,
  tableKey?: string,
): SNode {
  const root = mk('Table')
  const prefix = tableKey ?? (table.id ? `tbl-${table.id}` : `tbl-${root.id}`)

  if (table.caption?.length) {
    const capText = extractPlainText(table.caption).trim()
    if (capText) {
      const cap = mk('Caption')
      cap.text = capText
      root.kids.push(cap)
    }
  }

  const colThs: { c: number; colspan: number; id: string }[] = []
  const rowThs: { r: number; rowspan: number; id: string }[] = []
  const pendingTds: { r: number; c: number; rowspan: number; colspan: number; explicitHeaders: boolean; node: SNode }[] = []

  const occupied: boolean[][] = []
  const markOccupied = (r0: number, c0: number, rs: number, cs: number) => {
    for (let r = r0; r < r0 + rs; r++) {
      if (!occupied[r]) occupied[r] = []
      for (let c = c0; c < c0 + cs; c++) occupied[r][c] = true
    }
  }

  let globalRow = 0
  const buildSection = (rows: IrTableRow[], sectionTag: 'THead' | 'TBody' | 'TFoot') => {
    if (!rows.length) return
    const secNode = mk(sectionTag)
    for (const row of rows) {
      const r = globalRow++
      if (!occupied[r]) occupied[r] = []
      const tr = mk('TR')
      let cCursor = 0
      for (const cell of row.cells) {
        while (occupied[r][cCursor]) cCursor++
        const c = cCursor
        const rs = Math.max(1, cell.rowspan ?? 1)
        const cs = Math.max(1, cell.colspan ?? 1)
        markOccupied(r, c, rs, cs)
        cCursor += cs

        const isTh = cell.isHeader || sectionTag === 'THead'
        const cellNode = mk(isTh ? 'TH' : 'TD')
        if (isTh) {
          const scope: 'Column' | 'Row' =
            cell.scope === 'row' || cell.scope === 'rowgroup' ? 'Row' : 'Column'
          const cellId = `${prefix}-r${r}-c${c}`
          cellNode.scope = scope
          cellNode.cellId = cellId
          if (scope === 'Column') colThs.push({ c, colspan: cs, id: cellId })
          else rowThs.push({ r, rowspan: rs, id: cellId })
        } else {
          if (cell.headers?.length) cellNode.headers = [...cell.headers]
          if (cs > 1 || rs > 1) {
            pendingTds.push({
              r,
              c,
              rowspan: rs,
              colspan: cs,
              explicitHeaders: !!cell.headers?.length,
              node: cellNode,
            })
          }
        }
        if (rs > 1) cellNode.rowSpan = rs
        if (cs > 1) cellNode.colSpan = cs

        const lines = cellPdfLines(cell)
        for (const l of lines) own(l, cellNode)
        const txt = blockPlainText(cell.blocks) || lines.map((l) => l.text.trim()).filter(Boolean).join(' ')
        cellNode.text = txt
        tr.kids.push(cellNode)
      }
      if (tr.kids.length) secNode.kids.push(tr)
    }
    if (secNode.kids.length) root.kids.push(secNode)
  }

  buildSection(table.head, 'THead')
  buildSection(table.body, 'TBody')
  if (table.foot?.length) buildSection(table.foot, 'TFoot')

  for (const td of pendingTds) {
    if (td.explicitHeaders) continue
    const cEnd = td.c + td.colspan - 1
    const rEnd = td.r + td.rowspan - 1
    const ids: string[] = []
    for (const th of colThs) {
      if (th.c <= cEnd && th.c + th.colspan - 1 >= td.c && !ids.includes(th.id)) ids.push(th.id)
    }
    for (const th of rowThs) {
      if (th.r <= rEnd && th.r + th.rowspan - 1 >= td.r && !ids.includes(th.id)) ids.push(th.id)
    }
    if (ids.length) td.node.headers = ids
  }

  return root
}

function marksOfRun(r: PLine['runs'][number]): IrMarks | undefined {
  const m: IrMarks = {}
  if (r.bold) m.bold = true
  if (r.italic) m.italic = true
  if (r.sc || r.scFont) m.smallCaps = true
  if (r.sup) m.sup = true
  if (r.sub) m.sub = true
  if (r.ul) m.underline = true
  return Object.keys(m).length ? m : undefined
}

function sameMarks(a?: IrMarks, b?: IrMarks): boolean {
  if (!a && !b) return true
  if (!a || !b) return false
  return (
    !!a.bold === !!b.bold &&
    !!a.italic === !!b.italic &&
    !!a.smallCaps === !!b.smallCaps &&
    !!a.sup === !!b.sup &&
    !!a.sub === !!b.sub &&
    !!a.underline === !!b.underline
  )
}

function linesToInlines(lines: PLine[], fallbackText?: string): IrInline[] {
  if (!lines.length) {
    const t = fallbackText?.trim()
    return t ? [{ kind: 'text', text: t }] : []
  }
  const out: IrInline[] = []
  for (let li = 0; li < lines.length; li++) {
    const l = lines[li]
    if (li > 0) {
      const prev = lines[li - 1]
      const prevTxt = prev.text.trimEnd()
      const nextTxt = l.text.trimStart()
      const hyphenSplit = /(\p{L}{2,})[-\u2010\u2011]$/u.test(prevTxt) && /^(\p{Ll}{2,})/u.test(nextTxt)
      const firstWord = nextTxt.match(/^(\p{L}+)/u)?.[1] ?? ''
      if (hyphenSplit && !SUSPENDED_WORD.test(firstWord)) {
        for (let k = out.length - 1; k >= 0; k--) {
          const item = out[k]
          if (item.kind === 'text' && item.text.length > 0) {
            item.text = item.text.replace(/[-\u2010\u2011]\s*$/u, '')
            break
          }
        }
      } else {
        const lastInline = out[out.length - 1]
        const prevEndsSpace = lastInline?.kind === 'text' && /\s$/.test(lastInline.text)
        const nextStartsSpace = /^\s/.test(l.text)
        if (!prevEndsSpace && !nextStartsSpace && out.length > 0) {
          out.push({ kind: 'text', text: ' ' })
        }
      }
    }

    if (l.replaceWith) {
      out.push({ kind: 'text', text: l.replaceWith })
      continue
    }
    if (!l.runs?.length && l.text) {
      out.push({ kind: 'text', text: l.text })
      continue
    }
    for (const r of l.runs) {
      if (!r.text) continue
      const marks = marksOfRun(r)
      const prev = out[out.length - 1]
      if (prev?.kind === 'text' && sameMarks(prev.marks, marks)) {
        prev.text += r.text
      } else {
        out.push({ kind: 'text', text: r.text, ...(marks ? { marks } : {}) })
      }
    }
  }
  return out
}

function allNodeLines(n: SNode): PLine[] {
  const out: PLine[] = []
  const seen = new Set<PLine>()
  const visit = (cur: SNode) => {
    for (const l of cur.lines) {
      if (!seen.has(l)) {
        seen.add(l)
        out.push(l)
      }
    }
    for (const k of cur.kids) visit(k)
  }
  visit(n)
  return out
}

function bboxOfLines(ls: PLine[]): [number, number, number, number] | undefined {
  if (!ls.length) return undefined
  return [
    Math.round(Math.min(...ls.map((l) => l.x0)) * 10) / 10,
    Math.round(Math.min(...ls.map((l) => l.y)) * 10) / 10,
    Math.round(Math.max(...ls.map((l) => l.x1)) * 10) / 10,
    Math.round(Math.max(...ls.map((l) => l.base)) * 10) / 10,
  ]
}

/**
 * Walk a PDF/UA `Structure` tree (`st.root`) and convert it into a canonical `IrBook`
 * (`sourceKind: 'pdf'`), preserving `IrProvenance.pdfLines` and `IrAsset` entries.
 */
export function uaStructureToIr(book: PdfBook, st: Structure, meta?: Partial<IrMeta>): IrBook {
  const baseMeta = (book.meta ?? {}) as Partial<BookMeta>
  const resolvedMeta: IrMeta = {
    title: meta?.title ?? baseMeta.title ?? '',
    subtitle: meta?.subtitle ?? baseMeta.subtitle ?? '',
    authors: meta?.authors ?? baseMeta.authors ?? '',
    publisher: meta?.publisher ?? baseMeta.publisher ?? '',
    language: meta?.language ?? baseMeta.language ?? 'en',
    eisbn: meta?.eisbn ?? baseMeta.eisbn ?? '',
    printIsbn: meta?.printIsbn ?? baseMeta.printIsbn ?? '',
    rights: meta?.rights ?? baseMeta.rights ?? '',
    certifiedBy: meta?.certifiedBy ?? baseMeta.certifiedBy ?? '',
    conformsTo: meta?.conformsTo ?? baseMeta.conformsTo ?? '',
    profile: meta?.profile ?? baseMeta.profile ?? 'accessible',
    ...(meta?.subject ? { subject: meta.subject } : {}),
    ...(meta?.keywords ? { keywords: meta.keywords } : {}),
  }

  const L = labelsFor(resolvedMeta.language || 'en')
  const printNo = (pdfIdx: number): string => book.labels?.[pdfIdx] ?? String(book.numbers?.[pdfIdx] ?? pdfIdx + 1)

  const provOf = (ls: PLine[], pageIdx?: number, box?: [number, number, number, number]): IrProvenance | undefined => {
    const pIdx = pageIdx ?? ls[0]?.page
    const pdfBox = box ?? bboxOfLines(ls)
    if (!ls.length && !pdfBox && pIdx === undefined) return undefined
    return {
      ...(ls.length ? { pdfLines: [...ls] } : {}),
      ...(pdfBox ? { pdfBox } : {}),
      ...(pIdx !== undefined ? { pdfPageIndex: pIdx, sourcePage: printNo(pIdx) } : {}),
    }
  }

  const assets: Record<string, IrAsset> = {}
  const figureAssetMap = new Map<Figure, string>()
  const notes: Record<string, IrNote> = {}
  let figSeq = 0
  let noteSeq = 0
  let tableCount = 0

  const registerFigureAsset = (n: SNode): string => {
    const fig = n.figure
    if (fig && figureAssetMap.has(fig)) return figureAssetMap.get(fig)!

    const id = `fig-${++figSeq}`
    let data = fig?.image ?? new Uint8Array(0)
    if (!data.length && fig && book.pages[fig.page]) {
      const pg = book.pages[fig.page]
      const top = pageTop(pg) - fig.box.y1
      const bottom = pageTop(pg) - fig.box.y0
      const hit = pg.images.find(
        (im) => im.jpeg?.length && im.x1 > fig.box.x0 - 4 && im.x0 < fig.box.x1 + 4 && im.y1 > top - 4 && im.y0 < bottom + 4,
      )
      if (hit?.jpeg) data = hit.jpeg
    }

    const size = data.length ? imageSize(data) : { width: 0, height: 0 }
    const w = size.width || (fig ? Math.max(1, Math.round(fig.box.x1 - fig.box.x0)) : 0)
    const h = size.height || (fig ? Math.max(1, Math.round(fig.box.y1 - fig.box.y0)) : 0)
    const decorative = !!fig?.ornament
    const alt = n.alt ?? ''

    assets[id] = {
      id,
      data,
      mime: data.length ? imageMime(data, 'image/jpeg') : 'image/png',
      width: w,
      height: h,
      origin: 'pdf',
      alt,
      longDesc: '',
      decorative,
      altSource: decorative ? 'decorative' : 'file',
      approved: !!alt || decorative,
    }
    if (fig) figureAssetMap.set(fig, id)
    return id
  }

  const convertTable = (tableNode: SNode): IrTableBlock => {
    tableCount++
    let caption: IrInline[] | undefined
    const head: IrTableRow[] = []
    const body: IrTableRow[] = []
    const foot: IrTableRow[] = []

    const convertTr = (trNode: SNode, forceHeader = false): IrTableRow | null => {
      const cells: IrTableCell[] = []
      for (const cNode of trNode.kids) {
        if (cNode.tag !== 'TH' && cNode.tag !== 'TD') continue
        const isHeader = cNode.tag === 'TH' || forceHeader
        const cellLines = allNodeLines(cNode)
        const cellProv = provOf(cellLines)
        const childBlocks = cNode.kids.length ? convertKids(cNode.kids, currentSectionId) : []
        const blocks: IrBlock[] = childBlocks.length
          ? childBlocks
          : [
              {
                kind: 'paragraph',
                inlines: linesToInlines(cNode.lines, cNode.text),
                ...(cellProv ? { provenance: cellProv } : {}),
              },
            ]
        const scope =
          cNode.scope === 'Row'
            ? ('row' as const)
            : cNode.scope === 'Column' || isHeader
              ? ('col' as const)
              : undefined
        cells.push({
          isHeader,
          ...(scope ? { scope } : {}),
          ...(cNode.headers?.length ? { headers: [...cNode.headers] } : {}),
          ...((cNode.colSpan ?? 0) > 1 ? { colspan: cNode.colSpan } : {}),
          ...((cNode.rowSpan ?? 0) > 1 ? { rowspan: cNode.rowSpan } : {}),
          blocks,
          ...(cellProv ? { provenance: cellProv } : {}),
        })
      }
      if (!cells.length) return null
      const rowLines = allNodeLines(trNode)
      const rowProv = provOf(rowLines)
      return { cells, ...(rowProv ? { provenance: rowProv } : {}) }
    }

    for (const k of tableNode.kids) {
      if (k.tag === 'Caption') {
        const capInlines = linesToInlines(k.lines, k.text)
        if (capInlines.length) caption = capInlines
      } else if (k.tag === 'THead') {
        for (const tr of k.kids) {
          if (tr.tag === 'TR') {
            const row = convertTr(tr, true)
            if (row) head.push(row)
          }
        }
      } else if (k.tag === 'TBody') {
        for (const tr of k.kids) {
          if (tr.tag === 'TR') {
            const row = convertTr(tr)
            if (row) body.push(row)
          }
        }
      } else if (k.tag === 'TFoot') {
        for (const tr of k.kids) {
          if (tr.tag === 'TR') {
            const row = convertTr(tr)
            if (row) foot.push(row)
          }
        }
      } else if (k.tag === 'TR') {
        const allTh = k.kids.length > 0 && k.kids.every((c) => c.tag === 'TH' && c.scope !== 'Row')
        const row = convertTr(k)
        if (row) {
          if (allTh && head.length === 0 && body.length === 0) head.push(row)
          else body.push(row)
        }
      }
    }

    const tableLines = allNodeLines(tableNode)
    const tableProv = provOf(tableLines)
    return {
      kind: 'table',
      ...(caption ? { caption } : {}),
      head,
      body,
      ...(foot.length ? { foot } : {}),
      ...(tableProv ? { provenance: tableProv } : {}),
    }
  }

  const convertList = (listNode: SNode, sectionId: string): IrListBlock => {
    const items: IrListItem[] = []
    let ordered = false
    let isIllus = false

    for (const li of listNode.kids) {
      if (li.tag !== 'LI') continue
      if (li.illus) isIllus = true
      const lblNode = li.kids.find((c) => c.tag === 'Lbl')
      const marker = lblNode
        ? (lblNode.text ?? lblNode.lines.map((l) => l.text).join(' ')).trim() || undefined
        : undefined
      if (marker && ORDERED_MARKER_RE.test(marker)) ordered = true

      const itemBlocks: IrBlock[] = []
      const sublists: IrListBlock[] = []
      for (const child of li.kids) {
        if (child.tag === 'Lbl') continue
        if (child.tag === 'L') {
          sublists.push(convertList(child, sectionId))
        } else if (child.tag === 'LBody') {
          const directLines = child.lines
          const directProv = provOf(directLines)
          if (directLines.length || (!child.kids.length && child.text)) {
            itemBlocks.push({
              kind: 'paragraph',
              inlines: linesToInlines(directLines, child.text),
              ...(directProv ? { provenance: directProv } : {}),
            })
          }
          for (const sub of child.kids) {
            if (sub.tag === 'L') sublists.push(convertList(sub, sectionId))
            else itemBlocks.push(...convertNode(sub, undefined, sectionId))
          }
        } else {
          itemBlocks.push(...convertNode(child, undefined, sectionId))
        }
      }

      if (!itemBlocks.length && (li.lines.length || li.text)) {
        const liDirectProv = provOf(li.lines)
        itemBlocks.push({
          kind: 'paragraph',
          inlines: linesToInlines(li.lines, li.text),
          ...(liDirectProv ? { provenance: liDirectProv } : {}),
        })
      }

      const liLines = allNodeLines(li)
      const liProv = provOf(liLines)
      items.push({
        ...(marker ? { marker } : {}),
        blocks: itemBlocks,
        ...(sublists.length ? { sublists } : {}),
        ...(liProv ? { provenance: liProv } : {}),
      })
    }

    const listLines = allNodeLines(listNode)
    const listProv = provOf(listLines)
    return {
      kind: 'list',
      ordered,
      style: isIllus ? 'illustration' : ordered ? 'number' : 'bullet',
      items,
      ...(listProv ? { provenance: listProv } : {}),
    }
  }

  const convertToc = (tocNode: SNode): IrTocBlock => {
    const entries: IrTocEntry[] = []
    for (const k of tocNode.kids) {
      if (k.tag === 'TOCI') {
        const ls = allNodeLines(k)
        const prov = provOf(ls)
        const inlines = linesToInlines(ls, k.text)
        const plain = extractPlainText(inlines).trim()
        const m = plain.match(/^(.*?)\s+(\d{1,4}|[ivxlcdm]{1,7})$/i)
        entries.push({
          level: 1,
          inlines,
          ...(m?.[2] ? { pageLabel: m[2] } : {}),
          ...(prov ? { provenance: prov } : {}),
        })
      } else if (k.tag === 'TOC') {
        const nested = convertToc(k)
        entries.push(...nested.entries)
      }
    }
    const tocLines = allNodeLines(tocNode)
    const tocProv = provOf(tocLines)
    return {
      kind: 'toc',
      listKind: 'toc',
      entries,
      ...(tocProv ? { provenance: tocProv } : {}),
    }
  }

  let currentSectionId = 'doc'

  const convertNode = (n: SNode, nextSibling: SNode | undefined, sectionId: string, consumed?: Set<SNode>): IrBlock[] => {
    if (/^H[1-6]$/.test(n.tag)) {
      const level = Number(n.tag.slice(1)) as 1 | 2 | 3 | 4 | 5 | 6
      const ls = n.lines.length ? n.lines : allNodeLines(n)
      const prov = provOf(ls)
      const h: IrHeadingBlock = {
        kind: 'heading',
        level,
        inlines: linesToInlines(n.lines, n.text),
        ...(prov ? { provenance: prov } : {}),
      }
      return [h]
    }

    if (n.tag === 'P' || n.tag === 'Caption') {
      const ls = allNodeLines(n)
      const prov = provOf(ls)
      const p: IrParagraphBlock = {
        kind: 'paragraph',
        variant: n.tag === 'Caption' ? 'caption' : 'body',
        inlines: linesToInlines(n.lines, n.text),
        ...(prov ? { provenance: prov } : {}),
      }
      return [p]
    }

    if (n.tag === 'L') {
      return [convertList(n, sectionId)]
    }

    if (n.tag === 'Table') {
      return [convertTable(n)]
    }

    if (n.tag === 'Figure') {
      const assetId = registerFigureAsset(n)
      const fig = n.figure
      const insideCap = n.kids.find((k) => k.tag === 'Caption')
      const siblingCap = !insideCap && nextSibling?.tag === 'Caption' ? nextSibling : undefined
      if (siblingCap && consumed) consumed.add(siblingCap)
      const capNode = insideCap ?? siblingCap

      let caption: IrBlock[] | undefined
      if (capNode) {
        const capLines = allNodeLines(capNode)
        const capProv = provOf(capLines)
        const capInlines = linesToInlines(capNode.lines, capNode.text)
        if (capInlines.length) {
          caption = [
            {
              kind: 'paragraph',
              variant: 'caption',
              inlines: capInlines,
              ...(capProv ? { provenance: capProv } : {}),
            },
          ]
        }
      } else if (fig?.caption) {
        caption = [{ kind: 'paragraph', variant: 'caption', inlines: [{ kind: 'text', text: fig.caption }] }]
      }

      const figLines = fig?.lines?.length ? fig.lines : n.lines
      const figBox: [number, number, number, number] | undefined = fig
        ? [fig.box.x0, fig.box.y0, fig.box.x1, fig.box.y1]
        : undefined
      const figProv = provOf(figLines, fig?.page, figBox)
      const fb: IrFigureBlock = {
        kind: 'figure',
        assetId,
        ...(caption ? { caption } : {}),
        placement: fig?.logo ? 'logo' : fig?.ornament ? 'ornament' : 'inline',
        ...(fig?.textOver ? { textOver: true } : {}),
        ...(fig?.vector ? { vector: true } : {}),
        ...(figProv ? { provenance: figProv } : {}),
      }
      return [fb]
    }

    if (n.tag === 'Note') {
      const noteId = `note-${++noteSeq}`
      const ls = allNodeLines(n)
      const prov = provOf(ls)
      const plain = (n.text || ls.map((l) => l.text).join(' ')).trim()
      const sourceLabel = plain.match(/^(\d{1,3}|[*†‡])/)?.[1] ?? String(noteSeq)
      notes[noteId] = {
        id: noteId,
        sourceLabel,
        kind: 'footnote',
        sourceSectionId: sectionId,
        blocks: [
          {
            kind: 'paragraph',
            inlines: linesToInlines(n.lines, n.text),
            ...(prov ? { provenance: prov } : {}),
          },
        ],
        ...(prov ? { provenance: prov } : {}),
      }
      return []
    }

    if (n.tag === 'TOC') {
      return [convertToc(n)]
    }

    if (n.kids.length) {
      return convertKids(n.kids, sectionId)
    }

    if (n.lines.length || n.text) {
      const prov = provOf(n.lines)
      return [
        {
          kind: 'paragraph',
          variant: 'body',
          inlines: linesToInlines(n.lines, n.text),
          ...(prov ? { provenance: prov } : {}),
        },
      ]
    }

    return []
  }

  const convertKids = (kids: SNode[], sectionId: string): IrBlock[] => {
    const blocks: IrBlock[] = []
    const consumed = new Set<SNode>()
    for (let i = 0; i < kids.length; i++) {
      const k = kids[i]
      if (consumed.has(k)) continue
      blocks.push(...convertNode(k, kids[i + 1], sectionId, consumed))
    }
    return blocks
  }

  const rawSections: { type: SectionType; navLabel: string; nodes: SNode[] }[] = []
  let loose: SNode[] = []
  const flushLoose = () => {
    if (!loose.length) return
    rawSections.push({ type: 'other', navLabel: L.front, nodes: loose })
    loose = []
  }

  const findHeadingLabel = (nodes: SNode[]): string => {
    for (const k of nodes) {
      if (/^H[1-6]$/.test(k.tag)) {
        const t = (k.text ?? k.lines.map((l) => l.text).join(' ')).trim()
        if (t) return t
      }
    }
    return ''
  }

  for (const child of st.root.kids) {
    if (child.tag === 'Sect') {
      flushLoose()
      const label = findHeadingLabel(child.kids)
      const guessed = label ? sectionTypeOf(label) : undefined
      const type: SectionType = guessed ?? (label ? 'chapter' : 'other')
      rawSections.push({ type, navLabel: label || L.front, nodes: child.kids })
    } else {
      loose.push(child)
    }
  }
  flushLoose()

  const usedIds = new Set<string>()
  let blockSeq = 0
  let secSeq = 0

  const sections: IrSection[] = rawSections.map((raw) => {
    let stem = raw.type === 'other' ? `sec${++secSeq}` : `${raw.type}${++secSeq}`
    while (usedIds.has(stem)) stem = `${stem}-${++secSeq}`
    usedIds.add(stem)
    currentSectionId = stem
    const rawBlocks = convertKids(raw.nodes, stem)
    const blocks = rawBlocks.map((b) => (b.id ? b : { ...b, id: `${stem}-b${++blockSeq}` }))
    const firstLine = raw.nodes.flatMap(allNodeLines)[0]
    const firstPage = firstLine ? printNo(firstLine.page) : undefined
    return {
      id: stem,
      stem,
      type: raw.type,
      navLabel: raw.navLabel,
      ...(firstPage ? { firstPage } : {}),
      blocks,
    }
  })

  return {
    version: 1,
    sourceKind: 'pdf',
    meta: resolvedMeta,
    assets,
    notes,
    sections,
    styles: {
      pdfTypography: DEFAULT_TYPOGRAPHY,
    },
    review: [],
    diagnostics: {
      droppedText: [],
      printPageCount: book.pages?.length ?? 0,
      printPictures: Object.keys(assets).length,
      printTables: tableCount,
    },
  }
}
