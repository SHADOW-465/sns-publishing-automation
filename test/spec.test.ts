// The spec: rule registry, layers and waivers, the decision record, the Excel/Word round trip,
// requirement matching (keywords, and AI through a stubbed Groq), and the corrections of
// "EPUB Automation Update V3" rows 16–20 as rules the client controls.
import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { zipSync, strToU8 } from 'fflate'
import { text } from '../src/engine/zip.ts'
import { RULES, ruleById, coerce, WAIVER_TEXT } from '../src/engine/spec/rules.ts'
import { resolve, emptyLayer, specHash } from '../src/engine/spec/layers.ts'
import { MemoryStore, setStore, store } from '../src/engine/spec/store.ts'
import { openSpec, setRule, giveWaiver, decide, applySpec, applyLabels } from '../src/engine/spec/session.ts'
import { readXlsx, writeXlsx, readDocx } from '../src/engine/spec/office.ts'
import { specWorkbook, readRequirements, matchByKeywords, labelsFromWorkbook } from '../src/engine/spec/requirements.ts'
import { labelsFor } from '../src/engine/epub/locale.ts'
import { matchWithAi } from '../src/engine/spec/ai.ts'
import { DEFAULT_SETTINGS, setSettings, settings, type HouseSettings } from '../src/engine/settings.ts'
import { analyze, build } from '../src/engine/indesign/build.ts'
import { indesignExport, PNG, EISBN } from './fixtures/indesign-export.ts'

afterEach(() => setSettings(DEFAULT_SETTINGS))

test('registry: every rule is complete, IDs are unique, and every setting has a rule', () => {
  assert.equal(new Set(RULES.map((r) => r.id)).size, RULES.length)
  for (const r of RULES) {
    assert.ok(r.title && r.help && r.keywords.length, r.id)
    if (r.type !== 'fixed') assert.ok(r.key && r.key in DEFAULT_SETTINGS, `${r.id} controls a setting`)
    if (r.kind === 'advisory') assert.ok(r.safe !== undefined && JSON.stringify(DEFAULT_SETTINGS[r.key!]) === JSON.stringify(r.safe), `${r.id}: the house default is the accessible value`)
    if (r.choices && r.key) assert.ok(coerce(r, DEFAULT_SETTINGS[r.key] as string) !== undefined || r.type === 'multi', `${r.id} default is a valid choice`)
  }
  const covered = new Set(RULES.map((r) => r.key))
  for (const k of Object.keys(DEFAULT_SETTINGS) as (keyof HouseSettings)[]) if (!['labels', 'markup', 'styleMap', 'fontSubstitution', 'fontMap', 'fontFiles', 'cloudFix'].includes(k)) assert.ok(covered.has(k), `setting ${k} has a rule`)
})

test('layers: book wins over client wins over house; an accessibility change needs a waiver', () => {
  const client = emptyLayer('client', 'Sirio')
  client.values = { 'CSS-01': 'compact', 'TBL-01': 'reference', 'NOTE-03': 1 }
  const book = emptyLayer('book', EISBN)
  book.values = { 'NOTE-03': 2 }
  let r = resolve([book, client])
  assert.equal(r.settings.cssFormat, 'compact')
  assert.equal(r.settings.footnoteIndentEm, 2)
  assert.equal(r.from['NOTE-03'].level, 'book')
  assert.equal(r.settings.tableHeaders, 'th', 'no waiver: the accessible value stays')
  assert.deepEqual(r.pendingWaivers.map((p) => p.ruleId), ['TBL-01'])
  client.waivers['TBL-01'] = { at: '2026-09-28T10:00:00Z', by: 'Cliente', text: WAIVER_TEXT }
  r = resolve([book, client])
  assert.equal(r.settings.tableHeaders, 'reference')
  assert.equal(r.from['TBL-01'].waiver?.by, 'Cliente')
  // locked rules are never taken from a layer
  book.values['PG-01'] = 'anything'
  assert.doesNotThrow(() => resolve([book]))
})

test('session: changes, waiver and acceptance are recorded, append-only, with the spec fingerprint', async () => {
  setStore(new MemoryStore())
  let spec = await openSpec({ client: 'Sirio', series: '', book: EISBN }, DEFAULT_SETTINGS)
  spec = await setRule(spec, 'client', 'TBL-01', 'reference', 'Ana')
  assert.equal(spec.resolved.settings.tableHeaders, 'th')
  await assert.rejects(giveWaiver(spec, 'client', 'TBL-01', ''), /name/)
  spec = await giveWaiver(spec, 'client', 'TBL-01', 'Ana')
  assert.equal(spec.resolved.settings.tableHeaders, 'reference')
  await assert.rejects(setRule(spec, 'book', 'PG-01', true, 'Ana'), /fixed/)
  const d = await decide(spec, 'Ana', true)
  assert.equal(d.action, 'accepted')
  assert.equal(d.specHash, specHash(spec.resolved.settings))
  assert.match(d.detail, /waivers for TBL-01/)
  const log = await store().listDecisions({ client: 'sirio', book: EISBN })
  assert.deepEqual(log.map((x) => x.action), ['accepted', 'waiver', 'change'])
  // the client layer is kept for his next book
  const next = await openSpec({ client: 'Sirio', series: '', book: '979-0-000' }, DEFAULT_SETTINGS)
  assert.equal(next.resolved.settings.tableHeaders, 'reference')
  // back to the accessible value: the waiver is withdrawn and recorded
  spec = await setRule(spec, 'client', 'TBL-01', 'th', 'Ana')
  assert.equal(Object.keys(spec.layers[0].waivers).length, 0)
  assert.equal((await store().listDecisions())[1].action, 'waiver-withdrawn')
  applySpec(spec)
  assert.equal(settings().tableHeaders, 'th')
})

test('language workbook: the client can reword e-book labels per language through the layers', async () => {
  // the client's "Accessible EPUB language" sheet: English concept in column A, one language per column
  const langSheet = {
    name: 'Language', rows: [
      ['English', 'German', 'French'],
      ['Language code', 'de-DE', 'fr-FR'],
      ['Page', 'Seitlein', 'page'], // 'Seitlein' is a client wording, not the built-in 'Seite'
      ['Chapter', 'Kapitel', 'Chapitre'],
      ['Cover', 'Umschlag', 'Couverture'],
      ['Image', 'Abbildung', 'image'],
    ],
  }
  const { labels } = readRequirements('lang.xlsx', writeXlsx([langSheet]))
  assert.deepEqual(labels, {
    de: { page: 'Seitlein', chapter: 'Kapitel', cover: 'Umschlag', imageAlt: 'Abbildung' },
    fr: { page: 'page', chapter: 'Chapitre', cover: 'Couverture', imageAlt: 'image' },
  })
  // a plain matrix with no matching concepts is not read as labels
  assert.equal(labelsFromWorkbook([{ name: 'x', rows: [['a', 'b'], ['1', '2']] }]), undefined)

  // apply them to the book layer: recorded, then merged into the settings a build uses
  setStore(new MemoryStore())
  let spec = await openSpec({ client: 'BeBra', series: '', book: EISBN }, DEFAULT_SETTINGS)
  spec = await applyLabels(spec, 'book', labels!, 'Ana', 'lang.xlsx')
  assert.equal(spec.resolved.settings.labels.de.page, 'Seitlein')
  applySpec(spec)
  assert.equal(labelsFor('de-DE').page, 'Seitlein', 'client wording wins')
  assert.equal(labelsFor('de-DE').chapter, 'Kapitel')
  assert.equal(labelsFor('fr-FR').cover, 'Couverture')
  assert.equal(labelsFor('es-ES').page, 'página', 'a language the sheet did not touch keeps the built-in')
  assert.equal((await store().listDecisions()).find((d) => d.action === 'import')?.detail.includes('language label'), true)
  setSettings(DEFAULT_SETTINGS)
})

test('language workbook: Mexican Spanish keeps its own cover and title page', async () => {
  // the client's Major-Languages-Naming sheet, including the tag-sample sheet that also says "English"
  const sample = {
    name: 'Language-Tags-Sample', rows: [
      ['Element', 'Spanish(With Full code) - Sample', 'English'],
      ['Page ID', '<span aria-label="página 1"></span>', 'page'],
      ['image alt(default)', '<img alt="imagen"', 'image'],
    ],
  }
  const naming = {
    name: 'Major-Languages-Naming', rows: [
      ['English', 'Mexico – Spanish', 'Spanish', 'German'],
      ['Language code', 'es-MX', 'es-ES', 'de-DE'],
      ['Page', 'página', 'página', 'Seite'],
      ['Cover', 'Portada', 'Cubierta', 'Umschlag'],
      ['Title Page', 'Página de título', 'Portada', 'Titelseite'],
      ['Image', 'imagen', 'imagen', 'Bild'],
      ['Decorative', 'decorativa', 'decorativa', 'dekorativ'],
    ],
  }
  // Mexico is listed first; es-ES still owns the shared "es" code because its region matches the language
  const labels = labelsFromWorkbook([sample, naming])
  assert.equal(labels?.es.cover, 'Cubierta')
  assert.equal(labels?.es.title, 'Portada')
  assert.equal(labels?.['es-mx'].cover, 'Portada')
  assert.equal(labels?.['es-mx'].title, 'Página de título')
  assert.equal(labels?.de.page, 'Seite')
  assert.equal(labels?.en, undefined, 'the concept column is not a second copy of English')

  setStore(new MemoryStore())
  let spec = await openSpec({ client: 'BeBra', series: '', book: EISBN }, DEFAULT_SETTINGS)
  spec = await applyLabels(spec, 'book', labels!, 'Ana', 'language.xlsx')
  applySpec(spec)
  assert.equal(labelsFor('es-ES').cover, 'Cubierta')
  assert.equal(labelsFor('es-ES').title, 'Portada')
  assert.equal(labelsFor('es-MX').cover, 'Portada', 'Mexican cover is not replaced by the Spanish one')
  assert.equal(labelsFor('es-MX').title, 'Página de título')
  assert.equal(labelsFor('es-MX').page, 'página', 'shared Spanish wording still applies')
  assert.equal(labelsFor('de-DE').decorativeAlt, 'dekorativ')
  assert.equal(labelsFor('es-MX').imageAlt, 'imagen')
  setSettings(DEFAULT_SETTINGS)
})

test('Excel: the spec workbook round-trips, with drop-downs', async () => {
  setStore(new MemoryStore())
  const spec = await openSpec({ client: 'Sirio', series: '', book: EISBN }, DEFAULT_SETTINGS)
  const wb = specWorkbook({ client: 'Sirio', book: EISBN, resolved: spec.resolved })
  const sheets = readXlsx(wb)
  assert.deepEqual(sheets.map((s) => s.name), ['Spec', 'Picture descriptions', 'About', 'Markup', 'Styles'])
  assert.equal(sheets[0].rows.length, RULES.length + 1)
  assert.match(text(zipSync({}) && wb.slice(0, 2)), /PK/)
  // the client edits the Value column and sends it back
  const rows = sheets[0].rows.map((r) => [...r])
  rows[rows.findIndex((r) => r[0] === 'CSS-01')][6] = 'compact'
  rows[rows.findIndex((r) => r[0] === 'NOTE-03')][6] = '2'
  rows[rows.findIndex((r) => r[0] === 'HD-01')][6] = 'nonsense'
  const back = readRequirements('spec.xlsx', writeXlsx([{ name: 'Spec', rows }]))
  assert.ok(back.template)
  const by = new Map(back.template!.map((s) => [s.ruleId, s]))
  assert.equal(by.get('CSS-01')!.value, 'compact')
  assert.equal(by.get('NOTE-03')!.value, 2)
  assert.equal(by.get('HD-01')!.value, undefined, 'an invalid value is not applied')
  assert.equal(by.get('HD-01')!.confidence < 0.5, true)
})

/** a minimal Word document with a paragraph and a table */
function docx(paras: string[], table: string[][]): Uint8Array {
  const p = (t: string) => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`
  const tbl = `<w:tbl>${table.map((r) => `<w:tr>${r.map((c) => `<w:tc>${p(c)}</w:tc>`).join('')}</w:tr>`).join('')}</w:tbl>`
  return zipSync({ 'word/document.xml': strToU8(`<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paras.map(p).join('')}${tbl}</w:body></w:document>`) })
}

test('client requirement file (Word): requirements matched to rules by their words; the rest are open questions', () => {
  const file = docx(
    ['Requisitos EPUB – Editorial Sirio', 'Las tablas deben ser como el manual EPUB, sin thead.', 'La línea de las notas al pie (foot-line) debe ser corta.', 'Sangría de las notas: 1.5em', 'Usar la fuente Garamond en todo el libro.'],
    [['Punto', 'Requisito'], ['1', 'CSS order by vertical']],
  )
  assert.equal(readDocx(file).length, 7)
  const { template, items } = readRequirements('requisitos.docx', file)
  assert.equal(template, undefined)
  const m = new Map(matchByKeywords(items).map((s) => [s.req.text, s]))
  assert.equal(m.get('Las tablas deben ser como el manual EPUB, sin thead.')!.ruleId, 'TBL-01')
  assert.equal(m.get('Las tablas deben ser como el manual EPUB, sin thead.')!.value, 'reference')
  assert.equal(m.get('La línea de las notas al pie (foot-line) debe ser corta.')!.value, 'short')
  assert.equal(m.get('Sangría de las notas: 1.5em')!.ruleId, 'NOTE-03')
  assert.equal(m.get('Sangría de las notas: 1.5em')!.value, 1.5)
  assert.equal(m.get('1 | CSS order by vertical')!.value, 'vertical')
  assert.equal(m.get('Usar la fuente Garamond en todo el libro.')!.ruleId, undefined, 'no rule: an open question')
})

test('AI matching (Groq): request shape, parsing, and a clear message on a refused key', async () => {
  const items = [{ text: 'Tables must not have header cells', where: 'row 2' }, { text: 'Use Garamond', where: 'row 3' }]
  let sent: { url: string; body: Record<string, unknown>; auth: string } | undefined
  const ok = (async (url: string, init: RequestInit) => {
    sent = { url, body: JSON.parse(String(init.body)), auth: (init.headers as Record<string, string>).Authorization }
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ matches: [
      { index: 0, ruleId: 'TBL-01', value: 'reference', confidence: 0.9, reason: 'Asks for plain cells.' },
      { index: 1, ruleId: null, value: null, confidence: 0, reason: 'No rule sets fonts.' },
    ] }) } }] }), { status: 200 })
  }) as unknown as typeof fetch
  const s = await matchWithAi(items, { apiKey: 'gsk_test', model: 'openai/gpt-oss-120b' }, ok)
  assert.equal(sent!.url, 'https://api.groq.com/openai/v1/chat/completions')
  assert.equal(sent!.auth, 'Bearer gsk_test')
  assert.equal((sent!.body.response_format as { type: string }).type, 'json_schema')
  assert.equal(s[0].ruleId, 'TBL-01')
  assert.equal(s[0].value, 'reference')
  assert.equal(s[1].ruleId, undefined)
  const refused = (async () => new Response('{}', { status: 401 })) as unknown as typeof fetch
  await assert.rejects(matchWithAi(items, { apiKey: 'bad', model: 'x' }, refused), /API key was refused/)
  await assert.rejects(matchWithAi(items, { apiKey: '', model: 'x' }), /Groq API key/)
})

// ---- V3 rows 16–20, as rules ----------------------------------------------------------------

function book(s: Partial<HouseSettings> = {}) {
  setSettings(s)
  const a = analyze(indesignExport())
  const r = build(a, { styles: a.styles, images: a.images, meta: { ...a.meta, eisbn: EISBN, publisher: 'Editorial Sirio' }, cover: { name: 'cover.png', data: PNG } })
  const f = (n: string) => text(r.files.get(`OEBPS/${n}`)!)
  return { f, css: f('css/style.css') }
}

test('V3 rows 16–20: heading space and size, contents indent, footnote indent — all set by rules', () => {
  let { f, css } = book()
  // row 17: headings always state their size (else readers use their own 2em h1), the title span relative to its label
  assert.match(css, /h2\.Antetitulo_SUPER\n\{\nfont-size:110%;/)
  assert.match(css, /span\.Titulo_SUPER\n\{\nfont-size:165%;/)
  // row 16: space above and below part/chapter/section titles (3em above, 2em below)
  assert.match(css, /h2\.Antetitulo_SUPER\n\{\nfont-size:110%;\ntext-align:center;\nmargin-top:3em;\nmargin-bottom:2em;/)
  // rows 18–19: contents entries flush with wrapped lines hanging in, as in print; back matter entries are toc_1, not chapter entries
  assert.match(css, /p\.toc_1a\n\{\nmargin-left:1\.5em;\ntext-indent:-1\.5em;\n\}/)
  assert.match(f('toc.xhtml'), /<p class="toc_1"><a href="list.xhtml">/)
  // row 20: footnotes indented
  assert.match(css, /p\.Nota-al-pie\n\{\ntext-indent:2em;\n\}/)
  ;({ css } = book({ headingSpaceAboveEm: 5, headingScalePct: 80, tocEntryIndentEm: 0, footnoteIndentEm: 0 }))
  assert.match(css, /h2\.Antetitulo_SUPER\n\{\nfont-size:85%;\ntext-align:center;\nmargin-top:5em;/)
  assert.match(css, /p\.toc_1a\n\{\nmargin-left:0em;\ntext-indent:0em;/)
  assert.match(css, /p\.Nota-al-pie\n\{\ntext-indent:0em;/)
})

test('A11Y-01: a picture without a description warns by default and can be tightened to error', () => {
  assert.equal(ruleById.get('A11Y-01')!.safe, 'warn')
  setSettings({ altRequired: 'error' })
  assert.equal(settings().altRequired, 'error')
  setSettings({})
})

test('phase 2: plain settings come from one schema; the new structural rules change the package', async () => {
  const { setSettings, settings } = await import('../src/engine/settings.ts')
  // a hand-edited file: bad values fall back to the default, good ones stay, numbers are clamped
  setSettings({ navDepth: 9, navFront: 'bogus' as never, coverLinear: 'yes' as never, writeGuide: false })
  assert.equal(settings().navDepth, 3)
  assert.equal(settings().navFront, 'all')
  assert.equal(settings().coverLinear, true)
  assert.equal(settings().writeGuide, false)
  for (const id of ['NOTE-04', 'NAV-05', 'NAV-06', 'FM-02', 'PKG-02', 'PKG-03']) assert.ok(RULES.find((r) => r.id === id)?.key, id)
})

test('file-as: the surname is the last word, and particles (von, de la) stay with the given names', async () => {
  const { fileAs } = await import('../src/engine/epub/package.ts')
  assert.equal(fileAs('Anna Writer'), 'Writer, Anna')
  assert.equal(fileAs('Alexander von Humboldt'), 'Humboldt, Alexander von')
  assert.equal(fileAs('Ursula von der Leyen'), 'Leyen, Ursula von der')
  assert.equal(fileAs('Leonardo da Vinci'), 'Vinci, Leonardo da')
  assert.equal(fileAs('Weigel, Bjoern'), undefined)
  assert.equal(fileAs('Plato'), undefined)
})

test('markup samples keep their extra attributes (aria-*, data-*), and the build writes them', async () => {
  const { parseMarkupSample, sampleOf } = await import('../src/engine/spec/markup.ts')
  const h = parseMarkupSample('chapter-title', '<h2 class="chapter-b" id="chap1" data-part="x" aria-label="Capítulo">Natur</h2>')
  assert.deepEqual(h, { tag: 'h2', class: 'chapter-b', attrs: { 'data-part': 'x', 'aria-label': 'Capítulo' } })
  assert.equal(sampleOf('chapter-title', h!), '<h2 class="chapter-b" data-part="x" aria-label="Capítulo">Natur</h2>')
  const n = parseMarkupSample('noteref', '<sup><a epub:type="noteref" href="#fn-01" role="doc-noteref" title="Nota">1</a></sup>')
  assert.deepEqual(n, { wrap: 'sup', attrs: { title: 'Nota' } })
  const { noteRef } = await import('../src/engine/epub/markup.ts')
  const { setSettings, DEFAULT_SETTINGS } = await import('../src/engine/settings.ts')
  setSettings({ ...DEFAULT_SETTINGS, markup: { noteref: n! } })
  assert.match(noteRef('#fn-1', 'fn_1', '1'), /^<sup><a epub:type="noteref" href="#fn-1" id="fn_1" role="doc-noteref" title="Nota">1<\/a><\/sup>$/)
  setSettings(DEFAULT_SETTINGS)
})

test('Extra CSS (CSS-03) set on a layer or as the house value survives resolve, followed by each layer\'s own css', () => {
  const house = { ...DEFAULT_SETTINGS, extraCss: 'p.house { color: red; }' }
  assert.equal(resolve([], house).settings.extraCss, 'p.house { color: red; }')
  const book = emptyLayer('book', 'b')
  book.values['CSS-03'] = 'p.book { color: blue; }'
  assert.equal(resolve([book]).settings.extraCss, 'p.book { color: blue; }')
  const client = { ...emptyLayer('client', 'c'), css: 'p.client { margin: 0; }' }
  assert.equal(resolve([client], house).settings.extraCss, 'p.house { color: red; }\np.client { margin: 0; }')
})
