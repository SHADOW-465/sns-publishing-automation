import { test } from 'node:test'
import assert from 'node:assert/strict'
import { segHtml, type Seg } from '../src/engine/pdfepub/build.ts'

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
