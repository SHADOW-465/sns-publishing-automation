import { test } from 'node:test'
import assert from 'node:assert/strict'
import { applyHighlightToHtml } from '../src/ui/preview-highlight.ts'
import { detectQc } from '../src/engine/review/qc-detect.ts'
import type { Files } from '../src/engine/zip.ts'

const enc = new TextEncoder()

test('wraps a split word in the text and leaves tag names and attributes alone', () => {
  const html = '<p class="posses- sion" data-note="posses- sion">See posses- sion here.</p>'
  const out = applyHighlightToHtml(html, { text: 'posses- sion', tone: 'red' })
  assert.match(out, /<mark data-sns-hl="1" class="sns-hl-red">posses- sion<\/mark>/)
  assert.match(out, /class="posses- sion"/)
  assert.match(out, /data-note="posses- sion"/)
  assert.match(out, /\.sns-hl-red\{outline:3px solid #e10600/)
  assert.equal(out.match(/<mark /g)?.length, 1)
})

test('highlights the matching picture', () => {
  const html = '<p><img src="images/fig.png" alt="A fig"><img src="images/other.png" alt="Other"></p>'
  const out = applyHighlightToHtml(html, { imgSrc: 'images/fig.png', tone: 'amber' })
  assert.match(out, /<img src="images\/fig\.png" alt="A fig" class="sns-hl-amber" data-sns-hl="1">/)
  assert.doesNotMatch(out, /other\.png"[^>]*data-sns-hl/)
  assert.match(out, /\.sns-hl-amber\{outline:3px solid #f5a300/)
})

test('marks the anchored element when only an anchor is set', () => {
  const html = '<h2 id="ch1">Title</h2><p id="next">Body</p>'
  const out = applyHighlightToHtml(html, { anchor: 'ch1', tone: 'red' })
  assert.match(out, /<h2 id="ch1" class="sns-hl-red" data-sns-hl="1">Title<\/h2>/)
  assert.doesNotMatch(out, /<p id="next"[^>]*data-sns-hl/)
})

test('returns the HTML untouched when the snippet is not in the text', () => {
  const html = '<p class="posses- sion" id="posses- sion">Hello <em>there</em>.</p>'
  assert.equal(applyHighlightToHtml(html, { text: 'posses- sion', tone: 'red' }), html)
  assert.equal(applyHighlightToHtml(html, { text: 'missing words', tone: 'amber' }), html)
})

test('line-end hyphens, mid-word styles, and inconsistent hyphens carry a snippet', () => {
  const doc = (body: string) => `<html xmlns:epub="x"><body>${body}</body></html>`
  const page = '<span id="page-1" epub:type="pagebreak" role="doc-pagebreak"/>'
  const files: Files = new Map([['OEBPS/a.xhtml', enc.encode(doc(`${page}<p>A sun-light and sunlight day. <em>Birm</em>ingham recon- figura.</p><p><em>one</em> <em>two</em></p>`))]])
  const items = detectQc(files)
  assert.equal(items.find((i) => i.kind === 'Line-end hyphens left in the text')?.snippet, 'recon- figura')
  assert.equal(items.find((i) => i.kind === 'Styles that stop inside a word')?.snippet, 'Birm')
  assert.equal(items.find((i) => i.kind === 'Split runs')?.snippet, 'one')
  assert.equal(items.find((i) => i.kind === 'Hyphens: kept in one place, joined in another')?.snippet, 'sun-light')
})
