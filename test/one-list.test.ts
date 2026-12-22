// UX slice 1: one list with one number, a reminder of missing files in Step 1, and plain words.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildFixItems, listGate } from '../src/ui/fix-items.ts'
import { fixItemsToNeeds } from '../src/ui/needs.ts'
import { missingFiles, type DroppedItem, type FileRole } from '../src/ui/smart-drop.ts'
import { layoutFix } from '../src/ui/fix-actions.ts'
import { buildPdfQc } from '../src/engine/review/qc.ts'
import type { ExportGate } from '../src/engine/check/exportgate.ts'

const gateOf = (fixes: string[], checks: string[]): ExportGate => ({
  kind: 'pdf', fixes: fixes.map((msg) => ({ source: 'veraPDF PDF/UA-1', msg })), checks: checks.map((msg) => ({ source: 'veraPDF PDF/UA-1', msg })),
  ran: [], skipped: [], blocked: fixes.length > 0, at: '2026-01-01T00:00:00.000Z',
})
const review = [{ level: 'warn' as const, msg: 'Page 3: a line to look at.' }]

test('the list, the dialog and the download step show the same number', () => {
  const gate = gateOf(['Clause 7.1 failed.'], ['A warning from the validator.'])
  const list = buildFixItems({ sections: buildPdfQc({ review, gate }) })
  assert.deepEqual(list.counts, { red: 1, amber: 2 }, 'what only the download check found is on the list')
  assert.equal(fixItemsToNeeds(list.items).length, 3)
  const v = listGate(gate, list)
  assert.equal(v.fixes.length + v.checks.length, 3)
})

test('Keep as is takes one finding out for good, and the last one makes the file final', () => {
  const gate = gateOf([], [])
  const first = buildFixItems({ sections: buildPdfQc({ review, gate }) })
  const after = buildFixItems({ sections: buildPdfQc({ review: [{ level: 'warn', msg: 'Page 1: another line.' }, ...review], gate }), ignoredIds: new Set([first.items[0].keepKey]) })
  assert.deepEqual(after.items.map((i) => i.tech?.raw), ['Page 1: another line.'], 'the choice follows the finding, not its position')
  assert.equal(after.kept.length, 1)
  const done = buildFixItems({ sections: buildPdfQc({ review, gate }), ignoredIds: new Set([first.items[0].keepKey]) })
  const v = listGate(gate, done)
  assert.equal(v.blocked || v.checks.length > 0, false)
})

test('a must-fix can never be kept or lost on the way to the download', () => {
  const gate = gateOf(['Clause 7.1 failed.'], [])
  const list = buildFixItems({ sections: buildPdfQc({ review: [], gate }) })
  const kept = buildFixItems({ sections: buildPdfQc({ review: [], gate }), ignoredIds: new Set([list.items[0].keepKey]) })
  assert.equal(listGate(gate, kept).blocked, true)
  assert.equal(listGate(gate, { items: [] }).fixes.length, 1)
})

test('a print difference gets a fix, and only named facts leave the count', () => {
  const list = buildFixItems({ sections: buildPdfQc({ review: [
    { level: 'warn', msg: 'Page 65: “El niño” is justified in the e-book but centred in print.' },
    { level: 'warn', msg: 'EPUBCheck did not run here (it needs Java), so this file was not checked by it.' },
    { level: 'warn', msg: 'Something nobody has a card for.' },
  ] }) })
  const align = list.items.find((i) => i.fixKind === 'align')!
  assert.equal(align.payload?.value, 'center')
  assert.deepEqual(layoutFix(new Map(), { type: 'set-align', item: align, value: 'center' }).edit, { type: 'align', value: 'center' })
  assert.equal(list.info.length, 1)
  assert.equal(list.counts.amber, 2)
})

test('Step 1 names the files that are not there yet, and only for an e-book that can start', () => {
  const files = (...roles: FileRole[]): DroppedItem[] => roles.map((role) => ({ id: role, name: role, data: new Uint8Array(), role }))
  const roles = (i: DroppedItem[], o: Parameters<typeof missingFiles>[1] = 'accessible-epub') => missingFiles(i, o).map((m) => m.role)
  assert.deepEqual(roles(files('indesign')), ['pdf', 'cover', 'bookDetails'])
  assert.deepEqual(roles(files('pdf')), ['cover', 'bookDetails'])
  assert.deepEqual(roles(files('indesign', 'pdf', 'cover', 'bookDetails')), [])
  assert.deepEqual(roles([]), [])
  assert.deepEqual(roles(files('cover')), [])
  assert.deepEqual(roles(files('pdf'), 'accessible-pdf'), [])
})

test('no screen says "AI", and keeping something has one name', () => {
  const root = join(import.meta.dirname, '..', 'src')
  const files = readdirSync(join(root, 'ui'), { recursive: true }).map(String).filter((f) => /\.tsx?$/.test(f)).map((f) => join(root, 'ui', f))
  for (const f of [...files, join(root, 'App.tsx'), join(root, 'engine', 'review', 'decisions.ts')]) {
    const code = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '')
    assert.doesNotMatch(code, /\bAI\b/, f)
    assert.doesNotMatch(code, /Skip \/ Keep|[Kk]eep as it is|[Aa]ccept(?:ed)? as it is/, f)
  }
})
