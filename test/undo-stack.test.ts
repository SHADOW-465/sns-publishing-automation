import test from 'node:test'
import assert from 'node:assert/strict'
import { MAX_UNDO, popHistory, pushHistory, type UndoEntry } from '../src/ui/use-undo.ts'

test('pushHistory keeps only the last 10 entries, oldest first', () => {
  assert.equal(MAX_UNDO, 10)
  let stack: UndoEntry<number>[] = []
  for (let i = 1; i <= 12; i++) stack = pushHistory(stack, `e${i}`, i)
  assert.equal(stack.length, MAX_UNDO)
  assert.deepEqual(stack.map((e) => e.state), [3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
  assert.deepEqual(stack.map((e) => e.label), ['e3', 'e4', 'e5', 'e6', 'e7', 'e8', 'e9', 'e10', 'e11', 'e12'])
})

test('popHistory returns entries newest first and is safe when empty', () => {
  let stack: UndoEntry<number>[] = []
  for (let i = 1; i <= 3; i++) stack = pushHistory(stack, String(i), i)
  const first = popHistory(stack)
  assert.equal(first.entry?.state, 3)
  const second = popHistory(first.rest)
  assert.equal(second.entry?.state, 2)
  const third = popHistory(second.rest)
  assert.equal(third.entry?.state, 1)
  assert.equal(third.rest.length, 0)
  assert.doesNotThrow(() => popHistory([]))
  assert.deepEqual(popHistory([]), { entry: undefined, rest: [] })
  assert.deepEqual(popHistory(third.rest), { entry: undefined, rest: [] })
})

test('pushHistory and popHistory never mutate the arrays passed in', () => {
  const original: UndoEntry<string>[] = [{ label: 'a', state: 'a', at: 1 }]
  const before = original.map((e) => ({ ...e }))
  const pushed = pushHistory(original, 'b', 'b')
  assert.deepEqual(original, before)
  assert.notEqual(pushed, original)
  assert.equal(original.length, 1)
  assert.equal(pushed.length, 2)
  const frozen = pushed.map((e) => e)
  const popped = popHistory(pushed)
  assert.equal(pushed.length, 2)
  assert.equal(pushed[0], frozen[0])
  assert.equal(pushed[1], frozen[1])
  assert.equal(popped.entry, frozen[1])
  assert.notEqual(popped.rest, pushed)
  assert.deepEqual(popped.rest, [frozen[0]])
})
