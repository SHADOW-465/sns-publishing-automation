// A box at the top of a page goes between the paragraph that ended on the page before and the paragraph that starts under it.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { rgb } from 'pdf-lib'
import { htmlOf } from './herbal-helper.ts'

test('para one, box, para two', async () => {
  const h = await htmlOf((add, f) => {
    const a = add()
    for (let i = 0; i < 29; i++) a.drawText('the work of the field and the people who lived there shaped the history of the place for the end', { x: 60, y: 480 - i * 13, size: 11, font: f.serif })
    a.drawText('and so the old story reached its end.', { x: 60, y: 480 - 29 * 13, size: 11, font: f.serif })
    const b = add()
    b.drawRectangle({ x: 50, y: 500, width: 300, height: 60, color: rgb(0.9, 0.85, 0.8) })
    b.drawText('BOXTITLE', { x: 150, y: 540, size: 14, font: f.bold })
    b.drawText('Boxed words go here in the panel.', { x: 60, y: 515, size: 10, font: f.serif })
    for (let i = 0; i < 12; i++) b.drawText(i === 0 ? 'New paragraph starts under the box and runs on' : 'the work of the field and the people who lived there shaped the', { x: 60, y: 470 - i * 13, size: 11, font: f.serif })
  })
  const p1 = h.indexOf('old story reached its end.')
  const box = h.indexOf('BOXTITLE')
  const p2 = h.indexOf('New paragraph starts')
  assert.ok(p1 > 0 && box > p1 && p2 > box, `${p1} ${box} ${p2}`)
  assert.match(h.slice(p1, box), /<\/p>/)
})
