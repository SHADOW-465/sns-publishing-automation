import { test } from 'node:test'
import assert from 'node:assert/strict'
import { expandPageEnd, linkIndexLocators, rangeStartBefore } from '../src/engine/pdfua/indexlinks.ts'
import { detectQc } from '../src/engine/review/qc-detect.ts'
import { indexRangeGuards } from '../src/engine/check/guards.ts'
import { bytes, type Files } from '../src/engine/zip.ts'

test('expandPageEnd handles elided ranges across digit widths and non-elided ranges', () => {
  assert.equal(expandPageEnd(346, '64'), 364)
  assert.equal(expandPageEnd(147, '56'), 156)
  assert.equal(expandPageEnd(1203, '5'), 1205)
  assert.equal(expandPageEnd(99, '102'), 102)
  assert.equal(expandPageEnd(12, '13'), 13)
  assert.equal(expandPageEnd(199, '02'), 202)
})

test('linkIndexLocators expands elided ranges with en dash, em dash, and hyphen', () => {
  assert.equal(
    linkIndexLocators('adaptive immune system, 8, 346–64'),
    'adaptive immune system, <a href="#pg:8">8</a>, <a href="#pg:346">346</a>–<a href="#pg:364">64</a>',
  )
  assert.equal(
    linkIndexLocators('<em>agni</em> (central fire), 147-56'),
    '<em>agni</em> (central fire), <a href="#pg:147">147</a>-<a href="#pg:156">56</a>',
  )
  assert.equal(
    linkIndexLocators('long book, 1203—5, 99–102, 12-13'),
    'long book, <a href="#pg:1203">1203</a>—<a href="#pg:1205">5</a>, <a href="#pg:99">99</a>–<a href="#pg:102">102</a>, <a href="#pg:12">12</a>-<a href="#pg:13">13</a>',
  )
})

test('rangeStartBefore detects linked and unlinked starts across dash types', () => {
  const s1 = 'adaptive immune system, <a href="intro.xhtml#page-8">8</a>, 346–<a href="ch11.xhtml#page-364">64</a>'
  assert.equal(rangeStartBefore(s1, s1.lastIndexOf('<a ')), '346')
  const s2 = '<em>agni</em>, 147-<a href="ch7.xhtml#page-156">56</a>'
  assert.equal(rangeStartBefore(s2, s2.lastIndexOf('<a ')), '147')
  const s3 = '<a href="c.xhtml#page-1203">1203</a>&#8211;<a href="c.xhtml#page-1205">5</a>'
  assert.equal(rangeStartBefore(s3, s3.lastIndexOf('<a ')), '1203')
  const s4 = 'entry, <a href="c.xhtml#page-64">64</a>'
  assert.equal(rangeStartBefore(s4, s4.lastIndexOf('<a ')), undefined)
})

test('IDX-002 qc-detect and guards accept valid elided ranges even when start is unlinked, and flag real errors', () => {
  const ch = [8, 12, 13, 56, 64, 99, 102, 156, 364, 365, 1203, 1205]
    .map((n) => `<span epub:type="pagebreak" id="page-${n}" role="doc-pagebreak" title="page ${n}"/>`)
    .join('\n')
  const makeFiles = (indexBody: string): Files =>
    new Map([
      ['OEBPS/ch.xhtml', bytes(`<html><body><section>${ch}<p>body</p></section></body></html>`)],
      ['OEBPS/index.xhtml', bytes(`<html><body><section epub:type="index"><h1>Index</h1>${indexBody}</section></body></html>`)],
    ])

  const good = makeFiles([
    '<p class="Index1">adaptive immune system, <a href="ch.xhtml#page-8">8</a>, 346–<a href="ch.xhtml#page-364">64</a></p>',
    '<p class="Index1"><em>agni</em> (central fire), 147–<a href="ch.xhtml#page-156">56</a></p>',
    '<p class="Index1">big book, <a href="ch.xhtml#page-1203">1203</a>-<a href="ch.xhtml#page-1205">5</a></p>',
    '<p class="Index1">spanning, <a href="ch.xhtml#page-99">99</a>–<a href="ch.xhtml#page-102">102</a>, <a href="ch.xhtml#page-12">12</a>-<a href="ch.xhtml#page-13">13</a></p>',
  ].join('\n'))
  const qcGood = detectQc(good).filter((x) => x.rule === 'IDX-002')
  assert.deepEqual(qcGood, [])
  assert.deepEqual(indexRangeGuards(good), [])

  // Real error: 346–64 pointing to 64 (earlier page) is caught by indexRangeGuards
  const badEarlier = makeFiles('<p class="Index1">adaptive immune system, 346–<a href="ch.xhtml#page-64">64</a></p>')
  assert.equal(indexRangeGuards(badEarlier).length, 1)

  // Real error: 346–64 pointing to 365 (wrong page) is caught by detectQc
  const badWrong = makeFiles('<p class="Index1">adaptive immune system, 346–<a href="ch.xhtml#page-365">64</a></p>')
  const qcBad = detectQc(badWrong).filter((x) => x.rule === 'IDX-002')
  assert.equal(qcBad.length, 1)
  assert.match(qcBad[0].msg, /should link to page 364 but links to page 365/)
})

test('a locator or a range end followed by a full stop, semicolon or bracket is linked; a decimal is not a page', () => {
  assert.equal(
    linkIndexLocators('hyperactivity, 302–3. <em>See also</em> ADHD'),
    'hyperactivity, <a href="#pg:302">302</a>–<a href="#pg:303">3</a>. <em>See also</em> ADHD',
  )
  assert.equal(linkIndexLocators('heat, 95–97; cold, 12.'), 'heat, <a href="#pg:95">95</a>–<a href="#pg:97">97</a>; cold, <a href="#pg:12">12</a>.')
  assert.equal(linkIndexLocators('ratio 1.5, 40'), 'ratio 1.5, <a href="#pg:40">40</a>')
})
