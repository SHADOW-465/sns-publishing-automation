import { isPlaceholderAlt } from '../../epub/alt.ts'
import { imageMime, imageSize, mediaType, withRealExt } from '../../epub/image.ts'
import { labelsFor, SECTION_META, sectionTypeOf, type SectionType } from '../../epub/locale.ts'
import type { ReviewItem } from '../../epub/package.ts'
import { languageTag } from '../../lang.ts'
import { pdfPictureAlt } from '../../pdfepub/build.ts'
import { settings } from '../../settings.ts'
import type { WordBuildInput } from '../../wordepub/build.ts'
import {
  bookHasPage,
  markWordSmallCaps,
  normTitle,
  smallCapsRunCount,
  stampPagesFromPdf,
  type WordBlock,
  type WordBook,
  type WordInline,
  type WordPara,
  type WordTable,
} from '../../wordepub/read.ts'
import { headingsFromTypedContents } from '../../wordepub/typedtoc.ts'
import type {
  IrAsset,
  IrBlock,
  IrBook,
  IrIndexEntryBlock,
  IrInline,
  IrLinkTarget,
  IrListBlock,
  IrListItem,
  IrMarks,
  IrMeta,
  IrParagraphBlock,
  IrSection,
  IrTableBlock,
  IrTableCell,
  IrTableRow,
  IrTocEntry,
} from '../types.ts'
import { extractPlainText } from '../validate.ts'

const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>"“”]*[^\s<>"“”.,;:)\]]|[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}/gi
const IMPRINT_RE = /©| ISBN | copyright | D\.\s?R\.| all rights | todos los derechos |^(?:Nombres|Names|Título|Title|Titre|Titel)\s*:/i

interface DraftSection {
  type: SectionType
  nav: string
  openerTitle?: IrInline[]
  blocks: IrBlock[]
  hasIndex?: boolean
  indexIndents?: number[]
}

function cloneWordBlocks(blocks: WordBlock[]): WordBlock[] {
  return blocks.map((b) => {
    if (b.role === 'image' || b.role === 'tocmark') return b
    if (b.role === 'table') {
      return { ...b, rows: b.rows.map((r) => r.map((c) => c.map((i) => ({ ...i })))) }
    }
    return { ...b, inlines: b.inlines.map((i) => ({ ...i })) }
  })
}

function hrefToTarget(href: string): IrLinkTarget {
  const trimmed = href.trim()
  if (trimmed.startsWith('#')) return { kind: 'anchor', id: trimmed.slice(1) }
  return { kind: 'external', href: trimmed }
}

function marksOfWordInline(i: WordInline): IrMarks | undefined {
  const m: IrMarks = {}
  if (i.bold) m.bold = true
  if (i.italic) m.italic = true
  if (i.smallCaps) m.smallCaps = true
  if (i.caps) m.upper = true
  if (i.sup) m.sup = true
  if (i.sub) m.sub = true
  return Object.keys(m).length ? m : undefined
}

function autolinkText(text: string, marks: IrMarks | undefined): IrInline[] {
  const out: IrInline[] = []
  let last = 0
  for (const m of text.matchAll(URL_RE)) {
    const idx = m.index ?? 0
    if (idx > last) out.push({ kind: 'text', text: text.slice(last, idx), ...(marks ? { marks } : {}) })
    const raw = m[0]
    const href = raw.includes('@') && !raw.startsWith('http') ? `mailto:${raw}` : raw.startsWith('www.') ? `https://${raw}` : raw
    out.push({
      kind: 'link',
      target: { kind: 'external', href },
      children: [{ kind: 'text', text: raw, ...(marks ? { marks } : {}) }],
    })
    last = idx + raw.length
  }
  if (last < text.length) out.push({ kind: 'text', text: text.slice(last), ...(marks ? { marks } : {}) })
  return out
}

function wordInlinesToIr(inlines: WordInline[]): IrInline[] {
  const out: IrInline[] = []
  for (const i of inlines) {
    if (i.t === 'page') {
      out.push({ kind: 'pageBreak', label: i.text })
      continue
    }
    if (i.t === 'br') {
      out.push({ kind: 'break' })
      continue
    }
    if (i.id) out.push({ kind: 'anchor', id: i.id })
    if (!i.text) continue
    const marks = marksOfWordInline(i)
    if (i.href) {
      out.push({
        kind: 'link',
        target: hrefToTarget(i.href),
        children: [{ kind: 'text', text: i.text, ...(marks ? { marks } : {}) }],
      })
    } else if (!i.smallCaps && !i.caps) {
      out.push(...autolinkText(i.text, marks))
    } else {
      out.push({ kind: 'text', text: i.text, ...(marks ? { marks } : {}) })
    }
  }
  return out
}

function buildNestedLists(items: WordPara[], from = 0, level?: number): { lists: IrListBlock[]; next: number } {
  const lists: IrListBlock[] = []
  let i = from
  const baseLevel = level ?? items[from]?.level ?? 0

  while (i < items.length && items[i].level >= baseLevel) {
    if (items[i].level > baseLevel) {
      const sub = buildNestedLists(items, i, items[i].level)
      const curList = lists[lists.length - 1]
      const prevItem = curList?.items[curList.items.length - 1]
      if (prevItem) {
        prevItem.sublists = [...(prevItem.sublists ?? []), ...sub.lists]
      } else {
        lists.push(...sub.lists)
      }
      i = sub.next
      continue
    }

    const ordered = items[i].ordered
    const listItems: IrListItem[] = []
    while (i < items.length && items[i].level === baseLevel && items[i].ordered === ordered) {
      listItems.push({
        blocks: [{ kind: 'paragraph', inlines: wordInlinesToIr(items[i].inlines) }],
      })
      i++
      if (i < items.length && items[i].level > baseLevel) {
        const sub = buildNestedLists(items, i, items[i].level)
        listItems[listItems.length - 1].sublists = sub.lists
        i = sub.next
      }
    }
    lists.push({
      kind: 'list',
      ordered,
      style: ordered ? 'number' : 'bullet',
      items: listItems,
    })
  }

  return { lists, next: i }
}

function wordTableToIr(t: WordTable): IrTableBlock {
  const head: IrTableRow[] = []
  const body: IrTableRow[] = []
  let inHead = true

  for (let r = 0; r < t.rows.length; r++) {
    const isHeader = !!t.header[r]
    if (!isHeader) inHead = false
    const cells: IrTableCell[] = t.rows[r].map((cellInlines) => ({
      isHeader,
      ...(isHeader ? { scope: 'col' as const } : {}),
      blocks: [{ kind: 'paragraph', inlines: wordInlinesToIr(cellInlines) }],
    }))
    if (cells.length === 0) continue
    const row: IrTableRow = { cells }
    if (inHead && isHeader) head.push(row)
    else body.push(row)
  }

  return {
    kind: 'table',
    ...(t.caption ? { caption: [{ kind: 'text', text: t.caption }] } : {}),
    head,
    body,
  }
}

function appendRunOnInlines(target: IrParagraphBlock, add: IrInline[]): void {
  const prevText = extractPlainText(target.inlines)
  const nextText = extractPlainText(add)
  if (prevText && nextText && !/\s$/.test(prevText) && !/^\s/.test(nextText)) {
    target.inlines.push({ kind: 'text', text: ' ' })
  }
  target.inlines.push(...add)
}

/**
 * Convert a parsed `WordBook` and its build configuration into a canonical `IrBook`.
 */
export function wordBookToIr(book0: WordBook, input: WordBuildInput): IrBook {
  const workBlocks = headingsFromTypedContents(cloneWordBlocks(book0.blocks))
  const book: WordBook = { ...book0, blocks: workBlocks }
  const meta: IrMeta = {
    ...input.meta,
    language: languageTag(settings().bookDetails?.language) ?? input.meta.language,
  }
  const lang = meta.language || book.language || 'en'

  let printPageCount: number | undefined
  if (input.printPages?.length && settings().wordPagesFromPdf && !bookHasPage(book)) {
    const usable = input.printPages.filter((p) => p.text.trim().length >= 24)
    stampPagesFromPdf(book, usable)
    printPageCount = usable.length
  }
  if (input.smallCapWords?.length) markWordSmallCaps(book, input.smallCapWords)
  const smallCapsRuns = smallCapsRunCount(book)

  const L = labelsFor(lang)
  const review: ReviewItem[] = []
  const assets: Record<string, IrAsset> = {}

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
  }

  const tocKeys = new Set([...book.toc, ...book.tocEntries.map((e) => normTitle(e.text))].filter(Boolean))
  const tocBlob = ` ${[...tocKeys].join(' ')} `
  const inContents = (key: string) => tocKeys.has(key) || (key.length >= 6 && tocBlob.includes(` ${key} `))
  const headKeys = book.blocks
    .filter((b): b is WordPara => b.role === 'heading' && b.level <= 2)
    .map((b) => normTitle(b.text))
  const gated = tocKeys.size > 0 && headKeys.filter(inContents).length >= 2

  const drafts: DraftSection[] = []
  let cur = null as DraftSection | null
  const seenNames = new Map<string, number>()
  const pictures: { path: string; alt: string; decorative: boolean; source: string; approved: boolean }[] = []

  const ensure = (): DraftSection => {
    if (cur) return cur
    cur = { type: 'other', nav: '', blocks: [] }
    return cur
  }
  const startSection = (nav: string, type: SectionType, openerTitle?: IrInline[]) => {
    if (cur) drafts.push(cur)
    cur = { type, nav, openerTitle, blocks: [] }
  }

  for (let i = 0; i < book.blocks.length; i++) {
    const block = book.blocks[i]
    if (block.role === 'heading') {
      const key = normTitle(block.text)
      const known = sectionTypeOf(block.text)
      const startsChapter =
        block.level === 1
          ? !gated || inContents(key) || (!!known && known !== 'chapter')
          : block.level === 2 && (gated ? inContents(key) : known === 'chapter' || known === 'part')
      const inlines = wordInlinesToIr(block.inlines)
      if (startsChapter) {
        const type = known && known !== 'chapter' ? known : 'chapter'
        startSection(block.text, type, inlines)
      } else {
        const level = Math.min(6, Math.max(2, block.level === 1 ? 2 : block.level)) as 2 | 3 | 4 | 5 | 6
        ensure().blocks.push({ kind: 'heading', level, inlines })
      }
      continue
    }

    if (block.role === 'tocmark') {
      if (cur?.type !== 'toc') startSection(L.navTitle, 'toc')
      ensure().blocks.push({ kind: 'toc', listKind: 'toc', entries: [] })
      continue
    }

    if (block.role === 'toc') {
      const entries: IrTocEntry[] = []
      while (i < book.blocks.length && book.blocks[i].role === 'toc') {
        const item = book.blocks[i] as WordPara
        entries.push({ level: item.level || 1, inlines: wordInlinesToIr(item.inlines) })
        i++
      }
      i--
      if (cur?.type !== 'toc' && drafts.every((d) => d.type !== 'toc')) {
        startSection(L.navTitle, 'toc')
      }
      ensure().blocks.push({ kind: 'toc', listKind: 'toc', entries })
      continue
    }

    if (block.role === 'list') {
      const run: WordPara[] = []
      while (i < book.blocks.length && book.blocks[i].role === 'list') {
        run.push(book.blocks[i] as WordPara)
        i++
      }
      i--
      ensure().blocks.push(...buildNestedLists(run).lists)
      continue
    }

    if (block.role === 'table') {
      ensure().blocks.push(wordTableToIr(block))
      continue
    }

    if (block.role === 'image') {
      const count = (seenNames.get(block.name) ?? 0) + 1
      seenNames.set(block.name, count)
      const base = count > 1 ? block.name.replace(/(\.[a-z0-9]+)?$/i, `-${count}$1`) : block.name
      const path = withRealExt(`images/${base}`, block.data)
      const altLookup = `images/${base}`
      const size = imageSize(block.data)
      const choice = pdfPictureAlt({
        name: altLookup,
        typed: input.alt?.[altLookup] ?? input.alt?.[path] ?? input.alt?.[block.name],
        pictures: input.pictures,
        ai: input.ai?.[altLookup] ?? input.ai?.[path] ?? input.ai?.[block.name],
        jpeg: block.data,
        width: size.width || 200,
        height: size.height || 200,
      })
      assets[path] = {
        id: path,
        data: block.data,
        mime: imageMime(block.data, mediaType(path)),
        width: size.width,
        height: size.height,
        origin: 'docx',
        alt: choice.alt,
        longDesc: choice.longDesc,
        decorative: choice.decorative,
        altSource: choice.source,
        approved: choice.approved,
      }
      pictures.push({ path, alt: choice.alt, decorative: choice.decorative, source: choice.source, approved: choice.approved })
      ensure().blocks.push({ kind: 'figure', assetId: path })
      continue
    }

    // body paragraph
    const inlines = wordInlinesToIr(block.inlines)
    if (!inlines.length) continue
    const sec = ensure()
    if (block.runOn) {
      let at = sec.blocks.length - 1
      while (at >= 0 && sec.blocks[at].kind === 'figure') at--
      const target = sec.blocks[at]
      if (target?.kind === 'paragraph') {
        appendRunOnInlines(target, inlines)
        continue
      }
    }
    sec.blocks.push({
      kind: 'paragraph',
      variant: 'body',
      inlines,
      ...(block.indentTwips !== undefined ? { indentLevel: block.indentTwips > 0 ? Math.min(4, Math.floor(block.indentTwips / 360)) : 0 } : {}),
    })
    if (block.indentTwips !== undefined) {
      sec.indexIndents ??= []
      sec.indexIndents.push(block.indentTwips)
    }
  }
  if (cur) drafts.push(cur)

  // Split untitled front matter before the first heading into title + copyright
  if (drafts.length > 1 && drafts[0].type === 'other' && !drafts[0].openerTitle?.length && drafts.slice(1).some((d) => d.type !== 'other')) {
    const front = drafts[0]
    const at = front.blocks.findIndex((b) => b.kind === 'paragraph' && IMPRINT_RE.test(extractPlainText(b.inlines)))
    front.type = at === 0 ? 'copyright' : 'title'
    if (at > 0) {
      drafts.splice(1, 0, { type: 'copyright', nav: '', blocks: front.blocks.splice(at) })
    }
  }

  for (const [idx, nav] of Object.entries(input.sectionNav ?? {})) {
    const t = nav.trim()
    const d = drafts[Number(idx)]
    if (t && d) d.nav = t
  }

  // Finalize section IDs, stems, index entries, and unique block IDs
  const counters = new Map<string, number>()
  let blockSeq = 0
  const sections: IrSection[] = drafts.map((d) => {
    const meta0 = SECTION_META[d.type]
    const n = (counters.get(meta0.file) ?? 0) + 1
    counters.set(meta0.file, n)
    const stem = n > 1 || d.type === 'chapter' ? `${meta0.file}${d.type === 'chapter' ? String(n).padStart(2, '0') : n}` : meta0.file
    const id = d.type === 'chapter' ? `chap${String(n).padStart(2, '0')}` : stem

    let blocks = d.blocks
    if (d.type === 'index') {
      const indents = d.indexIndents ?? []
      const idxBase = indents.length ? Math.min(...indents) : 0
      let pIdx = 0
      blocks = blocks.map((b): IrBlock => {
        if (b.kind !== 'paragraph') return b
        const tw = indents[pIdx++] ?? idxBase
        const entry: IrIndexEntryBlock = {
          kind: 'indexEntry',
          level: tw >= idxBase + 120 ? 2 : 1,
          inlines: b.inlines,
        }
        return entry
      })
    }

    const withIds = blocks.map((b) => (b.id ? b : { ...b, id: `${id}-b${++blockSeq}` }))
    return {
      id,
      stem,
      type: d.type,
      navLabel: d.nav || L.front,
      ...(d.openerTitle?.length ? { opener: { title: d.openerTitle, headId: id } } : {}),
      blocks: withIds,
    }
  })

  // Link TOC entries to target sections
  const targets = sections.filter((s) => s.type !== 'toc' && s.navLabel)
  const findTarget = (text: string) => {
    const k = normTitle(text)
    if (!k) return undefined
    return (
      targets.find((t) => normTitle(t.navLabel) === k) ??
      targets.find((t) => k.length >= 6 && (normTitle(t.navLabel).includes(k) || k.includes(normTitle(t.navLabel))))
    )
  }

  for (const sec of sections) {
    if (sec.type !== 'toc') continue
    for (const blk of sec.blocks) {
      if (blk.kind !== 'toc') continue
      if (blk.entries.length === 0) {
        if (book.tocEntries.length) {
          let loose = 0
          blk.entries = book.tocEntries.map((e) => {
            const hit = findTarget(e.text)
            if (!hit) loose++
            return {
              level: hit?.type === 'part' || e.level >= 2 ? 2 : 1,
              inlines: [{ kind: 'text', text: e.text }],
              ...(hit ? { target: { kind: 'section' as const, sectionId: hit.id } } : {}),
              className: hit?.type === 'chapter' ? 'toc_1a' : hit?.type === 'part' || e.level >= 2 ? 'toc_2' : 'toc_1',
            }
          })
          if (loose) {
            review.push({
              level: 'warn',
              msg: `${loose} entr${loose === 1 ? 'y' : 'ies'} of the contents page match no section, so they are not links.`,
            })
          }
        } else {
          blk.entries = sections
            .filter((s) => s.navLabel && !['halftitle', 'title', 'copyright', 'toc'].includes(s.type))
            .map((s) => ({
              level: s.type === 'part' ? 2 : 1,
              inlines: [{ kind: 'text', text: s.navLabel }],
              target: { kind: 'section' as const, sectionId: s.id },
              className: s.type === 'chapter' ? 'toc_1a' : 'toc_1',
            }))
        }
      } else {
        for (const entry of blk.entries) {
          if (entry.target) continue
          const hit = findTarget(extractPlainText(entry.inlines))
          if (hit) entry.target = { kind: 'section', sectionId: hit.id }
        }
      }
    }
  }

  const noAlt = pictures.filter((p) => !p.alt && !p.decorative)
  const draft = pictures.filter((p) => p.alt && p.source === 'ai' && !p.approved)
  if (draft.length) review.push({ level: 'warn', msg: `${draft.length} picture(s) have an AI-drafted description to approve before the book is certified.` })
  if (noAlt.length) {
    review.push({
      level: settings().altRequired,
      msg: `${noAlt.length} picture(s) need a description (alt text): ${noAlt.slice(0, 8).map((p) => p.path.replace('images/', '')).join(', ')}`,
    })
  }
  const pendingAi = pictures.filter((p) => p.source === 'ai' && !p.approved && !!p.alt.trim() && !isPlaceholderAlt(p.alt))
  if (pendingAi.length && (meta.certifiedBy.trim() || meta.conformsTo.trim())) {
    review.push({
      level: 'error',
      msg: `${pendingAi.length} AI picture description${pendingAi.length === 1 ? '' : 's'} still need approval, so this book is not marked as certified.`,
    })
  }

  return {
    version: 1,
    sourceKind: 'word',
    meta,
    assets,
    notes: {},
    sections,
    styles: {},
    review,
    diagnostics: {
      droppedText: [...book.tocLines],
      ...(printPageCount !== undefined ? { printPageCount } : {}),
      ...(smallCapsRuns ? { smallCapsRuns } : {}),
    },
  }
}
