import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isOrnamentFont, isSmallCapsFont, smallCapTokens } from '../src/engine/pdf/layout.ts'

test('ornament and fleuron fonts are decoration, text fonts are not', () => {
  assert.equal(isOrnamentFont('GoldenCockerelInitOrnITC'), true)
  assert.equal(isOrnamentFont('AdobeFleuronsStd'), true)
  assert.equal(isOrnamentFont('ArnoPro-Ornaments'), true)
  assert.equal(isOrnamentFont('GaramondPremrPro'), false)
  assert.equal(isOrnamentFont('Cornerstone-Regular'), false)
})

const body = (text: string) => ({ text, avg: 430 })
test('small caps need an odd wide word; "and" and other common words never are', () => {
  const lines = [body('the quick brown fox jumps over the lazy dog and runs'), body('a second long line of ordinary body text, and more')]
  const wide = (text: string) => ({ text, avg: 640 })
  assert.deepEqual(smallCapTokens([...lines, wide('uaem')]), ['uaem'])
  assert.deepEqual(smallCapTokens([...lines, wide('and')]), [])
  assert.deepEqual(smallCapTokens([...lines, wide('with')]), [])
})

test('dedicated small-caps font names are recognized so source lowercase letters stay intact with CSS small-caps', () => {
  assert.equal(isSmallCapsFont('AngieSansStd-Demi-SC700'), true)
  assert.equal(isSmallCapsFont('GaramondPremrPro-SmCp'), true)
  assert.equal(isSmallCapsFont('MinionPro-SC'), true)
  assert.equal(isSmallCapsFont('AngieSansStd-Demi'), false)
  assert.equal(isSmallCapsFont('GaramondPremrPro'), false)
})
