import test from 'node:test'
import assert from 'node:assert/strict'
import { formatDuration, formatDurationWords } from '../src/ui/book-timer.ts'
import { collectInputs, isSessionCorrupt, loadSession, memoryAutosaveBackend, saveSession, type SavedSession } from '../src/ui/autosave.ts'

test('formatDuration formats MM:SS under an hour and H:MM:SS at >= 1 hour', () => {
  assert.equal(formatDuration(0), '00:00')
  assert.equal(formatDuration(-5), '00:00')
  assert.equal(formatDuration(Number.NaN), '00:00')
  assert.equal(formatDuration(9), '00:09')
  assert.equal(formatDuration(65), '01:05')
  assert.equal(formatDuration(3599), '59:59')
  assert.equal(formatDuration(3600), '1:00:00')
  assert.equal(formatDuration(3725), '1:02:05')
})

test('formatDurationWords prints plain-language elapsed times', () => {
  assert.equal(formatDurationWords(0), '0 sec')
  assert.equal(formatDurationWords(42), '42 sec')
  assert.equal(formatDurationWords(120), '2 min')
  assert.equal(formatDurationWords(258), '4 min 18 sec')
  assert.equal(formatDurationWords(3600), '1 hr')
  assert.equal(formatDurationWords(4320), '1 hr 12 min')
})

test('autosave preserves optional editSeconds and rejects corrupt negative/NaN values', async () => {
  const mem = memoryAutosaveBackend()
  const { fileMeta, files } = collectInputs([{ name: 'demo.pdf', role: 'pdf', data: new Uint8Array([1, 2, 3]) }])
  const base: SavedSession = {
    version: 1,
    savedAt: '2026-12-07T00:00:00.000Z',
    route: 'word',
    step: 1,
    title: 'Demo',
    client: '',
    output: 'accessible-epub',
    clientWritesAlt: false,
    fileMeta,
    edits: {},
    ignoredIds: [],
    notes: [],
    editSeconds: 315,
  }
  const res = await saveSession(base, files, mem)
  assert.deepEqual(res, { ok: true, filesCached: true })
  const loaded = await loadSession(mem)
  assert.equal(loaded?.session.editSeconds, 315)
  assert.equal(isSessionCorrupt(JSON.stringify(base)), false)
  assert.equal(isSessionCorrupt(JSON.stringify({ ...base, editSeconds: undefined })), false)
  assert.equal(isSessionCorrupt(JSON.stringify({ ...base, editSeconds: -3 })), true)
  assert.equal(isSessionCorrupt(JSON.stringify({ ...base, editSeconds: '12' })), true)
})
