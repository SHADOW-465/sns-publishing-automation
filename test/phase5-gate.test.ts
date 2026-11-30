import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { packageEpub } from '../src/engine/epub/package.ts'
import { claimsCheck } from '../src/engine/check/gate.ts'
import { text } from '../src/engine/zip.ts'

const PNG = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'))
const META = {
  title: 'Test Book', subtitle: '', authors: 'Jane Author', publisher: 'Test Press',
  language: 'en-US', eisbn: '9780306406157', printIsbn: '', rights: '', certifiedBy: '', conformsTo: '',
}

describe('Phase 5 export gate fixes', () => {
  it('A11M-001: lists visual accessMode when pictures exist and omits accessModeSufficient when any picture is undescribed', () => {
    const undescribed = packageEpub({
      meta: META,
      sections: [{ file: 'ch1.xhtml', id: 'ch1', type: 'chapter', nav: 'Ch 1', title: 'Ch 1', body: '<section><h1>Ch 1</h1><p><img alt="" src="images/pg-1.jpg"/></p></section>' }],
      cover: { path: 'images/cover.png', data: PNG },
      images: [{ path: 'images/pg-1.jpg', data: PNG }],
      usedClasses: new Map(), bodyDecls: {}, review: [],
    })
    const opf1 = text(undescribed.files.get('OEBPS/content.opf')!)
    assert.match(opf1, /<meta property="schema:accessMode">textual<\/meta>/)
    assert.match(opf1, /<meta property="schema:accessMode">visual<\/meta>/)
    assert.doesNotMatch(opf1, /schema:accessModeSufficient/)
    assert.deepEqual(claimsCheck(undescribed.files), [])

    const described = packageEpub({
      meta: META,
      sections: [{
        file: 'ch1.xhtml', id: 'ch1', type: 'chapter', nav: 'Ch 1', title: 'Ch 1',
        body: '<section><h1>Ch 1</h1><p><img alt="A diagram" src="images/pg-1.jpg"/><img alt="" role="presentation" src="images/orn.jpg"/></p></section>',
      }],
      cover: { path: 'images/cover.png', data: PNG },
      images: [{ path: 'images/pg-1.jpg', data: PNG }, { path: 'images/orn.jpg', data: PNG }],
      usedClasses: new Map(), bodyDecls: {}, review: [],
    })
    const opf2 = text(described.files.get('OEBPS/content.opf')!)
    assert.match(opf2, /<meta property="schema:accessMode">visual<\/meta>/)
    assert.match(opf2, /<meta property="schema:accessModeSufficient">textual<\/meta>/)
    assert.match(opf2, /<meta property="schema:accessModeSufficient">textual,visual<\/meta>/)
    assert.deepEqual(claimsCheck(described.files), [])
  })
})
