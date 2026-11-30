// Generic rules from the ImHeCL review (Nov 30): front-page alignment from line geometry, imprint and ISBNs, chapter-opener groups
// with a picture above them, lists that are not verse, roman page labels. Synthetic book only: no client text.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PDFDocument, StandardFonts, type PDFFont, type PDFPage } from 'pdf-lib'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import { text } from '../src/engine/zip.ts'
import { analyzePdf } from '../src/engine/pdfepub/analyze.ts'
import { buildPdfEpub } from '../src/engine/pdfepub/build.ts'
import { rulesFor } from '../src/engine/epub/imprint.ts'
import { nodeRaster } from './raster-node.ts'

const PNG = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'))
const WORDS = 'the quick brown fox jumps over the lazy dog while the herbalist reads about the slow tide of immune response and rest'.split(' ')

const N = 46 // characters a full line holds: set in Courier, equal-length lines end flush right, which is how justified text looks
/** a full line of exactly N characters (a monospaced column reads as justified) */
function full(seed: number, n = N): string {
  let out = ''
  for (let i = 0; ; i++) {
    const w = WORDS[(seed + i) % WORDS.length]
    if (out.length + w.length + 1 > n) break
    out += (out ? ' ' : '') + w
  }
  return out + 'x'.repeat(n - out.length)
}
const right = (page: PDFPage, font: PDFFont, s: string, x1: number, y: number, size: number) => page.drawText(s, { x: x1 - font.widthOfTextAtSize(s, size), y, size, font })
const centred = (page: PDFPage, font: PDFFont, s: string, y: number, size: number) => page.drawText(s, { x: (400 - font.widthOfTextAtSize(s, size)) / 2, y, size, font })
const X0 = 60

async function book() {
  const doc = await PDFDocument.create()
  const font = await doc.embedFont(StandardFonts.Courier)
  const bold = await doc.embedFont(StandardFonts.CourierBold)
  const ital = await doc.embedFont(StandardFonts.CourierOblique)
  const png = await doc.embedPng(PNG)
  const x1 = X0 + N * 6 // Courier 10 pt: 6 pt a character
  // 1: reviews: full-width quotes with the reviewer under each, flush right
  const p1 = doc.addPage([400, 600])
  for (const [q, who] of [[0, 'A. Reviewer, herbalist'], [7, 'B. Critic, teacher']] as const) {
    const top = 520 - q * 40
    for (let i = 0; i < 4; i++) p1.drawText(full(q + i * 3), { x: X0, y: top - i * 14, size: 10, font })
    p1.drawText('and rest.', { x: X0, y: top - 56, size: 10, font })
    right(p1, ital, who, x1, top - 80, 10)
  }
  // 2: title page
  const p2 = doc.addPage([400, 600])
  centred(p2, bold, 'HERBAL NOTES', 420, 30)
  centred(p2, font, 'A Guide to Rest', 380, 16)
  centred(p2, font, 'Jane Roe', 200, 14)
  // 3: copyright
  const p3 = doc.addPage([400, 600])
  const c = ['Healing Press', 'Copyright © 2026 by Jane Roe', 'All rights reserved. No part of this book may be reproduced', 'in any form without permission in writing.', 'ISBN 979-8-88850-622-6 (print)', 'ISBN 979-8-88850-623-3 (ebook)', 'Printed in China']
  c.forEach((s, i) => p3.drawText(s, { x: X0, y: 500 - i * 14, size: 9, font }))
  // 4: contents
  const p4 = doc.addPage([400, 600])
  p4.drawText('Contents', { x: 150, y: 500, size: 22, font: bold })
  for (const [i, [t, n]] of [['Inflammation', '1'], ['Second Chapter', '3'], ['Third Chapter', '4'], ['Index', '5']].entries()) {
    p4.drawText(t, { x: X0, y: 450 - i * 22, size: 11, font })
    right(p4, font, n, x1, 450 - i * 22, 11)
  }
  // 5: chapter opener: an ornament picture above the number, the title and an italic subtitle, then text, a list and a poem
  const p5 = doc.addPage([400, 600])
  p5.drawImage(png, { x: 190, y: 560, width: 20, height: 20 })
  centred(p5, font, '1', 520, 24)
  centred(p5, bold, 'Inflammation', 480, 28)
  centred(p5, ital, 'The Flame of Life', 450, 16)
  for (let i = 0; i < 6; i++) p5.drawText(full(i * 2), { x: X0, y: 400 - i * 14, size: 10, font })
  p5.drawText('Herbs for fever:', { x: X0, y: 300, size: 10, font })
  for (const [i, h] of ['Black Currant', 'Wild Cherry', 'Linden Flower'].entries()) p5.drawText(h, { x: 100, y: 285 - i * 14, size: 10, font })
  for (const [i, l] of ['the rain came down at night', 'and nobody heard it fall', 'the river rose and bowed', 'as if it answered a call'].entries()) p5.drawText(l, { x: 100 + (i % 2) * 20, y: 200 - i * 14, size: 10, font })
  p5.drawText('1', { x: 197, y: 30, size: 10, font })
  for (let n = 2; n <= 4; n++) {
    const p = doc.addPage([400, 600])
    for (let i = 0; i < 30; i++) p.drawText(full(i + n), { x: X0, y: 540 - i * 14, size: 10, font })
    p.drawText(String(n), { x: 197, y: 30, size: 10, font })
  }
  return new Uint8Array(await doc.save())
}

test('front pages, imprint, chapter opener, list and page labels follow the print', async () => {
  const pdf = await book()
  const b = await analyzePdf(pdfjs, pdf, nodeRaster, {}, undefined, { splitSpreads: true })
  assert.equal(b.meta.printIsbn, '979-8-88850-622-6')
  assert.equal(b.meta.eisbn, '979-8-88850-623-3')
  assert.equal(b.imprintPage, 2)
  assert.deepEqual(b.labels.slice(0, 5), ['i', 'ii', 'iii', 'iv', '1'])
  const r = await buildPdfEpub(b, { styles: b.styles, meta: { ...b.meta, title: b.meta.title || 'Herbal Notes' }, rules: rulesFor('en'), cover: { name: 'cover.png', data: PNG } }, nodeRaster)
  const html = (f: string) => text(r.files.get(`OEBPS/${f}`)!)
  const all = [...r.files].filter(([p]) => p.endsWith('.xhtml')).map(([, d]) => text(d)).join('\n')
  // the reviews page keeps its justified quotes and the flush-right credit; it is not a title page
  assert.match(all, /class="fm-justify"/)
  assert.match(all, /class="fm-right"[^>]*>(?:<em>)?B\. Critic/)
  assert.doesNotMatch(all, /<h1 class="title_1">[^<]*quick brown/)
  // the copyright page exists and one ISBN line, the e-book's, stays
  assert.ok(r.sections.some((s) => s.type === 'copyright'))
  assert.match(all, /979-8-88850-623-3/)
  // the opener: ornament, number, title and subtitle are one section with one heading
  const opener = r.sections.filter((s) => /Inflammation/.test(s.nav))
  assert.equal(opener.length, 1, r.sections.map((s) => s.nav).join(' | '))
  const ch = html(opener[0].file)
  assert.match(ch, /<h1[^>]*>[\s\S]*1[\s\S]*Inflammation[\s\S]*<\/h1>/)
  assert.match(ch, /class="ch-subtitle"[^>]*>(?:<em>)?The Flame of Life/)
  // names are list items, lines of a poem are verse
  assert.match(ch, /<li>Black Currant<\/li>\s*<li>Wild Cherry<\/li>\s*<li>Linden Flower<\/li>/)
  assert.doesNotMatch(ch, /class="verse"[^>]*>Black Currant/)
  assert.match(ch, /class="verse[^"]*"[^>]*>the rain came down at night/)
  // pages before page 1 are i, ii, iii, never negative
  assert.match(all, /id="page-i"/)
  assert.doesNotMatch(all, /id="page--/)
})
