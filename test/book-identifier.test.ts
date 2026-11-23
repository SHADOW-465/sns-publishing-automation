import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { bookUid, epubFileName } from '../src/engine/epub/package.ts'
import { rulesFor, transformImprint } from '../src/engine/epub/imprint.ts'

test('a valid e-book ISBN is the identifier and the file name', () => {
  assert.equal(bookUid({ eisbn: '978-0-306-40615-7', title: 'X' }), 'urn:isbn:9780306406157')
  assert.equal(epubFileName({ eisbn: '978-0-306-40615-7', title: 'X' }), '9780306406157.epub')
})

test('no or invalid ISBN: a title-derived uuid and a marked NO-ISBN file name, never an ISBN', () => {
  const a = bookUid({ title: 'Dinámicas contemporáneas' })
  assert.match(a, /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/)
  assert.equal(a, bookUid({ title: 'Dinámicas contemporáneas' }))
  assert.notEqual(a, bookUid({ title: '1066 Churches' }))
  assert.match(bookUid({ eisbn: '979-13-88228-26-0', title: 'Y' }), /^urn:uuid:/)
  assert.equal(epubFileName({ title: 'Dinámicas contemporáneas / vol. 1' }), 'NO-ISBN_Dinamicas-contemporaneas-vol-1.epub')
  assert.equal(epubFileName({}), 'NO-ISBN_book.epub')
})

test('sharp s and ligature letters are transliterated in the file name, not dropped', () => {
  assert.equal(epubFileName({ title: 'Das Vergr\u00f6\u00dferungsglas' }), 'NO-ISBN_Das-Vergrosserungsglas.epub')
  assert.equal(epubFileName({ title: 'STRA\u1e9eE \u00c6r\u00f8' }), 'NO-ISBN_STRASSE-AEro.epub')
})

test('CLI proof runners do not default to a dummy test ISBN and blank eisbn prints no 0000 ISBN', () => {
  const dir = import.meta.dirname
  const runPdf = readFileSync(join(dir, 'run-pdf.ts'), 'utf8')
  assert.doesNotMatch(runPdf, /9780000000002/, 'run-pdf.ts must not default to dummy test ISBN')
  const runWord = readFileSync(join(dir, 'run-word.ts'), 'utf8')
  assert.doesNotMatch(runWord, /9780000000002/, 'run-word.ts must not default to dummy test ISBN')
  const res = transformImprint([{ text: 'Example Press', html: 'Example Press', gap: false }], {
    eisbn: '',
    rules: rulesFor('en'),
    author: 'A. Author',
    year: '2026',
    esc: (s) => s,
  })
  assert.ok(!res.paras.some((l) => /0000/.test(l.html)), 'blank eisbn writes no 0000 ISBN')
})
