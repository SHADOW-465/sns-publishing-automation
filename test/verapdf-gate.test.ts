import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { ReviewItem } from '../src/engine/epub/package.ts'
import { collectPdfGate, gateReport, runPdfGate, type VerapdfResult } from '../src/engine/check/exportgate.ts'

const samplePdf = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37])

test('collectPdfGate preserves legacy behavior when verapdf is undefined', () => {
  const warn: ReviewItem = { level: 'warn', msg: 'A link has no description.' }
  const g = collectPdfGate([], [warn])
  assert.equal(g.kind, 'pdf')
  assert.equal(g.blocked, false)
  assert.deepEqual(g.ran, ['PDF/UA checks on the written file', 'Build checks'])
  assert.deepEqual(g.skipped, [])
  assert.equal(g.checks.length, 1)
  assert.equal(g.fixes.length, 0)
})

test('collectPdfGate records skipped notice without blocking when verapdf is null', () => {
  const g = collectPdfGate([], [], null)
  assert.equal(g.blocked, false)
  assert.deepEqual(g.ran, ['PDF/UA checks on the written file', 'Build checks'])
  assert.deepEqual(g.skipped, [
    'veraPDF did not run here (it needs tools/verapdf and Java), so PDF/UA-1 machine certification was not checked.',
  ])
  assert.match(gateReport(g, undefined, 'book.pdf'), /NOT RUN: veraPDF did not run here/)
})

test('collectPdfGate records veraPDF PDF/UA-1 as ran and passes when compliant', () => {
  const vp: VerapdfResult = {
    compliant: true,
    errors: [],
    warnings: ['Minor advisory note'],
    profile: 'ua1',
  }
  const g = collectPdfGate([], [], vp)
  assert.equal(g.blocked, false)
  assert.ok(g.ran.includes('veraPDF PDF/UA-1'))
  assert.deepEqual(g.skipped, [])
  assert.deepEqual(g.fixes, [])
  assert.deepEqual(g.checks, [{ source: 'veraPDF PDF/UA-1', msg: 'Minor advisory note' }])
})

test('collectPdfGate blocks and lists errors under fixes when veraPDF fails', () => {
  const vp: VerapdfResult = {
    compliant: false,
    errors: ['7.1-1: Document lacks PDF/UA identification schema', '7.18.1-1: Link annotation lacks Contents'],
    warnings: [],
    profile: 'ua1',
  }
  const g = collectPdfGate([], [], vp)
  assert.equal(g.blocked, true)
  assert.ok(g.ran.includes('veraPDF PDF/UA-1'))
  assert.equal(g.fixes.length, 2)
  assert.deepEqual(g.fixes[0], {
    source: 'veraPDF PDF/UA-1',
    msg: '7.1-1: Document lacks PDF/UA identification schema',
  })

  const fallback = collectPdfGate([], [], { compliant: false, errors: [], warnings: [] })
  assert.equal(fallback.blocked, true)
  assert.deepEqual(fallback.fixes, [
    { source: 'veraPDF PDF/UA-1', msg: 'veraPDF reported that this PDF is not PDF/UA-1 compliant.' },
  ])
})

test('runPdfGate runs verapdf callback and degrades safely to skipped when it rejects', async () => {
  const ok = await runPdfGate(samplePdf, [], [], {
    verapdf: async (bytes) => {
      assert.equal(bytes, samplePdf)
      return { compliant: true, errors: [], warnings: [], profile: 'ua1' }
    },
  })
  assert.equal(ok.blocked, false)
  assert.ok(ok.ran.includes('veraPDF PDF/UA-1'))

  const failed = await runPdfGate(samplePdf, [], [], {
    verapdf: async () => ({
      compliant: false,
      errors: ['7.2-1: Missing structure tree root'],
      warnings: [],
    }),
  })
  assert.equal(failed.blocked, true)
  assert.equal(failed.fixes[0]?.source, 'veraPDF PDF/UA-1')

  const rejected = await runPdfGate(samplePdf, [], [], {
    verapdf: async () => {
      throw new Error('local service unavailable')
    },
  })
  assert.equal(rejected.blocked, false)
  assert.deepEqual(rejected.skipped, [
    'veraPDF did not run here (it needs tools/verapdf and Java), so PDF/UA-1 machine certification was not checked.',
  ])

  const omitted = await runPdfGate(samplePdf, [], [])
  assert.equal(omitted.blocked, false)
  assert.deepEqual(omitted.skipped, [])
})
