import test from 'node:test'
import assert from 'node:assert/strict'
import { clearSession, collectInputs, isSessionCorrupt, loadSession, memoryAutosaveBackend, saveSession, type AutosaveBackend, type SavedSession } from '../src/ui/autosave.ts'

function sessionFor(files: Map<string, Uint8Array>, fileMeta: SavedSession['fileMeta']): SavedSession {
  return {
    version: 1,
    savedAt: '2026-11-25T15:04:00.000Z',
    route: 'word',
    step: 1,
    title: 'Barn Stories',
    client: 'Oak Press',
    output: 'accessible-epub',
    clientWritesAlt: true,
    fileMeta,
    edits: {
      alt: { 'cover.jpg': 'A red barn in the snow' },
      undo: [{ label: 'Changed picture words', at: 10, state: { alt: {}, ignored: [] } }],
    },
    ignoredIds: ['picture:1', 'section:2'],
    notes: [{ step: 'Pictures', item: 'Cover', chosen: 'A red barn in the snow', how: 'person', where: 'cover.jpg' }],
  }
}

test('saveSession then loadSession keeps the book, the edits, and the files', async () => {
  const mem = memoryAutosaveBackend()
  const original = new Uint8Array([9, 8, 7, 6])
  const { fileMeta, files } = collectInputs([
    { name: 'book.docx', role: 'word', data: original },
    { name: 'print.pdf', role: 'pdf', data: new Uint8Array([1, 2]) },
  ])
  const session = sessionFor(files, fileMeta)
  const saved = await saveSession(session, files, mem)
  assert.deepEqual(saved, { ok: true, filesCached: true })
  original[0] = 0
  const loaded = await loadSession(mem)
  assert.ok(loaded)
  assert.equal(loaded.session.route, 'word')
  assert.equal(loaded.session.step, 1)
  assert.equal(loaded.session.client, 'Oak Press')
  assert.equal(loaded.session.output, 'accessible-epub')
  assert.equal(loaded.session.clientWritesAlt, true)
  assert.deepEqual(loaded.session.edits, session.edits)
  assert.deepEqual(loaded.session.notes, session.notes)
  assert.deepEqual(loaded.session.ignoredIds, session.ignoredIds)
  assert.deepEqual(loaded.session, session)
  assert.equal(loaded.files.size, 2)
  assert.deepEqual(loaded.files.get(fileMeta[0].id), new Uint8Array([9, 8, 7, 6]))
  assert.deepEqual(loaded.files.get(fileMeta[1].id), new Uint8Array([1, 2]))
  assert.equal(isSessionCorrupt(JSON.stringify(session)), false)
})

test('clearSession removes the JSON and the file bytes', async () => {
  const mem = memoryAutosaveBackend()
  const { fileMeta, files } = collectInputs([{ name: 'book.epub', role: 'indesign', data: new Uint8Array([4, 5, 6]) }])
  const session = sessionFor(files, fileMeta)
  session.route = 'indd'
  await saveSession(session, files, mem)
  await clearSession(mem)
  assert.equal(await mem.getText(), null)
  assert.equal(await mem.getBlob(fileMeta[0].id), null)
  assert.equal(await loadSession(mem), null)
})

test('corrupted JSON and an unknown version load as nothing and do not throw', async () => {
  const mem = memoryAutosaveBackend()
  for (const raw of ['{not json', 'null', '[]', '{"version":2,"title":"Old"}', '{"version":1}']) {
    await mem.setText(raw)
    assert.equal(isSessionCorrupt(raw), true)
    await assert.doesNotReject(async () => {
      assert.equal(await loadSession(mem), null)
    })
  }
})

test('a blob quota failure still saves the edits', async () => {
  const mem = memoryAutosaveBackend()
  const failing: AutosaveBackend = {
    ...mem,
    putBlob() {
      throw Object.assign(new Error('quota'), { name: 'QuotaExceededError' })
    },
  }
  const { fileMeta, files } = collectInputs([{ name: 'big.pdf', role: 'pdf', data: new Uint8Array([1, 2, 3, 4]) }])
  const session = sessionFor(files, fileMeta)
  const saved = await saveSession(session, files, failing)
  assert.deepEqual(saved, { ok: true, filesCached: false })
  const loaded = await loadSession(failing)
  assert.ok(loaded)
  assert.deepEqual(loaded.session.edits, session.edits)
  assert.deepEqual(loaded.session.notes, session.notes)
  assert.equal(loaded.files.size, 0)
  assert.equal(await failing.getText(), JSON.stringify(session))
})
