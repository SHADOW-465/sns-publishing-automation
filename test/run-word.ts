// Command-line run of the Word → EPUB flow (manuscript plus optional companion print PDF), as the PDF/Word screen does it.
//   node --import ./test/setup.ts test/run-word.ts <manuscript.docx> <cover.jpg|png> <outDir> [print.pdf] [eisbn]
import { resolve } from 'node:path'
import { writeFileSync, mkdirSync } from 'node:fs'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import { readWordBook } from '../src/engine/wordepub/read.ts'
import { buildWordEpub } from '../src/engine/wordepub/build.ts'
import { readPrintPages } from '../src/engine/pdf/pages.ts'
import { smallCapTokensOf } from '../src/engine/pdf/layout.ts'
import { settings } from '../src/engine/settings.ts'
import { read } from './samples.ts'
import { checkEpubBytes } from '../src/engine/check/epub.ts'
import { printReport } from './check-epub.ts'
import { gatedWrite } from './gate-run.ts'

const [docx, cover, outDir = 'out', pdf = '', eisbn = ''] = process.argv.slice(2)
const out = resolve(outDir)
const t = Date.now()
const wb = readWordBook(read(resolve(docx)))
console.log('META', { title: wb.title, authors: wb.authors, publisher: wb.publisher, language: wb.language }, 'TOC', wb.toc.length, 'BLOCKS', wb.blocks.length)
let printPages: { n: string; text: string }[] | undefined
let smallCapWords: string[] | undefined
if (pdf) {
  const data = read(resolve(pdf))
  if (settings().wordPagesFromPdf) printPages = (await readPrintPages(pdfjs as never, data)).filter((p) => !p.blank && !p.bare && p.text.trim().length >= 24).map((p) => ({ n: p.n, text: p.text }))
  if (settings().wordSmallCapsFromPdf) smallCapWords = await smallCapTokensOf(pdfjs, read(resolve(pdf)))
}
const meta = { title: wb.title, subtitle: '', authors: wb.authors, publisher: wb.publisher, language: wb.language || 'en', eisbn, printIsbn: '', rights: '', certifiedBy: '', conformsTo: '' }
const r = buildWordEpub(wb, { meta, cover: { name: 'cover.jpg', data: read(resolve(cover)) }, printPages, smallCapWords })
mkdirSync(out, { recursive: true })
await gatedWrite('epub', r.epub, resolve(out, 'book.epub'), r.review, { source: r.source, client: wb.publisher, book: eisbn })
for (const [p, d] of r.files) {
  mkdirSync(resolve(out, 'unzipped', p, '..'), { recursive: true })
  writeFileSync(resolve(out, 'unzipped', p), d)
}
console.log(r.sections.map((s) => `${s.file.padEnd(18)} ${s.type.padEnd(15)} ${s.nav}`).join('\n'))
for (const x of r.review) console.log(`${x.level.padEnd(5)} ${x.msg}${x.where ? `  [${x.where}]` : ''}`)
printReport(checkEpubBytes(r.epub, r.source), r.review)
console.log(`done in ${((Date.now() - t) / 1000).toFixed(0)} s`)
