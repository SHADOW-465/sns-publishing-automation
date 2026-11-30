import { test } from 'node:test'
import assert from 'node:assert/strict'
import { imprintScore, pickImprintPage, readIsbns } from '../src/engine/pdfepub/imprint-page.ts'

const copyright = [
  'Healing Arts Press', 'One Park Street', 'Rochester, Vermont 05767', 'Text copyright © 2027 by A. Writer',
  'All rights reserved. No part of this book may be reproduced', 'Cataloging-in-Publication Data is available from the Library of Congress',
  'ISBN 979-8-88850-622-6 (print)', 'ISBN 979-8-88850-623-3 (ebook)', 'Printed and bound in China',
]
test('the copyright page outscores body and title pages', () => {
  assert.ok(imprintScore(copyright) >= 8)
  assert.ok(imprintScore(['Chapter one', 'It was a dark night and the rain fell.']) < 3)
  const pages = [['A Title'], ['Another page'], copyright, ['Contents'], ...Array.from({ length: 20 }, () => ['body text']), ['The End']]
  assert.equal(pickImprintPage(pages), 2)
  assert.equal(pickImprintPage(pages.slice(3)), -1)
})

test('print and e-book ISBN are told apart by their label', () => {
  assert.deepEqual(readIsbns(copyright), { print: '979-8-88850-622-6', eisbn: '979-8-88850-623-3' })
  assert.deepEqual(readIsbns(['ISBN: 978 1 03613 048 0']), { print: '978 1 03613 048 0', eisbn: '' })
  assert.deepEqual(readIsbns(['E-book ISBN', '978-1-4028-9462-6']), { print: '', eisbn: '978-1-4028-9462-6' })
  assert.deepEqual(readIsbns(['Paperback ISBN 978-0-306-40615-7', 'EPUB ISBN 978-0-306-40616-4']), { print: '978-0-306-40615-7', eisbn: '978-0-306-40616-4' })
})

test('an ISBN is not read as a print date', async () => {
  const { isPrintStamp } = await import('../src/engine/pdf/slug.ts')
  assert.equal(isPrintStamp('ISBN 979-8-88850-622-6 (print)'), false)
  assert.equal(isPrintStamp('88228-02 Cambia tu mente.indd 8-9   1/9/26 15:00'), true)
  assert.equal(isPrintStamp('Printed 12-03-2026'), true)
})
