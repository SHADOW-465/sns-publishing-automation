// Centred lines in a box are read top to bottom, not by their different left edges.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { rgb } from 'pdf-lib'
import { htmlOf } from './herbal-helper.ts'

test('a box with a short centred title over a wider centred line keeps that order', async () => {
  const h = await htmlOf((add, f) => {
    const p = add()
    p.drawRectangle({ x: 50, y: 330, width: 300, height: 120, color: rgb(0.9, 0.85, 0.8) })
    const c = (t: string, y: number, size: number, font = f.serif) => p.drawText(t, { x: 200 - font.widthOfTextAtSize(t, size) / 2, y, size, font })
    c('Aconite', 430, 14, f.bold)
    c('Aconitum napellus the monkshood plant', 412, 10)
    for (let i = 0; i < 4; i++) p.drawText('The root is used in tiny doses by trained people.', { x: 60, y: 390 - i * 13, size: 10, font: f.serif })
    for (let i = 0; i < 10; i++) p.drawText('Plain body text follows the box on this page for a while.', { x: 60, y: 300 - i * 13, size: 11, font: f.serif })
  })
  const a = h.indexOf('>Aconite<')
  const b = h.indexOf('Aconitum napellus')
  assert.ok(a > 0 && b > a, `title ${a} before Latin name ${b}`)
})
