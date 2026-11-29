import './setup.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { bytes, type Files } from '../src/engine/zip.ts'
import { spineOf } from '../src/ui/spine.ts'
import { plainLocation } from '../src/ui/plain-words.ts'

function xhtml(title: string, body: string): Uint8Array {
  return bytes(`<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
  <head><title>${title}</title></head>
  <body>${body}</body>
</html>`)
}

function makeEpub(entries: Record<string, string | Uint8Array>): Files {
  const files: Files = new Map()
  for (const [k, v] of Object.entries(entries)) {
    files.set(k, typeof v === 'string' ? bytes(v) : v)
  }
  return files
}

test('spineOf strips #fragment from nav links and falls back to h1/h2 headings when nav is absent', () => {
  const files = makeEpub({
    'META-INF/container.xml': `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/package.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`,
    'OEBPS/package.opf': `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="ch1" href="ch01.xhtml" media-type="application/xhtml+xml"/>
    <item id="glos" href="glos.xhtml" media-type="application/xhtml+xml"/>
    <item id="ata" href="ata.xhtml" media-type="application/xhtml+xml"/>
    <item id="notes" href="notes.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="ch1"/>
    <itemref idref="glos"/>
    <itemref idref="ata"/>
    <itemref idref="notes"/>
  </spine>
</package>`,
    'OEBPS/nav.xhtml': xhtml(
      'Contents',
      `<nav epub:type="toc"><ol>
        <li><a href="ch01.xhtml#start">The First Chapter</a></li>
        <li><a href="notes.xhtml#endnotes">Endnotes</a></li>
      </ol></nav>`,
    ),
    'OEBPS/ch01.xhtml': xhtml('ch01', '<h1>Ignored Because Nav Wins</h1><p>Text</p>'),
    'OEBPS/glos.xhtml': xhtml('glos', '<h1>Glosario de términos</h1><p>Entries</p>'),
    'OEBPS/ata.xhtml': xhtml('', '<h2>Acerca de la autora</h2><p>Bio</p>'),
    'OEBPS/notes.xhtml': xhtml('notes', '<p>Notes body</p>'),
  })

  const { base, sections } = spineOf(files)
  assert.equal(base, 'OEBPS/')
  const byFile = new Map(sections.map((s) => [s.file, s]))

  assert.equal(byFile.get('ch01.xhtml')?.nav, 'The First Chapter')
  assert.equal(byFile.get('glos.xhtml')?.nav, 'Glosario de términos')
  assert.equal(byFile.get('ata.xhtml')?.nav, 'Acerca de la autora')
  assert.equal(byFile.get('notes.xhtml')?.nav, 'Endnotes')

  assert.equal(plainLocation('OEBPS/glos.xhtml', '210', sections), 'Glosario de términos, page 210')
  assert.equal(plainLocation('OEBPS/ata.xhtml', '248', sections), 'Acerca de la autora, page 248')
})

test('spineOf strips #fragment on glos.xhtml and ata.xhtml nav links', () => {
  const files = makeEpub({
    'META-INF/container.xml': `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`,
    'OEBPS/content.opf': `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="glos" href="glos.xhtml" media-type="application/xhtml+xml"/>
    <item id="ata" href="ata.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="glos"/>
    <itemref idref="ata"/>
  </spine>
</package>`,
    'OEBPS/nav.xhtml': xhtml(
      'Contents',
      `<nav epub:type="toc"><ol>
        <li><a href="glos.xhtml#glossary">Glossary of Key Terms</a></li>
        <li><a href="ata.xhtml#bio">About the Author</a></li>
      </ol></nav>`,
    ),
    'OEBPS/glos.xhtml': xhtml('Glos', '<p>No heading</p>'),
    'OEBPS/ata.xhtml': xhtml('Ata', '<p>No heading</p>'),
  })

  const { sections } = spineOf(files)
  assert.deepEqual(
    sections.map((s) => ({ file: s.file, nav: s.nav })),
    [
      { file: 'glos.xhtml', nav: 'Glossary of Key Terms' },
      { file: 'ata.xhtml', nav: 'About the Author' },
    ],
  )
})

test('CheckFlow passes sections={out.sections} into ReviewBoard', () => {
  const src = readFileSync('src/ui/CheckFlow.tsx', 'utf8')
  assert.match(src, /<ReviewBoard\b[^>]*\bsections=\{out\.sections\}/)
})
