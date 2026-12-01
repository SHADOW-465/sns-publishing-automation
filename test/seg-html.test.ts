import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mergeRuns, segHtml, type Seg } from '../src/engine/pdfepub/build.ts'

const letters = (h: string) => h.replace(/<[^>]+>/g, '').replace(/\s+/g, '')
const segLetters = (s: Seg[]) => s.map((x) => x.t).join('').replace(/\s+/g, '')

test('bold around a bold-italic term is one <strong> with the <em> nested', () => {
  const segs: Seg[] = [{ t: '(', b: true }, { t: 'Haut', b: true, i: true }, { t: ')', b: true }]
  assert.equal(segHtml(segs), '<strong>(<em>Haut</em>)</strong>')
  assert.equal(letters(segHtml(segs)), segLetters(segs))
})

test('a space between bold runs, even a plain one, does not split the <strong>', () => {
  const segs: Seg[] = [{ t: 'Alpha', b: true }, { t: ' ' }, { t: 'beta', b: true, i: true }, { t: ' gamma' }]
  assert.equal(segHtml(segs), '<strong>Alpha <em>beta</em></strong> gamma')
})

test('plain, italic and raw runs keep their old markup; characters never change', () => {
  const segs: Seg[] = [{ t: 'one ' }, { t: 'two', i: true }, { t: ' ' }, { t: '<sup>3</sup>', raw: true }, { t: ' four', b: true }, { t: 'x', b: true, i: true }]
  assert.equal(segHtml(segs), 'one <em>two</em> <sup>3</sup> <strong>four<em>x</em></strong>')
  assert.equal(letters(segHtml(segs)), segLetters(segs).replace(/<sup>3<\/sup>/, '3'))
})

test('a stray italic or bold mark takes the style of the text before it; a mark that belongs to the next run stays with it', () => {
  assert.equal(segHtml([{ t: 'Smith (1991)' }, { t: '.', i: true }, { t: ' Next' }]), 'Smith (1991). Next')
  assert.equal(segHtml([{ t: 'a ' }, { t: '(', i: true }, { t: 'word', i: true }, { t: ')' }]), 'a <em>(word</em>)')
  assert.equal(segHtml([{ t: 'Title', i: true }, { t: '.', i: true }]), '<em>Title.</em>')
  assert.equal(segHtml([{ t: 'x', b: true, i: true }, { t: ',', b: true }, { t: ' y' }]), '<strong><em>x</em>,</strong> y', 'a bold comma after bold-italic nests in the same <strong>')
})

test('runs of one style split by a line break or a space are one run; tags only', () => {
  assert.equal(mergeRuns('<h3><strong>One</strong> <strong>Two</strong></h3>'), '<h3><strong>One Two</strong></h3>')
  assert.equal(mergeRuns('<em><strong>A</strong></em><em><strong>B</strong></em>'), '<em><strong>AB</strong></em>')
  assert.equal(mergeRuns('<em>A</em>, <em>B</em>'), '<em>A</em>, <em>B</em>', 'a comma between them keeps them apart')
  assert.equal(letters(mergeRuns('<strong>(<em>x</em>)</strong> <strong>y</strong>')), '(x)y')
})
