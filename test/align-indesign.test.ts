// InDesign → EPUB: a body paragraph broken by a stray return or an unthreaded frame is one <p> again; nothing
// else is joined, and no word is changed, added or dropped (FIX_PROPOSAL_ALIGNMENT, group 5). Synthetic export only.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { text, bytes } from '../src/engine/zip.ts'
import { analyze, build, joinGlue } from '../src/engine/indesign/build.ts'
import { houseDecls } from '../src/engine/epub/css.ts'
import { indesignExport, EISBN, PNG } from './fixtures/indesign-export.ts'

const LONG = 'Cuando observas tu mente con atención descubres que la mayoría de tus pensamientos se repiten cada día sin que te des cuenta de ello'
const pb = (n: number) => `<span aria-label="${n}" epub:type="pagebreak" id="page_${n}" role="doc-pagebreak"/>`

/** the fixture with its body edited: [from, to] replacements */
function exportWith(edits: [string, string][]) {
  const files = indesignExport()
  let x = text(files.get('OEBPS/Text/book.xhtml')!)
  for (const [a, b] of edits) {
    assert.ok(x.includes(a), `fixture has: ${a.slice(0, 60)}`)
    x = x.replace(a, b)
  }
  files.set('OEBPS/Text/book.xhtml', bytes(x))
  const a = analyze(files)
  const r = build(a, { styles: a.styles, images: a.images, meta: { ...a.meta, eisbn: EISBN, publisher: 'Editorial Sirio' }, cover: { name: 'cover.png', data: PNG } })
  const chapters = [...r.files].filter(([p]) => /chapter\d+\.xhtml$/.test(p)).map(([, d]) => text(d)).join('\n')
  return { r, chapters }
}
const paras = (html: string) => [...html.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/g)].map((m) => m[1])
const plain = (html: string) => html.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()
const letters = (html: string) => plain(html).replace(/\s+/g, '')

const BROKEN: [string, string][] = [
  // an unthreaded frame across a page break: the sentence goes on after the marker
  [`${pb(15)}\n<p class="Texto">${LONG}, y termina el capítulo.</p>`, `<p class="Texto">El trabajo de observar la mente empieza siempre por las cosas más </p>\n${pb(15)}\n<p class="Texto">pequeñas del día, ${LONG}, y termina el capítulo.</p>`],
  // a stray hard return in the middle of a sentence, and a word broken at a hyphen
  [`<p class="Texto">${LONG}, dice el maestro.</p>`, `<p class="Texto">Cuando observas tu mente con atención descubres que la</p>\n<p class="Texto">mayoría de tus pensamientos se repiten cada día, auto-</p>\n<p class="Texto">máticamente, dice el maestro.</p>`],
]

test('a body paragraph broken mid-sentence is joined, the page marker moves inside it, and no word changes', () => {
  const before = exportWith([])
  const { chapters } = exportWith(BROKEN)
  const ps = paras(chapters).map(plain)
  assert.ok(ps.includes(`El trabajo de observar la mente empieza siempre por las cosas más pequeñas del día, ${LONG}, y termina el capítulo.`), ps.join('\n'))
  assert.match(chapters, /las cosas más <span[^>]*epub:type="pagebreak"[^>]*\/>pequeñas del día/)
  assert.ok(ps.includes('Cuando observas tu mente con atención descubres que la mayoría de tus pensamientos se repiten cada día, auto-máticamente, dice el maestro.'), ps.join('\n'))
  // the joiner never changes, adds or drops a word: the text is the same letters as the broken source
  for (const [, b] of BROKEN) assert.ok(letters(chapters).includes(paras(b).map(letters).join('')), `joined text is the source text: ${plain(b).slice(0, 40)}`)
  // nothing else in the book changed: the other paragraphs are as before
  const others = (h: string) => paras(h).map(plain).filter((t) => !/^(El trabajo|pequeñas|Cuando observas tu mente con atención descubres que la( mayoría de tus pensamientos se repiten cada día,)?$|mayoría|máticamente)/.test(t) && !t.includes('y termina el capítulo') && !t.includes('dice el maestro'))
  assert.deepEqual(others(chapters), others(before.chapters))
})

test('a joined second half keeps its footnote link and the note is written once; a word broken with no hyphen is one word again', () => {
  const NOTE = `<a class="_idFootnoteLink _idGenColorInherit" href="#footnote-001" id="footnote-001-backlink">*</a>`
  const { r, chapters } = exportWith([
    [`<p class="Texto">${LONG}, y ese es el primer paso para cambiar.${NOTE}</p>`,
      // an unthreaded frame broke "pequeñas" with no hyphen; a soft hyphen and a line-end hyphen of a word the book spells whole
      `<p class="Texto">El trabajo de observar la mente empieza siempre por las cosas pe</p>\n${pb(13)}\n<p class="Texto">queñas del día y de cada obser­</p>\n<p class="Texto">vación de los pensa-</p>\n<p class="Texto">mientos, ${LONG}, y ese es el primer paso para cambiar.${NOTE}</p>`],
  ])
  const ps = paras(chapters).map(plain)
  assert.ok(ps.some((t) => t.startsWith('El trabajo de observar la mente empieza siempre por las cosas pequeñas del día y de cada observación de los pensamientos, Cuando')), ps.join('\n'))
  // every link inside the book points at an id that exists, and the note is there once
  const all = [...r.files].filter(([p]) => p.endsWith('.xhtml')).map(([, d]) => text(d)).join('\n')
  const ids = new Set([...all.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]))
  for (const m of chapters.matchAll(/href="[^"#]*#([^"]+)"/g)) assert.ok(ids.has(m[1]), `link target exists: #${m[1]}`)
  assert.equal((all.match(/Este capítulo está tomado de una conferencia/g) ?? []).length, 1)
  assert.equal((chapters.match(/doc-noteref|epub:type="noteref"/g) ?? []).length, (all.match(/doc-noteref|epub:type="noteref"/g) ?? []).length)
})

test('the glue at a join: a space only where the source had one or two whole words meet; letters never change', () => {
  const words = new Map([['las', 3], ['cosas', 2], ['más', 2], ['pequeñas', 2], ['pensamientos', 1], ['auto', 2], ['máticamente', 0]])
  assert.equal(joinGlue('las cosas más ', 'pequeñas', words), ' ') // the source kept its space
  assert.equal(joinGlue('las cosas más', 'pequeñas', words), ' ') // two whole words, the run-together form is not in the book
  assert.equal(joinGlue('la cosa pe', 'queñas', words), '') // broken mid-word, no hyphen
  assert.equal(joinGlue('de los pensa-', 'mientos', words), 'unhyphenate') // the book spells it whole: the line-end hyphen goes
  assert.equal(joinGlue('cada día, auto-', 'máticamente', words), '') // a real hyphen is kept as typed
  assert.equal(joinGlue('cada obser­', 'vación', words), '') // a soft hyphen
})

test('headings, set-in blocks, short lines, verse and capitalised sentences are never joined', () => {
  const { chapters } = exportWith([
    // a heading is followed by a lowercase line
    [`<p class="Ladillo-2">Hábito 1: Ser</p>\n<p class="Texto">${LONG}, y así empieza el trabajo interior.</p>`, `<p class="Ladillo-2">Hábito 1: Ser</p>\n<p class="Texto">y ${LONG}, y así empieza el trabajo interior.</p>`],
    // a set-in block (exercise answer) followed by a lowercase line
    [`<p class="ParaOverride-3"><span class="Italic">Respuesta</span>: Para que tenga buen aspecto.</p>`, `<p class="ParaOverride-3"><span class="Italic">Respuesta</span>: para que tenga buen aspecto y nada más que eso, de</p>\n<p class="ParaOverride-3">verdad lo digo.</p>`],
    // a short line (a label) and a sentence that starts with a capital
    [`<p class="Texto">${LONG}, y ahí termina.</p>`, `<p class="Texto">Y entonces,</p>\n<p class="Texto">llorar es bueno.</p>\n<p class="Texto">${LONG}, y ahí</p>\n<p class="Texto">Termina aquí.</p>`],
  ])
  const ps = paras(chapters).map(plain)
  assert.ok(ps.includes(`y ${LONG}, y así empieza el trabajo interior.`))
  assert.ok(ps.includes('verdad lo digo.'))
  assert.ok(ps.includes('Y entonces,') && ps.includes('llorar es bueno.'))
  assert.ok(ps.includes('Termina aquí.'))
  // the verse of the fixture («Mi poder… / Mi yo soy…») stays two lines
  assert.ok(ps.some((t) => t.startsWith('«Mi poder')) && ps.some((t) => t.startsWith('Mi yo soy') || t.startsWith('Mi YO SOY') || /^Mi\s/.test(t)))
})

test('a first-line indent keeps its own size, within bounds; a chapter title span keeps its gap and adds no second bottom margin', () => {
  const body = { 'font-size': '12px' }
  assert.equal(houseDecls('p', { 'text-indent': '9px' }, body)['text-indent'], '0.75em')
  assert.equal(houseDecls('p', { 'text-indent': '18px' }, body)['text-indent'], '1.5em')
  assert.equal(houseDecls('p', { 'text-indent': '1px' }, body)['text-indent'], '0.5em') // sane bounds
  assert.equal(houseDecls('p', { 'text-indent': '200px' }, body)['text-indent'], '3em')
  const { r } = exportWith([])
  const css = text(r.files.get('OEBPS/css/style.css')!)
  const rule = (sel: string) => css.match(new RegExp(`(?:^|\\n)${sel.replace('.', '\\.')}\\s*\\{([^}]*)\\}`))?.[1] ?? ''
  const span = rule('span.Titulo_SUPER')
  assert.ok(span, css)
  assert.doesNotMatch(span, /margin-top:\s*0(em)?\s*;/, 'the label and the title keep a gap')
  assert.match(span, /margin-bottom:\s*0(em)?\s*;/, 'the heading has the bottom margin, the span adds none')
  // the page marker before a chapter heading is kept (at the start of the heading)
  const ch = [...r.files].filter(([p]) => /chapter\d+\.xhtml$/.test(p)).map(([, d]) => text(d))
  assert.ok(ch.some((h) => /<h[12][^>]*>\s*<span[^>]*epub:type="pagebreak"[^>]*id="page-?13"/.test(h)), ch[0]?.slice(0, 900))
})
