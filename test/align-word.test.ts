// Word → EPUB: a picture anchored between two halves of a sentence comes after the paragraph, which stays whole
// (FIX_PROPOSAL_ALIGNMENT, group 6). Synthetic document only.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { zipSync, strToU8 } from 'fflate'
import { text } from '../src/engine/zip.ts'
import { readWordBook } from '../src/engine/wordepub/read.ts'
import { buildWordEpub } from '../src/engine/wordepub/build.ts'

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 0x64, 0, 0, 0, 0x50, 8, 2, 0, 0, 0, 0, 0, 0, 0])
const p = (inner: string, pPr = '') => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ''}${inner}</w:p>`
const run = (t: string) => `<w:r><w:t xml:space="preserve">${t}</w:t></w:r>`
const pic = `<w:r><w:drawing><a:blip r:embed="rId5" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="${R}"/></w:drawing></w:r>`

test('a picture between the two halves of a sentence is placed after the paragraph, which stays one <p>', () => {
  const body = `<?xml version="1.0"?>
<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>
  ${p(run('Chapter One'), '<w:pStyle w:val="Heading1"/>')}
  ${p(run('The helicopters came in low over the trees and the men in the'))}
  ${p(pic)}
  ${p(run('clearing ran for cover before the first rounds landed.'))}
  ${p(run('Nobody spoke until the noise had gone.'))}
  ${p(pic)}
  ${p(run('After that the night was quiet.'))}
</w:body></w:document>`
  const styles = `<?xml version="1.0"?><w:styles xmlns:w="${W}"><w:style w:styleId="Heading1"><w:name w:val="heading 1"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style></w:styles>`
  const rels = `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/foto.png"/></Relationships>`
  const book = readWordBook(zipSync({ 'word/document.xml': strToU8(body), 'word/styles.xml': strToU8(styles), 'word/_rels/document.xml.rels': strToU8(rels), 'word/media/foto.png': png }))
  const built = buildWordEpub(book, {
    meta: { title: 'T', subtitle: '', authors: 'A', publisher: 'P', language: 'en-GB', eisbn: '9780306406157', printIsbn: '', rights: '', certifiedBy: '', conformsTo: '' },
    cover: { name: 'cover.png', data: png },
  })
  const ch = built.sections.find((s) => s.type === 'chapter')!
  const html = text(built.files.get('OEBPS/' + ch.file)!)
  const order = [...html.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>|<figure\b/g)].map((m) => (m[0].startsWith('<figure') ? 'FIGURE' : m[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()))
  assert.deepEqual(order, [
    'The helicopters came in low over the trees and the men in the clearing ran for cover before the first rounds landed.',
    'FIGURE',
    'Nobody spoke until the noise had gone.',
    'FIGURE',
    'After that the night was quiet.',
  ])
})
