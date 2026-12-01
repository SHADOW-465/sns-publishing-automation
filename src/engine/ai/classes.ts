// Class index → role. The heading level is not the detector's call (DESIGN_AI phase 2).
import type { DecisionRole } from '../pdf/decision.ts'

export type BookRole = DecisionRole | 'Epigraph' | 'Attribution' | 'Verse'

/** What a class means. `heading` confirms a heading the rules already levelled. `figure` is not a text role. */
export type ClassRole =
  | { kind: 'role'; role: BookRole; look?: 'hang' }
  | { kind: 'heading' }
  | { kind: 'figure'; figure: 'figure' | 'table' }
  | { kind: 'abstain' }

/** PP-DocLayoutV3, 25 classes, in index order. */
export const PP_CLASSES = [
  'doc_title', 'paragraph_title', 'text', 'abstract', 'content', 'reference', 'reference_content',
  'footnote', 'vision_footnote', 'header', 'footer', 'number', 'header_image', 'footer_image',
  'figure_title', 'aside_text', 'image', 'chart', 'seal', 'table',
  'display_formula', 'inline_formula', 'formula_number', 'algorithm', 'vertical_text',
] as const

/** Egret-m, 17 classes, in index order. */
export const EGRET_CLASSES = [
  'Caption', 'Footnote', 'Formula', 'List-item', 'Page-footer', 'Page-header', 'Picture',
  'Section-header', 'Table', 'Text', 'Title', 'Document Index', 'Code',
  'Checkbox-Selected', 'Checkbox-Unselected', 'Form', 'Key-Value Region',
] as const

const role = (r: BookRole, look?: 'hang'): ClassRole => (look ? { kind: 'role', role: r, look } : { kind: 'role', role: r })
const figure = (f: 'figure' | 'table'): ClassRole => ({ kind: 'figure', figure: f })
const heading: ClassRole = { kind: 'heading' }
const abstain: ClassRole = { kind: 'abstain' }

const PP: Record<(typeof PP_CLASSES)[number], ClassRole> = {
  doc_title: role('H1'),
  paragraph_title: heading,
  text: role('P'),
  abstract: role('P'),
  content: role('TOCI'),
  reference: role('P', 'hang'),
  reference_content: role('P', 'hang'),
  footnote: role('Note'),
  vision_footnote: role('Note'),
  header: role('Artifact'),
  footer: role('Artifact'),
  number: role('Artifact'),
  header_image: role('Artifact'),
  footer_image: role('Artifact'),
  figure_title: role('Caption'),
  aside_text: role('Aside'),
  image: figure('figure'),
  chart: figure('figure'),
  seal: figure('figure'),
  table: figure('table'),
  display_formula: abstain,
  inline_formula: abstain,
  formula_number: abstain,
  algorithm: abstain,
  vertical_text: abstain,
}

const EG: Record<(typeof EGRET_CLASSES)[number], ClassRole> = {
  Caption: role('Caption'),
  Footnote: role('Note'),
  Formula: abstain,
  'List-item': role('LI'),
  'Page-footer': role('Artifact'),
  'Page-header': role('Artifact'),
  Picture: figure('figure'),
  'Section-header': heading,
  Table: figure('table'),
  Text: role('P'),
  Title: role('H1'),
  'Document Index': role('TOCI'),
  Code: abstain,
  'Checkbox-Selected': abstain,
  'Checkbox-Unselected': abstain,
  Form: abstain,
  'Key-Value Region': abstain,
}

function at<T extends string>(names: readonly T[], table: Record<T, ClassRole>, cls: number): ClassRole {
  const name = names[cls]
  return name ? table[name] : abstain
}

export const ppClass = (cls: number): ClassRole => at(PP_CLASSES, PP, cls)
export const egretClass = (cls: number): ClassRole => at(EGRET_CLASSES, EG, cls)
export const classOf = (tier: 'ppv3' | 'egret', cls: number): ClassRole => (tier === 'ppv3' ? ppClass(cls) : egretClass(cls))
