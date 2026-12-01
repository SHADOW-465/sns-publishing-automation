// Fonts of a print PDF: the PDF's own names first, a free fallback after them, the generic family last; real fonts a client supplies.
import { test, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import { text } from '../src/engine/zip.ts'
import { analyzePdf } from '../src/engine/pdfepub/analyze.ts'
import { buildPdfEpub } from '../src/engine/pdfepub/build.ts'
import { rulesFor } from '../src/engine/epub/imprint.ts'
import { chooseFont, fontFacts, fontStack, resetFontUse } from '../src/engine/fonts/substitutes.ts'
import { fontPackage, fontsSection } from '../src/engine/fonts/embed.ts'
import { DEFAULT_SETTINGS, setSettings, settings } from '../src/engine/settings.ts'
import { nodeRaster } from './raster-node.ts'

const before = settings()
beforeEach(() => resetFontUse())
afterEach(() => setSettings(before))

test('classification from names and flags', () => {
  const g = fontFacts('ABCDEF+GaramondPremrPro-Bold')
  assert.deepEqual([g.psFamily, g.family, g.category, g.weight, g.italic, g.embeddable], ['GaramondPremrPro', 'Garamond Premier Pro', 'serif', 700, false, false])
  const gill = fontFacts('GillSansMTPro-BoldItalic')
  assert.deepEqual([gill.family, gill.category, gill.weight, gill.italic], ['Gill Sans MT Pro', 'sans', 700, true])
  assert.equal(fontFacts('AngieSansStd-Demi').category, 'sans')
  assert.equal(fontFacts('AngieSansStd-Demi').weight, 600)
  assert.equal(fontFacts('Courier').category, 'mono')
  assert.equal(fontFacts('Zapfino').category, 'script')
  // an unknown name takes the PDF's own flags
  assert.equal(fontFacts('Xyzzy', { mono: true }).category, 'mono')
  assert.equal(fontFacts('Xyzzy', { serif: false }).category, 'sans')
  assert.equal(fontFacts('Xyzzy', { bold: true }).weight, 700)
})

test('table match, classification fallback, generic only', () => {
  assert.equal(chooseFont('GaramondPremrPro').fallback?.family, 'EB Garamond')
  assert.equal(chooseFont('GaramondPremrPro').by, 'table')
  assert.equal(chooseFont('GillSansMTPro-Bold').fallback?.family, 'Cabin')
  assert.equal(chooseFont('AngieSansStd-Demi').fallback?.family, 'Alegreya Sans')
  const unknownSerif = chooseFont('SabonLTStd-Roman')
  assert.deepEqual([unknownSerif.by, unknownSerif.fallback?.family], ['classification', 'EB Garamond'])
  const arial = chooseFont('Arial-BoldMT')
  assert.deepEqual([arial.fallback, arial.generic], [undefined, 'sans-serif'])
})

test('the PDF name comes first in the stack, then the fallback, then the generic family', () => {
  assert.equal(fontStack('AngieSansStd-Demi'), '"Angie Sans Std", "AngieSansStd", "Alegreya Sans", sans-serif')
  assert.equal(fontStack('ABCDEF+GaramondPremrPro'), '"Garamond Premier Pro", "GaramondPremrPro", "EB Garamond", serif')
  assert.equal(fontStack('Courier'), '"Courier", monospace')
})

test('fontMap overrides the table, fontSubstitution off leaves the generic family', () => {
  setSettings({ ...before, fontMap: { GaramondPremrPro: 'Cabin', '/^Sabon/': 'Alegreya Sans' } })
  assert.equal(chooseFont('GaramondPremrPro-Italic').fallback?.family, 'Cabin')
  assert.equal(chooseFont('SabonLTStd-Roman').by, 'fontMap')
  setSettings({ ...before, fontSubstitution: 'off' })
  assert.equal(fontStack('GaramondPremrPro'), '"Garamond Premier Pro", "GaramondPremrPro", serif')
})

test('a fallback a book uses is embedded in every style with its licence', async () => {
  fontStack('GaramondPremrPro')
  const p = await fontPackage()
  assert.deepEqual(p.files.map((f) => f.path).sort(), ['fonts/EBGaramond-OFL.txt', 'fonts/EBGaramond-bold.woff2', 'fonts/EBGaramond-bolditalic.woff2', 'fonts/EBGaramond-italic.woff2', 'fonts/EBGaramond-regular.woff2'])
  assert.ok(p.files.filter((f) => f.path.endsWith('.woff2')).every((f) => f.mime === 'font/woff2' && String.fromCharCode(...f.data.slice(0, 4)) === 'wOF2'))
  assert.equal((p.css.match(/@font-face/g) ?? []).length, 4)
  assert.match(p.css, /font-family: "EB Garamond"; font-weight: 700; font-style: italic;/)
  assert.match(fontsSection(p.rows), /GaramondPremrPro:\*\* uses PDF name first; fallback EB Garamond \(OFL\)/)
  // a book that uses no fallback embeds none
  resetFontUse()
  fontStack('Courier')
  assert.equal((await fontPackage()).files.length, 0)
})

const dummy = (tag: string) => Uint8Array.from([...Buffer.from(tag), 0, 1, 2, 3])

test('fontFiles: the client’s real font is embedded under the PDF’s own family name', async () => {
  setSettings({ ...before, fontFiles: { 'Angie Sans Std': { regular: dummy('wOF2'), bold: dummy('OTTO') } } })
  fontStack('AngieSansStd-Demi')
  const p = await fontPackage()
  assert.deepEqual(p.files.filter((f) => /AngieSans/.test(f.path)).map((f) => [f.path, f.mime]).sort(), [['fonts/AngieSansStd-bold.otf', 'font/otf'], ['fonts/AngieSansStd-regular.woff2', 'font/woff2']])
  assert.match(p.css, /font-family: "Angie Sans Std"; font-weight: 400; font-style: normal; src: url\('\.\.\/fonts\/AngieSansStd-regular\.woff2'\) format\('woff2'\)/)
  assert.match(p.css, /font-family: "AngieSansStd"; font-weight: 700/)
  assert.match(fontsSection(p.rows), /AngieSansStd-Demi:\*\* real font embedded \(client supplied\)/)
})

test('a built EPUB lists the fonts in the manifest and has the @font-face rules', async () => {
  const doc = await PDFDocument.create()
  const font = await doc.embedFont(StandardFonts.Helvetica)
  const p = doc.addPage([400, 600])
  for (let i = 0; i < 30; i++) p.drawText('the quick brown fox jumps over the lazy dog and rests', { x: 50, y: 540 - i * 14, size: 10, font })
  const pdf = new Uint8Array(await doc.save())
  setSettings({ ...before, fontFiles: { Helvetica: { regular: dummy('wOF2') } } })
  const b = await analyzePdf(pdfjs, pdf, nodeRaster, {}, undefined, { splitSpreads: true })
  const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'))
  const r = await buildPdfEpub(b, { styles: b.styles, meta: { ...b.meta, title: 'Fonts' }, rules: rulesFor('en'), cover: { name: 'cover.png', data: png } }, nodeRaster)
  const opf = text(r.files.get('OEBPS/content.opf')!)
  assert.match(opf, /<item id="font0" href="fonts\/Helvetica-regular\.woff2" media-type="font\/woff2"\/>/)
  const css = text(r.files.get('OEBPS/css/style.css')!).replace(/\s+/g, ' ')
  assert.match(css, /@font-face \{[^}]*font-family: ?"Helvetica"/)
  assert.match(css, /font-family: ?"Helvetica", ?sans-serif/)
  assert.ok(r.files.has('OEBPS/fonts/Helvetica-regular.woff2'))
  assert.match(r.fontsReport ?? '', /## Fonts/)
  assert.ok(DEFAULT_SETTINGS.fontSubstitution === 'auto')
})

test('pdf CSS: body carries the print body font stack so unstyled blocks (extracts, epigraphs) inherit it', async () => {
  const { pdfBookCss, DEFAULT_TYPOGRAPHY } = await import('../src/engine/pdfepub/css.ts')
  const css = pdfBookCss('#333', { panel: '#eee' }, { ...DEFAULT_TYPOGRAPHY, bodyFont: "'Garamond Premier Pro', 'EB Garamond', serif" })
  assert.match(css, /body \{[^}]*font-family: 'Garamond Premier Pro', 'EB Garamond', serif;/)
})
