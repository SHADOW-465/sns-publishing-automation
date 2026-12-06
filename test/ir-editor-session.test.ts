import { afterEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { canon, type BlockLock } from '../src/engine/ai/lock.ts'
import { sha256 } from '../src/engine/ai/sha256.ts'
import { packageEpub, type ReviewItem } from '../src/engine/epub/package.ts'
import {
  IrEditorSession,
  activeIrSession,
  applyIrEditToFiles,
  attachIrBook,
  resetIrEditing,
  undoIrEditToFiles,
} from '../src/engine/ir/index.ts'
import type { IrBook } from '../src/engine/ir/types.ts'
import { DEFAULT_SETTINGS, setSettings } from '../src/engine/settings.ts'
import { text, unzip } from '../src/engine/zip.ts'
import { PNG } from './fixtures/indesign-export.ts'

afterEach(() => {
  setSettings(DEFAULT_SETTINGS)
  resetIrEditing()
})

function lockEntry(raw: string): { n: number; h: string } {
  const c = canon(raw)
  return { n: c.length, h: sha256(c) }
}

function makeSampleBook(profile: 'accessible' | 'standard' = 'accessible'): IrBook {
  const titleText = 'Chapter One'
  const p1Text = 'First sentence here. Second sentence follows.'
  const p2Text = 'Third paragraph begins.'
  const p3Text = 'Fourth paragraph ends.'

  const aiLock: BlockLock = {
    'p1.b01': lockEntry(titleText),
    'p1.b02': lockEntry(p1Text),
    'p1.b03': lockEntry(p2Text),
    'p1.b04': lockEntry(p3Text),
  }

  return {
    version: 1,
    sourceKind: 'pdf',
    meta: {
      title: 'Test Book',
      subtitle: '',
      authors: 'Ada Lovelace',
      publisher: 'Test Press',
      language: 'en',
      eisbn: '978-0-306-40615-7',
      printIsbn: '',
      rights: '',
      certifiedBy: '',
      conformsTo: '',
      profile,
    },
    assets: {},
    notes: {},
    sections: [
      {
        id: 'chap1',
        stem: 'chapter01',
        type: 'chapter',
        navLabel: 'Chapter One',
        leadPageMarks: ['1'],
        blocks: [
          {
            kind: 'heading',
            id: 'h-chap1',
            level: 1,
            inlines: [{ kind: 'text', text: titleText }],
            provenance: { blockLockIds: ['p1.b01'] },
          },
          {
            kind: 'paragraph',
            variant: 'noindent',
            inlines: [{ kind: 'text', text: p1Text }],
            provenance: { blockLockIds: ['p1.b02'] },
          },
          {
            kind: 'paragraph',
            variant: 'body',
            inlines: [{ kind: 'text', text: p2Text }],
            provenance: { blockLockIds: ['p1.b03'] },
          },
          {
            kind: 'paragraph',
            variant: 'body',
            inlines: [{ kind: 'text', text: p3Text }],
            provenance: { blockLockIds: ['p1.b04'] },
          },
        ],
      },
    ],
    styles: {},
    review: [],
    diagnostics: { droppedText: [] },
    aiLock,
  }
}

test('IrEditorSession applies all 7 edit actions while keeping book immutable and verifyLock clean', () => {
  const initial = makeSampleBook()
  const session = new IrEditorSession(initial)

  assert.equal(session.canUndo, false)
  assert.equal(session.canRedo, false)
  assert.equal(session.lastLabel, undefined)

  // 1. role
  const rIdx = session.apply('chap1', 0, { type: 'role', value: 'h2' }, 'Heading 2')
  assert.equal(rIdx, 0)
  assert.equal(session.book.sections[0].blocks[0].kind, 'heading')
  assert.equal((session.book.sections[0].blocks[0] as { level: number }).level, 2)
  assert.equal((initial.sections[0].blocks[0] as { level: number }).level, 1, 'initial IrBook stays immutable')

  // 2. align
  const aIdx = session.apply('chap1', 1, { type: 'align', value: 'center' }, 'Center align')
  assert.equal(aIdx, 1)
  assert.equal(session.book.sections[0].blocks[1].align, 'center')

  // 3. style (full block bold)
  const sIdx = session.apply('chap1', 2, { type: 'style', prop: 'bold' }, 'Bold block')
  assert.equal(sIdx, 2)

  // 4. rangeStyle (italic on "First")
  const rsIdx = session.apply('chap1', 1, { type: 'rangeStyle', prop: 'italic', start: 0, end: 5 }, 'Italicize First')
  assert.equal(rsIdx, 1)

  // 5. indent (+1 then verify, and +1 again)
  const iIdx = session.apply('chap1', 2, { type: 'indent', delta: 1 }, 'Indent +1')
  assert.equal(iIdx, 2)
  assert.equal((session.book.sections[0].blocks[2] as { indentLevel?: number }).indentLevel, 1)

  // 6. split block 1 between "here." and "Second"
  const splitAt = 'First sentence here.'.length
  const spIdx = session.apply('chap1', 1, { type: 'split', offset: splitAt }, 'Split paragraph')
  assert.equal(spIdx, 2)
  assert.equal(session.book.sections[0].blocks.length, 5)

  // 7. join blocks 3 & 4 (original p2 and p3)
  const jIdx = session.apply('chap1', 3, { type: 'join' }, 'Join paragraphs')
  assert.equal(jIdx, 3)
  assert.equal(session.book.sections[0].blocks.length, 4)

  assert.equal(session.ops.length, 7)
  assert.equal(session.lastLabel, 'Join paragraphs')

  const lock = session.verifyLock()
  assert.equal(lock.checked, 4)
  assert.equal(lock.matched, 4)
  assert.deepEqual(lock.mismatches, [])
  assert.deepEqual(lock.missing, [])
  assert.deepEqual(lock.omitted, [])
})

test('IrEditorSession undo/redo restores snapshots cleanly and clears redo on new apply', () => {
  const session = new IrEditorSession(makeSampleBook())

  session.apply('chap1', 1, { type: 'align', value: 'right' }, 'Align right')
  session.apply('chap1', 1, { type: 'indent', delta: 1 }, 'Indent +1')
  assert.equal(session.canUndo, true)
  assert.equal(session.canRedo, false)
  assert.equal(session.lastLabel, 'Indent +1')
  assert.equal(session.ops.length, 2)

  // Undo indent: zero inline-style drift on re-render
  assert.equal(session.undo(), true)
  assert.equal(session.canRedo, true)
  assert.equal(session.lastLabel, 'Align right')
  assert.equal(session.ops.length, 1)
  const afterUndo = session.renderSection('chap1', { mode: 'accessible' })
  assert.doesNotMatch(afterUndo.body, /margin-left/)
  assert.match(afterUndo.body, /al-right/)

  // Redo indent
  assert.equal(session.redo(), true)
  assert.equal(session.canRedo, false)
  assert.equal(session.lastLabel, 'Indent +1')
  assert.match(session.renderSection('chap1', { mode: 'accessible' }).body, /margin-left:1\.5em/)

  // Undo both
  assert.equal(session.undo(), true)
  assert.equal(session.undo(), true)
  assert.equal(session.canUndo, false)
  assert.equal(session.undo(), false)
  assert.equal(session.ops.length, 0)

  // Redo one, then apply a new edit -> clears redo stack
  assert.equal(session.redo(), true)
  assert.equal(session.canRedo, true)
  session.apply('chap1', 0, { type: 'role', value: 'h3' }, 'Heading 3')
  assert.equal(session.canRedo, false)
  assert.equal(session.redo(), false)
  assert.equal(session.verifyLock().mismatches.length, 0)
})

test('IrEditorSession caps undo history at 50 entries', () => {
  const session = new IrEditorSession(makeSampleBook())

  for (let i = 1; i <= 55; i++) {
    session.apply('chap1', 1, { type: 'align', value: i % 2 === 0 ? 'center' : 'left' }, `Edit ${i}`)
  }
  assert.equal(session.lastLabel, 'Edit 55')
  assert.equal(session.ops.length, 55)

  let undoCount = 0
  while (session.undo()) undoCount++
  assert.equal(undoCount, 50)
  assert.equal(session.canUndo, false)
  assert.equal(session.ops.length, 5, '5 oldest edits remain beneath the 50-deep undo stack')

  let redoCount = 0
  while (session.redo()) redoCount++
  assert.equal(redoCount, 50)
  assert.equal(session.ops.length, 55)
  assert.equal(session.lastLabel, 'Edit 55')
})

test('IrEditorSession renders clean Accessible and Standard XHTML and throws on missing section', () => {
  const session = new IrEditorSession(makeSampleBook())
  session.apply('chap1', 1, { type: 'rangeStyle', prop: 'italic', start: 0, end: 5 }, 'Italic')
  session.apply('chap1', 2, { type: 'style', prop: 'bold' }, 'Bold')

  const acc = session.renderSection('chap1', { mode: 'accessible' })
  assert.equal(acc.file, 'chapter01.xhtml')
  assert.match(acc.body, /<section[^>]*role="doc-chapter"/)
  assert.match(acc.body, /<div xml:lang="en">/)
  assert.match(acc.body, /<span[^>]*epub:type="pagebreak"[^>]*id="page-1"[^>]*role="doc-pagebreak"/)
  assert.match(acc.body, /<h1[^>]*role="heading" aria-level="1"/)
  assert.match(acc.body, /<em>First<\/em>/)
  assert.match(acc.body, /<strong>Third paragraph begins\.<\/strong>/)

  const std = session.renderSection('chap1', { mode: 'standard' })
  assert.doesNotMatch(std.body, /<section|<div xml:lang=|<h1|role=|aria-|epub:type/)
  assert.match(std.body, /<a id="Page_1"\/>/)
  assert.match(std.body, /<p id="h-chap1" class="h1">Chapter One<\/p>/)
  assert.match(std.body, /<i>First<\/i>/)
  assert.match(std.body, /<b>Third paragraph begins\.<\/b>/)

  const all = session.renderAll({ mode: 'standard' })
  assert.equal(all.length, 1)
  assert.equal(all[0].body, std.body)

  assert.throws(() => session.renderSection('missing-sec'), /not in the book/)
  assert.throws(() => session.apply('missing-sec', 0, { type: 'align', value: 'center' }, 'Bad'), /not in the book/)
})

test('packageEpub with preRenderedStandard packages Standard EPUB directly without toStandard() and extracts pageList', () => {
  const book = makeSampleBook('standard')
  const session = new IrEditorSession(book)
  session.apply('chap1', 1, { type: 'rangeStyle', prop: 'italic', start: 0, end: 5 }, 'Italic')
  session.apply('chap1', 2, { type: 'align', value: 'center' }, 'Center')

  const sections = session.renderAll({ mode: 'standard' })
  const review: ReviewItem[] = []
  const built = packageEpub({
    meta: book.meta,
    sections,
    cover: { path: 'images/cover.png', data: PNG },
    images: [],
    usedClasses: new Map(),
    bodyDecls: {},
    review,
    css: 'p {}',
    preRenderedStandard: true,
  })

  const unpacked = unzip(built.epub)
  const ch = text(unpacked.get('OEBPS/chapter01.xhtml')!)
  const ncx = text(unpacked.get('OEBPS/toc.ncx')!)
  const opf = text(unpacked.get('OEBPS/content.opf')!)

  // Clean Standard EPUB 3 XHTML from IrBook without toStandard() mangling
  assert.doesNotMatch(ch, /<section|<div xml:lang=|<h1\b|role=|aria-|epub:type/)
  assert.match(ch, /<a id="Page_1"\/>/)
  assert.match(ch, /<p id="h-chap1" class="h1">Chapter One<\/p>/)
  assert.match(ch, /<i>First<\/i>/)
  assert.match(ch, /class="body al-center"/)
  assert.doesNotMatch(opf, /schema:accessibilityFeature/)

  // pageList extracted from pre-rendered Page_1 marker
  assert.match(ncx, /<pageList>/)
  assert.match(ncx, /<pageTarget id="pt-1" type="normal" value="1"[^>]*>.*<content src="chapter01\.xhtml#Page_1"\/>/s)
})

test('packageEpub with preRenderedStandard supports custom pageAnchorId and avoids double-wrapping <div xml:lang=...>', () => {
  setSettings({
    stdWrappers: 'keep',
    stdPageLang: 'xml:lang',
    pageAnchorId: 'pg_{n}',
  })
  const book = makeSampleBook('standard')
  const session = new IrEditorSession(book)
  const sections = session.renderAll({
    mode: 'standard',
    std: { stdWrappers: 'keep', stdPageLang: 'xml:lang', pageAnchorId: 'pg_{n}' },
  })

  const built = packageEpub({
    meta: book.meta,
    sections,
    cover: { path: 'images/cover.png', data: PNG },
    images: [],
    usedClasses: new Map(),
    bodyDecls: {},
    review: [],
    css: 'p {}',
    preRenderedStandard: true,
  })

  const ch = text(built.files.get('OEBPS/chapter01.xhtml')!)
  const ncx = text(built.files.get('OEBPS/toc.ncx')!)

  const langDivCount = ch.match(/<div\b[^>]*\bxml:lang=/g)?.length ?? 0
  assert.equal(langDivCount, 1, 'should not double-wrap <div xml:lang="...">')
  assert.match(ch, /<a id="pg_1"\/>/)
  assert.match(ncx, /<content src="chapter01\.xhtml#pg_1"\/>/)
})

test('packageEpub with preRenderedStandard skips toStandard() even when settings() differs', () => {
  // Default settings have stdHeadings: 'paragraph'; pre-render with stdHeadings: 'headings'
  // to prove packageEpub does not re-run toStandard() when preRenderedStandard is true.
  const book = makeSampleBook('standard')
  const session = new IrEditorSession(book)
  const sections = session.renderAll({
    mode: 'standard',
    std: { stdHeadings: 'headings' },
  })

  const built = packageEpub({
    meta: book.meta,
    sections,
    cover: { path: 'images/cover.png', data: PNG },
    images: [],
    usedClasses: new Map(),
    bodyDecls: {},
    review: [],
    css: 'p {}',
    preRenderedStandard: true,
  })

  const ch = text(built.files.get('OEBPS/chapter01.xhtml')!)
  assert.match(ch, /<h1 id="h-chap1">Chapter One<\/h1>/, 'toStandard() was bypassed so <h1> remained intact')
})

test('editor-state bridge: attachIrBook, activeIrSession, applyIrEditToFiles, undoIrEditToFiles, and resetIrEditing', () => {
  assert.equal(activeIrSession(), undefined)

  const book = makeSampleBook('accessible')
  const initialSession = new IrEditorSession(book)
  const initialSections = initialSession.renderAll({ mode: 'accessible' })
  const built = packageEpub({
    meta: book.meta,
    sections: initialSections,
    cover: { path: 'images/cover.png', data: PNG },
    images: [],
    usedClasses: new Map(),
    bodyDecls: {},
    review: [],
    css: 'p {}',
  })

  // Before attaching, applyIrEditToFiles and undoIrEditToFiles return undefined
  assert.equal(
    applyIrEditToFiles(built.files, 'OEBPS/chapter01.xhtml', 0, { type: 'role', value: 'h2' }, 'Heading 2'),
    undefined,
  )
  assert.equal(undoIrEditToFiles(built.files, 'undo'), undefined)

  const attached = attachIrBook(book, { mode: 'accessible' })
  assert.equal(activeIrSession(), attached)

  // Non-IR action ('font') falls back by returning undefined
  assert.equal(
    applyIrEditToFiles(built.files, 'OEBPS/chapter01.xhtml', 1, { type: 'font', value: 'serif' }, 'Font'),
    undefined,
  )
  // Non-matching path falls back by returning undefined
  assert.equal(
    applyIrEditToFiles(built.files, 'OEBPS/cover.xhtml', 0, { type: 'role', value: 'h2' }, 'Heading 2'),
    undefined,
  )

  // 1. role edit
  const r1 = applyIrEditToFiles(built.files, 'OEBPS/chapter01.xhtml', 0, { type: 'role', value: 'h2' }, 'Heading 2')
  assert.ok(r1)
  assert.equal(r1.nextIndex, 0)
  const chAfterRole = text(r1.files.get('OEBPS/chapter01.xhtml')!)
  assert.match(chAfterRole, /<link href="css\/style\.css" rel="stylesheet" type="text\/css"\/>/)
  assert.match(chAfterRole, /<h2[^>]*aria-level="2"/)

  // 2. rangeStyle edit
  const r2 = applyIrEditToFiles(
    r1.files,
    'OEBPS/chapter01.xhtml',
    1,
    { type: 'rangeStyle', prop: 'italic', start: 0, end: 5 },
    'Italic',
  )
  assert.ok(r2)
  assert.equal(r2.nextIndex, 1)
  assert.match(text(r2.files.get('OEBPS/chapter01.xhtml')!), /<em>First<\/em>/)

  // 3. split + join
  const splitAt = 'First sentence here.'.length
  const r3 = applyIrEditToFiles(r2.files, 'OEBPS/chapter01.xhtml', 1, { type: 'split', offset: splitAt }, 'Split line')
  assert.ok(r3)
  assert.equal(r3.nextIndex, 2)
  assert.equal(attached.book.sections[0].blocks.length, 5)

  const r4 = applyIrEditToFiles(r3.files, 'OEBPS/chapter01.xhtml', 1, { type: 'join' }, 'Join with next')
  assert.ok(r4)
  assert.equal(r4.nextIndex, 1)
  assert.equal(attached.book.sections[0].blocks.length, 4)

  // Undo join -> back to 5 blocks
  const afterUndoJoin = undoIrEditToFiles(r4.files, 'undo')
  assert.ok(afterUndoJoin)
  assert.equal(attached.book.sections[0].blocks.length, 5)

  // Redo join -> back to 4 blocks
  const afterRedoJoin = undoIrEditToFiles(afterUndoJoin, 'redo')
  assert.ok(afterRedoJoin)
  assert.equal(attached.book.sections[0].blocks.length, 4)
  assert.equal(undoIrEditToFiles(afterRedoJoin, 'redo'), undefined)

  // Reset clears active session
  resetIrEditing()
  assert.equal(activeIrSession(), undefined)
  assert.equal(
    applyIrEditToFiles(afterRedoJoin, 'OEBPS/chapter01.xhtml', 0, { type: 'role', value: 'h3' }, 'Heading 3'),
    undefined,
  )
})
