// PDF → EPUB: a line that is mostly bold stays in its paragraph, and a hanging-indent block inside a chapter is one
// paragraph per entry (FIX_PROPOSAL_ALIGNMENT, group 4). Built in memory, no client book needed.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PDFDocument, StandardFonts, type PDFFont, type PDFPage } from 'pdf-lib'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import { text } from '../src/engine/zip.ts'
import { analyzePdf } from '../src/engine/pdfepub/analyze.ts'
import { buildPdfEpub } from '../src/engine/pdfepub/build.ts'
import { rulesFor } from '../src/engine/epub/imprint.ts'
import { nodeRaster } from './raster-node.ts'

const COVER = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0))
const PROSE = 'the town grew up around the old market where the farmers came every week with their carts and their animals to sell what they had grown and to buy what they could not make for themselves at home'.split(' ')
const X = 60
const WIDTH = 280

/** greedy wrap at the column width: every line but the last is (almost) full */
function wrap(words: string[], font: PDFFont, size: number, first: number, rest: number): string[] {
  const out: string[] = []
  let cur = ''
  for (const w of words) {
    const room = WIDTH - (out.length ? rest : first)
    const next = cur ? `${cur} ${w}` : w
    if (font.widthOfTextAtSize(next, size) > room && cur) (out.push(cur), (cur = w))
    else cur = next
  }
  if (cur) out.push(cur)
  return out
}

async function book(): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  const serif = await doc.embedFont(StandardFonts.TimesRoman)
  const bold = await doc.embedFont(StandardFonts.TimesRomanBold)
  const head = await doc.embedFont(StandardFonts.HelveticaBold)
  for (let ch = 1; ch <= 8; ch++) {
    const p = doc.addPage([400, 600])
    p.drawText(`Chapter ${ch}`, { x: X, y: 520, size: 24, font: head })
    let y = 480
    const para = (words: string[]) => {
      wrap(words, serif, 11, 14, 0).forEach((t, i) => (p.drawText(t, { x: X + (i ? 0 : 14), y, size: 11, font: serif }), (y -= 13)))
    }
    for (let k = 0; k < 3; k++) para([`In year ${ch}${k}`, ...PROSE.slice(k * 3), 'and', 'that', 'was', 'all.'])
    if (ch === 2) boldLine(p, serif, bold, () => y, (v) => (y = v))
    if (ch === 3) {
      y -= 6
      for (const e of ['Adams, J. A History of the River Valley and of its Market Towns in the Middle Ages and After. London: Penguin, 1990.', 'Brown, K. The Market Towns of the Coast and their Trade with the Low Countries in the Early Modern Period. York: Northern Press, 2001.', 'Baker, M. The Old Roads of the Northern Counties and the Market Towns along them, online at https://roads.example.org/north/market-towns/', 'Clark, L. Bridges and Roads of the Northern Counties from Roman Times to the Coming of the Railway. Leeds: Calder, 2005.'])
        wrap(e.split(' '), serif, 11, 0, 18).forEach((t, i) => (p.drawText(t, { x: X + (i ? 18 : 0), y, size: 11, font: serif }), (y -= 13)))
    }
    if (ch === 4) normalIndent(p, serif, () => y, (v) => (y = v))
    p.drawText(String(ch + 10), { x: 195, y: 25, size: 9, font: serif })
  }
  return doc.save()
}

/** a flush paragraph whose full last line lost its full stop (as a print text layer can), then a normal
 *  paragraph with an indented first line ending in a word broken at a hyphen */
function normalIndent(p: PDFPage, serif: PDFFont, get: () => number, set: (y: number) => void) {
  let y = get() - 6
  for (const t of wrap(PROSE, serif, 11, 0, 0).slice(0, -1)) (p.drawText(t, { x: X, y, size: 11, font: serif }), (y -= 13))
  const words = ['Afterwards', ...PROSE.slice(0, 20)]
  const l1 = wrap(words, serif, 11, 14 + serif.widthOfTextAtSize(' Shein-', 11), 0)[0]
  p.drawText(`${l1} Shein-`, { x: X + 14, y, size: 11, font: serif })
  y -= 13
  for (const t of wrap(['baum', ...words.slice(l1.split(' ').length), 'and', 'the', 'mayor', 'spoke', 'in', 'the', 'square.'], serif, 11, 0, 0)) (p.drawText(t, { x: X, y, size: 11, font: serif }), (y -= 13))
  set(y - 13)
}

/** a paragraph whose second line is mostly a bold name, the sentence running on */
function boldLine(p: PDFPage, serif: PDFFont, bold: PDFFont, get: () => number, set: (y: number) => void) {
  let y = get()
  const BOLD = 'The Great Northern Railway Company'
  p.drawText('    When the line came the council wrote at once to', { x: X, y, size: 11, font: serif })
  y -= 13
  p.drawText(BOLD, { x: X, y, size: 11, font: bold })
  p.drawText(' to ask', { x: X + bold.widthOfTextAtSize(BOLD, 11), y, size: 11, font: serif })
  y -= 13
  p.drawText('for a station of its own beside the market square.', { x: X, y, size: 11, font: serif })
  set(y - 13)
}

test('a line that is mostly bold stays in its paragraph; a hanging-indent list in a chapter is one paragraph per entry', async () => {
  const b = await analyzePdf(pdfjs, await book(), nodeRaster)
  const r = await buildPdfEpub(b, { styles: b.styles, meta: { ...b.meta, title: 'The Town', authors: 'A. Author', eisbn: '9780306406157', language: 'en-GB' }, rules: rulesFor('en'), cover: { name: 'cover.png', data: COVER } }, nodeRaster)
  const all = [...r.files].filter(([p]) => p.endsWith('.xhtml')).map(([, d]) => text(d)).join('\n')
  const ps = [...all.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/g)].map((m) => m[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim())
  assert.ok(ps.some((t) => /When the line came the council wrote at once to The Great Northern Railway Company to ask for a station of its own beside the market square\./.test(t)), ps.filter((t) => /council|Railway|station/.test(t)).join(' | '))
  // an entry that ends in a web address closes like one that ends in a full stop
  assert.equal(ps.filter((t) => t.startsWith('Baker, ')).length, 1)
  assert.match(ps.find((t) => t.startsWith('Baker, '))!, /market-towns\/$/)
  for (const who of ['Adams', 'Brown', 'Clark']) {
    const entry = ps.filter((t) => t.startsWith(`${who}, `))
    assert.equal(entry.length, 1, `${who}: ${ps.filter((t) => /Adams|Brown|Clark|London|York|Leeds|Press|Penguin|Calder/.test(t)).join(' | ')}`)
    assert.match(entry[0], /\d{4}\.$/, `${who}: the entry runs to its year`)
  }
})

test('a normal indented first line starts its own paragraph and a paragraph never breaks mid-word', async () => {
  const b = await analyzePdf(pdfjs, await book(), nodeRaster)
  const r = await buildPdfEpub(b, { styles: b.styles, meta: { ...b.meta, title: 'The Town', authors: 'A. Author', eisbn: '9780306406157', language: 'en-GB' }, rules: rulesFor('en'), cover: { name: 'cover.png', data: COVER } }, nodeRaster)
  const all = [...r.files].filter(([p]) => p.endsWith('.xhtml')).map(([, d]) => text(d)).join('\n')
  const ps = [...all.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/g)].map((m) => m[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim())
  const near = ps.filter((t) => /Afterwards|Shein|baum|mayor/.test(t)).join(' | ')
  assert.ok(ps.some((t) => t.startsWith('Afterwards the town')), near)
  assert.ok(!ps.some((t) => t.startsWith('baum')), near)
  assert.ok(ps.some((t) => /Shein-?baum/.test(t) && t.endsWith('in the square.')), near)
})
