import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { pdfBookCss, DEFAULT_TYPOGRAPHY } from '../src/engine/pdfepub/css.ts'
import { fontStack } from '../src/engine/fonts/substitutes.ts'

const css = (t = {}) => pdfBookCss('#336699', { panel: '#eee' }, { ...DEFAULT_TYPOGRAPHY, ...t })
const rule = (c: string, sel: string) => c.split('\n').find((l) => l.startsWith(sel)) ?? ''

test('contents entries, copyright, captions and index take the print font stacks', () => {
  const gill = fontStack('GillSans')
  assert.match(gill, /Cabin/)
  const c = css({ contentsEntryFont: gill, contentsEntryWeight: 'normal', copyrightFont: gill, captionFont: gill, indexFont: gill })
  for (const sel of ['p.TOC-2 ', 'p.toc_1,', 'p.toc_c ', 'p.copyr-top ', 'p.copyr1 ', 'p.copyr2 ', 'figcaption.caption1', 'p.Index1 ', 'p.Index1-t ', 'p.Index2 ']) {
    assert.ok(rule(c, sel).includes(`font-family: ${gill}`), `${sel} → ${rule(c, sel)}`)
  }
})

test('contents entries are not bold unless the print is bold', () => {
  assert.match(rule(css({ contentsEntryWeight: 'normal' }), 'p.toc_1,'), /font-weight: normal/)
  assert.match(rule(css(), 'p.toc_1,'), /font-weight: normal/)
  assert.match(rule(css({ contentsEntryWeight: 'bold' }), 'p.toc_1,'), /font-weight: bold/)
  assert.doesNotMatch(rule(css({ contentsEntryWeight: 'normal' }), 'p.toc_c '), /bold/)
})

test('without a measured print font the old generic families stay', () => {
  const c = css()
  assert.match(rule(c, 'p.copyr1 '), /sans-serif/)
  assert.match(rule(c, 'p.Index1 '), /font-family: serif/)
})

test('the contents frame wraps the first printed contents page of the first contents section only', () => {
  const src = readFileSync(new URL('../src/engine/pdfepub/build.ts', import.meta.url), 'utf8')
  assert.match(src, /tocFrameUsed/, 'only the first contents section is framed')
  assert.match(src, /pageBreak = s\.type === 'toc' && !broke && e\.on !== entries\[0\]\.on/, 'break at the first entry of the second printed page')
  assert.match(src, /body\.slice\(0, at\)[\s\S]{0,40}<\/div>\\n\$\{body\.slice\(at\)\}/, 'later pages sit outside the frame')
  assert.doesNotMatch(src, /if \(s\.type === 'toc' && tocFramePath\) body =/, 'no unconditional wrap')
})
