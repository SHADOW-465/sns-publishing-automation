import { esc } from '../xml.ts'
import { DEFAULT_SETTINGS, STD_DEFAULTS, type HouseSettings, type StdOptions } from '../settings.ts'
import { labelsFor, SECTION_META, type Labels } from '../epub/locale.ts'
import { longDescHtml } from '../epub/markup.ts'
import { pageAnchorId, type Section } from '../epub/package.ts'
import type { Decls } from '../indesign/css.ts'
import { dataBAttr } from './provenance.ts'
import type {
  IrAsset,
  IrBlock,
  IrBook,
  IrFigureBlock,
  IrInline,
  IrLinkTarget,
  IrListBlock,
  IrMarks,
  IrNote,
  IrParagraphBlock,
  IrProvenance,
  IrSection,
  IrTableBlock,
  IrTableCell,
  IrTableRow,
  IrTextInline,
  IrTocEntry,
} from './types.ts'
import { extractPlainText, walkBlocks } from './validate.ts'

export interface RenderOptions {
  mode?: 'accessible' | 'standard'
  std?: Partial<StdOptions> & Partial<Pick<HouseSettings, 'altDecorative' | 'pageAnchorId' | 'pageAnchorPlace'>>
  emitBlockLock?: boolean
  cssHref?: string
}

type ResolvedStd = StdOptions & Pick<HouseSettings, 'altDecorative' | 'pageAnchorId' | 'pageAnchorPlace'>

interface RenderCtx {
  book: IrBook
  mode: 'accessible' | 'standard'
  std: ResolvedStd
  emitBlockLock: boolean
  labels: Labels
  sectionFileById: Map<string, string>
  pageFileByLabel: Map<string, string>
  notesFile?: string
  currentSectionId?: string
  currentSectionFile?: string
}

const EMPTY_BOOK: IrBook = {
  version: 1,
  sourceKind: 'pdf',
  meta: {
    title: '',
    subtitle: '',
    authors: '',
    publisher: '',
    language: 'en',
    eisbn: '',
    printIsbn: '',
    rights: '',
    certifiedBy: '',
    conformsTo: '',
  },
  assets: {},
  notes: {},
  sections: [],
  styles: {},
  review: [],
  diagnostics: { droppedText: [] },
}

function isIrBook(val: unknown): val is IrBook {
  return !!val && typeof val === 'object' && 'version' in val && 'sections' in val
}

function isIrSection(val: unknown): val is IrSection {
  return !!val && typeof val === 'object' && 'blocks' in val && 'stem' in val
}

function sectionFileName(stem: string): string {
  return /\.x?html?$/i.test(stem) ? stem : `${stem}.xhtml`
}

function registerPageLabelsInInlines(inlines: IrInline[], file: string, map: Map<string, string>): void {
  for (const inline of inlines) {
    if (inline.kind === 'pageBreak') {
      if (!map.has(inline.label)) map.set(inline.label, file)
    } else if (inline.kind === 'link') {
      registerPageLabelsInInlines(inline.children, file, map)
    }
  }
}

function buildContext(book: IrBook, opts?: RenderOptions, section?: IrSection): RenderCtx {
  const mode: 'accessible' | 'standard' = opts?.mode ?? (book.meta.profile === 'standard' ? 'standard' : 'accessible')
  const std: ResolvedStd = {
    ...STD_DEFAULTS,
    altDecorative: DEFAULT_SETTINGS.altDecorative,
    pageAnchorId: DEFAULT_SETTINGS.pageAnchorId,
    pageAnchorPlace: DEFAULT_SETTINGS.pageAnchorPlace,
    ...opts?.std,
  }
  const sectionFileById = new Map<string, string>()
  const pageFileByLabel = new Map<string, string>()
  let notesFile: string | undefined

  for (const s of book.sections) {
    const file = sectionFileName(s.stem)
    sectionFileById.set(s.id, file)
    if (!notesFile && s.type === 'notes') notesFile = file
    if (s.firstPage && !pageFileByLabel.has(s.firstPage)) pageFileByLabel.set(s.firstPage, file)
    for (const pg of s.leadPageMarks ?? []) {
      if (!pageFileByLabel.has(pg)) pageFileByLabel.set(pg, file)
    }
    if (s.opener) {
      if (s.opener.label) registerPageLabelsInInlines(s.opener.label, file, pageFileByLabel)
      if (s.opener.title) registerPageLabelsInInlines(s.opener.title, file, pageFileByLabel)
      if (s.opener.subtitle) registerPageLabelsInInlines(s.opener.subtitle, file, pageFileByLabel)
    }
    walkBlocks(s.blocks, (b) => {
      if (b.kind === 'pageBreak') {
        if (!pageFileByLabel.has(b.label)) pageFileByLabel.set(b.label, file)
      } else if (b.kind === 'paragraph' || b.kind === 'heading' || b.kind === 'indexEntry') {
        registerPageLabelsInInlines(b.inlines, file, pageFileByLabel)
      } else if (b.kind === 'verse') {
        for (const st of b.stanzas) for (const ln of st) registerPageLabelsInInlines(ln, file, pageFileByLabel)
      } else if (b.kind === 'aside' && b.header) {
        registerPageLabelsInInlines(b.header, file, pageFileByLabel)
      } else if (b.kind === 'table' && b.caption) {
        registerPageLabelsInInlines(b.caption, file, pageFileByLabel)
      }
    })
  }

  return {
    book,
    mode,
    std,
    emitBlockLock: opts?.emitBlockLock ?? false,
    labels: labelsFor(book.meta.language || 'en'),
    sectionFileById,
    pageFileByLabel,
    notesFile,
    currentSectionId: section?.id,
    currentSectionFile: section ? sectionFileName(section.stem) : undefined,
  }
}

function classAttr(...names: (string | undefined)[]): string {
  const seen = new Set<string>()
  const out: string[] = []
  for (const name of names) {
    if (!name) continue
    for (const tok of name.split(/\s+/)) {
      if (tok && !seen.has(tok)) {
        seen.add(tok)
        out.push(tok)
      }
    }
  }
  return out.length ? ` class="${esc(out.join(' '))}"` : ''
}

function idAttr(id?: string): string {
  return id ? ` id="${esc(id)}"` : ''
}

function lockAttr(prov: IrProvenance | undefined, ctx: RenderCtx): string {
  return ctx.emitBlockLock ? dataBAttr(prov) : ''
}

function langAttr(lang: string | undefined, ctx: RenderCtx): string {
  if (!lang) return ''
  if (ctx.mode === 'accessible' || ctx.std.stdPageLang === 'xml:lang') {
    return ` xml:lang="${esc(lang)}"`
  }
  return ''
}

function declsToStyle(decls?: Decls): string {
  if (!decls) return ''
  const parts = Object.entries(decls)
    .filter(([k, v]) => k && v && !k.startsWith('@'))
    .map(([k, v]) => `${k}: ${v}`)
  return parts.length ? parts.join('; ') : ''
}

function renderPageMark(label: string, ctx: RenderCtx): string {
  if (ctx.mode === 'accessible') {
    const aria = `${ctx.labels.page} ${label}`
    return `<span aria-label="${esc(aria)}" epub:type="pagebreak" id="page-${esc(label)}" role="doc-pagebreak" title="${esc(aria)}"/>`
  }
  if (ctx.std.stdPageMarks === 'keep') {
    return `<span epub:type="pagebreak" id="page-${esc(label)}"/>`
  }
  if (ctx.std.stdPageMarks === 'anchor') {
    return `<a id="${esc(pageAnchorId(label, ctx.std.pageAnchorId))}"/>`
  }
  return ''
}

function resolveLinkTarget(target: IrLinkTarget, ctx: RenderCtx): string {
  switch (target.kind) {
    case 'external':
      return target.href
    case 'anchor':
      return `#${target.id}`
    case 'section':
      return ctx.sectionFileById.get(target.sectionId) ?? `${target.sectionId}.xhtml`
    case 'page': {
      const owner = ctx.pageFileByLabel.get(target.label)
      const prefix = owner && owner !== ctx.currentSectionFile ? owner : ''
      if (ctx.mode === 'accessible' || ctx.std.stdPageMarks === 'keep') {
        return `${prefix}#page-${target.label}`
      }
      if (ctx.std.stdPageMarks === 'anchor') {
        return `${prefix}#${pageAnchorId(target.label, ctx.std.pageAnchorId)}`
      }
      return prefix || '#'
    }
  }
}

function renderTextInline(inline: IrTextInline, ctx: RenderCtx): string {
  let out = esc(inline.text)
  const m: IrMarks | undefined = inline.marks
  const spanClasses: string[] = []

  if (m?.code) out = `<code>${out}</code>`
  if (m?.sup) out = `<sup>${out}</sup>`
  if (m?.sub) out = `<sub>${out}</sub>`

  const emphasis = ctx.mode === 'accessible' ? 'semantic' : ctx.std.stdEmphasis
  if (emphasis === 'span') {
    if (m?.bold) spanClasses.push('bold')
    if (m?.italic) spanClasses.push('italic')
  } else if (emphasis === 'bi') {
    if (m?.italic) out = `<i>${out}</i>`
    if (m?.bold) out = `<b>${out}</b>`
  } else {
    if (m?.italic) out = `<em>${out}</em>`
    if (m?.bold) out = `<strong>${out}</strong>`
  }

  if (m?.smallCaps) out = `<span class="small-caps">${out}</span>`
  if (m?.underline) out = `<span class="underline">${out}</span>`
  if (m?.strike) out = `<span class="strike">${out}</span>`
  if (m?.upper) out = `<span class="upper">${out}</span>`
  if (m?.className) spanClasses.push(m.className)

  const styleStr = declsToStyle(m?.decls)
  const lAttr = langAttr(inline.lang, ctx)
  const cAttr = classAttr(...spanClasses)
  const sAttr = styleStr ? ` style="${esc(styleStr)}"` : ''

  if (cAttr || sAttr || lAttr) {
    out = `<span${cAttr}${sAttr}${lAttr}>${out}</span>`
  }
  return out
}

function renderInlinesWithCtx(inlines: IrInline[], ctx: RenderCtx): string {
  let out = ''
  for (const inline of inlines) {
    switch (inline.kind) {
      case 'text':
        out += renderTextInline(inline, ctx)
        break
      case 'link': {
        const href = resolveLinkTarget(inline.target, ctx)
        const aria = ctx.mode === 'accessible' && inline.altText ? ` aria-label="${esc(inline.altText)}"` : ''
        out += `<a href="${esc(href)}"${aria}>${renderInlinesWithCtx(inline.children, ctx)}</a>`
        break
      }
      case 'noteRef': {
        const note = ctx.book.notes[inline.noteId]
        const label = inline.label ?? note?.sourceLabel ?? inline.noteId
        const targetFile =
          note?.kind === 'endnote' && ctx.notesFile && ctx.notesFile !== ctx.currentSectionFile
            ? ctx.notesFile
            : ''
        const href = `${targetFile}#${inline.noteId}`
        const refId = `fnr-${inline.noteId}`
        const withRoles = ctx.mode === 'accessible' || ctx.std.stdNotes === 'roles'
        const roleAttrs = withRoles ? ' epub:type="noteref" role="doc-noteref"' : ''
        out += `<sup><a${roleAttrs} href="${esc(href)}" id="${esc(refId)}">${esc(label)}</a></sup>`
        break
      }
      case 'pageBreak':
        out += renderPageMark(inline.label, ctx)
        break
      case 'break':
        out += '<br/>'
        break
      case 'anchor':
        out += `<a id="${esc(inline.id)}"/>`
        break
      case 'math':
        out += inline.mathml
        break
    }
  }
  return out
}

/** Render an array of IR inline nodes to XHTML fragment string. */
export function renderInlines(inlines: IrInline[], opts?: RenderOptions): string
export function renderInlines(inlines: IrInline[], book: IrBook, opts?: RenderOptions): string
export function renderInlines(
  inlines: IrInline[],
  bookOrOpts?: IrBook | RenderOptions,
  maybeOpts?: RenderOptions,
): string {
  const book = isIrBook(bookOrOpts) ? bookOrOpts : EMPTY_BOOK
  const opts = isIrBook(bookOrOpts) ? maybeOpts : bookOrOpts
  return renderInlinesWithCtx(inlines, buildContext(book, opts))
}

function assetSrc(asset: IrAsset | undefined, assetId: string): string {
  const raw = asset?.id || assetId
  if (/\/|\.[a-z0-9]+$/i.test(raw)) {
    return raw.includes('/') ? raw : `images/${raw}`
  }
  const mime = asset?.mime ?? ''
  const ext =
    mime === 'image/png'
      ? 'png'
      : mime === 'image/gif'
        ? 'gif'
        : mime === 'image/svg+xml'
          ? 'svg'
          : mime === 'image/webp'
            ? 'webp'
            : 'jpg'
  return `images/${raw}.${ext}`
}

function extractLeadingDropcap(inlines: IrInline[], dropcap: string): { lead: IrInline[]; rest: IrInline[] } {
  const lead: IrInline[] = []
  const rest: IrInline[] = []
  let remaining = dropcap.length
  for (const inline of inlines) {
    if (remaining === 0) {
      rest.push(inline)
      continue
    }
    if (inline.kind === 'anchor' || inline.kind === 'pageBreak') {
      lead.push(inline)
      continue
    }
    if (inline.kind === 'text' && inline.text.length > 0) {
      if (inline.text.length <= remaining) {
        remaining -= inline.text.length
      } else {
        rest.push({ ...inline, text: inline.text.slice(remaining) })
        remaining = 0
      }
      continue
    }
    rest.push(inline)
  }
  return { lead, rest }
}

function renderParagraph(block: IrParagraphBlock, ctx: RenderCtx, insidePrefix = ''): string {
  const variantCls = block.variant === 'caption' ? 'caption1' : block.variant
  const cls = classAttr(
    block.className ?? variantCls,
    block.spaceBefore ? 'space-before' : undefined,
    block.align ? `al-${block.align}` : undefined,
  )
  const styleAttr =
    block.indentLevel && block.indentLevel > 0 ? ` style="margin-left:${block.indentLevel * 1.5}em"` : ''

  let inner: string
  if (block.dropcap) {
    const plain = extractPlainText(block.inlines)
    if (plain.startsWith(block.dropcap)) {
      const { lead, rest } = extractLeadingDropcap(block.inlines, block.dropcap)
      inner = `${renderInlinesWithCtx(lead, ctx)}<span class="dropcap">${esc(block.dropcap)}</span>${renderInlinesWithCtx(rest, ctx)}`
    } else {
      const leadCount = block.inlines.findIndex((i) => i.kind !== 'anchor' && i.kind !== 'pageBreak')
      const splitAt = leadCount < 0 ? block.inlines.length : leadCount
      inner = `${renderInlinesWithCtx(block.inlines.slice(0, splitAt), ctx)}<span class="dropcap">${esc(block.dropcap)}</span>${renderInlinesWithCtx(block.inlines.slice(splitAt), ctx)}`
    }
  } else {
    inner = renderInlinesWithCtx(block.inlines, ctx)
  }

  return `<p${idAttr(block.id)}${cls}${styleAttr}${langAttr(block.lang, ctx)}${lockAttr(block.provenance, ctx)}>${insidePrefix}${inner}</p>`
}

function renderList(block: IrListBlock, ctx: RenderCtx, depth = 1): string {
  const asTyped = ctx.mode === 'standard' && ctx.std.stdLists === 'typed'
  if (asTyped) {
    const cls = `${block.ordered ? 'num' : 'bull'}${depth > 1 ? depth : ''}`
    let num = block.start ?? 1
    const parts: string[] = []
    for (const item of block.items) {
      const prefix = item.marker ? `${esc(item.marker)} ` : block.ordered ? `${num++}. ` : '• '
      const first = item.blocks[0]
      if (first && first.kind === 'paragraph') {
        const prov = item.provenance ?? first.provenance
        const pCls = classAttr(cls, item.className, first.className, first.align ? `al-${first.align}` : undefined)
        parts.push(
          `<p${idAttr(first.id)}${pCls}${langAttr(first.lang, ctx)}${lockAttr(prov, ctx)}>${prefix}${renderInlinesWithCtx(first.inlines, ctx)}</p>`,
        )
        for (let i = 1; i < item.blocks.length; i++) {
          parts.push(renderBlockWithCtx(item.blocks[i], ctx))
        }
      } else {
        parts.push(`<p${classAttr(cls, item.className)}${lockAttr(item.provenance, ctx)}>${prefix}</p>`)
        for (const b of item.blocks) {
          parts.push(renderBlockWithCtx(b, ctx))
        }
      }
      for (const sub of item.sublists ?? []) {
        parts.push(renderList(sub, ctx, depth + 1))
      }
    }
    return parts.join('\n')
  }

  const tag = block.ordered ? 'ol' : 'ul'
  const defaultCls = block.style === 'outline' ? 'outline' : block.ordered ? 'num' : 'bull'
  const cls = classAttr(block.className ?? defaultCls, block.align ? `al-${block.align}` : undefined)
  const startAttr = block.ordered && block.start !== undefined && block.start !== 1 ? ` start="${block.start}"` : ''
  const itemsHtml = block.items.map((item) => {
    const first = item.blocks[0]
    const singleSimplePara =
      item.blocks.length === 1 &&
      first.kind === 'paragraph' &&
      !first.id &&
      !first.className &&
      !first.align &&
      !first.dropcap
    const prov = item.provenance ?? (singleSimplePara ? first.provenance : undefined)
    const bodyHtml = singleSimplePara
      ? renderInlinesWithCtx(first.inlines, ctx)
      : item.blocks.map((b) => renderBlockWithCtx(b, ctx)).join('\n')
    const subsHtml = item.sublists?.length
      ? '\n' + item.sublists.map((sub) => renderList(sub, ctx, depth + 1)).join('\n')
      : ''
    return `<li${classAttr(item.className)}${lockAttr(prov, ctx)}>${bodyHtml}${subsHtml}</li>`
  })
  return `<${tag}${idAttr(block.id)}${cls}${startAttr}${langAttr(block.lang, ctx)}${lockAttr(block.provenance, ctx)}>\n${itemsHtml.join('\n')}\n</${tag}>`
}

function renderTableCell(
  cell: IrTableCell,
  colIdx: number,
  table: IrTableBlock,
  ctx: RenderCtx,
  forceTd: boolean,
): string {
  const useTh = !forceTd && cell.isHeader
  const tag = useTh ? 'th' : 'td'
  const align = cell.align ?? table.colAligns?.[colIdx]
  const alignCls = align === 'right' ? 'tbl-r' : align === 'center' ? 'tbl-c' : align ? `al-${align}` : undefined
  const cls = classAttr(cell.className, forceTd && cell.isHeader ? 'tbl-h' : undefined, alignCls)
  const scopeAttr = useTh && ctx.mode === 'accessible' ? ` scope="${esc(cell.scope ?? 'col')}"` : ''
  const headersAttr =
    useTh || ctx.mode !== 'accessible' || !cell.headers?.length
      ? !useTh && ctx.mode === 'accessible' && cell.headers?.length
        ? ` headers="${esc(cell.headers.join(' '))}"`
        : ''
      : ` headers="${esc(cell.headers.join(' '))}"`
  const colspanAttr = cell.colspan && cell.colspan > 1 ? ` colspan="${cell.colspan}"` : ''
  const rowspanAttr = cell.rowspan && cell.rowspan > 1 ? ` rowspan="${cell.rowspan}"` : ''
  const styleAttr = cell.bgColor ? ` style="background-color:${esc(cell.bgColor)}"` : ''

  const singleSimplePara =
    cell.blocks.length === 1 &&
    cell.blocks[0].kind === 'paragraph' &&
    !cell.blocks[0].id &&
    !cell.blocks[0].className &&
    !cell.blocks[0].align
  const prov = cell.provenance ?? (singleSimplePara ? cell.blocks[0].provenance : undefined)
  const inner = singleSimplePara
    ? renderInlinesWithCtx((cell.blocks[0] as IrParagraphBlock).inlines, ctx)
    : cell.blocks.map((b) => renderBlockWithCtx(b, ctx)).join('\n')

  if (!inner) {
    return `<${tag}${cls}${scopeAttr}${headersAttr}${colspanAttr}${rowspanAttr}${styleAttr}${lockAttr(prov, ctx)}/>`
  }
  return `<${tag}${cls}${scopeAttr}${headersAttr}${colspanAttr}${rowspanAttr}${styleAttr}${lockAttr(prov, ctx)}>${inner}</${tag}>`
}

function renderTableRow(row: IrTableRow, table: IrTableBlock, ctx: RenderCtx, forceTd: boolean): string {
  const cellsHtml = row.cells.map((cell, idx) => renderTableCell(cell, idx, table, ctx, forceTd)).join('\n')
  return `<tr${classAttr(row.className)}${lockAttr(row.provenance, ctx)}>\n${cellsHtml}\n</tr>`
}

function renderTable(block: IrTableBlock, ctx: RenderCtx): string {
  const bare = ctx.mode === 'standard' && ctx.std.stdTables === 'bare'
  const cls = classAttr(block.className ?? 'tbl', block.align ? `al-${block.align}` : undefined)
  const summaryAria =
    ctx.mode === 'accessible' && block.summary && !block.caption?.length
      ? ` aria-label="${esc(block.summary)}"`
      : ''
  const parts: string[] = [
    `<table${idAttr(block.id)}${cls}${summaryAria}${langAttr(block.lang, ctx)}${lockAttr(block.provenance, ctx)}>`,
  ]
  if (block.caption?.length) {
    parts.push(`<caption>${renderInlinesWithCtx(block.caption, ctx)}</caption>`)
  }
  if (block.colWidthsPct?.length) {
    parts.push(
      `<colgroup>\n${block.colWidthsPct.map((w) => `<col style="width:${w}%;"/>`).join('\n')}\n</colgroup>`,
    )
  }

  if (bare) {
    for (const row of [...block.head, ...block.body, ...(block.foot ?? [])]) {
      parts.push(renderTableRow(row, block, ctx, true))
    }
  } else {
    if (block.head.length) {
      parts.push(`<thead>\n${block.head.map((r) => renderTableRow(r, block, ctx, false)).join('\n')}\n</thead>`)
    }
    if (block.body.length) {
      parts.push(`<tbody>\n${block.body.map((r) => renderTableRow(r, block, ctx, false)).join('\n')}\n</tbody>`)
    }
    if (block.foot?.length) {
      parts.push(`<tfoot>\n${block.foot.map((r) => renderTableRow(r, block, ctx, false)).join('\n')}\n</tfoot>`)
    }
  }
  parts.push('</table>')
  return parts.join('\n')
}

function renderFigure(block: IrFigureBlock, ctx: RenderCtx): string {
  const asset = ctx.book.assets[block.assetId]
  const src = assetSrc(asset, block.assetId)
  const isAccessible = ctx.mode === 'accessible'
  const useDiv = ctx.mode === 'standard' && ctx.std.stdFigures === 'div'
  const useGenericAlt = ctx.mode === 'standard' && ctx.std.stdAlt === 'generic'

  let alt = asset?.alt ?? ''
  let roleAttr = ''
  let descAttr = ''
  let longDesc = ''

  if (useGenericAlt) {
    alt = asset?.decorative ? (ctx.std.altDecorative === 'word' ? ctx.labels.decorativeAlt : '') : ctx.labels.imageAlt
  } else if (asset?.decorative) {
    alt = ''
    if (isAccessible) roleAttr = ' role="presentation"'
  }

  if (isAccessible && asset?.longDesc) {
    const descId = `${block.id ?? block.assetId}-desc`
    descAttr = ` aria-describedby="${esc(descId)}"`
    longDesc = '\n' + longDescHtml(descId, asset.longDesc, ctx.book.meta.language || 'en')
  }

  const imgTag = `<img alt="${esc(alt)}"${roleAttr}${descAttr} src="${esc(src)}"/>`
  const floatCls = block.float && block.float !== 'none' ? `float-${block.float}` : undefined
  const cls = classAttr('fig_group', block.className, floatCls)
  const styleAttr = block.widthPct !== undefined ? ` style="width:${block.widthPct}%;"` : ''
  const captionHtml = block.caption?.length
    ? block.caption.map((c) => renderBlockWithCtx(c, ctx)).join('\n')
    : ''

  if (useDiv) {
    return [
      `<div${idAttr(block.id)}${cls}${styleAttr}${langAttr(block.lang, ctx)}${lockAttr(block.provenance, ctx)}>`,
      `<p class="image_Container">${imgTag}</p>`,
      captionHtml,
      `</div>`,
    ]
      .filter(Boolean)
      .join('\n')
  }

  return [
    `<figure${idAttr(block.id)}${cls}${styleAttr}${langAttr(block.lang, ctx)}${lockAttr(block.provenance, ctx)}>`,
    imgTag + longDesc,
    captionHtml ? `<figcaption>\n${captionHtml}\n</figcaption>` : '',
    `</figure>`,
  ]
    .filter(Boolean)
    .join('\n')
}

function renderTocEntries(entries: IrTocEntry[], centred: boolean | undefined, ctx: RenderCtx): string {
  const parts: string[] = []
  for (const entry of entries) {
    const defaultCls = centred ? 'toc_c' : entry.level && entry.level >= 2 ? `toc_${Math.min(3, entry.level)}` : 'toc_1'
    const cls = classAttr(entry.className ?? defaultCls)
    const labelHtml = entry.label?.length ? `${renderInlinesWithCtx(entry.label, ctx)} ` : ''
    const titleHtml = renderInlinesWithCtx(entry.inlines, ctx)
    const bodyHtml = entry.target
      ? `<a href="${esc(resolveLinkTarget(entry.target, ctx))}">${labelHtml}${titleHtml}</a>`
      : `${labelHtml}${titleHtml}`
    const pageHtml = entry.pageLabel ? `&#160;&#160;<span class="toc_pg">${esc(entry.pageLabel)}</span>` : ''
    parts.push(`<p${cls}${lockAttr(entry.provenance, ctx)}>${bodyHtml}${pageHtml}</p>`)
    if (entry.children?.length) {
      parts.push(renderTocEntries(entry.children, centred, ctx))
    }
  }
  return parts.join('\n')
}

function renderBlockWithCtx(block: IrBlock, ctx: RenderCtx, insidePrefix = ''): string {
  switch (block.kind) {
    case 'paragraph':
      return renderParagraph(block, ctx, insidePrefix)
    case 'heading': {
      const asPara = ctx.mode === 'standard' && ctx.std.stdHeadings === 'paragraph'
      const tag = asPara ? 'p' : `h${block.level}`
      const cls = classAttr(
        block.className ?? (asPara ? `h${block.level}` : undefined),
        block.align ? `al-${block.align}` : undefined,
        block.smallCapsSeries ? 'sc-series' : undefined,
      )
      const aria = ctx.mode === 'accessible' ? ` role="heading" aria-level="${block.level}"` : ''
      const hang = block.hangMarker ? `<span class="list">${esc(block.hangMarker)}</span> ` : ''
      return `<${tag}${idAttr(block.id)}${cls}${aria}${langAttr(block.lang, ctx)}${lockAttr(block.provenance, ctx)}>${insidePrefix}${hang}${renderInlinesWithCtx(block.inlines, ctx)}</${tag}>`
    }
    case 'blockquote': {
      const asDiv = ctx.mode === 'standard' && ctx.std.stdQuotes === 'div-top'
      const tag = asDiv ? 'div' : 'blockquote'
      const cls = classAttr(asDiv ? 'top' : block.className ?? 'extract', asDiv ? block.className : undefined)
      const styleParts: string[] = []
      if (block.insetLeftEm !== undefined) styleParts.push(`margin-left:${block.insetLeftEm}em`)
      if (block.insetRightEm !== undefined) styleParts.push(`margin-right:${block.insetRightEm}em`)
      const styleAttr = styleParts.length ? ` style="${styleParts.join(';')};"` : ''
      const inner = block.blocks.map((b) => renderBlockWithCtx(b, ctx)).join('\n')
      return `<${tag}${idAttr(block.id)}${cls}${styleAttr}${langAttr(block.lang, ctx)}${lockAttr(block.provenance, ctx)}>\n${insidePrefix}${inner}\n</${tag}>`
    }
    case 'verse': {
      const cls = classAttr('poem', block.className, block.align ? `al-${block.align}` : undefined)
      const lines: string[] = []
      for (const stanza of block.stanzas) {
        stanza.forEach((line, idx) => {
          const lineCls = classAttr(idx === stanza.length - 1 ? 'verse-end' : 'verse', block.align ? `al-${block.align}` : undefined)
          lines.push(`<p${lineCls}>${renderInlinesWithCtx(line, ctx)}</p>`)
        })
      }
      return `<div${idAttr(block.id)}${cls}${langAttr(block.lang, ctx)}${lockAttr(block.provenance, ctx)}>\n${insidePrefix}${lines.join('\n')}\n</div>`
    }
    case 'list':
      return `${insidePrefix}${renderList(block, ctx)}`
    case 'table':
      return `${insidePrefix}${renderTable(block, ctx)}`
    case 'figure':
      return `${insidePrefix}${renderFigure(block, ctx)}`
    case 'aside': {
      const cls = classAttr(block.className ?? 'box', block.variant && block.variant !== block.className ? block.variant : undefined)
      const headTag = ctx.mode === 'standard' && ctx.std.stdHeadings === 'paragraph' ? 'p' : 'h2'
      const headAria = ctx.mode === 'accessible' ? ' role="heading" aria-level="2"' : ''
      const headHtml = block.header?.length
        ? `<div class="box-header">\n<${headTag} class="box-head"${headAria}>${renderInlinesWithCtx(block.header, ctx)}</${headTag}>\n</div>\n`
        : ''
      const inner = block.blocks.map((b) => renderBlockWithCtx(b, ctx)).join('\n')
      return `<aside${idAttr(block.id)}${cls}${langAttr(block.lang, ctx)}${lockAttr(block.provenance, ctx)}>\n${insidePrefix}${headHtml}${inner}\n</aside>`
    }
    case 'toc': {
      const cls = classAttr(block.listKind, block.className)
      const entriesHtml = renderTocEntries(block.entries, block.centred, ctx)
      return `<div${idAttr(block.id)}${cls}${langAttr(block.lang, ctx)}${lockAttr(block.provenance, ctx)}>\n${insidePrefix}${entriesHtml}\n</div>`
    }
    case 'indexEntry': {
      const defaultCls = block.level === 2 ? 'Index2' : block.groupStart ? 'Index1-t' : 'Index1'
      const cls = classAttr(block.className ?? defaultCls, block.align ? `al-${block.align}` : undefined)
      const locators = block.locators?.length
        ? ', ' +
          block.locators
            .map((loc) => {
              const text = `${loc.rangeEnd ? `${loc.pageLabel}–${loc.rangeEnd}` : loc.pageLabel}${loc.noteLabel ? `n${loc.noteLabel}` : ''}`
              if (ctx.mode === 'standard' && ctx.std.stdPageMarks === 'none') return esc(text)
              const href = resolveLinkTarget({ kind: 'page', label: loc.pageLabel }, ctx)
              return `<a href="${esc(href)}">${esc(text)}</a>`
            })
            .join(', ')
        : ''
      return `<p${idAttr(block.id)}${cls}${langAttr(block.lang, ctx)}${lockAttr(block.provenance, ctx)}>${insidePrefix}${renderInlinesWithCtx(block.inlines, ctx)}${locators}</p>`
    }
    case 'pageBreak':
      return renderPageMark(block.label, ctx)
    case 'raw':
      return `${insidePrefix}${block.html}`
  }
}

/** Render a single `IrBlock` to an XHTML fragment string. */
export function renderBlock(block: IrBlock, opts?: RenderOptions): string
export function renderBlock(block: IrBlock, book: IrBook, opts?: RenderOptions): string
export function renderBlock(
  block: IrBlock,
  bookOrOpts?: IrBook | RenderOptions,
  maybeOpts?: RenderOptions,
): string {
  const book = isIrBook(bookOrOpts) ? bookOrOpts : EMPTY_BOOK
  const opts = isIrBook(bookOrOpts) ? maybeOpts : bookOrOpts
  return renderBlockWithCtx(block, buildContext(book, opts))
}

function collectReferencedNoteIds(section: IrSection): Set<string> {
  const ids = new Set<string>()
  const scan = (inlines: IrInline[]) => {
    for (const inline of inlines) {
      if (inline.kind === 'noteRef') ids.add(inline.noteId)
      else if (inline.kind === 'link') scan(inline.children)
    }
  }
  if (section.opener) {
    if (section.opener.label) scan(section.opener.label)
    if (section.opener.title) scan(section.opener.title)
    if (section.opener.subtitle) scan(section.opener.subtitle)
  }
  walkBlocks(section.blocks, (b) => {
    if (b.kind === 'paragraph' || b.kind === 'heading' || b.kind === 'indexEntry') scan(b.inlines)
    else if (b.kind === 'verse') for (const st of b.stanzas) for (const ln of st) scan(ln)
    else if (b.kind === 'aside' && b.header) scan(b.header)
    else if (b.kind === 'table' && b.caption) scan(b.caption)
  })
  return ids
}

function renderNote(note: IrNote, ctx: RenderCtx): string {
  const withRoles = ctx.mode === 'accessible' || ctx.std.stdNotes === 'roles'
  const backlinkRole = withRoles ? ' epub:type="backlink" role="doc-backlink"' : ''
  const backlink = `<a${backlinkRole} href="#fnr-${esc(note.id)}">${esc(note.sourceLabel)}</a>`

  const renderedBlocks = note.blocks.map((b, idx) => {
    if (idx === 0 && b.kind === 'paragraph') {
      const pCls = classAttr(b.className ?? (note.kind === 'endnote' ? 'Nota-final' : 'Nota-al-pie'))
      const pId = !withRoles ? idAttr(note.id) : idAttr(b.id)
      const prov = b.provenance ?? note.provenance
      return `<p${pId}${pCls}${langAttr(b.lang, ctx)}${lockAttr(prov, ctx)}>${backlink} ${renderInlinesWithCtx(b.inlines, ctx)}</p>`
    }
    return renderBlockWithCtx(b, ctx)
  })

  if (!renderedBlocks.length) {
    const pId = !withRoles ? idAttr(note.id) : ''
    renderedBlocks.push(`<p${pId} class="${note.kind === 'endnote' ? 'Nota-final' : 'Nota-al-pie'}"${lockAttr(note.provenance, ctx)}>${backlink}</p>`)
  }

  if (withRoles) {
    const epubType = note.kind === 'endnote' ? 'endnote' : 'footnote'
    const role = note.kind === 'endnote' ? 'doc-endnote' : 'doc-footnote'
    return `<div epub:type="${epubType}" id="${esc(note.id)}" role="${role}">\n${renderedBlocks.join('\n')}\n</div>`
  }
  return renderedBlocks.join('\n')
}

function renderOpener(section: IrSection, ctx: RenderCtx): string {
  const opener = section.opener
  if (!opener) return ''
  const parts: string[] = []
  if (opener.ornamentAssetId) {
    const asset = ctx.book.assets[opener.ornamentAssetId]
    const alt = ctx.mode === 'accessible' ? '' : (ctx.std.altDecorative === 'word' ? ctx.labels.decorativeAlt : '')
    const role = ctx.mode === 'accessible' ? ' role="presentation"' : ''
    parts.push(`<p class="ornament"><img alt="${esc(alt)}"${role} src="${esc(assetSrc(asset, opener.ornamentAssetId))}"/></p>`)
  }

  const alignCls = opener.align ? `al-${opener.align}` : undefined
  if (opener.title?.length) {
    const asPara = ctx.mode === 'standard' && ctx.std.stdHeadings === 'paragraph'
    const tag = asPara ? 'p' : 'h1'
    const cls = classAttr(asPara ? 'h1' : undefined, alignCls)
    const aria = ctx.mode === 'accessible' ? ' role="heading" aria-level="1"' : ''
    const labelSpan = opener.label?.length
      ? `<span class="ch-num">${renderInlinesWithCtx(opener.label, ctx)}</span> `
      : ''
    const titleSpan = opener.label?.length
      ? `<span class="ch-title">${renderInlinesWithCtx(opener.title, ctx)}</span>`
      : renderInlinesWithCtx(opener.title, ctx)
    parts.push(`<${tag}${idAttr(opener.headId)}${cls}${aria}>${labelSpan}${titleSpan}</${tag}>`)
  } else if (opener.label?.length) {
    parts.push(`<p${idAttr(opener.headId)}${classAttr('ch-num', alignCls)}>${renderInlinesWithCtx(opener.label, ctx)}</p>`)
  }

  if (opener.subtitle?.length) {
    parts.push(`<p${classAttr('subtitle', alignCls)}>${renderInlinesWithCtx(opener.subtitle, ctx)}</p>`)
  }

  return parts.join('\n')
}

/** Render the inner body XHTML for an `IrSection`. */
export function renderSectionBody(book: IrBook, section: IrSection, opts?: RenderOptions): string
export function renderSectionBody(section: IrSection, opts?: RenderOptions): string
export function renderSectionBody(
  bookOrSection: IrBook | IrSection,
  sectionOrOpts?: IrSection | RenderOptions,
  maybeOpts?: RenderOptions,
): string {
  const book = isIrBook(bookOrSection) ? bookOrSection : EMPTY_BOOK
  const section = isIrBook(bookOrSection) ? (sectionOrOpts as IrSection) : bookOrSection
  const opts = isIrBook(bookOrSection) ? maybeOpts : (sectionOrOpts as RenderOptions | undefined)
  const ctx = buildContext(book, opts, section)

  const placeInside = ctx.mode === 'standard' && ctx.std.stdPageMarks === 'anchor' && ctx.std.pageAnchorPlace === 'inside'
  const parts: string[] = []
  let pendingInside = ''

  for (const label of section.leadPageMarks ?? []) {
    const mark = renderPageMark(label, ctx)
    if (!mark) continue
    if (placeInside) pendingInside += mark
    else parts.push(mark)
  }

  const openerHtml = renderOpener(section, ctx)
  if (openerHtml) {
    if (pendingInside) {
      parts.push(openerHtml.replace(/^<([a-z0-9]+(?:\s[^>]*)?)>/i, `<$1>${pendingInside}`))
      pendingInside = ''
    } else {
      parts.push(openerHtml)
    }
  }

  for (const block of section.blocks) {
    if (block.kind === 'pageBreak') {
      const mark = renderPageMark(block.label, ctx)
      if (!mark) continue
      if (placeInside) pendingInside += mark
      else parts.push(mark)
      continue
    }
    const html = renderBlockWithCtx(block, ctx, pendingInside)
    pendingInside = ''
    if (html) parts.push(html)
  }

  if (pendingInside) parts.push(pendingInside)

  const referenced = collectReferencedNoteIds(section)
  const notes = Object.values(book.notes).filter((n) =>
    n.kind === 'footnote'
      ? n.sourceSectionId === section.id || (!n.sourceSectionId && referenced.has(n.id))
      : section.type === 'notes' && (n.sourceSectionId === section.id || !n.sourceSectionId),
  )
  if (notes.length) {
    const cls = notes.some((n) => n.kind === 'endnote') ? 'endnotes' : 'footnotes'
    parts.push(`<div class="${cls}">\n${notes.map((n) => renderNote(n, ctx)).join('\n')}\n</div>`)
  }

  let body = parts.join('\n')
  const keepWrappers = ctx.mode === 'accessible' || ctx.std.stdWrappers === 'keep'
  if (!keepWrappers) return body

  const lang = book.meta.language
  if (lang && (ctx.mode === 'accessible' || ctx.std.stdPageLang === 'xml:lang')) {
    body = `<div xml:lang="${esc(lang)}">\n${body}\n</div>`
  }

  const meta = SECTION_META[section.type] ?? SECTION_META.other
  const epubTypeVal = section.epubTypeOverride ?? meta.epubType
  const roleVal = section.roleOverride ?? meta.role
  const epubAttr = epubTypeVal ? ` epub:type="${esc(epubTypeVal)}"` : ''
  const roleAttr = ctx.mode === 'accessible' && roleVal ? ` role="${esc(roleVal)}"` : ''
  const labelAttr =
    ctx.mode === 'accessible'
      ? section.opener?.headId
        ? ` aria-labelledby="${esc(section.opener.headId)}"`
        : section.navLabel
          ? ` aria-label="${esc(section.navLabel)}"`
          : ''
      : ''

  return `<section${labelAttr}${epubAttr}${roleAttr}>\n${body}\n</section>`
}

/** Deterministically render all sections of an `IrBook` to EPUB `Section[]`. */
export function renderBookSections(book: IrBook, opts?: RenderOptions): Section[] {
  const ctx = buildContext(book, opts)
  return book.sections.map((sec) => {
    const openerTitle = sec.opener?.title ? extractPlainText(sec.opener.title).trim() : ''
    const parent = sec.parentSectionId ? (ctx.sectionFileById.get(sec.parentSectionId) ?? sec.parentSectionId) : undefined
    return {
      file: sectionFileName(sec.stem),
      id: sec.id,
      type: sec.type,
      nav: sec.navLabel,
      title: openerTitle || sec.navLabel || sec.id,
      ...(parent ? { parent } : {}),
      ...(sec.navLevel !== undefined ? { navLevel: sec.navLevel } : {}),
      body: renderSectionBody(book, sec, opts),
    }
  })
}
