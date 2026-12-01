import { test } from 'node:test'
import assert from 'node:assert/strict'
import { recordTrainingLabel, resetTrainingLabels, setLabelContext, trainingLabels } from '../src/engine/review/training.ts'
import type { BlockFeatures } from '../src/engine/editor/blocks.ts'

const features: BlockFeatures = { tag: 'p', cls: 'indent', align: '', font: '', bold: false, italic: false, smallCaps: false, indent: '', chars: 10, words: 2, allCaps: false, startsWithDigit: false }
const label = { kind: 'role-chosen' as const, file: 'a.xhtml', block: 1, features, role: 'p' }

test('a training label carries the client and the book it was made on; one made without them still stands', () => {
  resetTrainingLabels()
  recordTrainingLabel(label)
  assert.equal(trainingLabels()[0].client, undefined)
  setLabelContext({ client: ' Acme ', book: '9781234567897' })
  recordTrainingLabel(label)
  recordTrainingLabel({ ...label, client: 'Other' })
  const [old, now, given] = trainingLabels()
  assert.deepEqual([old.client, old.book], [undefined, undefined])
  assert.deepEqual([now.client, now.book], ['Acme', '9781234567897'])
  assert.deepEqual([given.client, given.book], ['Other', '9781234567897'], 'an explicit client is not overwritten')
  setLabelContext({})
})
