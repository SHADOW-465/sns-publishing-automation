// Front matter and copyright: English books with no client setup keep print copyright text verbatim; 2-line right-aligned attributions are right-aligned.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { rulesFor, transformImprint } from '../src/engine/epub/imprint.ts'
import { paragraphAlign } from '../src/engine/pdfepub/frontpage.ts'

test('rulesFor(en) keeps print copyright text verbatim without adding stock notices', () => {
  const res = transformImprint(
    [
      { text: 'Sacred Planet Books', html: '<strong>Sacred Planet Books</strong>', gap: false },
      { text: 'All rights reserved. No part of this book may be reproduced, including for artificial intelligence training.', html: 'All rights reserved. No part of this book may be reproduced, including for artificial intelligence training.', gap: true },
    ],
    { eisbn: '9780306406157', rules: rulesFor('en'), author: 'A. Author', year: '2027', esc: (s) => s },
  )
  assert.ok(res.paras.some((p) => p.html === '<strong>Sacred Planet Books</strong>'))
  assert.ok(res.paras.some((p) => p.html.includes('artificial intelligence training')))
  assert.ok(!res.paras.some((p) => p.html.includes('This e-book first published')))
})

test('2-line attribution sharing right edge with varying left edges is right-aligned', () => {
  const al = paragraphAlign([{ x0: 180, x1: 420 }, { x0: 110, x1: 420 }], 60, 420, 11)
  assert.equal(al, 'right')
})
