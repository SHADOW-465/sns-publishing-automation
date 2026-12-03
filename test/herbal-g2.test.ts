// Adobe's short "Bd" suffix is bold; Medium is not.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isBoldFont, isItalicFont } from '../src/engine/pdf/layout.ts'

test('-Bd and -BdIt fonts are bold, Medium is not', () => {
  assert.ok(isBoldFont('GaramondPremrPro-Bd'))
  assert.ok(isBoldFont('GaramondPremrPro-BdIt'))
  assert.ok(isItalicFont('GaramondPremrPro-BdIt'))
  assert.ok(!isBoldFont('OptimaLTStd-Medium'))
  assert.ok(!isBoldFont('GaramondPremrPro'))
})
