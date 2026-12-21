// House stylesheet for books rebuilt from a print PDF — the classes of the Contemporary Ceramics
// reference EPUB, coloured with the book's own brand colour (detected from the PDF's panels).

import type { Align } from './align.ts'

/** The look the settings decide (TYP-01…TYP-07, HD-11…HD-13): alignment, typeface, size, and the class names of a chapter opener. */
export interface PdfTypography {
  body: Align
  /** a font-family value: the print's own names, a free fallback, the generic family */
  bodyFont?: string
  titleFont?: string
  titleDemi?: boolean
  chapterTitle: Align
  chapterTitleFont: string
  chapterTitleWeight?: 'normal' | 'bold'
  chapterTitleSizePct?: number
  chapterStacked?: boolean
  contentsHeading: Align
  contentsHeadingFont: string
  /** the print's font stack and weight for contents entries (not the heading); links and page numbers inherit */
  contentsEntryFont?: string
  contentsEntryWeight?: 'normal' | 'bold'
  contentsDemi?: boolean
  /** the print's font stacks for the copyright page, captions and the index */
  copyrightFont?: string
  captionFont?: string
  indexFont?: string
  copyright: Align
  /** subheads set as the print sets them (a centred subhead stays centred) */
  subhead?: Align
  subhead2?: Align
  subheadFont?: string
  subhead2Font?: string
  subheadWeight?: 'normal' | 'bold' | '500'
  subhead2Weight?: 'normal' | 'bold' | '500'
  /** the print's font stacks inside tip boxes (title bar, subheads, text), tables and drop caps: never a bare generic family when the print names one */
  boxHeadFont?: string
  boxSubheadFont?: string
  boxFont?: string
  tableFont?: string
  dropcapFont?: string
  subheadMarginTop?: number
  subheadMarginBottom?: number
  subhead2MarginTop?: number
  subhead2MarginBottom?: number
  extractSizePct: number
  chapterClass: string
  /** tag/class actually emitted for chapter openers when a client markup profile renames them */
  chapterTag?: string
  chapterActualClass?: string
  numClass: string
  titleClass: string
}
export const DEFAULT_TYPOGRAPHY: PdfTypography = {
  body: 'left', chapterTitle: 'left', chapterTitleFont: 'serif', contentsHeading: 'left', contentsHeadingFont: 'sans-serif', copyright: 'left',
  extractSizePct: 90, chapterClass: 'ch-head1', numClass: 'ch-num', titleClass: 'ch2',
}

export function pdfBookCss(brand: string, box: { panel: string }, t: PdfTypography = DEFAULT_TYPOGRAPHY): string {
  const bodyAlign = t.body === 'justify' ? 'justify' : 'left'
  const bodyFont = t.bodyFont ?? 'serif'
  const titleFont = t.titleFont ?? bodyFont
  const chWeight = t.chapterTitleWeight ?? 'bold'
  const chSize = t.chapterTitleSizePct ?? (t.chapterStacked ? 200 : 300)
  const subFont = t.subheadFont ?? 'sans-serif'
  const sub2Font = t.subhead2Font ?? subFont
  const subWeight = t.subheadWeight ?? 'bold'
  const sub2Weight = t.subhead2Weight ?? 'bold'
  const hyph = bodyAlign === 'justify' ? ' hyphens: auto; -epub-hyphens: auto;' : ''
  const em = (n: number) => (n <= 0 ? '0' : `${n}em`)
  const subTop = em(t.subheadMarginTop ?? 2)
  const subBot = em(t.subheadMarginBottom ?? 1)
  const sub2Top = em(t.subhead2MarginTop ?? 1.5)
  const sub2Bot = em(t.subhead2MarginBottom ?? 0.2)
  const entryFont = t.contentsEntryFont ?? 'serif'
  const entryWeight = t.contentsEntryWeight ?? 'normal'
  const copyFont = t.copyrightFont ?? 'sans-serif'
  const capFont = t.captionFont ?? 'sans-serif'
  const indexFont = t.indexFont ?? 'serif'
  const boxFont = t.boxFont ?? 'sans-serif'
  const boxHeadFont = t.boxHeadFont ?? boxFont
  const boxSubFont = t.boxSubheadFont ?? boxFont
  const tableFont = t.tableFont ?? 'sans-serif'
  const dropFont = t.dropcapFont ?? 'sans-serif'
  const chSel = t.chapterTag && t.chapterActualClass && (t.chapterTag !== 'h1' || t.chapterActualClass !== t.chapterClass)
    ? `h1.${t.chapterClass}, ${t.chapterTag}.${t.chapterActualClass}`
    : `h1.${t.chapterClass}`
  const numRule = t.chapterStacked
    ? `span.${t.numClass} { display: block; font-weight: ${chWeight}; }`
    : `span.${t.numClass} { font-weight: bold; }`
  const titRule = t.chapterStacked
    ? `span.${t.titleClass} { font-family: ${t.chapterTitleFont}; font-weight: ${chWeight}; }`
    : `span.${t.titleClass} { font-family: sans-serif; font-size: 60%; vertical-align: middle; border-bottom: 5px solid ${brand}; }`
  return `@page { margin: 14pt 0pt 16pt 0pt; }
body { margin: 0 auto; padding: 0.75em 5%; font-family: ${bodyFont}; font-size: 1em; }
img { max-width: 100%; max-height: 100%; }
a { text-decoration: underline; }
sup { font-size: 70%; vertical-align: super; line-height: 0; }
sub { font-size: 70%; vertical-align: sub; line-height: 0; }
span.small-caps { font-variant: small-caps; }
span.sc { font-variant: small-caps; }
span.sc-cap { text-transform: uppercase; }
span.ul { text-decoration: underline; }
em { font-style: italic; }
strong { font-weight: bold; }

/* front matter */
.cover { margin: 0; padding: 0; text-align: center; }
img.cv { max-height: 96vh; max-width: 100%; height: auto; }
p.copyr-top { font-family: ${copyFont}; font-size: 90%; margin: 2em 0 0 0; text-indent: 0; text-align: ${t.copyright}; }
p.copyr1 { font-family: ${copyFont}; font-size: 90%; margin: 0; text-indent: 0; text-align: ${t.copyright}; }
p.copyr2 { font-family: ${copyFont}; font-size: 90%; margin: 1em 0 0 0; text-indent: 0; text-align: ${t.copyright}; }
p.copyr-top.al-left, p.copyr1.al-left, p.copyr2.al-left { text-align: left; }
p.copyr-top.al-center, p.copyr1.al-center, p.copyr2.al-center { text-align: center; }
p.copyr-top.al-right, p.copyr1.al-right, p.copyr2.al-right { text-align: right; }
p.copyr-top.al-justify, p.copyr1.al-justify, p.copyr2.al-justify { text-align: justify; }
h1.TOC-1, h1.ch-head { font-family: ${t.contentsHeadingFont}; font-size: 200%; font-weight: normal; margin: 1em 0 1.5em 0; text-align: ${t.contentsHeading}; color: ${brand}; }
p.TOC-2 { font-family: ${t.contentsEntryFont ?? 'sans-serif'}; font-weight: ${entryWeight}; font-size: 110%; margin: 0.5em 0 0 1.5em; text-align: left; }
p.TOC-2 a { text-decoration: none; }
span.space-toc-10 { margin-left: -1.5em; float: left; }
span.space-toc-11 { margin-left: -2em; float: left; }

/* title and half-title pages rebuilt as text */
h1.title_1 { font-family: ${titleFont}; font-size: 200%; font-weight: bold; margin: 3em 0 0.5em 0; text-align: center; }
p.title-2 { font-family: ${titleFont}; font-size: 110%; margin: 1.5em 0 0 0; text-indent: 0; text-align: center; }
p.title-3 { font-family: ${titleFont}; font-size: 150%; margin: 1em 0 0 0; text-indent: 0; text-align: center; }${t.titleDemi ? `\nh1.title_1, h1.title_1 strong, p.title-2 strong, p.title-3 strong { font-weight: 500; }` : ''}
/* the print sets a title line off the middle: the class says where */
h1.al-left, p.al-left { text-align: left; }
h1.al-right, p.al-right { text-align: right; }
/* other front pages (blurbs, dedications): each paragraph aligned as the print sets it */
p.fm-left, p.fm-center, p.fm-right, p.fm-justify { font-family: ${bodyFont}; margin: 0.8em 0 0 0; text-indent: 0; }
p.fm-left { text-align: left; }
p.fm-center { text-align: center; }
p.fm-right { text-align: right; }
p.fm-justify { text-align: justify; }
p.fm-s1 { font-size: 120%; }
p.fm-s2 { font-size: 150%; font-weight: bold; }

/* chapter openers and headings */
${chSel} { font-family: ${t.chapterTitleFont}; font-size: ${chSize}%; font-weight: ${chWeight}; margin: 1em 0 1.5em ${t.chapterTitle === 'center' || t.chapterStacked ? '0' : '0.8em'}; text-indent: ${t.chapterTitle === 'center' || t.chapterStacked ? '0' : '-0.8em'}; text-align: ${t.chapterTitle}; color: ${brand}; }
${numRule}
span.ch-label { display: block; }
${titRule}
p.ch-subtitle { font-family: ${t.chapterTitleFont}; font-size: 130%; margin: -1em 0 2em 0; text-indent: 0; text-align: ${t.chapterTitle}; }
h1.subhead, h2.subhead { font-family: ${subFont}; font-size: 110%; font-weight: ${subWeight}; margin: ${subTop} 0 ${subBot} 0; text-align: ${t.subhead ?? 'left'}; color: ${brand}; page-break-after: avoid; }
h2.subhead1, h3.subhead1 { font-family: ${sub2Font}; font-size: 100%; font-weight: ${sub2Weight}; margin: ${sub2Top} 0 ${sub2Bot} 0; text-align: ${t.subhead2 ?? t.subhead ?? 'left'}; color: ${brand}; page-break-after: avoid; }
h1.ded-h, h1.ack-h { font-family: ${bodyFont}; font-size: 100%; font-weight: bold; margin: 2em 0 0.2em 0; text-align: left; }
p.ded-1, p.ack1 { font-family: ${bodyFont}; font-size: 90%; margin: 0.2em 0 0 0; text-indent: 0; text-align: left; }

/* text */
p.noindent { font-family: ${bodyFont}; font-size: 1em; text-align: ${bodyAlign}; margin: 0; text-indent: 0;${hyph} }
p.indent { font-family: ${bodyFont}; font-size: 1em; text-align: ${bodyAlign}; margin: 0; text-indent: 1.5em;${hyph} }
p.hang { font-family: ${bodyFont}; font-size: 1em; text-align: left; margin: 0 0 0 1.5em; text-indent: -1.5em; }
p.hang-cont { font-family: ${bodyFont}; font-size: 1em; text-align: left; margin: 0 0 0 1.5em; text-indent: 1.5em; }
p.space-before { margin-top: 1em; }
span.dropcap { font-family: ${dropFont}; font-size: 400%; float: left; margin: -0.15em 0.05em -0.31em 0; font-weight: normal; line-height: 1; color: #999693; }
p.extract1 { margin: 1em 1.5em; text-indent: 0; text-align: left;${t.extractSizePct < 100 ? ` font-size: ${t.extractSizePct}%;` : ''} }
p.extractt { margin: 1em 1.5em 0 1.5em; text-indent: 0; text-align: left;${t.extractSizePct < 100 ? ` font-size: ${t.extractSizePct}%;` : ''} }
p.extractint { margin: 0 1.5em 1em 1.5em; text-indent: 1.5em; text-align: left;${t.extractSizePct < 100 ? ` font-size: ${t.extractSizePct}%;` : ''} }
blockquote.extract { margin: 0; padding: 0; }
blockquote.extract + p.al-right { margin: -0.5em 1.5em 1em 1.5em; }
p.extractint0 { margin: 0 1.5em 0 1.5em; text-indent: 1.5em; text-align: left;${t.extractSizePct < 100 ? ` font-size: ${t.extractSizePct}%;` : ''} }

/* verse: one paragraph per line, extra space after the last line of a stanza */
div.poem { margin: 1em 0 1em 1.5em; }
div.poem.al-center { margin-left: 0; }
p.verse { margin: 0 0 0.25em 0; text-indent: 0; text-align: left;${t.extractSizePct < 100 ? ` font-size: ${t.extractSizePct}%;` : ''} }
p.verse-end { margin: 0 0 1em 0; text-indent: 0; text-align: left;${t.extractSizePct < 100 ? ` font-size: ${t.extractSizePct}%;` : ''} }
p.verse.al-center, p.verse-end.al-center { text-align: center; }
p.verse.al-right, p.verse-end.al-right { text-align: right; }

/* pictures */
figure.img_cont { margin: 1em 0; text-align: center; page-break-inside: avoid; }
figure.float-right { float: right; margin: 0.3em 0 0.6em 1em; text-align: center; page-break-inside: avoid; }
figure.float-left { float: left; margin: 0.3em 1em 0.6em 0; text-align: center; page-break-inside: avoid; }
p.ornament { text-align: center; margin: 0.8em 0; text-indent: 0; }
p.ornament img { height: 1.1em; width: auto; }
div.title-frame { background-size: contain; background-position: center; background-repeat: no-repeat; padding: 2.5em 1.5em; }
figure.copyr-img { width: 5.5em; margin: 0.2em 1em 0.5em 0; }
p.image_Container { text-align: center; margin: 0.5em 0; text-indent: 0; }
figcaption.caption1, p.caption1 { font-family: ${capFont}; font-size: 80%; margin: 0.5em 0 0 0; text-indent: 0; text-align: left; }

/* tip boxes */
aside.box { margin: 2em 0 1em 0; clear: both; page-break-inside: avoid; }
div.brownbox { background-color: ${brand}; color: #ffffff; padding: 0.5em; }
h2.box-head { font-family: ${boxHeadFont}; font-size: 90%; margin: 0; text-align: left; }
div.brownbox_1 { background-color: ${box.panel}; padding: 0.75em 1em; }
h3.box-subhead { font-family: ${boxSubFont}; font-size: 85%; font-weight: bold; margin: 0 0 1em 0; }
h3.box-subhead1 { font-family: ${boxSubFont}; font-size: 85%; font-weight: bold; margin: 1.5em 0 1em 0; }
h3.box-subhead + h3.box-subhead1 { margin-top: 0.35em; }
div.brownbox_1 > :last-child { margin-bottom: 0; }
p.box-noindent { font-family: ${boxFont}; font-size: 85%; margin: 1em 0 0 0; text-indent: 0; text-align: left; }

/* contents of a book with parts and chapters, lists */
p.toc_1, p.toc_1t, p.toc_1a, p.toc_2, p.toc_3 { font-family: ${entryFont}; font-weight: ${entryWeight}; text-align: left; text-indent: 0; }
p.toc_1 { margin: 0.8em 0 0 0; }
p.toc_1t { margin: 1.5em 0 0 0; }
p.toc_1a { margin: 0.4em 0 0 1.5em; text-indent: -1.5em; }
p.toc_2 { font-family: ${t.contentsEntryFont ?? 'sans-serif'}; font-size: 85%; text-align: center; margin: 1.5em 0 0.5em 0; }
p.toc_3 { margin: 1em 0 0.5em 0; }
span.toc_2a { display: block; font-size: 110%; margin: 0.5em 0 1.5em 0; }
p.toc_1 a, p.toc_1t a, p.toc_1a a, p.toc_2 a, p.toc_3 a, p.toc_c a { text-decoration: none; color: inherit; }
p.toc_c { font-family: ${entryFont}; font-weight: ${entryWeight}; text-align: center; text-indent: 0; margin: 1em 0 0 0; }${t.contentsDemi ? `\np.toc_c strong { font-weight: 500; }` : ''}
span.toc_pg { font-weight: inherit; }
ul.bull { font-family: serif; text-align: left; margin: 1em 0; }
ul.outline { list-style: none; margin: 0.8em 0; padding-left: 1.5em; text-align: left; }
ul.outline ul { list-style: none; margin: 0; padding-left: 1.5em; }
ol.num { list-style: none; margin: 0.8em 0; padding-left: 1.5em; text-align: left; }
ol.num li { text-indent: -1.5em; margin: 0.25em 0; }

/* tables */
table.tbl { border-collapse: collapse; width: 100%; margin: 1em 0; font-family: ${tableFont}; font-size: 90%; }
table.tbl th, table.tbl td { border: 1px solid #000000; padding: 4px; vertical-align: top; text-align: left; }
table.tbl th, table.tbl td.tbl-h { background-color: #e2e3e4; font-weight: bold; }
table.tbl-plain th, table.tbl-plain td { border: none; }
table.tbl .tbl-r { text-align: right; }
table.tbl .tbl-c { text-align: center; }

/* footnotes */
div.footnotes { margin-top: 2em; border-top: 1px solid #000000; }
p.Nota-al-pie { font-family: serif; font-size: 85%; margin: 0.3em 0 0 0; text-indent: 0; text-align: left; }

/* index */
p.Index1 { font-family: ${indexFont}; margin: 0 0 0 1.5em; text-indent: -1.5em; text-align: left; }
p.Index1-t { font-family: ${indexFont}; margin: 1em 0 0 1.5em; text-indent: -1.5em; text-align: left; }
p.Index2 { font-family: ${indexFont}; margin: 0 0 0 2.5em; text-indent: -1.5em; text-align: left; }
/* per-block alignment overrides measured from the PDF */
h1.al-left, h2.al-left, h3.al-left, h4.al-left, p.al-left { text-align: left; }
h1.al-center, h2.al-center, h3.al-center, h4.al-center, p.al-center { text-align: center; text-indent: 0; }
h1.al-right, h2.al-right, h3.al-right, h4.al-right, p.al-right { text-align: right; text-indent: 0; }
h1.al-justify, h2.al-justify, h3.al-justify, h4.al-justify, p.al-justify { text-align: justify; }
.nav { margin: 0; list-style-type: none; }
`
}
