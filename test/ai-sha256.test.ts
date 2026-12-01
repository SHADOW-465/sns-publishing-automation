import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { sha256 } from '../src/engine/ai/sha256.ts'

test('sha256 matches node:crypto for strings of every padding length, and for bytes', () => {
  for (const n of [0, 1, 54, 55, 56, 57, 63, 64, 65, 119, 120, 1000]) {
    const s = 'aé€𝄞'.repeat(n).slice(0, n)
    assert.equal(sha256(s), createHash('sha256').update(s).digest('hex'), `length ${n}`)
  }
  const bytes = Uint8Array.from({ length: 300 }, (_, i) => i * 7)
  assert.equal(sha256(bytes), createHash('sha256').update(bytes).digest('hex'))
})
