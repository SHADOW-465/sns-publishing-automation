import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { canon } from '../src/engine/ai/lock.ts'
import { sha256 } from '../src/engine/ai/sha256.ts'
import {
  applyIrAction,
  assertZeroTextChange,
  extractPlainText,
  sectionCanonicalText,
  verifyIrLock,
  type IrBook,
  type IrParagraphBlock,
  type IrSection,
} from '../src/engine/ir/index.ts'

function sampleSection(): IrSection {
  return {
    id: 'ch01',
    stem: 'chapter01',
    type: 'chapter',
    navLabel: 'Chapter 1',
    opener: {
      title: [{ kind: 'text', text: 'Opening Title' }],
    },
    blocks: [
      {
        id: 'b0',
        kind: 'paragraph',
        variant: 'noindent',
        inlines: [
          { kind: 'text', text: 'The quick ', lockIds: ['p1.b01'] },
          { kind: 'text', text: 'brown fox', marks: { italic: true }, lang: 'en', lockIds: ['p1.b01'] },
          { kind: 'text', text: ' jumps ', lockIds: ['p1.b01'] },
          { kind: 'link', target: { kind: 'external', href: 'https://example.org' }, children: [{ kind: 'text', text: 'over' }] },
          { kind: 'text', text: ' the lazy dog.', lockIds: ['p1.b01'] },
        ],
        provenance: { blockLockIds: ['p1.b01'] },
      },
      {
        id: 'b1',
        kind: 'paragraph',
        variant: 'indent',
        inlines: [{ kind: 'text', text: 'Second paragraph.' }],
        provenance: { blockLockIds: ['p1.b02'] },
      },
    ],
  }
}

describe('IR edit operations', () => {
  it('is pure and immutable across align, style, indent, and role changes', () => {
    const before = sampleSection()
    const snapshot = structuredClone(before)

    const r1 = applyIrAction(before, 0, { type: 'align', value: 'center' })
    assert.equal(r1.nextIndex, 0)
    assert.equal(r1.section.blocks[0].align, 'center')
    assert.deepEqual(before, snapshot)
    assertZeroTextChange(before, r1.section)

    const r2 = applyIrAction(r1.section, 0, { type: 'indent', delta: 1 })
    assert.equal((r2.section.blocks[0] as IrParagraphBlock).indentLevel, 1)
    const r3 = applyIrAction(r2.section, 0, { type: 'indent', delta: -1 })
    assert.equal((r3.section.blocks[0] as IrParagraphBlock).indentLevel, 0)
    const r4 = applyIrAction(r3.section, 0, { type: 'indent', delta: -1 })
    assert.equal((r4.section.blocks[0] as IrParagraphBlock).indentLevel, 0)
    assertZeroTextChange(before, r4.section)

    const r5 = applyIrAction(r4.section, 1, { type: 'style', prop: 'bold' })
    assert.equal((r5.section.blocks[1] as IrParagraphBlock).inlines[0].kind, 'text')
    assert.deepEqual((r5.section.blocks[1] as IrParagraphBlock).inlines[0], {
      kind: 'text',
      text: 'Second paragraph.',
      marks: { bold: true },
    })
    const r6 = applyIrAction(r5.section, 1, { type: 'style', prop: 'bold' })
    const b1i0 = (r6.section.blocks[1] as IrParagraphBlock).inlines[0]
    assert.equal(b1i0.kind === 'text' ? b1i0.marks : undefined, undefined)
    assertZeroTextChange(before, r6.section)
  })

  it('splits IrTextInline nodes cleanly for rangeStyle across inline and link boundaries without altering text', () => {
    const before = sampleSection()
    // "The quick brown fox jumps over the lazy dog."
    //  01234567890123456789012345678901234567890123
    // Range [4, 30) = "quick brown fox jumps over" (crosses italic boundary and enters link)
    for (const prop of ['bold', 'italic', 'smallCaps'] as const) {
      const r1 = applyIrAction(before, 0, { type: 'rangeStyle', prop, start: 4, end: 30 })
      assert.equal(r1.nextIndex, 0)
      assertZeroTextChange(before, r1.section)

      const p = r1.section.blocks[0] as IrParagraphBlock
      assert.equal(extractPlainText(p.inlines), extractPlainText((before.blocks[0] as IrParagraphBlock).inlines))

      // Toggling the same range back off restores original state when prop was off at start
      const r2 = applyIrAction(r1.section, 0, { type: 'rangeStyle', prop, start: 4, end: 30 })
      assertZeroTextChange(before, r2.section)
      if (prop !== 'italic') {
        assert.deepEqual((r2.section.blocks[0] as IrParagraphBlock).inlines, (before.blocks[0] as IrParagraphBlock).inlines)
      }
    }

    // Preserves lang and lockIds on split pieces
    const rBold = applyIrAction(before, 0, { type: 'rangeStyle', prop: 'bold', start: 10, end: 15 }) // "brown"
    const pBold = rBold.section.blocks[0] as IrParagraphBlock
    const brownNode = pBold.inlines.find((i) => i.kind === 'text' && i.text === 'brown')
    assert.ok(brownNode && brownNode.kind === 'text')
    assert.equal(brownNode.lang, 'en')
    assert.deepEqual(brownNode.lockIds, ['p1.b01'])
    assert.deepEqual(brownNode.marks, { italic: true, bold: true })

    assert.throws(() => applyIrAction(before, 0, { type: 'rangeStyle', prop: 'bold', start: 5, end: 5 }), /Select some text/)
    assert.throws(() => applyIrAction(before, 0, { type: 'rangeStyle', prop: 'bold', start: 0, end: 999 }), /Select some text/)
  })

  it('converts block roles across headings, body, epigraph, quote, attribution, caption, decoration', () => {
    const before = sampleSection()
    let cur = before

    const roles = ['h2', 'quote', 'body', 'epigraph', 'attribution', 'caption', 'decoration', 'h3'] as const
    for (const role of roles) {
      const res = applyIrAction(cur, 1, { type: 'role', value: role })
      assertZeroTextChange(before, res.section)
      cur = res.section
    }

    const finalBlk = cur.blocks[1]
    assert.equal(finalBlk.kind, 'heading')
    if (finalBlk.kind === 'heading') {
      assert.equal(finalBlk.level, 3)
      assert.equal(extractPlainText(finalBlk.inlines), 'Second paragraph.')
    }
  })

  it('splits a paragraph/heading at offset, trims boundary whitespace, and joins back cleanly', () => {
    const before = sampleSection()
    // Split after "The quick brown fox" (offset 19) -> "The quick brown fox" + "jumps over the lazy dog."
    const splitRes = applyIrAction(before, 0, { type: 'split', offset: 19 })
    assert.equal(splitRes.nextIndex, 1)
    assert.equal(splitRes.section.blocks.length, 3)
    assertZeroTextChange(before, splitRes.section)

    const b0 = splitRes.section.blocks[0] as IrParagraphBlock
    const b1 = splitRes.section.blocks[1] as IrParagraphBlock
    assert.equal(b0.id, 'b0')
    assert.equal(b1.id, undefined)
    assert.equal(extractPlainText(b0.inlines), 'The quick brown fox')
    assert.equal(extractPlainText(b1.inlines), 'jumps over the lazy dog.')

    // Join them back together
    const joinRes = applyIrAction(splitRes.section, 0, { type: 'join' })
    assert.equal(joinRes.nextIndex, 0)
    assert.equal(joinRes.section.blocks.length, 2)
    assertZeroTextChange(before, joinRes.section)
    assert.equal(extractPlainText((joinRes.section.blocks[0] as IrParagraphBlock).inlines), 'The quick brown fox jumps over the lazy dog.')

    // Join blocks 0 and 1 (different lockIds) and verify aiLock
    const joinTwo = applyIrAction(before, 0, { type: 'join' })
    assert.equal(joinTwo.section.blocks.length, 1)
    assert.deepEqual(joinTwo.section.blocks[0].provenance?.blockLockIds, ['p1.b01', 'p1.b02'])
    assertZeroTextChange(before, joinTwo.section)

    const t1 = canon('The quick brown fox jumps over the lazy dog.')
    const t2 = canon('Second paragraph.')
    const book: IrBook = {
      version: 1,
      sourceKind: 'pdf',
      meta: {
        title: 'Test',
        subtitle: '',
        authors: '',
        publisher: '',
        language: 'en',
        eisbn: '',
        printIsbn: '',
        rights: '',
        certifiedBy: '',
        conformsTo: '',
      },
      assets: {},
      notes: {},
      sections: [joinTwo.section],
      styles: {},
      review: [],
      diagnostics: { droppedText: [] },
      aiLock: {
        'p1.b01': { n: t1.length, h: sha256(t1) },
        'p1.b02': { n: t2.length, h: sha256(t2) },
      },
    }
    const lockRes = verifyIrLock(book)
    assert.equal(lockRes.matched, 2)
    assert.deepEqual(lockRes.mismatches, [])
    assert.deepEqual(lockRes.missing, [])
  })

  it('assertZeroTextChange throws if canonical text is mutated', () => {
    const before = sampleSection()
    const mutated: IrSection = {
      ...before,
      blocks: [
        {
          ...(before.blocks[0] as IrParagraphBlock),
          inlines: [{ kind: 'text', text: 'Altered text' }],
        },
        before.blocks[1],
      ],
    }
    assert.notEqual(sectionCanonicalText(before), sectionCanonicalText(mutated))
    assert.throws(() => assertZeroTextChange(before, mutated), /canonical text changed/i)
  })
})
