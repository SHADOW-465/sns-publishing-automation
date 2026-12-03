// False small caps: a word of naturally wide letters is not small caps; a counted phrase is marked once.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { markSmallCapPhrases, smallCapTokens, type GlyphChunk, type Line } from '../src/engine/pdf/layout.ts'

const W: Record<string, number> = { m: 778, a: 444, u: 500, e: 444, w: 722, n: 500, i: 278, t: 278, h: 500, o: 500, r: 333, s: 389, l: 278, d: 500, g: 500, c: 444, p: 500, k: 500, y: 500, ' ': 250 }
const chunk = (text: string, k = 1): GlyphChunk => {
  const ls = [...text].filter((c) => /\p{L}/u.test(c))
  const lowers = ls.map((c) => [c, (W[c] ?? 450) * k] as [string, number])
  return { text, avg: lowers.reduce((s, [, w]) => s + w, 0) / ls.length, font: 'f', lowers }
}

test('wide-letter words are not small caps, a really widened word is', () => {
  const body = ['the new owl was in the middle of the garden and the wind', 'we had many winters in the dark under the moon and then', 'the sun rose over the hills and the men went home late'].map((t) => chunk(t))
  assert.deepEqual(smallCapTokens([...body, chunk('mama'), chunk('wawa')]), [])
  assert.deepEqual(smallCapTokens([...body, chunk('uaem', 1.4)]), ['uaem'])
})

test('a phrase drawn once in small caps is marked once', () => {
  const run = (text: string) => ({ text, x0: 0, x1: 10, font: 'f', size: 12, bold: false, italic: false })
  const l = { runs: [run('Matthew Wood and'), run('Matthew Wood')], text: '' } as unknown as Line
  markSmallCapPhrases([l], ['Matthew Wood'])
  assert.equal(l.runs.filter((r) => r.scFont).length, 1)
})
