// Plain problem cards: the sentence a person sees never carries a rule code, a file name, or a style class.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildFixItems } from '../src/ui/fix-items.ts'
import type { QcHeadingKey, QcItem, QcSection } from '../src/engine/review/qc.ts'
import { PLAIN_FALLBACK, PROBLEM_RULE_IDS, cardText, hasBrokenTemplate, plainCard, visibleLeaks } from '../src/ui/plain-words.ts'

const RULE = /[A-Z]{2,5}-\d{2,3}/
const FILE = /\.(?:xhtml|html|css)\b/i
const CSS = /\b[a-z]+\.[A-Za-z_]+\b/
const STYLE = /\b[A-Za-z][A-Za-z0-9]*_[A-Za-z0-9_]+\b/

function visible(card: ReturnType<typeof plainCard>): string {
  return cardText(card)
}

function assertPlain(text: string, label: string) {
  assert.equal(visibleLeaks(text), false, label)
  assert.doesNotMatch(text, RULE, label)
  assert.doesNotMatch(text, FILE, label)
  assert.doesNotMatch(text, CSS, label)
  assert.doesNotMatch(text, STYLE, label)
}

const STYLE_ALIGN = 'Style p.Parte_NUMERO is set to “default” alignment, but 3 of 3 of its paragraphs are “center” in the source.'
const TOC = 'TOC entry "PRIMERA PARTE Identifica tu programación subconsciente" could not be linked to any section.'

/** One real shape from each generator that writes a finding a card can show. */
const GENERATORS: { name: string; msg: string; rule?: string; expect?: RegExp }[] = [
  { name: 'indesign alignment', msg: STYLE_ALIGN, expect: /Part number heading should be centred/ },
  { name: 'indesign toc', msg: TOC, expect: /Chapter list link is broken: PRIMERA PARTE Identifica tu programación subconsciente/ },
  { name: 'indesign toc page', msg: 'TOC entry "Chapter One" linked by page number only (text did not match a heading).', expect: /Chapter list link only uses the page number: Chapter One/ },
  { name: 'indesign style read', msg: 'Style “Parte_NUMERO” (3×) is read as: part-label', expect: /Part number heading is used 3 times/ },
  { name: 'pdfepub contents', msg: 'Contents entry "PRIMERA PARTE" could not be linked to a section.', expect: /Chapter list link is broken: PRIMERA PARTE/ },
  { name: 'wordepub contents', msg: '4 entries of the contents page match no section, so they are not links.', expect: /contents page/i },
  { name: 'epub alignment', msg: 'Page 12: “Hello world” is flush left in the e-book but centred in print.', expect: /On page 12, this line should be centred, like the printed page: Hello world/ },
  { name: 'epub indent', msg: 'Page 4: “A line of the book” starts at the margin in the e-book (class p.Body_Text) but has a first-line indent in print.', expect: /On page 4, the printed page says this line has a first-line indent: A line of the book/ },
  { name: 'epub alt', msg: 'Picture images/cover.jpg has no alt attribute.', expect: /A picture needs picture words/ },
  { name: 'epub description', msg: 'Picture images/fig.png has no description. Describe it, or mark it as decorative.', expect: /picture words, or mark it as decoration/ },
  { name: 'epub empty heading', msg: 'Empty heading <h2>: screen readers announce a blank heading.', expect: /heading/i },
  { name: 'epub rsc', msg: 'Empty <dc:title> in the package metadata (EPUBCheck RSC-005). Fill it in or leave it out.', rule: 'RSC-005' },
  { name: 'epub opf', msg: 'cover.jpg is really a PNG image but is declared as image/jpeg (EPUBCheck OPF-029).', rule: 'OPF-029' },
  { name: 'epub pkg', msg: 'photo.jpeg is a JPEG image with the wrong file extension (EPUBCheck PKG-022).', rule: 'PKG-022' },
  { name: 'epub unstyled', msg: 'Classes used in the text but not defined in the stylesheet (the text shows unstyled): Parte_NUMERO (3×, e.g. chapter01.xhtml).' },
  { name: 'epub language', msg: '"zz-ZZ" is not a valid language code (use e.g. es-ES, en-GB).', expect: /zz-ZZ/ },
  { name: 'guards image', msg: 'IMG-011: 2 pictures have no image file in the package, for example “fig_01.png”. The reader would show a broken picture.', rule: 'IMG-011' },
  { name: 'guards section', msg: 'SEM-001: chapter01.xhtml should be epub:type="chapter" but is epub:type="bodymatter".', rule: 'SEM-001' },
  { name: 'guards caption', msg: 'FIG-003: a caption paragraph sits after </figure> (<p class="caption">Pie</p>). The caption belongs inside the figure, in a figcaption.', rule: 'FIG-003' },
  { name: 'qc soft hyphen', msg: 'NAV-008: Contents entry has a soft hyphen on page 12', rule: 'NAV-008', expect: /hidden dash/ },
  { name: 'qc picture words', msg: 'TXT-007: Picture is missing alt text on page 12', rule: 'TXT-007', expect: /picture words/ },
  { name: 'pdfua heading', msg: 'PHD-002: the heading “PRIMERA PARTE” (H1) stands right above “El título” (H2) on page 3. A kicker and its title get the same tag.', rule: 'PHD-002', expect: /PRIMERA PARTE/ },
  { name: 'pdfua running head', msg: 'PAR-001: the running head or folio “Chapter One” is still in the reading order on 4 pages (from page 2). It belongs in artifacts, not in the tag tree.', rule: 'PAR-001', expect: /Chapter One/ },
  { name: 'pdfua picture', msg: 'PFG-001: 2 painted picture(s) are neither in the structure tree nor marked decorative, on page 9.', rule: 'PFG-001' },
  { name: 'pdfua note link', msg: 'PNT-004: removed 2 link rectangle(s) stacked under another link on the same picture; a reader can click only the topmost.', rule: 'PNT-004' },
  { name: 'pdfua lang', msg: 'Document language (/Lang) is missing.', expect: /^The book language is missing\.$/ },
  { name: 'pdfua structure', msg: 'No structure tree (untagged PDF).', expect: /reading structure/ },
  { name: 'pdfua mark', msg: 'MarkInfo /Marked is not true.', expect: /screen reader/ },
  { name: 'pdfua id', msg: 'XMP metadata lacks the PDF/UA identifier (pdfuaid:part).', expect: /accessible PDF label/ },
  { name: 'pdfua parents', msg: 'Page 7 has no StructParents entry.', expect: /Page 7 is missing from the reading structure/ },
  { name: 'conform chapter', msg: 'HD-07: chapter01.xhtml has no h2 chapter title', rule: 'HD-07' },
  { name: 'export gate', msg: 'VAL-001: export blocked while 3 problems to fix remain. Fix them, or export with a typed reason.', rule: 'VAL-001' },
  { name: 'epub validate alt', msg: 'Image without alt attribute: images/a.jpg', expect: /picture words/ },
  { name: 'axe help', msg: 'chapter01.xhtml: Images must have alternate text (axe image-alt, 2 places)', expect: /picture words/ },
  { name: 'gate heading jump', msg: 'chapter01.xhtml: heading level jumps from h2 to h4 ("PRIMERA PARTE")', expect: /PRIMERA PARTE/ },
  { name: 'reference diff', msg: 'Differs from your reference: paragraph classes changed.', expect: /reference/i },
]

test('screenshot cards say the problem in a plain sentence and keep the book’s words', () => {
  const style = plainCard(STYLE_ALIGN)
  const toc = plainCard(TOC)
  assert.match(visible(style), /Part number heading should be centred/)
  assert.match(visible(toc), /Chapter list link is broken: PRIMERA PARTE/)
  assert.match(visible(toc), /programación subconsciente/)
  assertPlain(visible(style), 'style card')
  assertPlain(visible(toc), 'toc card')
  assert.equal(style.raw, STYLE_ALIGN)
  assert.equal(toc.raw, TOC)
  assert.match(style.css ?? '', /p\.Parte_NUMERO/)
  assert.equal(style.code, undefined)
})

test('every generator shape becomes a plain card, with the original kept for Tech details', () => {
  for (const g of GENERATORS) {
    const card = plainCard(g.msg, g.rule)
    assertPlain(visible(card), g.name)
    assert.equal(card.raw, g.msg.replace(/\s+/g, ' ').trim(), g.name)
    if (g.expect) assert.match(visible(card), g.expect, `${g.name}: ${visible(card)}`)
    if (g.rule) assert.equal(card.code, g.rule, g.name)
    if (visibleLeaks(g.msg)) assert.equal(visible(card).includes(g.msg), false, g.name)
  }
})

test('a line we cannot say plainly falls back, and a line that is already plain stays', () => {
  const junk = 'See p.Weird_Class in chapter01.xhtml (ZZZ-999).'
  const card = plainCard(junk)
  assert.equal(card.title, PLAIN_FALLBACK)
  assert.equal(card.body, '')
  assert.equal(card.raw, junk)
  assert.match(card.css ?? '', /Weird_Class/)
  assert.equal(card.code, 'ZZZ-999')
  assertPlain(visible(card), 'fallback')

  const kettle = plainCard('The kettle is boiling.')
  assert.equal(kettle.title, 'The kettle is boiling.')
  assert.equal(kettle.raw, 'The kettle is boiling.')

  const kept = plainCard('Add the InDesign EPUB export.')
  assert.match(kept.title, /InDesign/)
  assertPlain(visible(kept), 'indesign note')

  const skipped = plainCard('EPUBCheck did not run here.')
  assert.match(skipped.title, /EPUBCheck did not run here/)
})

test('every inventoried rule id stays out of the visible card, including the fix list', () => {
  const items: QcItem[] = PROBLEM_RULE_IDS.map((id) => ({
    id,
    level: 'error',
    heading: 'text' as QcHeadingKey,
    kind: 'Note',
    source: 'Sweep',
    rule: id,
    file: 'OEBPS/chapter01.xhtml',
    page: '12',
    msg: `${id}: see p.Parte_NUMERO in chapter01.xhtml. The heading “PRIMERA PARTE” needs a look.`,
  }))
  const section: QcSection = {
    key: 'text',
    title: 'Text',
    checks: '',
    items,
    errors: items.length,
    warnings: 0,
    notRun: [],
  }
  const built = buildFixItems({ sections: [section], bookSections: [{ file: 'chapter01.xhtml', type: 'chapter' }] })
  assert.equal(built.items.length, PROBLEM_RULE_IDS.length)
  for (const id of PROBLEM_RULE_IDS) {
    const card = plainCard(`${id}: see p.Parte_NUMERO in chapter01.css`, id)
    assertPlain(visible(card), id)
    assert.equal(card.code, id)
    assert.equal(card.raw.includes(id), true)
  }
  for (const item of built.items) {
    const shown = [item.title, item.detail !== item.title ? item.detail : '', item.where].filter(Boolean).join(' ')
    assertPlain(shown, item.id)
    assert.match(shown, /PRIMERA PARTE/)
    assert.equal(item.where, 'Chapter 1, page 12')
    assert.equal(item.tech?.raw, items.find((i) => i.id === item.id)?.msg)
    assert.equal(item.tech?.rule, item.id)
    assert.match(item.tech?.css ?? '', /Parte_NUMERO/)
    assert.match(item.tech?.file ?? '', /chapter01\.xhtml/)
    assert.equal(shown.includes(item.tech?.raw ?? 'NO'), false)
  }
})

test('UO-01: broken template sentences, empty blanks, and pageBreakSource jargon become clean plain cards', () => {
  const cases: { name: string; msg: string; expect: RegExp }[] = [
    {
      name: 'grey placeholder image',
      msg: "cambia_cover.jpg is missing or only InDesign's grey placeholder — replace it before final download.",
      expect: /^A picture is missing or still a grey placeholder from InDesign\. Replace it before final download\.$/,
    },
    {
      name: 'grey placeholder image with page',
      msg: "cambia_fig_01.jpg on page 12 is missing or only InDesign's grey placeholder.",
      expect: /^A picture on page 12 is missing or still a grey placeholder from InDesign\. Replace it before final download\.$/,
    },
    {
      name: 'empty E-book ISBN legacy',
      msg: 'E-book ISBN "" is missing or not a valid ISBN-13.',
      expect: /^No E-book ISBN is entered yet\. Type the 13-digit number below\.$/,
    },
    {
      name: 'empty E-book ISBN new',
      msg: 'E-book ISBN is missing.',
      expect: /^No E-book ISBN is entered yet\. Type the 13-digit number below\.$/,
    },
    {
      name: 'invalid E-book ISBN',
      msg: 'E-book ISBN "978" is not a valid 13-digit ISBN.',
      expect: /^The E-book ISBN is not a valid 13-digit number\. Check the digits and save again\.$/,
    },
    {
      name: 'missing cover',
      msg: 'No cover uploaded — used the cover image from the InDesign export.',
      expect: /^No cover image was added yet\. The placeholder cover from InDesign is being used — add the real cover in Step 1\.$/,
    },
    {
      name: 'pageBreakSource jargon',
      msg: 'Page navigation is declared without pageBreakSource.',
      expect: /^This e-book has page numbers, but it does not name the printed book they came from\. Add the Print ISBN in Book details\.$/,
    },
  ]
  for (const c of cases) {
    const card = plainCard(c.msg)
    const shown = visible(card)
    assert.match(shown, c.expect, `${c.name}: ${shown}`)
    assert.equal(hasBrokenTemplate(shown), false, `${c.name}: broken template in "${shown}"`)
    assert.equal(visibleLeaks(shown), false, `${c.name}: visible leaks in "${shown}"`)
    assertPlain(shown, c.name)
    assert.equal(card.raw, c.msg, c.name)
  }

  // tidy() preserves clause separators (em-dash, en-dash, colon)
  assert.equal(plainCard('First part — second part.').title, 'First part — second part.')
  assert.equal(plainCard('First part – second part.').title, 'First part – second part.')
  assert.equal(plainCard('Note: check this line.').title, 'Note: check this line.')

  // scrub() never leaves a bare image extension dangling after removing an underscore filename
  const scrubbed = plainCard('The image cambia_cover.jpg could not be read from the archive.')
  assert.equal(hasBrokenTemplate(visible(scrubbed)), false, visible(scrubbed))
  assert.equal(visibleLeaks(visible(scrubbed)), false, visible(scrubbed))
  assert.doesNotMatch(visible(scrubbed), /(?:^|\s)\.jpg\b/i)

  // hasBrokenTemplate detects each broken template shape
  assert.equal(hasBrokenTemplate('E-book ISBN "" is missing.'), true)
  assert.equal(hasBrokenTemplate('E-book ISBN “” is missing.'), true)
  assert.equal(hasBrokenTemplate('.jpg is missing'), true)
  assert.equal(hasBrokenTemplate('E-book ISBN is not a valid.'), true)
  assert.equal(hasBrokenTemplate('Page navigation is declared without pageBreakSource.'), true)
  assert.equal(hasBrokenTemplate('No cover image was added yet — add it in Step 1.'), false)
})
