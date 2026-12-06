import type { BlockLock, LeaveReason } from '../ai/lock.ts'
import type { AltSource } from '../epub/alt.ts'
import type { SectionType } from '../epub/locale.ts'
import type { BookMeta, ReviewItem } from '../epub/package.ts'
import type { Decls, StyleSheet } from '../indesign/css.ts'
import type { PLine } from '../pdfepub/analyze.ts'
import type { PdfTypography } from '../pdfepub/css.ts'
import type { BookDetails } from '../spec/bookdetails.ts'

/** Canonical Book Intermediate Representation (v1), shared across PDF, InDesign, and Word pipelines. */
export interface IrBook {
  version: 1
  sourceKind: 'pdf' | 'indesign' | 'word'
  meta: IrMeta
  assets: Record<string, IrAsset>
  notes: Record<string, IrNote>
  sections: IrSection[]
  styles: IrStyles
  review: ReviewItem[]
  diagnostics: IrDiagnostics
  aiLock?: BlockLock
  omittedBlocks?: Record<string, LeaveReason>
  bookDetails?: BookDetails
}

/** Book metadata extending EPUB package metadata with PDF/UA fields. */
export interface IrMeta extends BookMeta {
  subject?: string
  keywords?: string
}

/** Binary image or media asset with resolved accessibility metadata. */
export interface IrAsset {
  id: string
  data: Uint8Array
  mime: string
  width: number
  height: number
  origin: 'links' | 'pdf' | 'page' | 'docx' | 'raster' | 'cover' | 'indesign'
  alt: string
  longDesc: string
  decorative: boolean
  altSource: AltSource
  approved: boolean
}

/** Footnote or endnote entry referenced by `noteRef` inlines. */
export interface IrNote {
  id: string
  sourceLabel: string
  kind: 'footnote' | 'endnote'
  blocks: IrBlock[]
  sourceSectionId?: string
  provenance?: IrProvenance
}

/** Pipeline styling payload retained for EPUB CSS / PDF emission. */
export interface IrStyles {
  pdfTypography?: PdfTypography
  styleSheet?: StyleSheet
  cssText?: string
  usedClasses?: string[]
  bodyDecls?: Decls
}

/** Non-structural extraction and layout counters carried through to build guards. */
export interface IrDiagnostics {
  droppedText: string[]
  printPageCount?: number
  printPictures?: number
  printTables?: number
  smallCapsRuns?: number
}

/** Source coordinates, text-lock IDs, and layout decision references for traceability. */
export interface IrProvenance {
  blockLockIds?: string[]
  pdfLines?: PLine[]
  pdfBox?: [number, number, number, number]
  sourcePage?: string
  pdfPageIndex?: number
  decisionRef?: string
}

/** Optional chapter/section opener structure rendered ahead of body blocks. */
export interface IrSectionOpener {
  label?: IrInline[]
  title?: IrInline[]
  subtitle?: IrInline[]
  headId?: string
  ornamentAssetId?: string
  align?: 'left' | 'center' | 'right'
}

/** Top-level spine unit (frontmatter, chapter, backmatter, etc.). */
export interface IrSection {
  id: string
  stem: string
  type: SectionType
  navLabel: string
  navLevel?: number
  parentSectionId?: string
  firstPage?: string
  leadPageMarks?: string[]
  opener?: IrSectionOpener
  blocks: IrBlock[]
  roleOverride?: string
  epubTypeOverride?: string
}

/** Common fields shared by every block variant. */
export interface IrBlockBase {
  id?: string
  styleKey?: string
  className?: string
  align?: 'left' | 'center' | 'right' | 'justify'
  lang?: string
  provenance?: IrProvenance
}

export type IrParagraphVariant =
  | 'body'
  | 'noindent'
  | 'indent'
  | 'hang'
  | 'hang-cont'
  | 'caption'
  | 'imprint'
  | 'dedication'
  | 'ack'
  | 'front'

export interface IrParagraphBlock extends IrBlockBase {
  kind: 'paragraph'
  variant?: IrParagraphVariant
  indentLevel?: number
  spaceBefore?: boolean
  dropcap?: string
  inlines: IrInline[]
}

export interface IrHeadingBlock extends IrBlockBase {
  kind: 'heading'
  level: 1 | 2 | 3 | 4 | 5 | 6
  inlines: IrInline[]
  hangMarker?: string
  smallCapsSeries?: boolean
}

export interface IrBlockquoteBlock extends IrBlockBase {
  kind: 'blockquote'
  blocks: IrBlock[]
  insetLeftEm?: number
  insetRightEm?: number
}

export interface IrVerseBlock extends IrBlockBase {
  kind: 'verse'
  stanzas: IrInline[][][]
}

export interface IrListItem {
  marker?: string
  blocks: IrBlock[]
  sublists?: IrListBlock[]
  className?: string
  provenance?: IrProvenance
}

export interface IrListBlock extends IrBlockBase {
  kind: 'list'
  ordered: boolean
  style: 'bullet' | 'number' | 'outline' | 'illustration'
  start?: number
  items: IrListItem[]
}

export interface IrTableCell {
  isHeader: boolean
  scope?: 'col' | 'row' | 'colgroup' | 'rowgroup'
  headers?: string[]
  colspan?: number
  rowspan?: number
  blocks: IrBlock[]
  align?: 'left' | 'center' | 'right' | 'justify'
  bgColor?: string
  className?: string
  provenance?: IrProvenance
}

export interface IrTableRow {
  cells: IrTableCell[]
  className?: string
  provenance?: IrProvenance
}

export interface IrTableBlock extends IrBlockBase {
  kind: 'table'
  caption?: IrInline[]
  summary?: string
  colWidthsPct?: number[]
  colAligns?: ('left' | 'center' | 'right')[]
  head: IrTableRow[]
  body: IrTableRow[]
  foot?: IrTableRow[]
}

export interface IrFigureBlock extends IrBlockBase {
  kind: 'figure'
  assetId: string
  caption?: IrBlock[]
  widthPct?: number
  float?: 'none' | 'left' | 'right'
  placement?: 'inline' | 'opener' | 'logo' | 'ornament' | 'title-frame'
  textOver?: boolean
  vector?: boolean
}

export interface IrAsideBlock extends IrBlockBase {
  kind: 'aside'
  header?: IrInline[]
  blocks: IrBlock[]
  variant?: string
}

export interface IrTocEntry {
  level?: number
  label?: IrInline[]
  inlines: IrInline[]
  pageLabel?: string
  target?: IrLinkTarget
  children?: IrTocEntry[]
  className?: string
  provenance?: IrProvenance
}

export interface IrTocBlock extends IrBlockBase {
  kind: 'toc'
  listKind: 'toc' | 'loi' | 'lot' | 'list'
  centred?: boolean
  frameAssetId?: string
  entries: IrTocEntry[]
}

export interface IrIndexLocator {
  pageLabel: string
  noteLabel?: string
  rangeEnd?: string
  span?: [number, number]
}

export interface IrIndexEntryBlock extends IrBlockBase {
  kind: 'indexEntry'
  level: 1 | 2
  groupStart?: boolean
  inlines: IrInline[]
  locators?: IrIndexLocator[]
}

export interface IrPageBreakBlock extends IrBlockBase {
  kind: 'pageBreak'
  label: string
  pdfPageIndex?: number
  fromSectionBreak?: boolean
}

export interface IrRawBlock extends IrBlockBase {
  kind: 'raw'
  html: string
}

/** Discriminated union of all 12 block-level IR nodes. */
export type IrBlock =
  | IrParagraphBlock
  | IrHeadingBlock
  | IrBlockquoteBlock
  | IrVerseBlock
  | IrListBlock
  | IrTableBlock
  | IrFigureBlock
  | IrAsideBlock
  | IrTocBlock
  | IrIndexEntryBlock
  | IrPageBreakBlock
  | IrRawBlock

/** Inline formatting marks aligned with InDesign/Word/PDF spans. */
export interface IrMarks {
  italic?: boolean
  bold?: boolean
  smallCaps?: boolean
  upper?: boolean
  sup?: boolean
  sub?: boolean
  underline?: boolean
  strike?: boolean
  code?: boolean
  className?: string
  decls?: Decls
}

export type IrLinkTarget =
  | { kind: 'external'; href: string }
  | { kind: 'anchor'; id: string }
  | { kind: 'page'; label: string }
  | { kind: 'section'; sectionId: string }

export interface IrTextInline {
  kind: 'text'
  text: string
  marks?: IrMarks
  lang?: string
  lockIds?: string[]
}

export interface IrLinkInline {
  kind: 'link'
  target: IrLinkTarget
  children: IrInline[]
  altText?: string
}

export interface IrNoteRefInline {
  kind: 'noteRef'
  noteId: string
  label?: string
}

export interface IrPageBreakInline {
  kind: 'pageBreak'
  label: string
  pdfPageIndex?: number
}

export interface IrBreakInline {
  kind: 'break'
}

export interface IrAnchorInline {
  kind: 'anchor'
  id: string
}

export interface IrMathInline {
  kind: 'math'
  mathml: string
}

/** Discriminated union of all 7 inline-level IR nodes. */
export type IrInline =
  | IrTextInline
  | IrLinkInline
  | IrNoteRefInline
  | IrPageBreakInline
  | IrBreakInline
  | IrAnchorInline
  | IrMathInline
