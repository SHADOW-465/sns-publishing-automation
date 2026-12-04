// What the Review step counts for a print PDF, built the way the app builds it (PdfFlow: fresh session, no saved
// profile, nothing typed): buildQc → buildFixItems → red / amber, with a breakdown by heading, kind and rule.
// The baseline the in-browser AI step is measured against. Prints counts only, never book text; the full item list
// (which does quote the book) goes to <outDir>/checks.json, so keep outDir out of git.
//   node --max-old-space-size=3000 --import ./test/setup.ts test/ai-checks.ts <print.pdf> <cover.jpg|png> <outDir>
//   LOCK_ALL=1 also marks every paragraph with data-b and verifies the block lock against the PDF (counts and ids only are printed)
//   node --import ./test/setup.ts test/ai-checks.ts --epub <outDir>   (re-count an earlier build from its checks-input.json)
//   SNS_AI_DUMP=1 also writes evidence.json (page evidence + the rules' role per block) and open.json (the open items, for test/ai-eval.ts)
//   SNS_AI_BOXES=<file> (test/ai-boxes.ts) builds with the hybrid structure; SNS_STRUCTURE=rules keeps it rules-only
//   SNS_AI_DECISIONS=<file> lays page-reader decisions on the build; SNS_AI_RESOLVED=<file> closes the items it names (as PdfFlow does)
import { resolve } from 'node:path'
import { writeFileSync, readFileSync, mkdirSync } from 'node:fs'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import { analyzePdf } from '../src/engine/pdfepub/analyze.ts'
import { buildPdfEpub } from '../src/engine/pdfepub/build.ts'
import { rulesFor } from '../src/engine/epub/imprint.ts'
import { readPrintPages } from '../src/engine/pdf/pages.ts'
import { checkEpub } from '../src/engine/check/epub.ts'
import { axePages } from '../src/engine/check/axe.ts'
import { reviewList } from '../src/engine/review/confidence.ts'
import { buildQc } from '../src/engine/review/qc.ts'
import { leftNote, whereOfItem, type DecisionNote } from '../src/engine/review/decisions.ts'
import { isPlaceholderAlt } from '../src/engine/epub/alt.ts'
import { outputViolations } from '../src/engine/output/standards.ts'
import { settings } from '../src/engine/settings.ts'
import { unzip } from '../src/engine/zip.ts'
import { buildFixItems, type FixItem } from '../src/ui/fix-items.ts'
import { nodeRaster } from './raster-node.ts'
import { read } from './samples.ts'
import { localValidator } from './epubcheck.ts'
import { jsdomAxe } from './axe-node.ts'
import { gatedWrite } from './gate-run.ts'

type Pic = { path: string; alt: string; decorative: boolean; caption: string; source: string; approved: boolean }

/** PdfFlow.needsPictureDescription with nothing typed yet */
const needsAlt = (p: Pic) => !p.decorative && (!p.alt.trim() || isPlaceholderAlt(p.alt) || p.alt.trim() === p.caption.trim())

/** PdfFlow.leftNow on a fresh session: nothing acked, no alt typed, a cover given. */
function leftNow(i: { structure: ReturnType<typeof reviewList>; pictures: Pic[]; sections: { file: string; nav?: string; type?: string }[]; profile?: string }): DecisionNote[] {
  const todo = i.pictures.filter(needsAlt)
  const pendingAi = i.pictures.filter((p) => p.source === 'ai' && !p.approved && (p.decorative || (!!p.alt.trim() && !isPlaceholderAlt(p.alt))))
  const file = (p: string) => p.replace('images/', '')
  const pic = (p: string, why: string) => ({ label: `Picture ${file(p)}: ${why}`, where: `picture file ${file(p)}` })
  const kind = (i.profile ?? settings().defaultProfile) === 'standard' ? 'standard-epub' as const : 'accessible-epub' as const
  return [
    ...i.structure.items.filter((it) => !it.id.startsWith('note:')).map((it) => leftNote('Structure', { label: it.title, where: whereOfItem(it, i.sections as never) })),
    ...todo.map((p) => ({ ...leftNote('Pictures', pic(p.path, 'no description yet')), chosen: 'Left without a description.' })),
    ...pendingAi.filter((p) => !todo.includes(p)).map((p) => ({ ...leftNote('Pictures', pic(p.path, 'AI description not approved yet')), how: 'ai' as const })),
    ...outputViolations(kind, settings()).filter((p) => p.level === 'error').map((p) => leftNote('Book details', { label: p.message, where: p.ruleId ? `rule ${p.ruleId}` : undefined })),
  ]
}

const tally = (items: FixItem[], key: (i: FixItem) => string) => {
  const m = new Map<string, { red: number; amber: number }>()
  for (const i of items) {
    const k = key(i)
    const v = m.get(k) ?? { red: 0, amber: 0 }
    v[i.severity]++
    m.set(k, v)
  }
  return [...m].sort((a, b) => b[1].red + b[1].amber - (a[1].red + a[1].amber))
}

export function printCounts(items: FixItem[], label: string, kindOf: (i: FixItem) => string = (i) => i.tech?.source ?? '?') {
  const red = items.filter((i) => i.severity === 'red').length
  console.log(`\n== ${label}: red ${red}, amber ${items.length - red}, total ${items.length}`)
  const show = (title: string, rows: ReturnType<typeof tally>) => {
    console.log(`-- by ${title}`)
    for (const [k, v] of rows) console.log(`${String(v.amber).padStart(6)} amber ${String(v.red).padStart(5)} red  ${k}`)
  }
  show('heading', tally(items, (i) => i.headingKey))
  show('heading / kind', tally(items, (i) => `${i.headingKey} / ${kindOf(i)}`))
  show('rule', tally(items, (i) => i.tech?.rule ?? '(none)'))
  show('fix kind', tally(items, (i) => i.fixKind))
}

const args = process.argv.slice(2)
const out = resolve(args[0] === '--epub' ? args[1] : args[2] ?? 'out')
mkdirSync(out, { recursive: true })
let input: { epub: string; source: unknown; review: never[]; pictures: Pic[]; sections: { file: string; nav: string; type: string }[]; styles: never[]; meta: never; notes: never }
if (args[0] === '--epub') input = JSON.parse(readFileSync(resolve(out, 'checks-input.json'), 'utf8'))
else {
  const [pdf, cover] = args
  const t = Date.now()
  const data = read(resolve(pdf))
  const book = await analyzePdf(pdfjs, data, nodeRaster, {}, (d, n) => d % 80 === 0 && console.log(`read ${d}/${n}`), { splitSpreads: true })
  if (process.env.SNS_AI_DUMP) {
    const roleOfStyle = new Map(book.styles.map((s) => [s.key, s.role]))
    const rules: Record<string, string> = {}
    for (const e of book.evidence ?? []) for (const b of e.blocks) if (b.kind === 'text' && b.style && roleOfStyle.has(b.style)) rules[b.id] = roleOfStyle.get(b.style)!
    mkdirSync(out, { recursive: true })
    writeFileSync(resolve(out, 'evidence.json'), JSON.stringify({ evidence: book.evidence, rules }))
  }
  const boxes = process.env.SNS_AI_BOXES ? JSON.parse(readFileSync(process.env.SNS_AI_BOXES, 'utf8')) : undefined
  const decisions = process.env.SNS_AI_DECISIONS ? JSON.parse(readFileSync(process.env.SNS_AI_DECISIONS, 'utf8')) : undefined
  const r = await buildPdfEpub(book, { styles: book.styles, meta: book.meta, rules: rulesFor(book.meta.language), cover: { name: 'cover.jpg', data: read(resolve(cover)) }, alt: {}, ai: {}, sectionNav: {}, lockAll: !!process.env.LOCK_ALL, decisions, boxes, structure: process.env.SNS_STRUCTURE === 'rules' ? 'rules' : 'hybrid' }, nodeRaster)
  if (r.structure) {
    writeFileSync(resolve(out, 'structure.json'), JSON.stringify({ tier: r.structure.tier, summary: r.structure.summary, disagree: r.structure.rows.filter((x) => x.why) }))
    console.log(`structure (hybrid, ${r.structure.tier}): ${JSON.stringify(r.structure.summary)}`)
  }
  if (decisions && r.lockStats) console.log(`ai lock: mismatches ${r.lockStats.mismatches.length}, missing ${r.lockStats.missing.length}`)
  if (r.lockStats) {
    const left = r.lockStats.leftOut.map((g) => `${g.ids.length} ${g.reason}`).join(', ') || '0'
    console.log(`block lock: checked ${r.lockStats.checked}, matched ${r.lockStats.matched}, left out on purpose (${left}), mismatches ${r.lockStats.mismatches.length}${r.lockStats.mismatches.length ? ` (${r.lockStats.mismatches.slice(0, 30).join(' ')})` : ''}, missing ${r.lockStats.missing.length}${r.lockStats.missing.length ? ` (${r.lockStats.missing.slice(0, 30).join(' ')})` : ''} of ${Object.keys(book.lock ?? {}).length}`)
  }
  await gatedWrite('epub', r.epub, resolve(out, 'book.epub'), r.review, { source: r.source, extra: r.fontsReport, client: book.meta.publisher, book: book.meta.eisbn })
  const printLayout = await readPrintPages(pdfjs as never, data)
  console.log(`built in ${((Date.now() - t) / 1000).toFixed(0)} s`)
  writeFileSync(resolve(out, 'book-built.epub'), r.epub) // the gate may refuse book.epub; the count needs the file either way
  input = {
    epub: 'book-built.epub',
    source: { ...r.source, printLayout },
    review: r.review as never,
    pictures: r.pictures,
    sections: r.sections.map((s) => ({ file: s.file, nav: s.nav, type: s.type })),
    styles: book.styles as never,
    meta: book.meta as never,
    notes: book.notes as never,
  }
  writeFileSync(resolve(out, 'checks-input.json'), JSON.stringify(input))
}

const epub = new Uint8Array(readFileSync(resolve(out, input.epub)))
const files = unzip(epub)
const report = checkEpub(files, input.source as never)
const ec = await localValidator(epub)
const ax = await axePages(files, jsdomAxe)
const a11y = ax && { ...ax, by: 'axe-core' }
const meta = input.meta as { profile?: string; title: string; authors: string; publisher: string; eisbn: string }
const structure = reviewList({
  styles: (input.styles as { key: string; unsure?: boolean; reason?: string }[]).map((s) => ({ ...s, outClass: '', role: 'p' as const, evidence: undefined, action: undefined })) as never,
  sources: {},
  meta,
  sections: input.sections,
  notes: [],
  noteFindings: input.notes,
})
const left = leftNow({ structure, pictures: input.pictures, sections: input.sections, profile: meta.profile })
const runs = [
  { label: 'Review step, EPUBCheck run (desktop / local service)', ec },
  { label: 'Review step, EPUBCheck not run (static web app with no /api/epubcheck)', ec: null },
]
const dump: Record<string, unknown> = {}
for (const v of runs) {
  const sections = buildQc({ files, base: 'OEBPS/', report, review: input.review, ec: v.ec, a11y, left })
  const resolved = process.env.SNS_AI_RESOLVED ? new Map(Object.entries(JSON.parse(readFileSync(process.env.SNS_AI_RESOLVED, 'utf8')) as Record<string, never>)) : undefined
  const res = buildFixItems({ sections, bookSections: input.sections, clientWritesAlt: settings().clientWritesAlt, resolved })
  if (process.env.SNS_AI_DUMP && v.ec) {
    const open = new Set(res.items.map((i) => i.id))
    writeFileSync(resolve(out, 'open.json'), JSON.stringify(sections.flatMap((s) => s.items).filter((i) => open.has(i.id)).map((i) => ({ rule: i.rule, kind: i.kind, file: i.file, page: i.page, msg: i.msg }))))
  }
  if (resolved) console.log(`decided by the page reader: ${res.decided.length}`)
  const kind = new Map(sections.flatMap((s) => s.items.map((i) => [i.id, `${i.kind} [${i.source}]`] as const)))
  printCounts(res.items, v.label, (i) => kind.get(i.id) ?? (i.id.startsWith('not-run:') ? 'Check did not run' : '?'))
  console.log(`   hidden picture items (client writes alt): ${res.hiddenAltCount}; left-unsure notes fed in: ${left.length}; EPUBCheck ${v.ec ? `${v.ec.errors.length} errors / ${v.ec.warnings.length} warnings` : 'not run'}; a11y ${a11y ? `${a11y.errors.length} errors` : 'not run'}`)
  dump[v.label] = res.items.map((i) => ({ id: i.id, severity: i.severity, heading: i.headingKey, kind: kind.get(i.id), source: i.tech?.source, rule: i.tech?.rule, fixKind: i.fixKind, where: i.where, page: i.preview?.page, file: i.preview?.file, raw: i.tech?.raw }))
}
writeFileSync(resolve(out, 'checks.json'), JSON.stringify(dump, null, 1))
console.log(`\n→ ${out}/checks.json`)
