import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFront, imprintAuthors } from '../src/engine/pdfepub/front.ts'
import { letterSpaced } from '../src/engine/pdf/layout.ts'

let x = 0
const L = (text: string, size: number, y: number) => ({ text, size, y, x0: x++ * 10 })
const cap = (s: string) => s.toLowerCase().replace(/(^|\s|’)\p{L}/gu, (m) => m.toUpperCase())

test('title page: the title is the display type, authors joined by "with" are both authors, the subtitle reads left to right', () => {
  const page = {
    index: 2,
    lines: [L('AN IMMUNE', 30, 53), L('HERBAL', 50, 63), L('THE HOLISTIC GUIDE TO IMMUNOLOGY', 18, 165), L('WITH', 12, 237), L('MATERIA MEDICA', 18, 235), L('Matthew Wood', 22, 320), L('with', 12.6, 363), L('Robert Dale Rogers, RH(AHG)', 18, 376)],
  }
  const r = readFront([page], ['Text and illustrations copyright © 2027 by Matthew Wood'], { title: '', author: '' }, cap)
  assert.equal(r.title, 'An Immune Herbal')
  assert.equal(r.author, 'Matthew Wood, Robert Dale Rogers')
  assert.equal(r.subtitle, 'The Holistic Guide To Immunology With Materia Medica')
})

test('the copyright line names the author after "copyright © 2027 by"', () => {
  assert.deepEqual(imprintAuthors(['Text and illustrations copyright © 2027 by Matthew Wood']), ['Matthew Wood'])
})

test('letter-spaced type is told from short words by how far apart the letters sit', () => {
  const it = (str: string, x: number, x1: number) => ({ str, x, x1, size: 22 })
  assert.equal(letterSpaced([it('M at t h e w', 178, 280), it('w', 292, 314), it('o o d', 316, 358)]), true)
  assert.equal(letterSpaced([it('to be or no to be', 72, 150)].map((i) => ({ ...i, size: 12 }))), false)
})

test('pages before page 1 are labelled in roman numerals, never zero or negative', async () => {
  const { pageLabels } = await import('../src/engine/pdf/numbers.ts')
  assert.deepEqual(pageLabels([-2, -1, 0, 1, 2]), ['i', 'ii', 'iii', '1', '2'])
})

test('kerning-split display words join on any page when the book confirms the word', async () => {
  const { joinSplitDisplayWords } = await import('../src/engine/pdfepub/analyze.ts')
  const mk = (text: string, size: number) => ({
    text, size, x0: 100, x1: 200, y: 50, base: 60, font: 'F', marker: false,
    runs: [{ text, x0: 100, x1: 200, font: 'F', size, bold: false, italic: false }],
  })
  const pages = [
    { lines: [mk('AN IMMUNE', 15), mk('HER BAL', 25), mk('In An Immune Herbal, the author explains herbal medicine.', 12)] },
  ]
  joinSplitDisplayWords(pages, 12)
  assert.equal(pages[0].lines[0].text, 'AN IMMUNE')
  assert.equal(pages[0].lines[1].text, 'HERBAL')
})
