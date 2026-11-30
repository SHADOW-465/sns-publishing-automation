import { test } from 'node:test'
import assert from 'node:assert/strict'
import { measureAlign, wordMatch, norm } from './score-pdf-epub.ts'

const L = 72
const R = 407
test('alignment is measured from line extents', () => {
  const full = (y: number) => ({ x0: L, x1: R, y })
  assert.equal(measureAlign([full(0), full(1), full(2), { x0: L, x1: 232 }], L, R, 12), 'justify')
  assert.equal(measureAlign([{ x0: L, x1: 380 }, { x0: L, x1: 395 }, { x0: L, x1: 360 }, { x0: L, x1: 200 }], L, R, 12), 'left')
  assert.equal(measureAlign([{ x0: 200, x1: 279 }, { x0: 180, x1: 299 }], L, R, 12), 'center')
  assert.equal(measureAlign([{ x0: 251, x1: 407 }, { x0: 196, x1: 407 }, { x0: 239, x1: 407 }], L, R, 12), 'right')
  assert.equal(measureAlign([{ x0: L, x1: R }], L, R, 12), undefined)
})

test('word match counts words in order and survives a lost word', () => {
  const pdf = 'the quick brown fox jumps over the lazy dog'.split(' ')
  const epub = 'the quick brown jumps over the lazy dog'.split(' ')
  const m = wordMatch(pdf, epub)
  assert.equal(m.matched, 8)
  assert.deepEqual(m.lost, ['fox'])
  assert.equal(norm('Immunol-ogy,'), 'immunology')
})
