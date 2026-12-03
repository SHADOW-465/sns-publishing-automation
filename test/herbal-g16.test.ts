// Stylesheet: body and body paragraph classes declare font-size:1em; justified body gets hyphens:auto; Medium-font subheads get font-weight:500.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pdfBookCss, DEFAULT_TYPOGRAPHY } from '../src/engine/pdfepub/css.ts'

test('pdfBookCss emits font-size:1em on body/p.indent/p.noindent, hyphens:auto on justified body, and 500 weight for Medium subheads', () => {
  const css = pdfBookCss('#333333', { panel: '#f5f5f5' }, { ...DEFAULT_TYPOGRAPHY, body: 'justify', subhead2Weight: '500' })
  assert.match(css, /body \{[^}]*font-size: 1em;/)
  assert.match(css, /p\.noindent \{[^}]*font-size: 1em;[^}]*hyphens: auto; -epub-hyphens: auto;/)
  assert.match(css, /p\.indent \{[^}]*font-size: 1em;[^}]*hyphens: auto; -epub-hyphens: auto;/)
  assert.match(css, /h2\.subhead1, h3\.subhead1 \{[^}]*font-weight: 500;/)
})
