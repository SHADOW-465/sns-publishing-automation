import { isPlaceholderAlt } from '../../epub/alt.ts'
import { imageMime, imageSize, mediaType, withRealExt } from '../../epub/image.ts'
import { labelsFor, SECTION_META, sectionTypeOf, type SectionType } from '../../epub/locale.ts'
import type { ReviewItem } from '../../epub/package.ts'
import { languageTag } from '../../lang.ts'
import { hybridBook, rulesOfBlocks } from '../../ai/hybrid.ts'
import { canon, leaderOnly, lineBlocks, omissionFor, retargetLeaders, type BlockLock, type LeaveReason } from '../../ai/lock.ts'
import { sha256 } from '../../ai/sha256.ts'
import { centreIn, decideBook, pdfRoleOf, type DecisionRole } from '../../pdf/decision.ts'
import type { FillBox, ImgBox, Line, PageLayout } from '../../pdf/layout.ts'
import { detectTables, type PdfTable } from '../../pdf/tables.ts'
import { type PdfBook, type PdfRole, type PLine, columnOf, columnStarts } from '../../pdfepub/analyze.ts'
import { columnAlignment } from '../../pdfepub/align.ts'
import { imageWidthPct, pdfPictureAlt, type PdfBuildInput } from '../../pdfepub/build.ts'
import { DEFAULT_TYPOGRAPHY, pdfBookCss } from '../../pdfepub/css.ts'
import { frontParas, isTitleLike } from '../../pdfepub/frontpage.ts'
import { extractFootnotes, type FootNote } from '../../pdfepub/notes.ts'
import { settings } from '../../settings.ts'
import { isLabelLine, PART_LABEL } from '../../structure/labels.ts'
import type {
  IrAsideBlock,
  IrAsset,
  IrBlock,
  IrBlockquoteBlock,
  IrBook,
  IrFigureBlock,
  IrHeadingBlock,
  IrIndexEntryBlock,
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
  IrTocEntry,
} from '../types.ts'
import { collectIrLockText, verifyIrLock } from '../provenance.ts'
import { extractPlainText } from '../validate.ts'

const SUSPENDED_WORD = /^(?:and|or|to|nor|und|oder|bzw|sowie|bis|y|o|u|ni|et|ou|e|en|of|mit|ohne|wie|als|de|con|sin|para|por)$/i
const FOLIO_RE = /^(\d{1,4}|[ivxlcdm]{1,7})$/i
const LIST_MARKER_RE = /^\s*(?:([•●◦▪■·–—-])\s+|\(?(\d{1,3}[.)])|\(?([a-z][.)]))\s*/i

interface DraftSection {
  type: SectionType
  nav: string
  firstPage?: string
  leadPageMarks: string[]
  openerLabel?: IrInline[]
  openerTitle?: IrInline[]
  openerSubtitle?: IrInline[]
  openerAlign?: 'left' | 'center' | 'right'
  blocks: IrBlock[]
  colX0?: number
}

type OmitFlag = {
  furniture?: 'folio' | 'running-head'
  leaderOnly?: boolean
  contentsPage?: boolean
  printFurniture?: boolean
  duplicate?: boolean
  titlePicture?: boolean
  publisherAd?: boolean
  imprintRemoved?: boolean
  inFigure?: boolean
}

function bboxOfLines(ls: Line[]): [number, number, number, number] | undefined {
  if (!ls.length) return undefined
  return [
    Math.round(Math.min(...ls.map((l) => l.x0)) * 10) / 10,
    Math.round(Math.min(...ls.map((l) => l.y)) * 10) / 10,
    Math.round(Math.max(...ls.map((l) => l.x1)) * 10) / 10,
    Math.round(Math.max(...ls.map((l) => l.base)) * 10) / 10,
  ]
}

function marksOfRun(r: Line['runs'][number]): IrMarks | undefined {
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

function linesToInlines(
  ls: PLine[],
  blockAt: (l: PLine) => string | undefined,
  knownNotes: Set<string>,
  opts: { allowLockIds?: boolean; hasLock?: boolean } = {},
): IrInline[] {
  const out: IrInline[] = []
  const hasNote = ls.some((l) => l.runs.some((r) => r.noteId !== undefined))
  const uniqueBlockIds = new Set<string>()
  for (const l of ls) {
    for (const x of [l.dropFrom, l, ...(l.also ?? [])]) {
      if (!x) continue
      const id = blockAt(x)
      if (id) uniqueBlockIds.add(id)
    }
  }
  const attachInlineLock = opts.allowLockIds !== false && !(hasNote && uniqueBlockIds.size > 1)

  for (let li = 0; li < ls.length; li++) {
    const l = ls[li]
    const lockId = attachInlineLock ? blockAt(l) : undefined

    if (li === 0 && l.dropcap) {
      const dropId = attachInlineLock && l.dropFrom ? blockAt(l.dropFrom) : lockId
      out.push({ kind: 'text', text: l.dropcap, ...(dropId ? { lockIds: [dropId] } : {}) })
    }

    if (li > 0) {
      const prev = ls[li - 1]
      const prevTxt = prev.text.trimEnd()
      const nextTxt = l.text.trimStart()
      const hyphenSplit = /(\p{L}{2,})[-\u2010\u2011]$/u.test(prevTxt) && /^(\p{Ll}{2,})/u.test(nextTxt)
      const firstWord = nextTxt.match(/^(\p{L}+)/u)?.[1] ?? ''
      if (hyphenSplit && !SUSPENDED_WORD.test(firstWord)) {
        // Remove trailing line-end hyphen from previous text node when joining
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

    if (l.replaceWith && (!opts.hasLock || canon(l.replaceWith) === canon(l.text))) {
      out.push({ kind: 'text', text: l.replaceWith, ...(lockId ? { lockIds: [lockId] } : {}) })
      continue
    }

    if (!l.runs.length && l.text) {
      out.push({ kind: 'text', text: l.text, ...(lockId ? { lockIds: [lockId] } : {}) })
      continue
    }

    for (const r of l.runs) {
      if (!r.text) continue
      if (r.noteId !== undefined) {
        const noteId = `fn-${r.noteId}`
        if (knownNotes.has(noteId)) {
          out.push({ kind: 'noteRef', noteId, label: r.text.trim() })
          continue
        }
      }
      const marks = marksOfRun(r)
      const prev = out[out.length - 1]
      if (
        prev?.kind === 'text' &&
        sameMarks(prev.marks, marks) &&
        (prev.lockIds?.[0] ?? '') === (lockId ?? '')
      ) {
        prev.text += r.text
      } else {
        out.push({
          kind: 'text',
          text: r.text,
          ...(marks ? { marks } : {}),
          ...(lockId ? { lockIds: [lockId] } : {}),
        })
      }
    }
  }

  return out
}

function tableWidthsPct(t: PdfTable<PLine>): number[] {
  const nC = t.cols.length - 1
  if (nC <= 0) return []
  const span = Math.max(1, t.cols[nC] - t.cols[0])
  const floor = nC >= 7 ? 3 : 10
  const widths = Array.from({ length: nC }, (_, c) => Math.max(floor, Math.round(((t.cols[c + 1] - t.cols[c]) / span) * 100)))
  for (let over = widths.reduce((a, b) => a + b, 0) - 100; over !== 0; over -= Math.sign(over)) {
    const k = over > 0 ? widths.indexOf(Math.max(...widths)) : widths.indexOf(Math.min(...widths))
    widths[k] -= Math.sign(over)
  }
  return widths
}

function pdfTableToIr(
  t: PdfTable<PLine>,
  pageIdx: number,
  sourcePage: string,
  blockAt: (l: PLine) => string | undefined,
  provOf: (ls: PLine[], box?: [number, number, number, number]) => IrProvenance,
  knownNotes: Set<string>,
  hasLock: boolean,
): IrTableBlock {
  const rawAligns = columnAlignment(t)
  const colAligns: ('left' | 'center' | 'right')[] = rawAligns.map((a) => (a === 'justify' ? 'left' : a))
  const nR = t.rows.length - 1

  const convertRow = (r: number, isHeadRow: boolean): IrTableRow | null => {
    const rowCells = t.cells.filter((k) => k.r === r).sort((a, b) => a.c - b.c)
    if (!rowCells.length) return null
    const cells: IrTableCell[] = rowCells.map((k) => {
      const cellProv = provOf(k.lines)
      const inlines = linesToInlines(k.lines, blockAt, knownNotes, { hasLock })
      const align = k.colspan === 1 ? colAligns[k.c] : undefined
      return {
        isHeader: isHeadRow,
        ...(isHeadRow ? { scope: 'col' as const } : {}),
        ...(k.colspan > 1 ? { colspan: k.colspan } : {}),
        ...(k.rowspan > 1 ? { rowspan: k.rowspan } : {}),
        ...(align ? { align } : {}),
        ...(k.shaded ? { bgColor: '#f0f0f0' } : {}),
        ...(k.lines.length ? { provenance: cellProv } : {}),
        blocks: [
          {
            kind: 'paragraph',
            inlines,
            ...(k.lines.length ? { provenance: cellProv } : {}),
          },
        ],
      }
    })
    return { cells }
  }

  const head: IrTableRow[] = []
  const body: IrTableRow[] = []
  for (let r = 0; r < nR; r++) {
    const isHeadRow = t.head && r === 0
    const row = convertRow(r, isHeadRow)
    if (!row) continue
    if (isHeadRow) head.push(row)
    else body.push(row)
  }

  return {
    kind: 'table',
    className: 'tbl',
    colWidthsPct: tableWidthsPct(t),
    colAligns,
    head,
    body,
    provenance: {
      pdfLines: t.lines,
      pdfBox: [t.x0, t.y0, t.x1, t.y1],
      pdfPageIndex: pageIdx,
      sourcePage,
    },
  }
}

function stripListMarkerFromInlines(inlines: IrInline[]): { marker?: string; inlines: IrInline[] } {
  const out = inlines.map((x) => (x.kind === 'text' ? { ...x } : x))
  let marker: string | undefined
  for (let i = 0; i < out.length; i++) {
    const cur = out[i]
    if (cur.kind !== 'text') continue
    const m = cur.text.match(LIST_MARKER_RE)
    if (m) {
      marker = (m[1] ?? m[2] ?? m[3] ?? '').trim() || undefined
      cur.text = cur.text.slice(m[0].length)
    }
    break
  }
  return { marker, inlines: out.filter((x) => x.kind !== 'text' || x.text.length > 0) }
}

/**
 * Convert an analyzed `PdfBook` and `PdfBuildInput` into a canonical `IrBook`
 * with full dual `IrProvenance` and lock verification support.
 */
export function pdfBookToIr(book: PdfBook, input: PdfBuildInput): IrBook {
  const meta: IrMeta = {
    ...input.meta,
    language: languageTag(settings().bookDetails?.language) ?? input.meta.language,
  }
  const lang = meta.language || book.meta.language || 'en'
  const L = labelsFor(lang)
  const review: ReviewItem[] = []
  const droppedText: string[] = []

  // Map original lines to evidence block IDs before footnote extraction / line moves
  const blockOfLine = lineBlocks(book)
  const areaOf = (b: { bbox: [number, number, number, number] }) => (b.bbox[2] - b.bbox[0]) * (b.bbox[3] - b.bbox[1])
  const blockAt = (l: PLine): string | undefined => {
    const hit = blockOfLine.get(l)
    if (hit) return hit
    const evIdx = book.pages[l.page]?.src ?? l.page
    const ev = book.evidence?.[evIdx]
    if (!ev) return undefined
    const x = (l.x0 + l.x1) / 2
    const y = l.y + l.size / 2
    return ev.blocks
      .filter((b) => b.kind === 'text' && centreIn(x, y, b.bbox, 0.5))
      .sort((a, b) => areaOf(a) - areaOf(b))[0]?.id
  }

  const styleRole = new Map<string, PdfRole>(input.styles.map((s) => [s.key, s.role]))
  const hy =
    input.boxes && input.structure !== 'rules' && book.evidence
      ? hybridBook({
          evidence: book.evidence,
          boxes: input.boxes.pages,
          tier: input.boxes.tier,
          rules: rulesOfBlocks(blockOfLine, (l) => l.forced ?? styleRole.get(l.key) ?? 'text'),
        })
      : undefined
  const decisions = hy ? [...(input.decisions ?? []).filter((d) => d.by === 'person'), ...hy.decisions] : input.decisions
  const dec = decideBook(book, decisions)

  const aiLock: BlockLock | undefined = book.lock ? { ...book.lock } : undefined
  const hasLock = !!aiLock && Object.keys(aiLock).length > 0

  const workingPages = book.pages.map((p) => ({ ...p, lines: [...p.lines] }))
  const footnotes: FootNote[] = book.footnotes ?? extractFootnotes(workingPages, book.bodySize)

  const decRoleOf = (l: PLine): DecisionRole | undefined => dec.role.get(l)
  const roleOf = (l: PLine): PdfRole => (dec.role.has(l) ? pdfRoleOf(dec.role.get(l)!) : l.forced ?? styleRole.get(l.key) ?? 'text')
  const printNo = (pdfIdx: number): string => book.labels?.[pdfIdx] ?? String(book.numbers[pdfIdx] ?? pdfIdx + 1)

  const lockIdsForLines = (ls: PLine[]): string[] | undefined => {
    const ids: string[] = []
    for (const l of ls) {
      for (const x of [l.dropFrom, l, ...(l.also ?? [])]) {
        if (!x) continue
        const id = blockAt(x)
        if (id && !ids.includes(id)) ids.push(id)
      }
    }
    return ids.length ? ids : undefined
  }

  const provOfLines = (pageIdx: number) => (ls: PLine[], box?: [number, number, number, number]): IrProvenance => {
    const blockLockIds = lockIdsForLines(ls)
    const pdfBox = box ?? bboxOfLines(ls)
    return {
      ...(blockLockIds ? { blockLockIds } : {}),
      pdfLines: ls,
      ...(pdfBox ? { pdfBox } : {}),
      pdfPageIndex: pageIdx,
      sourcePage: printNo(pageIdx),
    }
  }

  const omitFlag = new Map<string, OmitFlag>()
  const flagId = (id: string | undefined, f: OmitFlag) => {
    if (!id || !aiLock?.[id]) return
    omitFlag.set(id, { ...omitFlag.get(id), ...f })
  }
  const flagLines = (ls: Iterable<PLine>, f: OmitFlag) => {
    for (const l of ls) flagId(blockAt(l), f)
  }

  // Register notes (footnotes)
  const notes: Record<string, IrNote> = {}
  const knownNotes = new Set<string>()

  for (const fn of footnotes) {
    const noteId = `fn-${fn.id}`
    knownNotes.add(noteId)
    const fnLines = fn.lines as PLine[]
    const fnProv = provOfLines(fn.page)(fnLines)
    // Retarget cloned lock if lockOfBook hashed the leading footnote marker with the text
    if (aiLock && fnProv.blockLockIds?.length === 1) {
      const id = fnProv.blockLockIds[0]
      const entry = aiLock[id]
      const textCanon = canon(fn.text)
      const withLabelCanon = canon(`${fn.label} ${fn.text}`)
      if (entry && entry.n !== textCanon.length && entry.n === withLabelCanon.length && sha256(withLabelCanon) === entry.h && textCanon.length > 0) {
        aiLock[id] = { n: textCanon.length, h: sha256(textCanon) }
      }
    }
    notes[noteId] = {
      id: noteId,
      sourceLabel: fn.label,
      kind: 'footnote',
      provenance: fnProv,
      blocks: [
        {
          kind: 'paragraph',
          inlines: [{ kind: 'text', text: fn.text }],
          provenance: fnProv,
        },
      ],
    }
  }

  // Register cover + page images
  const assets: Record<string, IrAsset> = {}
  const usedAssetIds = new Set<string>()
  if (input.cover?.data?.length) {
    const coverSize = imageSize(input.cover.data)
    assets.cover = {
      id: 'cover',
      data: input.cover.data,
      mime: imageMime(input.cover.data, mediaType(input.cover.name)),
      width: coverSize.width,
      height: coverSize.height,
      origin: 'cover',
      alt: L.coverAlt(meta),
      longDesc: '',
      decorative: false,
      altSource: 'file',
      approved: true,
    }
    usedAssetIds.add('cover')
  }

  const registerPageImage = (im: ImgBox, page: PageLayout, imgIdx: number, captionText?: string): string | null => {
    if (!im.jpeg?.length) {
      review.push({ level: 'warn', msg: `Could not extract picture on page ${printNo(page.index)}: check against the PDF.` })
      return null
    }
    const rawName = `images/pg-${page.index + 1}-${imgIdx + 1}.jpg`
    let assetId = withRealExt(rawName, im.jpeg)
    if (usedAssetIds.has(assetId)) {
      let k = 2
      while (usedAssetIds.has(withRealExt(`images/pg-${page.index + 1}-${imgIdx + 1}-${k}.jpg`, im.jpeg))) k++
      assetId = withRealExt(`images/pg-${page.index + 1}-${imgIdx + 1}-${k}.jpg`, im.jpeg)
    }
    usedAssetIds.add(assetId)

    const w = Math.abs(im.x1 - im.x0)
    const h = Math.abs(im.y1 - im.y0)
    const choice = pdfPictureAlt({
      name: assetId,
      typed: input.alt?.[assetId] ?? input.alt?.[im.id] ?? input.alt?.[rawName],
      pictures: input.pictures,
      jpeg: im.jpeg,
      width: w,
      height: h,
      caption: captionText,
      page: { width: page.width },
      ai: input.ai?.[assetId] ?? input.ai?.[im.id] ?? input.ai?.[rawName],
    })
    const size = imageSize(im.jpeg)
    assets[assetId] = {
      id: assetId,
      data: im.jpeg,
      mime: imageMime(im.jpeg, mediaType(assetId)),
      width: size.width || Math.round(w),
      height: size.height || Math.round(h),
      origin: 'pdf',
      alt: choice.alt,
      longDesc: choice.longDesc,
      decorative: choice.decorative,
      altSource: choice.source,
      approved: choice.approved,
    }
    return assetId
  }

  const frontSet = new Set<number>(book.front)
  if (book.halfTitle !== undefined) frontSet.add(book.halfTitle)
  if (book.titlePage !== undefined) frontSet.add(book.titlePage)
  if (book.imprintPage !== undefined) frontSet.add(book.imprintPage)
  const tocSet = new Set<number>(book.contents?.pages ?? [])

  const drafts: DraftSection[] = []
  let cur = null as DraftSection | null
  const seenPageMarks = new Set<string>()

  const ensureSection = (fallbackType: SectionType = 'other', nav = ''): DraftSection => {
    if (cur) return cur
    cur = { type: fallbackType, nav, leadPageMarks: [], blocks: [] }
    return cur
  }
  const pushNewSection = (sec: DraftSection): DraftSection => {
    if (cur) drafts.push(cur)
    cur = sec
    return cur
  }

  // Track lines per evidence block for retargetLeaders
  const linesByBlock = new Map<string, PLine[]>()
  for (const [l, id] of blockOfLine) {
    const arr = linesByBlock.get(id) ?? []
    arr.push(l)
    linesByBlock.set(id, arr)
  }
  const textOfBlock = (id: string) =>
    (linesByBlock.get(id) ?? [])
      .slice()
      .sort((a, b) => a.y - b.y || a.x0 - b.x0)
      .map((l) => l.text)
      .join(' ')

  // Emit front matter and TOC pages first, then body/back matter pages
  let tocDone = false
  for (const page of workingPages) {
    const pageIdx = page.index
    const pageLabel = printNo(pageIdx)
    const provOf = provOfLines(pageIdx)

    // Flag furniture lines
    if (page.furniture?.length) {
      for (const fl of page.furniture) {
        const id = blockAt(fl)
        if (id) flagId(id, { furniture: FOLIO_RE.test(fl.text.trim()) ? 'folio' : 'running-head' })
      }
    }

    // Handle TOC pages
    if (tocSet.has(pageIdx)) {
      if (!tocDone && book.contents) {
        tocDone = true
        const headingLines = page.lines.filter((l) => roleOf(l) === 'title' || roleOf(l) === 'subhead' || sectionTypeOf(l.text.trim()) === 'toc')
        const headingSet = new Set(headingLines)
        const tocSec = pushNewSection({
          type: 'toc',
          nav: headingLines.length ? headingLines.map((l) => l.text.trim()).join(' ') : L.navTitle,
          firstPage: pageLabel,
          leadPageMarks: seenPageMarks.has(pageLabel) ? [] : [pageLabel],
          ...(headingLines.length ? { openerTitle: linesToInlines(headingLines, blockAt, knownNotes, { hasLock }) } : {}),
          blocks: [],
        })
        seenPageMarks.add(pageLabel)

        const usedTocLines = new Set<PLine>(headingLines)
        const entries: IrTocEntry[] = []
        for (const e of book.contents.entries) {
          for (const l of e.lines) {
            usedTocLines.add(l)
            if (leaderOnly(l.text)) flagLines([l], { leaderOnly: true })
          }
          const eLines = e.lines.filter((l) => !leaderOnly(l.text))
          const eIds = lockIdsForLines(eLines)
          if (aiLock && eIds?.length) {
            retargetLeaders(aiLock, textOfBlock, eIds, e.rawPage)
          }
          entries.push({
            level: e.level ?? 1,
            inlines: [{ kind: 'text', text: e.text }],
            ...(e.rawPage ? { pageLabel: e.rawPage } : {}),
            ...(eIds?.length ? { provenance: { ...provOf(eLines), blockLockIds: eIds } } : {}),
          })
        }
        // Any remaining non-entry lines on contents pages (e.g. standalone page numbers)
        for (const tp of book.contents.pages) {
          for (const l of workingPages[tp]?.lines ?? []) {
            if (usedTocLines.has(l) || roleOf(l) === 'drop' || l.skip) continue
            if (FOLIO_RE.test(l.text.trim()) || leaderOnly(l.text)) {
              flagLines([l], leaderOnly(l.text) ? { leaderOnly: true } : { contentsPage: true })
            }
          }
        }
        tocSec.blocks.push({
          kind: 'toc',
          listKind: 'toc',
          centred: book.contents.centred,
          entries,
        })
      }
      continue
    }

    // Handle front matter pages
    if (frontSet.has(pageIdx)) {
      const fType: SectionType =
        pageIdx === book.halfTitle
          ? 'halftitle'
          : pageIdx === book.titlePage
            ? 'title'
            : pageIdx === book.imprintPage
              ? 'copyright'
              : 'other'
      const fNav =
        fType === 'halftitle'
          ? L.halftitle
          : fType === 'title'
            ? L.title
            : fType === 'copyright'
              ? L.copyright
              : L.front
      const keptLines = page.lines.filter((l) => {
        if (roleOf(l) === 'drop') {
          flagLines([l], { printFurniture: true })
          droppedText.push(l.text)
          return false
        }
        if (l.skip) {
          flagLines([l], { duplicate: true })
          return false
        }
        return !!l.text.trim()
      })
      const fSec = pushNewSection({
        type: fType,
        nav: fNav,
        firstPage: pageLabel,
        leadPageMarks: seenPageMarks.has(pageLabel) ? [] : [pageLabel],
        blocks: [],
      })
      seenPageMarks.add(pageLabel)

      // Front images
      page.images.forEach((im, imgIdx) => {
        const assetId = registerPageImage(im, page, imgIdx)
        if (assetId) {
          fSec.blocks.push({
            kind: 'figure',
            assetId,
            widthPct: imageWidthPct(im.x1 - im.x0, page.width * 0.75),
            provenance: { pdfBox: [im.x0, im.y0, im.x1, im.y1], pdfPageIndex: pageIdx, sourcePage: pageLabel },
          })
        }
      })

      if (keptLines.length) {
        if (isTitleLike(keptLines) && (fType === 'halftitle' || fType === 'title')) {
          for (const fp of frontParas(keptLines)) {
            const inlines = linesToInlines(fp.lines, blockAt, knownNotes, { hasLock })
            const prov = provOf(fp.lines)
            if (fp.rank === 2 && !fSec.openerTitle) {
              fSec.blocks.push({ kind: 'heading', level: 1, align: fp.align, inlines, provenance: prov })
            } else {
              fSec.blocks.push({ kind: 'paragraph', variant: 'front', align: fp.align, inlines, provenance: prov })
            }
          }
        } else {
          for (const fp of frontParas(keptLines)) {
            fSec.blocks.push({
              kind: 'paragraph',
              variant: fType === 'copyright' ? 'imprint' : 'front',
              align: fp.align,
              inlines: linesToInlines(fp.lines, blockAt, knownNotes, { hasLock }),
              provenance: provOf(fp.lines),
            })
          }
        }
      }
      continue
    }

    // Body / back matter page
    const tables = detectTables(page)
    const tableLines = new Set<PLine>(tables.flatMap((t) => t.lines))
    const pageLines = page.lines.filter((l) => {
      if (tableLines.has(l)) return false
      if (roleOf(l) === 'drop') {
        flagLines([l], { printFurniture: true })
        droppedText.push(l.text)
        return false
      }
      if (l.skip) {
        flagLines([l], { duplicate: true })
        return false
      }
      if (l.imprint) {
        flagLines([l], { imprintRemoved: true })
        droppedText.push(l.text)
        return false
      }
      return true
    })

    // Dropcap merging (preserving dropFrom provenance)
    for (const l of [...pageLines]) {
      const big = l.runs[0] && l.runs[0].size >= l.size * 2.5 && l.runs[0].text.trim().length <= 2 ? l.runs[0] : null
      const alone = roleOf(l) === 'dropcap' && l.text.trim().length <= 2
      if (!big && !alone) continue
      const letter = (big ?? l.runs[0])?.text.trim() ?? l.text.trim()
      const right = (big ?? l.runs[0])?.x1 ?? l.x1
      const target =
        pageLines
          .filter((t) => t !== l && Math.abs(t.x0 - right) < 8 && t.y >= l.y - book.lead * 4.5 && t.y <= l.y + book.lead)
          .sort((a, b) => a.y - b.y)[0] ?? (big ? l : undefined)
      if (!target) continue
      target.dropcap = letter
      if (target !== l) target.dropFrom = l
      if (big) {
        l.runs = l.runs.slice(1)
        if (target !== l) l.x0 = l.runs[0]?.x0 ?? l.x0
        l.text = l.runs.map((r) => r.text).join('')
      } else {
        const idx = pageLines.indexOf(l)
        if (idx >= 0) pageLines.splice(idx, 1)
      }
    }

    // Detect shaded boxes (asides)
    const pageArea = page.width * page.height
    const tints = page.fills.filter((f) => (f.x1 - f.x0) * (f.y1 - f.y0) < pageArea * 0.6 && !/^#f{6}$/i.test(f.color))
    const asideBoxes: { rect: FillBox; lines: PLine[] }[] = []
    const asideLineSet = new Set<PLine>()
    for (const f of tints.sort((a, b) => (b.x1 - b.x0) * (b.y1 - b.y0) - (a.x1 - a.x0) * (a.y1 - a.y0))) {
      if (asideBoxes.some((b) => f.x0 >= b.rect.x0 - 2 && f.x1 <= b.rect.x1 + 2 && f.y0 >= b.rect.y0 - 2 && f.y1 <= b.rect.y1 + 2)) continue
      const inside = pageLines.filter(
        (l) => !asideLineSet.has(l) && (l.x0 + l.x1) / 2 > f.x0 && (l.x0 + l.x1) / 2 < f.x1 && l.y + l.size / 2 > f.y0 && l.y + l.size / 2 < f.y1,
      )
      if (!inside.length) continue
      if (inside.some((l) => roleOf(l) !== 'body' && roleOf(l) !== 'text' && sectionTypeOf(l.text.trim()))) continue
      asideBoxes.push({ rect: f, lines: inside })
      for (const l of inside) asideLineSet.add(l)
    }

    // Order lines: respect dec.order if present, else column-by-column then y
    const starts = columnStarts(pageLines)
    let orderedLines: PLine[]
    const pageOrderOverride = dec.order.get(pageIdx + 1)
    if (pageOrderOverride?.length) {
      const seenLine = new Set<PLine>()
      orderedLines = []
      for (const item of pageOrderOverride) {
        if ('lines' in item) {
          for (const l of item.lines) {
            if (pageLines.includes(l) && !seenLine.has(l)) {
              seenLine.add(l)
              orderedLines.push(l)
            }
          }
        }
      }
      for (const l of pageLines) {
        if (!seenLine.has(l)) orderedLines.push(l)
      }
    } else {
      orderedLines = [...pageLines].sort((a, b) => {
        const ca = columnOf(starts, a.x0)
        const cb = columnOf(starts, b.x0)
        return ca - cb || a.y - b.y || a.x0 - b.x0
      })
    }

    // Emit page marker at page start unless a new section opener immediately consumes it
    let pageBreakEmitted = seenPageMarks.has(pageLabel)
    const emitPageBreakIfNeeded = () => {
      if (pageBreakEmitted) return
      seenPageMarks.add(pageLabel)
      pageBreakEmitted = true
      ensureSection().blocks.push({
        kind: 'pageBreak',
        label: pageLabel,
        pdfPageIndex: pageIdx,
      })
    }

    // Track images & captions to place inline
    const captionLines = new Set<PLine>()
    for (const c of dec.captions.get(pageIdx + 1) ?? []) {
      for (const l of c.lines) captionLines.add(l)
    }
    const consumedImages = new Set<ImgBox>()
    const consumedAsides = new Set<FillBox>()
    const consumedTables = new Set<PdfTable<PLine>>()

    // Emit figures whose lines don't precede them, or interleave tables/figures by y
    const colRight = pageLines.length ? Math.max(...pageLines.map((l) => l.x1)) : page.width * 0.9

    const emitTablesUpTo = (y: number) => {
      for (const t of tables) {
        if (consumedTables.has(t) || t.y0 > y) continue
        consumedTables.add(t)
        emitPageBreakIfNeeded()
        ensureSection().blocks.push(pdfTableToIr(t, pageIdx, pageLabel, blockAt, provOf, knownNotes, hasLock))
      }
    }

    const emitFiguresUpTo = (y: number) => {
      page.images.forEach((im, imgIdx) => {
        if (consumedImages.has(im) || im.y0 > y) return
        consumedImages.add(im)
        // Look for nearby caption
        const decCap = dec.captions
          .get(pageIdx + 1)
          ?.find((c) => Math.abs(c.box[0] - im.x0) < 5 && Math.abs(c.box[1] - im.y0) < 5)?.lines
        const nearbyCap =
          decCap ??
          orderedLines.filter(
            (l) => !captionLines.has(l) && roleOf(l) === 'caption' && l.y >= im.y1 - 4 && l.y <= im.y1 + book.lead * 3,
          )
        for (const cl of nearbyCap) captionLines.add(cl)
        const capText = nearbyCap.map((l) => l.text).join(' ').trim()
        const assetId = registerPageImage(im, page, imgIdx, capText || undefined)
        if (!assetId) return
        emitPageBreakIfNeeded()
        const fig: IrFigureBlock = {
          kind: 'figure',
          assetId,
          widthPct: imageWidthPct(im.x1 - im.x0, Math.max(100, page.width * 0.75)),
          ...(nearbyCap.length
            ? {
                caption: [
                  {
                    kind: 'paragraph',
                    variant: 'caption',
                    inlines: linesToInlines(nearbyCap, blockAt, knownNotes, { hasLock }),
                    provenance: provOf(nearbyCap),
                  },
                ],
              }
            : {}),
          provenance: { pdfBox: [im.x0, im.y0, im.x1, im.y1], pdfPageIndex: pageIdx, sourcePage: pageLabel },
        }
        ensureSection().blocks.push(fig)
      })
    }

    for (let li = 0; li < orderedLines.length; li++) {
      const l = orderedLines[li]
      if (captionLines.has(l)) continue

      // Aside box
      if (asideLineSet.has(l)) {
        const box = asideBoxes.find((b) => b.lines.includes(l))
        if (box && !consumedAsides.has(box.rect)) {
          consumedAsides.add(box.rect)
          emitTablesUpTo(box.rect.y0)
          emitFiguresUpTo(box.rect.y0)
          emitPageBreakIfNeeded()
          const aside: IrAsideBlock = {
            kind: 'aside',
            variant: 'box',
            blocks: [
              {
                kind: 'paragraph',
                inlines: linesToInlines(box.lines, blockAt, knownNotes, { hasLock }),
                provenance: provOf(box.lines),
              },
            ],
            provenance: provOf(box.lines, [box.rect.x0, box.rect.y0, box.rect.x1, box.rect.y1]),
          }
          ensureSection().blocks.push(aside)
        }
        continue
      }

      const dRole = decRoleOf(l)
      const r = roleOf(l)

      // Chapter-number / Title / H1 section openers
      if (r === 'chapter-number' || dRole === 'H1' || r === 'title') {
        emitTablesUpTo(l.y)
        emitFiguresUpTo(l.y)

        if (r === 'chapter-number') {
          const numLines: PLine[] = [l]
          const titleLines: PLine[] = []
          while (li + 1 < orderedLines.length && roleOf(orderedLines[li + 1]) === 'title') {
            titleLines.push(orderedLines[++li])
          }
          const titleStr = titleLines.map((t) => t.text.trim()).join(' ')
          const numStr = l.text.trim()
          const part = PART_LABEL.test(numStr)
          const secType: SectionType = part ? 'part' : sectionTypeOf(titleStr) ?? 'chapter'
          const nav = titleStr ? `${numStr}. ${titleStr}` : numStr
          const leadMarks = !pageBreakEmitted ? [pageLabel] : []
          seenPageMarks.add(pageLabel)
          pageBreakEmitted = true
          pushNewSection({
            type: secType,
            nav,
            firstPage: pageLabel,
            leadPageMarks: leadMarks,
            openerLabel: linesToInlines(numLines, blockAt, knownNotes, { hasLock }),
            ...(titleLines.length ? { openerTitle: linesToInlines(titleLines, blockAt, knownNotes, { hasLock }) } : {}),
            blocks: [],
          })
          continue
        }

        // Title / H1
        const titleLines: PLine[] = [l]
        while (
          li + 1 < orderedLines.length &&
          (roleOf(orderedLines[li + 1]) === 'title' || decRoleOf(orderedLines[li + 1]) === 'H1') &&
          orderedLines[li + 1].y - orderedLines[li].base < orderedLines[li].size * 1.8
        ) {
          titleLines.push(orderedLines[++li])
        }
        const titleStr = titleLines.map((t) => t.text.trim()).join(' ')
        const guessedType = sectionTypeOf(titleStr)
        const secType: SectionType = PART_LABEL.test(titleStr) ? 'part' : guessedType ?? 'chapter'
        const leadMarks = !pageBreakEmitted ? [pageLabel] : []
        seenPageMarks.add(pageLabel)
        pageBreakEmitted = true
        pushNewSection({
          type: secType,
          nav: titleStr,
          firstPage: pageLabel,
          leadPageMarks: leadMarks,
          openerTitle: linesToInlines(titleLines, blockAt, knownNotes, { hasLock }),
          blocks: [],
        })
        continue
      }

      // Back-matter section heading via subhead/subhead2
      const guessedSub = (r === 'subhead' || r === 'subhead2') ? sectionTypeOf(l.text.trim()) : undefined
      if (guessedSub && guessedSub !== 'chapter' && (!cur || cur.type === 'chapter' || cur.type === 'part')) {
        emitTablesUpTo(l.y)
        emitFiguresUpTo(l.y)
        const leadMarks = !pageBreakEmitted ? [pageLabel] : []
        seenPageMarks.add(pageLabel)
        pageBreakEmitted = true
        pushNewSection({
          type: guessedSub,
          nav: l.text.trim(),
          firstPage: pageLabel,
          leadPageMarks: leadMarks,
          openerTitle: linesToInlines([l], blockAt, knownNotes, { hasLock }),
          blocks: [],
        })
        continue
      }

      emitTablesUpTo(l.y)
      emitFiguresUpTo(l.y)
      if (captionLines.has(l)) continue
      emitPageBreakIfNeeded()

      // Subheadings
      if (r === 'subhead' || r === 'subhead2' || (dRole && /^H[2-6]$/.test(dRole))) {
        const level: IrHeadingBlock['level'] = dRole && /^H([2-6])$/.test(dRole)
          ? (Number(dRole.slice(1)) as 2 | 3 | 4 | 5 | 6)
          : r === 'subhead'
            ? 2
            : 3
        const headingLines: PLine[] = [l]
        while (
          li + 1 < orderedLines.length &&
          roleOf(orderedLines[li + 1]) === r &&
          orderedLines[li + 1].y - orderedLines[li].base < orderedLines[li].size * 1.6 &&
          orderedLines[li + 1].col === l.col
        ) {
          headingLines.push(orderedLines[++li])
        }
        ensureSection().blocks.push({
          kind: 'heading',
          level,
          inlines: linesToInlines(headingLines, blockAt, knownNotes, { hasLock }),
          provenance: provOf(headingLines),
        })
        continue
      }

      // Caption lines outside detected figures
      if (r === 'caption') {
        const capRun: PLine[] = [l]
        while (
          li + 1 < orderedLines.length &&
          roleOf(orderedLines[li + 1]) === 'caption' &&
          orderedLines[li + 1].y - orderedLines[li].base < book.lead * 0.9
        ) {
          capRun.push(orderedLines[++li])
        }
        ensureSection().blocks.push({
          kind: 'paragraph',
          variant: 'caption',
          inlines: linesToInlines(capRun, blockAt, knownNotes, { hasLock }),
          provenance: provOf(capRun),
        })
        continue
      }

      // Index section entries
      if (cur?.type === 'index') {
        const baseColX0 = cur.colX0 ?? Math.min(...orderedLines.map((x) => x.x0))
        cur.colX0 = baseColX0
        const idxLines: PLine[] = [l]
        while (
          li + 1 < orderedLines.length &&
          orderedLines[li + 1].col === l.col &&
          orderedLines[li + 1].y - orderedLines[li].base < book.lead * 0.85 &&
          orderedLines[li + 1].x0 > l.x0 + l.size * 0.6 &&
          !/\d[–-]?\d*\.?$/.test(idxLines[idxLines.length - 1].text.trim())
        ) {
          idxLines.push(orderedLines[++li])
        }
        const entry: IrIndexEntryBlock = {
          kind: 'indexEntry',
          level: l.x0 - baseColX0 >= Math.max(book.step * 0.8, l.size) ? 2 : 1,
          inlines: linesToInlines(idxLines, blockAt, knownNotes, { hasLock }),
          provenance: provOf(idxLines),
        }
        ensureSection().blocks.push(entry)
        continue
      }

      // List item run
      const isExplicitList = dRole === 'LI' || !!l.lead || l.marker || LIST_MARKER_RE.test(l.text)
      if (isExplicitList) {
        const items: IrListItem[] = []
        const firstOrdered = /^\s*\(?\d{1,3}[.)]/.test(l.lead?.text ?? l.text)
        let first = true
        while (li < orderedLines.length) {
          const curLine = orderedLines[li]
          if (!first && !dec.join.has(curLine)) {
            const curRole = decRoleOf(curLine)
            const curIsList = curRole === 'LI' || !!curLine.lead || curLine.marker || LIST_MARKER_RE.test(curLine.text)
            if (!curIsList) break
            const curOrdered = /^\s*\(?\d{1,3}[.)]/.test(curLine.lead?.text ?? curLine.text)
            if (curOrdered !== firstOrdered) break
          }
          first = false
          const itemLines: PLine[] = [curLine]
          while (
            li + 1 < orderedLines.length &&
            orderedLines[li + 1].col === curLine.col &&
            !dec.start.has(orderedLines[li + 1]) &&
            (dec.join.has(orderedLines[li + 1]) ||
              (orderedLines[li + 1].y - orderedLines[li].base < book.lead * 0.85 &&
                !orderedLines[li + 1].lead &&
                !orderedLines[li + 1].marker &&
                !LIST_MARKER_RE.test(orderedLines[li + 1].text) &&
                roleOf(orderedLines[li + 1]) === roleOf(curLine)))
          ) {
            itemLines.push(orderedLines[++li])
          }
          const itemInlines = linesToInlines(itemLines, blockAt, knownNotes, { hasLock })
          const itemProv = provOf(itemLines)
          const stripped = stripListMarkerFromInlines(itemInlines)
          // Preserve exact characters for lock verification when marker is part of locked block
          const useStripped = !hasLock || !itemProv.blockLockIds?.length
          items.push({
            ...(stripped.marker ? { marker: stripped.marker } : {}),
            provenance: itemProv,
            blocks: [
              {
                kind: 'paragraph',
                inlines: useStripped ? stripped.inlines : itemInlines,
                provenance: itemProv,
              },
            ],
          })
          li++
        }
        li--
        const listBlock: IrListBlock = {
          kind: 'list',
          ordered: firstOrdered,
          style: firstOrdered ? 'number' : 'bullet',
          items,
        }
        ensureSection().blocks.push(listBlock)
        continue
      }

      // Regular paragraph (or blockquote)
      const colX0 = l.col
      const paraLines: PLine[] = [l]
      while (li + 1 < orderedLines.length) {
        const next = orderedLines[li + 1]
        const prev = paraLines[paraLines.length - 1]
        if (asideLineSet.has(next) || captionLines.has(next)) break
        const nextDRole = decRoleOf(next)
        const nextRole = roleOf(next)
        if (nextRole !== r && !(nextDRole === undefined && r === 'body' && nextRole === 'body')) break
        if (nextDRole === 'LI' || next.lead || next.marker || LIST_MARKER_RE.test(next.text)) break
        if (dec.start.has(next)) break
        if (!dec.join.has(next)) {
          if (next.col !== prev.col) break
          if (next.y - prev.base > Math.max(book.lead * 0.85, next.size * 1.1)) break
          if (next.dropcap) break
          if (next.x0 - colX0 >= Math.max(book.step * 0.55, next.size * 0.7)) break
          if (prev.x1 < colRight - next.size * 2.5 && /[.!?…»”")\]]$/.test(prev.text.trim())) break
        }
        paraLines.push(orderedLines[++li])
      }

      const paraProv = provOf(paraLines)
      const paraInlines = linesToInlines(paraLines, blockAt, knownNotes, { hasLock })
      const sec = ensureSection()

      // Check for blockquote (explicit decision or inset block)
      const minX0 = Math.min(...paraLines.map((x) => x.x0))
      const isInsetQuote =
        dRole === 'BlockQuote' ||
        (minX0 - colX0 > Math.max(book.step * 1.2, book.bodySize * 1.2) && paraLines.length >= 2)

      if (isInsetQuote) {
        const bq: IrBlockquoteBlock = {
          kind: 'blockquote',
          insetLeftEm: Math.round(((minX0 - colX0) / Math.max(1, book.bodySize)) * 100) / 100,
          blocks: [
            {
              kind: 'paragraph',
              inlines: paraInlines,
              provenance: paraProv,
            },
          ],
          provenance: paraProv,
        }
        sec.blocks.push(bq)
      } else {
        const indentedFirst = paraLines[0].x0 - colX0 >= Math.max(book.step * 0.55, book.bodySize * 0.7)
        const pBlock: IrParagraphBlock = {
          kind: 'paragraph',
          variant: paraLines[0].dropcap ? 'noindent' : indentedFirst ? 'indent' : 'noindent',
          ...(paraLines[0].dropcap ? { dropcap: paraLines[0].dropcap } : {}),
          inlines: paraInlines,
          provenance: paraProv,
        }
        sec.blocks.push(pBlock)
      }
    }

    // Flush remaining tables and figures on this page
    emitTablesUpTo(Infinity)
    emitFiguresUpTo(Infinity)
  }
  if (cur) drafts.push(cur)

  // Finalize section IDs, stems, parent part linkage, and block IDs
  const counters = new Map<string, number>()
  let chapterNo = 0
  let lastPartId: string | undefined
  let blockSeq = 0
  const firstChapIdx = drafts.findIndex((d) => d.type === 'chapter')

  const sections: IrSection[] = drafts.map((d, idx) => {
    const m = SECTION_META[d.type]
    const n = (counters.get(m.file) ?? 0) + 1
    counters.set(m.file, n)
    let stem: string
    let headId: string
    if (d.type === 'chapter') {
      chapterNo++
      stem = `chapter${String(chapterNo).padStart(2, '0')}`
      headId = `chap${chapterNo}`
    } else if (d.type === 'part') {
      stem = `part${n}`
      headId = stem
    } else {
      stem =
        d.type === 'other'
          ? firstChapIdx >= 0 && idx < firstChapIdx
            ? `fm${String(n).padStart(2, '0')}`
            : `bm${n}`
          : n > 1
            ? `${m.file}${n}`
            : m.file
      headId = stem
    }

    let parentSectionId: string | undefined
    if (d.type === 'part') lastPartId = stem
    else if (d.type === 'chapter' && lastPartId) parentSectionId = lastPartId
    else if (d.type !== 'chapter') lastPartId = undefined

    const navOverride = input.sectionNav?.[idx]?.trim()
    const navLabel = navOverride || d.nav || L.front

    const blocks = d.blocks.map((b) => (b.id ? b : { ...b, id: `${stem}-b${++blockSeq}` }))

    return {
      id: stem,
      stem,
      type: d.type,
      navLabel,
      ...(parentSectionId ? { parentSectionId } : {}),
      ...(d.firstPage ? { firstPage: d.firstPage } : {}),
      ...(d.leadPageMarks.length ? { leadPageMarks: d.leadPageMarks } : {}),
      ...(d.openerLabel || d.openerTitle || d.openerSubtitle
        ? {
            opener: {
              ...(d.openerLabel?.length ? { label: d.openerLabel } : {}),
              ...(d.openerTitle?.length ? { title: d.openerTitle } : {}),
              ...(d.openerSubtitle?.length ? { subtitle: d.openerSubtitle } : {}),
              headId,
              ...(d.openerAlign ? { align: d.openerAlign } : {}),
            },
          }
        : {}),
      blocks,
    }
  })

  // Attach sourceSectionId to each footnote by finding which section references its noteRef
  const sectionForNote = new Map<string, string>()
  for (const sec of sections) {
    const scanInlines = (inlines: IrInline[]) => {
      for (const inl of inlines) {
        if (inl.kind === 'noteRef') sectionForNote.set(inl.noteId, sec.id)
        else if (inl.kind === 'link') scanInlines(inl.children)
      }
    }
    const scanBlocks = (bs: IrBlock[]) => {
      for (const b of bs) {
        if (b.kind === 'paragraph' || b.kind === 'heading' || b.kind === 'indexEntry') scanInlines(b.inlines)
        else if (b.kind === 'blockquote' || b.kind === 'aside') scanBlocks(b.blocks)
        else if (b.kind === 'list') for (const it of b.items) scanBlocks(it.blocks)
        else if (b.kind === 'table') {
          for (const row of [...b.head, ...b.body, ...(b.foot ?? [])]) {
            for (const cell of row.cells) scanBlocks(cell.blocks)
          }
        }
      }
    }
    scanBlocks(sec.blocks)
  }
  for (const [noteId, note] of Object.entries(notes)) {
    const secId = sectionForNote.get(noteId)
    if (secId) note.sourceSectionId = secId
  }

  // Link TOC entries to target sections
  const norm = (s: string) =>
    s
      .toLocaleLowerCase()
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .replace(/[^\p{L}\p{N}]+/gu, '')
  for (const sec of sections) {
    if (sec.type !== 'toc') continue
    for (const blk of sec.blocks) {
      if (blk.kind !== 'toc') continue
      for (const entry of blk.entries) {
        if (entry.target) continue
        const key = norm(extractPlainText(entry.inlines))
        if (!key) continue
        const hit = sections.find(
          (s) =>
            s.type !== 'toc' &&
            (norm(s.navLabel) === key ||
              (s.opener?.title && norm(extractPlainText(s.opener.title)) === key) ||
              (entry.pageLabel && s.firstPage === entry.pageLabel)),
        )
        if (hit) entry.target = { kind: 'section', sectionId: hit.id }
      }
    }
  }

  // Build omittedBlocks map for any evidence lock IDs not emitted in IR
  const tempBook: IrBook = {
    version: 1,
    sourceKind: 'pdf',
    meta,
    assets,
    notes,
    sections,
    styles: {
      pdfTypography: DEFAULT_TYPOGRAPHY,
      cssText: pdfBookCss(book.brand, { panel: '#f4f0e8' }, DEFAULT_TYPOGRAPHY),
    },
    review,
    diagnostics: {
      droppedText,
      printPageCount: book.pages.length,
      printPictures: book.pages.reduce((n, p) => n + p.images.length, 0),
    },
    ...(aiLock ? { aiLock } : {}),
  }

  if (aiLock && book.evidence?.length) {
    const collected = collectIrLockText(tempBook)
    const omittedBlocks: Record<string, LeaveReason> = {}
    for (let pi = 0; pi < book.evidence.length; pi++) {
      const ev = book.evidence[pi]
      if (!ev) continue
      const page = book.pages.find((p) => (p.src ?? p.index) === pi)
      const figs = ev.blocks.filter((b) => b.kind === 'figure')
      for (const b of ev.blocks) {
        if (b.kind !== 'text' || !aiLock[b.id] || collected.has(b.id)) continue
        const furnHits = (page?.furniture ?? []).filter((l) => blockAt(l) === b.id)
        if (furnHits.length) {
          const reason = omissionFor({ furniture: furnHits.every((l) => FOLIO_RE.test(l.text.trim())) ? 'folio' : 'running-head' })
          if (reason) omittedBlocks[b.id] = reason
          continue
        }
        const flagged = omitFlag.get(b.id)
        if (flagged) {
          const reason = omissionFor(flagged)
          if (reason) {
            omittedBlocks[b.id] = reason
            continue
          }
        }
        const cx = (b.bbox[0] + b.bbox[2]) / 2
        const cy = (b.bbox[1] + b.bbox[3]) / 2
        if (figs.some((f) => centreIn(cx, cy, f.bbox, 0.5))) {
          const reason = omissionFor({ inFigure: true })
          if (reason) {
            omittedBlocks[b.id] = reason
            continue
          }
        }
        if (dec.role && (linesByBlock.get(b.id) ?? []).some((l) => dec.role.get(l) === 'Artifact')) {
          const reason = omissionFor({ printFurniture: true })
          if (reason) omittedBlocks[b.id] = reason
        }
      }
    }
    if (Object.keys(omittedBlocks).length) {
      tempBook.omittedBlocks = omittedBlocks
    }
    // Sanity check: keep review diagnostics clean if lock has issues
    const lockRes = verifyIrLock(tempBook)
    const bad = lockRes.mismatches.length + lockRes.missing.length
    if (bad > 0) {
      review.push({
        level: 'error',
        msg: `VAL-AI: Page reader text lock: ${bad} block${bad === 1 ? '' : 's'} differ (${[...lockRes.mismatches, ...lockRes.missing].slice(0, 8).join(', ')}).`,
      })
    }
  }

  for (const asset of Object.values(assets)) {
    if (asset.origin === 'cover') continue
    if (!asset.alt && !asset.decorative) {
      review.push({
        level: settings().altRequired,
        msg: `Picture ${asset.id.replace(/^images\//, '')} needs a description (alt text).`,
      })
    } else if (asset.altSource === 'ai' && !asset.approved && !isPlaceholderAlt(asset.alt)) {
      review.push({
        level: 'warn',
        msg: `Picture ${asset.id.replace(/^images\//, '')} has an AI-drafted description to approve.`,
      })
    }
  }

  return tempBook
}
