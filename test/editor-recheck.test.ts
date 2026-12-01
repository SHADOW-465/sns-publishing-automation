import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { packageEpub, type ReviewItem, type Section } from '../src/engine/epub/package.ts'
import { zipEpub } from '../src/engine/zip.ts'
import { EditorSession } from '../src/engine/editor/session.ts'
import { lockFor, resetEditing } from '../src/engine/editor/state.ts'
import { recheckBook, type A11yOutcome } from '../src/ui/recheck.ts'
import { DEFAULT_SETTINGS, setSettings } from '../src/engine/settings.ts'
import { PNG } from './fixtures/indesign-export.ts'

afterEach(() => { setSettings(DEFAULT_SETTINGS); resetEditing() })

const sec = (file: string, nav: string, n: number): Section => ({
  file, id: file.replace('.xhtml', ''), type: 'chapter', nav, title: nav,
  body: `<section aria-labelledby="h-${n}" epub:type="chapter" role="doc-chapter">\n<span aria-label="page ${n}" epub:type="pagebreak" id="page-${n}" role="doc-pagebreak" title="page ${n}"/><h2 id="h-${n}">${nav}</h2><p>Ein Absatz Text für ${nav}, lang genug um zu zählen.</p>\n</section>`,
})
const meta = { title: 'Das Feld', subtitle: '', authors: 'Ana Autorin', publisher: 'Verlag Test', language: 'de', eisbn: '978-0-306-40615-7', printIsbn: '978-1-86197-271-2', rights: '', certifiedBy: '', conformsTo: '' }
const make = () => {
  const review: ReviewItem[] = []
  const r = packageEpub({ meta, sections: [sec('chapter01.xhtml', 'Eins', 1), sec('chapter02.xhtml', 'Zwei', 2)], cover: { path: 'images/cover.png', data: PNG }, images: [], usedClasses: new Map(), bodyDecls: {}, review, css: 'p{}' })
  return { files: r.files, review }
}
const okEc = async () => ({ errors: [], warnings: [] })
const okA11y = async (): Promise<A11yOutcome> => ({ errors: [], warnings: [], by: 'axe-core' })
const PAGE = 'OEBPS/chapter01.xhtml'

test('after a layout edit the whole gate runs again on the edited file, with progress', async () => {
  const { files, review } = make()
  const s = new EditorSession(files)
  s.apply(PAGE, 1, { type: 'align', value: 'center' }, 'Centre')
  s.apply(PAGE, 1, { type: 'split', offset: 10 }, 'Split')
  s.apply(PAGE, 0, { type: 'role', value: 'h3' }, 'Heading 3')
  const seen: string[] = []
  const epubs: Uint8Array[] = []
  const edited = zipEpub(s.files)
  const r = await recheckBook({ files: s.files, epub: edited, source: {}, review }, {
    epubcheck: async (e) => (epubs.push(e), okEc()),
    accessibility: async (e) => (epubs.push(e), okA11y()),
  }, (title, done, total) => seen.push(`${title} ${done}/${total}`))
  assert.deepEqual(seen, ['Checking the e-book 1/3', 'Running EPUBCheck 2/3', 'Checking accessibility 3/3'])
  assert.equal(epubs.length, 2)
  assert.ok(epubs.every((e) => e === edited), 'both validators got the edited book, not the old one')
  assert.equal(r.gate.blocked, false, 'a layout-only edit that keeps the book valid does not block')
  assert.deepEqual(lockFor(s.files), { ok: true }, 'words unchanged: the text lock passes too')
})

test('a validity or accessibility problem after an edit lands in the gate, to be explained, not a dead button', async () => {
  const { files, review } = make()
  const s = new EditorSession(files)
  s.apply(PAGE, 1, { type: 'role', value: 'h4' }, 'Heading 4')
  const epub = zipEpub(s.files)
  const bad = await recheckBook({ files: s.files, epub, source: {}, review }, {
    epubcheck: async () => ({ errors: ['ERROR(RSC-005): chapter01.xhtml(3,1): element "x" not allowed here'], warnings: [] }),
    accessibility: async () => ({ errors: ['Heading levels skip from h2 to h4'], warnings: [], by: 'axe-core' }),
  })
  assert.equal(bad.gate.blocked, true)
  const msgs = bad.gate.fixes.map((f) => f.msg).join('\n')
  assert.match(msgs, /RSC-005/)
  assert.match(msgs, /Heading levels skip/)
  // cancelled by a newer edit: the check callback throws and nothing is returned
  await assert.rejects(recheckBook({ files: s.files, epub, source: {}, review }, { epubcheck: okEc, accessibility: okA11y }, undefined, () => { throw new Error('superseded') }), /superseded/)
})

test('both flows route every layout edit through the recheck and never grey the download', () => {
  for (const f of ['PdfFlow', 'IndesignFlow']) {
    const src = readFileSync(new URL(`../src/ui/${f}.tsx`, import.meta.url), 'utf8')
    assert.match(src, /const onLayoutEdit = \(files: Map<string, Uint8Array>\) =>/, f)
    assert.match(src, /<ReviewBoard onFilesChange=\{onLayoutEdit\}/, f)
    assert.match(src, /recheckBook\(\{ files, epub, source:/, f)
    assert.match(src, /run\('Checking the edited e-book…'/, f + ': a job with progress')
    assert.match(src, /setGate\(r\.gate\)/, f)
    assert.match(src, /<GatedDownload textLock=\{\(\) => lockFor\(result\.files\)\}/, f + ': the word lock still guards the download')
  }
  const g = readFileSync(new URL('../src/ui/GatedDownload.tsx', import.meta.url), 'utf8')
  assert.match(g, /disabled=\{busy\}/, 'only a running job greys the button')
  assert.doesNotMatch(g, /disabled=\{(?!busy\})/)
})
