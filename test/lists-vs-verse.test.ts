import { test } from 'node:test'
import assert from 'node:assert/strict'
import { looksLikeList } from '../src/engine/pdfepub/lists.ts'

const run = (...t: string[]) => t.map((text) => ({ text, size: 12 }))

test('herb names are a list, not a poem', () => {
  assert.equal(looksLikeList(run('Black Currant', 'Wild Cherry', 'Linden Flower')), true)
  assert.equal(looksLikeList(run('Calcium, Vitamins D and K2', 'Goldenrod (poor transition from Th1 to Th2)', 'Yellow Dock Root')), true)
  assert.equal(looksLikeList(run('Thuja', 'Pine', 'Astragalus')), true)
})

test('bullets, numbers, "term: meaning" and columns are lists', () => {
  assert.equal(looksLikeList(run('• first thing', '• second thing', '• third')), true)
  assert.equal(looksLikeList(run('1. wash the leaves', '2. dry them', '3. steep for ten minutes')), true)
  assert.equal(looksLikeList(run('Fever: raises heat', 'Cough: loosens phlegm', 'Chill: warms')), true)
  const col = (a: string, b: string) => ({ text: `${a} ${b}`, size: 12, runs: [{ x0: 72, x1: 120 }, { x0: 220, x1: 280 }] })
  assert.equal(looksLikeList([col('Nettle', 'tea'), col('Yarrow', 'tincture'), col('Elder', 'syrup')]), true)
})

test('lines of a poem stay verse', () => {
  assert.equal(looksLikeList(run('the rain came down on the sleeping town', 'and nobody heard it fall', 'but the river rose and the willows bowed', 'as if it were answering a call')), false)
  assert.equal(looksLikeList(run('Shall I compare thee to a summer’s day', 'Thou art more lovely and more temperate', 'Rough winds do shake the darling buds of May')), false)
})

test('the tail of the paragraph above and a bold label below are not list items', async () => {
  const { listCore } = await import('../src/engine/pdfepub/lists.ts')
  const l = (text: string, x0: number, key = 'G 12') => ({ text, x0, key })
  const run = [l('ness, heat, pain.', 108), l('Black Currant', 144), l('Wild Cherry', 144), l('Linden Flower', 144), l('Th1 Deficiency:', 108, 'G Bold 12')]
  assert.deepEqual(listCore(run).map((x) => x.text), ['Black Currant', 'Wild Cherry', 'Linden Flower'])
})

test('index entries (a term and page numbers) are list items', () => {
  assert.equal(looksLikeList(run('mRNA vaccines, 183–84, 186, 208', 'nitric oxide, 126', 'pine (Pinus spp.), 204–10', 'burdock root, 266–67')), true)
})
