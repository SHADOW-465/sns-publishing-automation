// Client finding (Immune Herbal, "font-family" / "style sheet wrong"): boxes, tables and drop caps were set in a bare
// `sans-serif`, so readers showed Arial while the print uses the book's own face. The stylesheet now takes the print's stack.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_TYPOGRAPHY, pdfBookCss } from '../src/engine/pdfepub/css.ts'

const rule = (css: string, sel: string) => css.split('\n').find((l) => l.startsWith(sel)) ?? ''
const ANGIE = '"Angie Sans Std", "AngieSansStd", "Alegreya Sans", sans-serif'
const GARAMOND = '"Garamond Premier Pro", "GaramondPremrPro", "EB Garamond", serif'

test('boxes, tables and drop caps use the print’s own font stacks', () => {
  const css = pdfBookCss('#333', { panel: '#eee' }, { ...DEFAULT_TYPOGRAPHY, boxHeadFont: ANGIE, boxSubheadFont: ANGIE, boxFont: GARAMOND, tableFont: GARAMOND, dropcapFont: ANGIE })
  assert.match(rule(css, 'h2.box-head '), /font-family: "Angie Sans Std"/)
  assert.match(rule(css, 'h3.box-subhead '), /font-family: "Angie Sans Std"/)
  assert.match(rule(css, 'h3.box-subhead1 '), /font-family: "Angie Sans Std"/)
  assert.match(rule(css, 'p.box-noindent '), /font-family: "Garamond Premier Pro"/)
  assert.match(rule(css, 'table.tbl '), /font-family: "Garamond Premier Pro"/)
  assert.match(rule(css, 'span.dropcap '), /font-family: "Angie Sans Std"/)
})

test('a box with only a body font found still sets its title and subheads in that font, not Arial', () => {
  const css = pdfBookCss('#333', { panel: '#eee' }, { ...DEFAULT_TYPOGRAPHY, boxFont: GARAMOND })
  for (const sel of ['h2.box-head ', 'h3.box-subhead ', 'p.box-noindent ']) assert.match(rule(css, sel), /font-family: "Garamond Premier Pro"/, sel)
})

test('with nothing measured (no boxes, no tables in the print) the generic family stays as before', () => {
  const css = pdfBookCss('#333', { panel: '#eee' })
  for (const sel of ['h2.box-head ', 'p.box-noindent ', 'table.tbl ', 'span.dropcap ']) assert.match(rule(css, sel), /font-family: sans-serif;/, sel)
})

test('Halis GR is a sans: its fallback is never a serif (Proteinrezepte tables)', async () => {
  const { fontStack } = await import('../src/engine/fonts/substitutes.ts')
  assert.match(fontStack('ABCDEF+HalisGR-Regular'), /"Halis GR".*sans-serif$/)
  assert.doesNotMatch(fontStack('ABCDEF+HalisGR-Regular'), /Garamond/)
})
