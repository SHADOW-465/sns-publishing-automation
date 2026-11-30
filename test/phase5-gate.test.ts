import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import { packageEpub } from '../src/engine/epub/package.ts'
import { claimsCheck } from '../src/engine/check/gate.ts'
import { checkEpubBytes } from '../src/engine/check/epub.ts'
import { conformance } from '../src/engine/check/conform.ts'
import { DEFAULT_SETTINGS, setSettings } from '../src/engine/settings.ts'
import { analyzePdf } from '../src/engine/pdfepub/analyze.ts'
import { buildPdfEpub } from '../src/engine/pdfepub/build.ts'
import { rulesFor } from '../src/engine/epub/imprint.ts'
import { nodeRaster } from './raster-node.ts'
import { bytes, text } from '../src/engine/zip.ts'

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

  it('NAV-02: PDF route defaults to showing toc_pg with page-list and obeys explicit strip', async () => {
    const doc = await PDFDocument.create()
    const reg = await doc.embedFont(StandardFonts.TimesRoman)
    const bold = await doc.embedFont(StandardFonts.TimesRomanBold)
    const ital = await doc.embedFont(StandardFonts.TimesRomanItalic)
    const W = 400
    const H = 600
    const drawC = (p: ReturnType<typeof doc.addPage>, t: string, y: number, size: number, font: typeof reg) => {
      const w = font.widthOfTextAtSize(t, size)
      p.drawText(t, { x: (W - w) / 2, y, size, font })
    }
    const p1 = doc.addPage([W, H])
    drawC(p1, 'Herbal Notes', 420, 22, bold)
    drawC(p1, 'Jane Author', 370, 12, reg)
    const p2 = doc.addPage([W, H])
    drawC(p2, 'Contents', 520, 22, reg)
    drawC(p2, 'Introduction 1', 470, 12, bold)
    drawC(p2, 'Immune Nation', 454, 10, ital)
    drawC(p2, '1', 428, 12, bold)
    drawC(p2, 'Inflammation 2', 412, 12, bold)
    drawC(p2, '2', 382, 12, bold)
    drawC(p2, 'Keeping the Balance 3', 366, 12, bold)
    drawC(p2, 'Bibliography 4', 330, 12, bold)
    const bodyPara = 'The body maintains balance through many interconnected systems and careful regulation of every tissue.'
    const addSec = (folio: string, num: string | null, title: string) => {
      const p = doc.addPage([W, H])
      if (num) drawC(p, num, 520, 18, bold)
      drawC(p, title, num ? 495 : 510, 18, bold)
      for (let i = 0; i < 6; i++) p.drawText(bodyPara, { x: 50, y: 440 - i * 16, size: 10, font: reg })
      drawC(p, folio, 30, 10, reg)
    }
    addSec('1', null, 'Introduction')
    addSec('2', '1', 'Inflammation')
    addSec('3', '2', 'Keeping the Balance')
    addSec('4', null, 'Bibliography')
    const book = await analyzePdf(pdfjs, new Uint8Array(await doc.save()), nodeRaster, {}, undefined, { splitSpreads: true })
    try {
      setSettings({})
      const shown = await buildPdfEpub(book, { styles: book.styles, meta: { ...book.meta, ...META }, rules: rulesFor('en'), cover: { name: 'cover.png', data: PNG } }, nodeRaster)
      const tocShown = text(shown.files.get('OEBPS/toc.xhtml')!)
      const navShown = text(shown.files.get('OEBPS/nav.xhtml')!)
      assert.match(tocShown, /class="toc_pg"/)
      assert.match(navShown, /epub:type="page-list"/)
      assert.deepEqual(conformance(shown.files, { ...DEFAULT_SETTINGS }).filter((m) => m.startsWith('NAV-02')), [])
      assert.deepEqual(conformance(shown.files, { ...DEFAULT_SETTINGS, tocPageNumbers: 'show' }).filter((m) => m.startsWith('NAV-02')), [])
      assert.ok(conformance(shown.files, { ...DEFAULT_SETTINGS, tocPageNumbers: 'strip' }).some((m) => m.startsWith('NAV-02')))
      // without a page-list in nav.xhtml, toc_pg is flagged
      const noPageList = new Map(shown.files)
      noPageList.set('OEBPS/nav.xhtml', bytes(navShown.replace(/<nav[^>]*epub:type="page-list"[\s\S]*?<\/nav>/, '')))
      assert.ok(conformance(noPageList, { ...DEFAULT_SETTINGS }).some((m) => /page-list/.test(m)))

      setSettings({ tocPageNumbers: 'strip' })
      const stripped = await buildPdfEpub(book, { styles: book.styles, meta: { ...book.meta, ...META }, rules: rulesFor('en'), cover: { name: 'cover.png', data: PNG } }, nodeRaster)
      const tocStripped = text(stripped.files.get('OEBPS/toc.xhtml')!)
      assert.doesNotMatch(tocStripped, /class="toc_pg"/)
      assert.match(tocStripped, /class="toc_c"/)
      assert.deepEqual(conformance(stripped.files, { ...DEFAULT_SETTINGS, tocPageNumbers: 'strip' }).filter((m) => m.startsWith('NAV-02')), [])
    } finally {
      setSettings({})
    }
  })

  it('A11Y-01: missing picture descriptions warn by default without blocking and keep warning text', () => {
    assert.equal(DEFAULT_SETTINGS.altRequired, 'warn')
    try {
      setSettings({})
      const built = packageEpub({
        meta: META,
        sections: [{ file: 'ch1.xhtml', id: 'ch1', type: 'chapter', nav: 'Ch 1', title: 'Ch 1', body: '<section><h1>Ch 1</h1><p><img alt="" src="images/pg-1.jpg"/></p></section>' }],
        cover: { path: 'images/cover.png', data: PNG },
        images: [{ path: 'images/pg-1.jpg', data: PNG }],
        usedClasses: new Map(), bodyDecls: {}, review: [],
      })
      const report = checkEpubBytes(built.epub)
      const allFindings = report.groups.flatMap((g) => g.findings)
      assert.deepEqual(allFindings.filter((f) => f.level === 'error'), [])
      const findings = allFindings.filter((f) => /has no description/.test(f.msg))
      assert.equal(findings.length, 1)
      assert.equal(findings[0].level, 'warn')
      assert.match(findings[0].msg, /Picture images\/pg-1\.png has no description\. Describe it, or mark it as decorative\./)
      assert.ok(allFindings.some((f) => f.level === 'warn' && /accessModeSufficient/.test(f.msg)))
    } finally {
      setSettings({})
    }
  })
})
