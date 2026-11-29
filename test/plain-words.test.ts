import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { plainError, plainLocation, plainMessage, plainRoleLabel, splitTechCode } from '../src/ui/plain-words.ts'

test('plainRoleLabel maps heading and style codes to everyday words', () => {
  for (const role of ['H1', 'h1', 'book-title']) assert.equal(plainRoleLabel(role), 'Book title')
  for (const role of ['H2', 'h2', 'chapter', 'chapter-title', 'title']) assert.equal(plainRoleLabel(role), 'Chapter title')
  for (const role of ['H3', 'H4', 'H5', 'H6', 'h3', 'h4', 'h5', 'h6', 'subhead', 'subhead2']) assert.equal(plainRoleLabel(role), 'Sub-heading')
  for (const role of ['P', 'p', 'body', 'text']) assert.equal(plainRoleLabel(role), 'Normal text')
  for (const role of ['Artifact', 'drop']) assert.equal(plainRoleLabel(role), 'Decoration (skip)')
  for (const role of ['Caption', 'caption']) assert.equal(plainRoleLabel(role), 'Picture caption')
  assert.equal(plainRoleLabel('Note'), 'Footnote')
  assert.equal(plainRoleLabel('Figure'), 'Figure')
})

test('plainMessage replaces jargon and keeps quoted book text and rule codes', () => {
  assert.equal(plainMessage('a soft hyphen and 3 soft hyphens and U+00AD'), 'a hidden dash and 3 hidden dashes and hidden dash')
  assert.equal(plainMessage('Add alt text. The alt attribute is empty. missingAlt.'), 'Add picture words. The picture words is empty. picture words.')
  assert.equal(plainMessage('Mark the artifact. Two artifacts.'), 'Mark the decoration (skip). Two decoration (skip).')
  assert.equal(plainMessage('hide from the reading order'), 'decoration (skip)')
  assert.equal(plainMessage('The NAV and the NCX and the navigation menu and the landmarks'), 'The Table of contents and the Table of contents and the Table of contents and the Table of contents')
  assert.equal(plainMessage('Check the spine'), 'Check the reading order')
  assert.equal(plainMessage('Use H1, H2 and H3'), 'Use Book title, Chapter title and Sub-heading')
  assert.equal(plainMessage('Also h4 h5 h6'), 'Also Sub-heading Sub-heading Sub-heading')
  assert.equal(plainMessage('role="heading" aria-level="2"'), 'heading label')
  assert.equal(plainMessage('aria-level="3"'), 'heading label')
  assert.equal(plainMessage('NAV-008 stays next to the NAV'), 'NAV-008 stays next to the Table of contents')
  const quoted = 'The printed line is “soft hyphen H1 spine”.'
  assert.ok(plainMessage(quoted).includes('“soft hyphen H1 spine”'))
  assert.equal(plainMessage('Kept "alt text" in the quote, fix alt text outside'), 'Kept "alt text" in the quote, fix picture words outside')
})

test('splitTechCode lifts rule codes out of the message', () => {
  assert.deepEqual(splitTechCode('NAV-008: Contents entry is not a link'), { text: 'Contents entry is not a link', code: 'NAV-008' })
  assert.deepEqual(splitTechCode('Small caps (TXT-007) in this file'), { text: 'Small caps in this file', code: 'TXT-007' })
  assert.equal(splitTechCode('PFG-001 picture has no description').code, 'PFG-001')
  assert.equal(splitTechCode('PHD-002 heading level skipped').code, 'PHD-002')
  assert.deepEqual(splitTechCode('DOC-01: the title is missing'), { text: 'the title is missing', code: 'DOC-01' })
  assert.equal(splitTechCode('VAL-001 EPUBCheck failed').code, 'VAL-001')
  assert.deepEqual(splitTechCode('PDF/UA Matterhorn 11-001: /Lang missing in document catalog.'), {
    text: '/Lang missing in document catalog.',
    code: 'PDF/UA Matterhorn 11-001',
  })
  assert.deepEqual(splitTechCode('Nothing technical here'), { text: 'Nothing technical here' })
  assert.deepEqual(splitTechCode('E-book ISBN "978" is not a valid ISBN-13.'), {
    text: 'E-book ISBN "978" is not a valid ISBN-13.',
  })
  for (const id of ['ISBN-13', 'ISBN-10', 'UTF-8', 'PDF-1', 'PDF-2', 'WCAG-2']) {
    assert.deepEqual(splitTechCode(`Uses ${id} format.`), { text: `Uses ${id} format.` })
  }
})

test('plainLocation names the chapter, the part of the book, or the page', () => {
  assert.equal(plainLocation('OEBPS/chapter01.xhtml', '12'), 'Chapter 1, page 12')
  assert.equal(plainLocation('OEBPS/title.xhtml'), 'Title page')
  assert.equal(plainLocation('copyright.xhtml'), 'Copyright')
  assert.equal(plainLocation('toc.xhtml'), 'Contents')
  assert.equal(plainLocation('nav.xhtml'), 'Table of contents')
  assert.equal(plainLocation('index.xhtml', '200'), 'Index, page 200')
  assert.equal(plainLocation('notes.xhtml'), 'Notes')
  assert.equal(plainLocation('bibliography.xhtml'), 'Bibliography')
  assert.equal(plainLocation('cover.xhtml'), 'Cover')
  assert.equal(plainLocation(undefined, '12'), 'Page 12')
  assert.equal(plainLocation('OEBPS/chapter02.xhtml', '30', [{ file: 'chapter02.xhtml', nav: 'The Greek Map', type: 'chapter' }]), 'The Greek Map, page 30')
  assert.equal(plainLocation('chapter03.xhtml', '4', [{ file: 'OEBPS/chapter03.xhtml', type: 'chapter' }]), 'Chapter 3, page 4')
  assert.equal(plainLocation('glos.xhtml'), 'Glossary')
  assert.equal(plainLocation('glosario.xhtml'), 'Glossary')
  assert.equal(plainLocation('ata.xhtml', '248'), 'About the author, page 248')
  assert.equal(plainLocation('about-author.xhtml'), 'About the author')
  assert.equal(plainLocation('about_author.xhtml'), 'About the author')
  assert.equal(plainLocation('bio.xhtml'), 'About the author')
  assert.equal(plainLocation('ded.xhtml'), 'Dedication')
  assert.equal(plainLocation('epi.xhtml'), 'Epigraph')
  assert.equal(plainLocation('pref.xhtml'), 'Preface')
  assert.equal(plainLocation('intro.xhtml'), 'Introduction')
  assert.equal(plainLocation('ack.xhtml'), 'Acknowledgements')
  assert.equal(plainLocation('app.xhtml'), 'Appendix')
  assert.equal(plainLocation('app01.xhtml'), 'Appendix 1')
  assert.equal(plainLocation('col.xhtml'), 'Colophon')
  assert.equal(plainLocation('half.xhtml'), 'Half title')
  assert.equal(plainLocation('fm.xhtml'), 'Front pages')
  assert.equal(plainLocation('bm.xhtml'), 'Back pages')
  assert.equal(plainLocation('part02.xhtml', '45'), 'Part 2, page 45')
  assert.equal(plainLocation('ch04.xhtml', '10'), 'Chapter 4, page 10')
  assert.equal(
    plainLocation('ata.xhtml', '248', [{ file: 'ata.xhtml', nav: 'Acerca de la autora' }]),
    'Acerca de la autora, page 248',
  )
})

test('plainError tells the person what to do next', () => {
  assert.equal(
    plainError('Not an EPUB export: META-INF/container.xml is missing.'),
    'This file is not an InDesign e-book export. Choose the .epub or .zip exported from InDesign.',
  )
  assert.equal(
    plainError('Package document (OPF) not found in the export.'),
    'This e-book file looks incomplete or damaged. Export it again and retry.',
  )
  assert.equal(plainError('request failed (500)'), 'The server could not finish that request. Please try again.')
  assert.equal(
    plainError('request failed (500)', 'Saving…'),
    'Saving: The server could not finish that request. Please try again.',
  )
  assert.match(plainError('boom', 'Reading the Word manuscript'), /^Reading the Word manuscript: boom\./)
})

test('the three flows share plain labels and PdfFlow no longer says stopped', () => {
  const pdf = readFileSync('src/ui/PdfFlow.tsx', 'utf8')
  const ua = readFileSync('src/ui/PdfUaFlow.tsx', 'utf8')
  const id = readFileSync('src/ui/IndesignFlow.tsx', 'utf8')
  assert.equal(pdf.includes(' stopped:'), false)
  assert.match(pdf, /plainError\(/)
  assert.match(pdf, /<span>Picture words<\/span>/)
  assert.match(ua, /<h2>Book details<\/h2>/)
  assert.match(ua, /E-book ISBN/)
  assert.match(ua, /<h2>Pictures<\/h2>/)
  assert.match(ua, /<span>Picture words<\/span>/)
  assert.match(ua, /Decoration \(skip\)/)
  assert.match(ua, /<h2>Check and download<\/h2>/)
  assert.equal(ua.includes('Document details'), false)
  assert.equal(ua.includes('Pictures (alt text)'), false)
  assert.equal(ua.includes('PAC checker'), false)
  assert.equal(ua.includes('PDF/UA needs'), false)
  assert.equal(ua.includes('PAC (PDF Accessibility Checker)'), false)
  assert.match(id, /<span>Picture words<\/span>/)
  assert.match(id, /Decoration \(skip\)/)
  assert.equal(id.includes('Decorative only'), false)
})
