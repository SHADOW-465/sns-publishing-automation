// One-click fix helpers. Synthetic pages only: no book file is read or written.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { bytes, text, unzip } from '../src/engine/zip.ts'
import { joinSplitWordInHtml, patchEpubFiles, repackEpub, stripSoftHyphensInHtml, validateEisbnInput } from '../src/ui/fix-actions.ts'

const read = (file: string) => readFileSync(join(import.meta.dirname, '..', file), 'utf8')

test('joinSplitWordInHtml joins a line-end split and leaves compounds and tags', () => {
  const html = '<p class="well-known" data-x="posses- sion">posses- sion is well-known</p>'
  const got = joinSplitWordInHtml(html, 'posses- sion')
  assert.equal(got.joined, 'possession')
  assert.equal(got.count, 1)
  assert.equal(got.html, '<p class="well-known" data-x="posses- sion">possession is well-known</p>')
})

test('stripSoftHyphensInHtml removes every hidden dash in the text and reports the count', () => {
  const shy = '\u00AD'
  const html = `<p title="a${shy}b">go${shy}bierno ${shy}x${shy}</p>`
  const got = stripSoftHyphensInHtml(html)
  assert.equal(got.removed, 3)
  assert.equal(got.html, `<p title="a${shy}b">gobierno x</p>`)
  assert.equal(got.html.includes(shy), true)
})

test('patchEpubFiles returns a new map and leaves the original untouched', () => {
  const files = new Map([['OEBPS/c.xhtml', bytes('<p>a</p>')]])
  const next = patchEpubFiles(files, 'OEBPS/', 'c.xhtml', (html) => html.replace('a', 'b'))
  assert.notEqual(next, files)
  assert.equal(text(files.get('OEBPS/c.xhtml')!), '<p>a</p>')
  assert.equal(text(next.get('OEBPS/c.xhtml')!), '<p>b</p>')
  const again = patchEpubFiles(files, 'OEBPS/', 'missing.xhtml', (html) => html + 'x')
  assert.equal(again.get('OEBPS/c.xhtml'), files.get('OEBPS/c.xhtml'))
  const packed = repackEpub(next)
  const back = unzip(packed)
  assert.equal(text(back.get('mimetype')!), 'application/epub+zip')
  assert.equal(text(back.get('OEBPS/c.xhtml')!), '<p>b</p>')
})

test('validateEisbnInput accepts a real 13-digit ISBN and rejects a bad check digit', () => {
  assert.deepEqual(validateEisbnInput('978-0-306-40615-7'), { valid: true })
  const bad = validateEisbnInput('978-0-306-40615-0')
  assert.equal(bad.valid, false)
  assert.match(bad.message ?? '', /13-digit/)
})

test('step 2 cards offer a fix on every route', () => {
  const list = read('src/ui/FixList.tsx')
  assert.match(list, /Join to "/)
  assert.match(list, /Remove hidden dashes/)
  assert.match(list, /Make Chapter title/)
  assert.match(list, /Decoration \(skip\)/)
  assert.match(list, /Skip \/ Keep as is/)
  assert.match(list, />Save</)
  assert.doesNotMatch(list, /disabled=/)
  for (const file of ['src/ui/IndesignFlow.tsx', 'src/ui/PdfFlow.tsx', 'src/ui/PdfUaFlow.tsx']) {
    const code = read(file)
    assert.match(code, /onFixAction=/, file)
    assert.match(code, /ignoredIds/, file)
    assert.match(code, /Edit all book details/, file)
    assert.match(code, /All pictures/, file)
  }
  assert.match(read('src/ui/fix-actions.ts'), /zipFiles/)
})
