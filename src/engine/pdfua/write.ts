import { PDFDocument, PDFName, PDFArray, PDFDict, PDFRef, PDFNumber, PDFHexString, PDFString, PDFStream, PDFRawStream, type PDFPage, type PDFObject } from 'pdf-lib'
import { tokenize, paints, rewrite, stripMarked, type Op, type Paint, type Owner, type Box } from './content.ts'
import { pageContent, pageResources, streamBytes, latin1, fromLatin1, trimOf, trimBoxOf, insideBox, type FormCache } from './pages.ts'
import { imageList, figureLabel, type SNode, type Structure } from './structure.ts'
import { endnotePairs } from './notes.ts'
import { isFrameOrRule, leaves, ornamentMarks, MIN_PICTURE } from './figures.ts'
import type { PdfBook, PLine } from '../pdfepub/analyze.ts'
import type { ReviewItem } from '../epub/package.ts'
import { confidentLanguage } from '../lang.ts'
import { indexNumberSpans } from './indexlinks.ts'
import { headingGuards, structureGuards } from './guards.ts'
import { cutPage } from './tocsplit.ts'
import { cutLabels, opText } from './labelcut.ts'
import { LIST_MARK, pageTop } from '../pdf/layout.ts'

// =============================================================================================
// Accessible PDF writer: re-tags the document from scratch (PDF/UA-1).
// Old tags are removed, every painting operator is marked (tag with MCID, or /Artifact), and a
// new structure tree, ParentTree, bookmarks, XMP (pdfuaid) and viewer settings are written.
// =============================================================================================

export interface UaMeta {
  title: string
  author: string
  lang: string
  subject: string
  keywords: string
}

export interface PagePlan {
  src: string
  ops: Op[]
  paints: (Paint | null)[]
}

/** How long one stage may run before we stop and say so, in milliseconds. Eight minutes. */
export const STAGE_LIMIT_MS = 8 * 60 * 1000

/**
 * Parse every page once: its content operators and where each one draws.
 * Yields every few pages so the screen can show progress, and stops with a plain message if this
 * stage runs past the limit (a file that would otherwise sit forever on the last "reading" line).
 */
export async function planPages(
  data: Uint8Array,
  onProgress?: (done: number, total: number, stage?: string) => void,
  opts?: { stageLimitMs?: number },
): Promise<{ doc: PDFDocument; pages: PagePlan[] }> {
  const doc = await PDFDocument.load(data, { updateMetadata: false, ignoreEncryption: true })
  const pdfPages = doc.getPages()
  const pages: PagePlan[] = []
  const limit = opts?.stageLimitMs ?? STAGE_LIMIT_MS
  const started = Date.now()
  const forms: FormCache = new Map()
  for (let i = 0; i < pdfPages.length; i++) {
    if (Date.now() - started >= limit) {
      throw new Error(`Planning the tags stopped on page ${i + 1} of ${pdfPages.length}, after ${Math.max(1, Math.round(limit / 60000))} minute${limit >= 120_000 ? 's' : ''}. The file is too large to tag in one go. Analyse is available again. Leave out the plates PDF and run that on its own, or split the book.`)
    }
    const p = pdfPages[i]
    const src = pageContent(doc, p)
    const ops = tokenize(src)
    pages.push({ src, ops, paints: paints(ops, pageResources(doc, p, forms)) })
    if (i % 4 === 3 || i === pdfPages.length - 1) {
      onProgress?.(i + 1, pdfPages.length, 'Planning the tags')
      await new Promise((r) => setTimeout(r, 0))
    }
  }
  return { doc, pages }
}

/** Intersection over union: 1 for the same rectangle, near 0 for a small one inside a large one. */
const overlap = (a: Box, b: Box) => {
  const w = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)
  const h = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0)
  if (w <= 0 || h <= 0) return 0
  const both = w * h
  return both / Math.max(1, (a.x1 - a.x0) * (a.y1 - a.y0) + (b.x1 - b.x0) * (b.y1 - b.y0) - both)
}

const centreIn = (b: Box, f: Box, pad = 2) => {
  const cx = (b.x0 + b.x1) / 2
  const cy = (b.y0 + b.y1) / 2
  return cx >= f.x0 - pad && cx <= f.x1 + pad && cy >= f.y0 - pad && cy <= f.y1 + pad
}

/** The layout line a text-showing operator belongs to (baseline + horizontal range). */
function lineFor(p: Extract<Paint, { kind: 'text' }>, lines: PLine[], H: number, shown = ''): PLine | undefined {
  const yb = H - p.y
  // lines on this baseline; the horizontally nearest wins (trailing spaces fall just past a
  // line's end, and positions inside a line are only known up to its last Td/Tm)
  let best: PLine | undefined
  let bestD = Infinity
  for (const l of lines) {
    if (Math.abs(l.base - yb) >= Math.max(1.5, p.size * 0.35)) continue
    const dx = p.x < l.x0 ? l.x0 - p.x : p.x > l.x1 ? p.x - l.x1 : 0
    const d = dx + Math.abs(l.base - yb)
    if (d < bestD) (best = l), (bestD = d)
  }
  // the position inside an operator group is only known up to its last Td/Tm, so the words after a label ("20." then "Ausonius,") sit at the label's x:
  // when the text shown belongs to another line on the baseline and not to the nearest one, that line owns it
  const flat = (s: string) => s.replace(/\s+/g, '')
  const text = flat(shown)
  if (best && text.length >= 3 && !flat(best.text).includes(text) && !text.startsWith(flat(best.text))) {
    const mine = lines.find((l) => l !== best && Math.abs(l.base - yb) < Math.max(1.5, p.size * 0.35) && flat(l.text).includes(text) && Math.abs(l.x0 - p.x) < Math.max(40, p.size * 4))
    if (mine) return mine
  }
  return bestD < Math.max(40, p.size * 4) ? best : undefined
}

export function writeUa(
  plan: { doc: PDFDocument; pages: PagePlan[] }, book: PdfBook, st: Structure, meta: UaMeta,
  opts: { cropToTrim: boolean; frontPages?: { page: number; label: string }[]; bookmarkLevels?: number; indexLinks?: boolean; noteLinks?: boolean; runningHeads?: 'artifact' | 'keep'; headingLevels?: 'contiguous' | 'consistent'; stackedLinks?: 'topmost' | 'all' },
): { pdf: Promise<Uint8Array>; review: ReviewItem[]; stats: Record<string, number> } {
  const { doc } = plan
  const ctx = doc.context
  const review: ReviewItem[] = []
  const pages = doc.getPages()
  const pageRefs = pages.map((p) => p.ref)
  const mcrs = new Map<SNode, { page: number; mcid: number }[]>()
  const figureOf = new Map<PLine, SNode>()
  for (const f of st.figures) for (const l of f.lines) if (f.node) figureOf.set(l, f.node)

  // Note numbers are their own short lines. Each one becomes a Link inside a Reference, and the
  // glyphs are tagged as that Link (an annotation alone leaves the number in the paragraph).
  let structSeq = st.nodes.reduce((m, n) => Math.max(m, n.id), 0) + 1
  const adopt = (n: SNode) => {
    n.id = structSeq++
    st.nodes.push(n)
    return n
  }
  const notePlans: { refLine: PLine; link: SNode; note: SNode; noteLine: PLine; backLink?: SNode; id: string }[] = []
  const noteRefLine = new Map<PLine, SNode>()
  const usedNoteRefs = new Set<PLine>()
  const noteEls = st.nodes.filter((n) => n.tag === 'Note' && n.lines.length).sort((a, b) => a.lines[0].page - b.lines[0].page || a.lines[0].y - b.lines[0].y)
  for (const note of noteEls) {
    const id = note.lines.map((l) => l.text.trim()).join(' ').match(/^(\d{1,3}|[*†‡])/)?.[1]
    if (!id) continue
    const here = note.lines[0]
    const candidates: { l: PLine; host: SNode }[] = []
    for (const [l, host] of st.owner) {
      if (usedNoteRefs.has(l) || host === note || host.tag === 'Note') continue
      if (l.text.trim() !== id || l.size > book.bodySize * 0.8) continue
      if (l.page > here.page || (l.page === here.page && l.y >= here.y)) continue
      candidates.push({ l, host })
    }
    candidates.sort((a, b) => b.l.page - a.l.page || b.l.y - a.l.y)
    const ref = candidates[0]
    if (!ref) continue
    const link = adopt({ id: -1, tag: 'Link', kids: [], lines: [ref.l], text: `Note ${id}` })
    const reference = adopt({ id: -1, tag: 'Reference', kids: [link], lines: [] })
    ref.host.kids.push(reference)
    noteRefLine.set(ref.l, link)
    notePlans.push({ refLine: ref.l, link, note, noteLine: note.lines[0], id })
    usedNoteRefs.add(ref.l)
  }
  // end notes: numbered entries of a notes section, wherever it sits in the book
  for (const pr of endnotePairs(st, book, usedNoteRefs)) {
    const id = String(pr.entry.n)
    const link = adopt({ id: -1, tag: 'Link', kids: [], lines: [pr.ref], text: `Note ${id}` })
    pr.refHost.kids.push(adopt({ id: -1, tag: 'Reference', kids: [link], lines: [] }))
    noteRefLine.set(pr.ref, link)
    usedNoteRefs.add(pr.ref)
    let backLink: SNode | undefined
    if (pr.entry.own) {
      // the number is its own piece of text: it becomes the link back
      backLink = adopt({ id: -1, tag: 'Link', kids: [], lines: [pr.entry.line], text: `Return from note ${id}` })
      pr.entry.host.kids.push(adopt({ id: -1, tag: 'Reference', kids: [backLink], lines: [] }))
      noteRefLine.set(pr.entry.line, backLink)
    }
    notePlans.push({ refLine: pr.ref, link, note: pr.entry.host, noteLine: pr.entry.line, backLink, id })
  }
  let unmatchedText = 0
  let taggedOps = 0
  let artifactOps = 0
  let slugOps = 0
  let droppedLinks = 0
  let cutLeft = 0
  let labelsCut = 0
  const placedLinks = new Map<number, Box[]>() // link rectangles already on each page: a link the tool would add on top of one is a duplicate
  let pictures = 0
  const lostPictures: { page: number; box: Box }[] = []

  // ---- 1. forget the old tagging ----
  for (const k of ['StructTreeRoot', 'MarkInfo', 'Outlines', 'Metadata']) doc.catalog.delete(PDFName.of(k))
  const strippedForms = new Set<string>()
  const stripForms = (res: PDFDict | undefined) => {
    const xo = res?.lookupMaybe(PDFName.of('XObject'), PDFDict)
    if (!xo) return
    for (const [, v] of xo.entries()) {
      if (!(v instanceof PDFRef) || strippedForms.has(v.toString())) continue
      const s = ctx.lookup(v)
      if (!(s instanceof PDFStream) || s.dict.get(PDFName.of('Subtype'))?.toString() !== '/Form') continue
      strippedForms.add(v.toString())
      // marked content inside forms would clash with the page-level tagging: keep only /OC
      const src = latin1(streamBytes(doc, v))
      const res2 = stripMarked(src, tokenize(src))
      const dict = s.dict.clone(ctx)
      for (const k of ['Filter', 'DecodeParms', 'Length', 'StructParents', 'StructParent']) dict.delete(PDFName.of(k))
      ctx.assign(v, ctx.flateStream(fromLatin1(res2), Object.fromEntries(dict.entries().map(([k, val]) => [k.asString().slice(1), val]))))
      stripForms(s.dict.lookupMaybe(PDFName.of('Resources'), PDFDict))
    }
  }

  // ---- 2. mark every painting operator ----
  pages.forEach((page, i) => {
    const pp = plan.pages[i]
    const layout = book.pages[i]
    const H = pageTop(layout)
    const figs = st.figures.filter((f) => f.page === i && f.node)
    const trim = trimOf(page)
    const trimBox = trimBoxOf(page)
    const covered = new Set<PLine>()
    const looseMarks: Box[] = []
    // a contents run "A • B • C" is one TOCI per topic: cut its text-showing operators at the bullets (PTC-002)
    let forced = new Map<number, SNode | null>()
    const runs = st.splits.filter((sp) => sp.lines.some((l) => l.page === i))
    if (runs.length) {
      const cut = cutPage(pp, i, runs, (p, ls) => lineFor(p, ls, H), (src) => {
        const ops = tokenize(src)
        return { src, ops, paints: paints(ops, pageResources(doc, page)) }
      })
      if (cut) {
        Object.assign(pp, { src: cut.src, ops: cut.ops, paints: cut.paints })
        forced = cut.owners
        cutLeft += cut.left
      }
    }
    // a list label set in the same operator as its words ("101. Suetonius, …"): cut after the label, so Lbl and LBody are separate sequences (U4)
    let labelLine = new Map<number, PLine>()
    if (!runs.length) {
      const bodyOf = (m: PLine) => layout.lines.filter((b) => b !== m && Math.abs(b.base - m.base) < 2 && b.x0 >= m.x1 - 1 && b.x0 - m.x1 < m.size * 5 && !LIST_MARK.test(b.text.trim())).sort((a, b) => a.x0 - b.x0)[0]
      const cut = cutLabels(pp, (k) => {
        const p = pp.paints[k]
        if (p?.kind !== 'text') return undefined
        const label = lineFor(p, layout.lines, H, opText(pp.ops[k], pp.src))
        if (!label || st.owner.get(label)?.tag !== 'Lbl' || !LIST_MARK.test(label.text.trim())) return undefined
        const body = bodyOf(label)
        return body ? { label, body } : undefined
      }, (src) => {
        const ops = tokenize(src)
        return { src, ops, paints: paints(ops, pageResources(doc, page)) }
      })
      if (cut) {
        Object.assign(pp, { src: cut.src, ops: cut.ops, paints: cut.paints })
        labelLine = cut.lines
        labelsCut += cut.cut
      }
    }
    const owners: (Owner | undefined)[] = pp.ops.map((_, k) => {
      const p = pp.paints[k]
      if (!p) return undefined
      if (labelLine.has(k)) {
        const l = labelLine.get(k)!
        covered.add(l)
        const n = noteRefLine.get(l) ?? st.owner.get(l)
        return n ? (taggedOps++, { el: n.id, tag: n.tag }) : (artifactOps++, null)
      }
      if (forced.has(k)) {
        const f = forced.get(k)
        return f ? (taggedOps++, { el: f.id, tag: f.tag }) : (artifactOps++, null)
      }
      let node: SNode | undefined
      if (p.kind === 'text') {
        if (p.x >= trim.x1 - 2 || p.x < trim.x0 - 20 || H - p.y < trim.top || H - p.y > trim.bottom) return artifactOps++, null // slug
        const l = lineFor(p, layout.lines, H, opText(pp.ops[k], pp.src))
        if (l) covered.add(l)
        // a running head or folio the layout took out of the text: a pagination artifact, header or footer (PAR-001)
        if (!l && layout.furniture?.length && lineFor(p, layout.furniture, H)) return artifactOps++, { el: -1, tag: 'Artifact', props: `<</Type /Pagination /Subtype /${H - p.y < H / 2 ? 'Header' : 'Footer'}>>` }
        node = l ? (noteRefLine.get(l) ?? figureOf.get(l) ?? st.owner.get(l)) : undefined
        // rotated labels inside a chart belong to the chart
        if (!l) node = figs.find((f) => p.x >= f.box.x0 - 2 && p.x <= f.box.x1 + 2 && p.y >= f.box.y0 - 2 && p.y <= f.box.y1 + 2)?.node
        // running heads / folios sit in the page margins and are meant to be artifacts; so are blank spacers
        const raw = pp.src.slice(pp.ops[k].start, pp.ops[k].end)
        if (!l && !node && H - p.y > H * 0.13 && H - p.y < H * 0.87 && !/^[[(\s)\]\d.-]*T[jJ]$/.test(raw.replace(/\s+/g, ''))) {
          unmatchedText++
          if (globalThis.process?.env?.UA_DEBUG) console.log('UNMATCHED', i + 1, p.x.toFixed(0), (H - p.y).toFixed(0), raw.slice(0, 70))
        }
      } else if (p.kind === 'image' || p.kind === 'path' || p.kind === 'form') {
        // the printer's slug, colour bars and bleed marks lie outside the trim: furniture, never a picture (PAR-002)
        if (!insideBox(p.box, trimBox)) return artifactOps++, slugOps++, null
        // a form that paints nothing (a page-sized wrapper) is not content: it takes neither a heading's nor a figure's tag (U1)
        if (p.kind === 'form' && !p.text && p.inner && !leaves(p.inner).some((q) => q.kind !== 'form')) return artifactOps++, null
        // frames, borders and rules around a picture are page furniture, not part of it
        node = figs.find((f) => centreIn(p.box, f.box) && !(p.kind === 'path' && isFrameOrRule(p.box, f.box, f.vector, layout)))?.node ?? undefined
        // a picture-only form wrapped in a page-sized box (placed logos): the figure it contains
        if (!node && p.kind === 'form' && !p.text) node = figs.find((f) => centreIn(f.box, p.box, 0))?.node
        if (!node && p.kind === 'form') {
          // text drawn inside a form XObject: owned by the first line the form holds
          const l = layout.lines.find((x) => !covered.has(x) && x.x0 >= p.box.x0 - 1 && x.x1 <= p.box.x1 + 1 && H - x.base >= p.box.y0 - 1 && H - x.base <= p.box.y1 + 1)
          node = l ? (figureOf.get(l) ?? st.owner.get(l)) : undefined
        }
      }
      if (p?.kind === 'path' && p.mark && !node && insideBox(p.box, trimBox)) looseMarks.push(p.box)
      // PFG-001: a picture painted inside the trim is a figure in the tree, or decoration somebody chose; it is never dropped by accident
      if (p && (p.kind === 'image' || p.kind === 'form')) {
        const imgs = p.kind === 'image' ? [p.box] : leaves(p.inner ?? []).flatMap((q) => (q.kind === 'image' ? [q.box] : []))
        for (const b of imgs) {
          if (b.x1 - b.x0 < MIN_PICTURE || b.y1 - b.y0 < MIN_PICTURE || !insideBox(b, trimBox)) continue
          pictures++
          const backdrop = (b.x1 - b.x0) * (b.y1 - b.y0) >= (trimBox.x1 - trimBox.x0) * (trimBox.y1 - trimBox.y0) * 0.9 // a page-sized backdrop is furniture (PAR-002)
          const chosen = st.hidden.some((h) => h.page === i && centreIn(b, h.box))
          if (node?.tag !== 'Figure' && !backdrop && !chosen) lostPictures.push({ page: i + 1, box: b })
        }
      }
      node ? taggedOps++ : artifactOps++
      return node ? { el: node.id, tag: node.tag } : null
    })
    // drawn ornaments that nothing tags: the same marks the detection groups, unless somebody chose them as decoration
    for (const c of ornamentMarks(looseMarks, layout)) if (!st.hidden.some((h) => h.page === i && centreIn(c, h.box)) && !figs.some((f) => centreIn(c, f.box))) (pictures++, lostPictures.push({ page: i + 1, box: c }))
    const { stream, mcids } = rewrite(pp.src, pp.ops, owners)
    const byId = new Map(st.nodes.map((n) => [n.id, n]))
    mcids.forEach((id, mcid) => {
      const n = byId.get(id)!
      mcrs.set(n, [...(mcrs.get(n) ?? []), { page: i, mcid }])
    })
    page.node.set(PDFName.of('Contents'), ctx.register(ctx.flateStream(fromLatin1(stream))))
    page.node.set(PDFName.of('StructParents'), PDFNumber.of(i))
    page.node.set(PDFName.of('Tabs'), PDFName.of('S'))
    stripForms(page.node.Resources())
    if (opts.cropToTrim) {
      const t = page.getTrimBox()
      const m = page.getMediaBox()
      if (t.width < m.width - 1 || t.height < m.height - 1) page.setCropBox(t.x, t.y, t.width, t.height)
    }
  })

  // ---- 3. links: annotations become Link elements next to their text ----
  const annotKids = new Map<SNode, { ref: PDFRef; page: number }[]>()
  const parentTree: [number, PDFObject][] = []
  let annotKey = pages.length
  const linkNodes: { node: SNode; annot: PDFRef; page: number; key: number }[] = []
  pages.forEach((page, i) => {
    const annots = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray)
    if (!annots) return
    const keep: PDFObject[] = []
    // link rectangles stacked on one picture: a reader sees one of them, the topmost (the last in the list); the others belong to hidden layouts (PNT-004)
    const covered = (d: PDFDict) => {
      const r = d.lookupMaybe(PDFName.of('Rect'), PDFArray)?.asArray().map((x) => (x as PDFNumber).asNumber()) ?? [0, 0, 0, 0]
      const b: Box = { x0: Math.min(r[0], r[2]), y0: Math.min(r[1], r[3]), x1: Math.max(r[0], r[2]), y1: Math.max(r[1], r[3]) }
      return { b, text: book.pages[i].lines.some((l) => l.x1 > b.x0 && l.x0 < b.x1 && pageTop(book.pages[i]) - l.base >= b.y0 - 2 && pageTop(book.pages[i]) - l.base <= b.y1 + 2) }
    }
    const links = annots.asArray().flatMap((a) => {
      const d = a instanceof PDFRef ? ctx.lookup(a, PDFDict) : (a as PDFDict)
      return d.get(PDFName.of('Subtype'))?.toString() === '/Link' ? [{ a, ...covered(d) }] : []
    })
    const hidden = new Set<PDFObject>()
    const targetOf = (a: PDFObject) => {
      const d = a instanceof PDFRef ? ctx.lookup(a, PDFDict) : (a as PDFDict)
      const act = d.lookupMaybe(PDFName.of('A'), PDFDict)
      const uri = act?.get(PDFName.of('URI'))?.toString() ?? ''
      const dest = (act?.get(PDFName.of('D')) ?? d.get(PDFName.of('Dest')))?.toString() ?? ''
      return uri || dest
    }
    const centres = (a: Box, b: Box) => Math.hypot((a.x0 + a.x1) / 2 - (b.x0 + b.x1) / 2, (a.y0 + a.y1) / 2 - (b.y0 + b.y1) / 2) <= 4
    const area = (b: Box) => Math.max(0, b.x1 - b.x0) * Math.max(0, b.y1 - b.y0)
    // a caption sitting against a button (same target, a few points away) is the same click, not a second reference
    const against = (a: Box, b: Box) => {
      const dx = a.x1 < b.x0 ? b.x0 - a.x1 : b.x1 < a.x0 ? a.x0 - b.x1 : 0
      const dy = a.y1 < b.y0 ? b.y0 - a.y1 : b.y1 < a.y0 ? a.y0 - b.y1 : 0
      return dx + dy > 0 && dx + dy <= 20 && (dx === 0 || dy === 0)
    }
    if (opts.stackedLinks !== 'all')
      links.forEach((x, j) => {
        const xt = targetOf(x.a)
        for (const y of links.slice(j + 1)) {
          const same = !!xt && xt === targetOf(y.a)
          // a later rectangle on the same spot is the one a reader can click. Same target, stacked or
          // sitting on the same point, is one link. Two mentions of a URL in different places both stay.
          if ((!x.text && !y.text && overlap(x.b, y.b) >= 0.5) || (same && (overlap(x.b, y.b) >= 0.45 || centres(x.b, y.b)))) hidden.add(x.a)
          else if (same && against(x.b, y.b)) hidden.add(area(x.b) < area(y.b) ? x.a : y.a)
        }
      })
    droppedLinks += hidden.size
    for (const a of annots.asArray()) {
      if (hidden.has(a)) continue
      const d = a instanceof PDFRef ? ctx.lookup(a, PDFDict) : (a as PDFDict)
      const sub = d.get(PDFName.of('Subtype'))?.toString()
      if (sub === '/PrinterMark' || sub === '/TrapNet') continue // print-only
      keep.push(a)
      d.delete(PDFName.of('StructParent'))
      if (sub !== '/Link' || !(a instanceof PDFRef)) continue
      const r = d.lookupMaybe(PDFName.of('Rect'), PDFArray)?.asArray().map((x) => (x as PDFNumber).asNumber()) ?? [0, 0, 0, 0]
      const H = pageTop(book.pages[i])
      const under = book.pages[i].lines.filter((l) => l.x1 > r[0] && l.x0 < r[2] && H - l.base >= Math.min(r[1], r[3]) - 2 && H - l.base <= Math.max(r[1], r[3]) + 2)
      const host = under.map((l) => st.owner.get(l)).find(Boolean)
      const link: SNode = { id: -1, tag: 'Link', kids: [], lines: [], text: under.map((l) => l.text.trim()).join(' ') }
      if (!d.get(PDFName.of('Contents'))) {
        const uri = d.lookupMaybe(PDFName.of('A'), PDFDict)?.get(PDFName.of('URI'))?.toString().replace(/^\(|\)$/g, '')
        d.set(PDFName.of('Contents'), PDFHexString.fromText(link.text || uri || 'Link'))
      }
      d.set(PDFName.of('StructParent'), PDFNumber.of(annotKey))
      placedLinks.set(i, [...(placedLinks.get(i) ?? []), { x0: Math.min(r[0], r[2]), y0: Math.min(r[1], r[3]), x1: Math.max(r[0], r[2]), y1: Math.max(r[1], r[3]) }])
      ;(host ?? st.root).kids.push({ id: -1, tag: 'Reference', kids: [link], lines: [] }) // a link sits in a Reference, as Acrobat does it
      linkNodes.push({ node: link, annot: a, page: i, key: annotKey++ })
      annotKids.set(link, [{ ref: a, page: i }])
    }
    page.node.set(PDFName.of('Annots'), ctx.obj(keep))
  })

  // ---- 3b. links the production team added by hand: contents entries and web addresses ----
  const addLink = (page: number, rect: Box, host: SNode, action: Record<string, PDFObject>, text: string) => {
    if ((placedLinks.get(page) ?? []).some((b) => overlap(rect, b) >= 0.5)) return false // the book's own link is already there
    const annot = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [rect.x0, rect.y0, rect.x1, rect.y1], Border: [0, 0, 0], P: pageRefs[page], Contents: PDFHexString.fromText(text), StructParent: annotKey, ...action }))
    const arr = pages[page].node.lookupMaybe(PDFName.of('Annots'), PDFArray)
    if (arr) arr.push(annot)
    else pages[page].node.set(PDFName.of('Annots'), ctx.obj([annot]))
    const link: SNode = { id: -1, tag: 'Link', kids: [], lines: [], text }
    host.kids.push({ id: -1, tag: 'Reference', kids: [link], lines: [] })
    linkNodes.push({ node: link, annot, page, key: annotKey++ })
    annotKids.set(link, [{ ref: annot, page }])
    return true
  }
  const boxOf = (ls: PLine[]): Box => {
    const H = pageTop(book.pages[ls[0].page])
    return { x0: Math.min(...ls.map((l) => l.x0)), x1: Math.max(...ls.map((l) => l.x1)), y0: H - Math.max(...ls.map((l) => l.base)) - 3, y1: H - Math.min(...ls.map((l) => l.y)) + 1 }
  }
  const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/^[\divxlc]+[.:)]?\s+/i, '').replace(/[^\p{L}\p{N}]+/gu, '')
  let tocLinks = 0
  for (const e of st.tocEntries) {
    if (!e.lines.length) continue
    const text = (e.span ? e.text ?? '' : e.lines.map((l) => l.text.trim()).join(' ')).replace(/\s+/g, ' ')
    const pageNo = Number(text.match(/(\d{1,4})\s*$/)?.[1] ?? NaN)
    const label = norm(text.replace(/\s*(\d{1,4}|[ivxlc]{1,7})\s*$/i, ''))
    const target = st.headings.find((h) => h.lines.length && label.length > 2 && (norm(h.text ?? '') === label || norm(h.text ?? '').startsWith(label))) ?? st.headings.find((h) => h.lines.length && book.numbers[h.lines[0].page] === pageNo)
    const destPage = target ? target.lines[0].page : book.numbers.indexOf(pageNo)
    if (destPage < 0) continue
    const top = target ? pageTop(book.pages[destPage]) - target.lines[0].y + target.lines[0].size : pageTop(book.pages[destPage])
    // one link per page the entry sits on
    const byPage = new Map<number, PLine[]>()
    for (const l of e.lines) byPage.set(l.page, [...(byPage.get(l.page) ?? []), l])
    if (e.span) {
      // one topic of a run: its stretch of each line, by the share of the characters it holds
      for (const { line: l, from, to } of e.span) {
        const w = l.x1 - l.x0
        const box = boxOf([l])
        addLink(l.page, { ...box, x0: l.x0 + (w * from) / Math.max(l.text.length, 1), x1: l.x0 + (w * to) / Math.max(l.text.length, 1) }, e, { Dest: ctx.obj([pageRefs[destPage], PDFName.of('XYZ'), ctx.obj(null), PDFNumber.of(top), ctx.obj(null)]) }, text)
      }
      tocLinks++
      continue
    }
    for (const [pg, ls] of byPage) addLink(pg, boxOf(ls), e, { Dest: ctx.obj([pageRefs[destPage], PDFName.of('XYZ'), ctx.obj(null), PDFNumber.of(top), ctx.obj(null)]) }, text)
    tocLinks++
  }
  const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>"“”]*[^\s<>"“”.,;:)\]]/gi
  let urlLinks = 0
  for (const [l, host] of st.owner) {
    for (const m of l.text.matchAll(URL_RE)) {
      // horizontal extent of the address, proportional within the line
      const w = l.x1 - l.x0
      const a = l.x0 + (w * m.index!) / l.text.length
      const b = l.x0 + (w * (m.index! + m[0].length)) / l.text.length
      const H = pageTop(book.pages[l.page])
      const uri = m[0].startsWith('www.') ? `https://${m[0]}` : m[0]
      if (addLink(l.page, { x0: a, x1: b, y0: H - l.base - 3, y1: H - l.y + 1 }, host, { A: ctx.obj({ S: 'URI', URI: PDFString.of(uri) }) }, m[0])) urlLinks++
    }
  }
  const MAIL_RE = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g
  for (const [l, host] of st.owner) {
    for (const m of l.text.matchAll(MAIL_RE)) {
      const w = l.x1 - l.x0
      const a = l.x0 + (w * m.index!) / l.text.length
      const b = l.x0 + (w * (m.index! + m[0].length)) / l.text.length
      const H = pageTop(book.pages[l.page])
      if (addLink(l.page, { x0: a, x1: b, y0: H - l.base - 3, y1: H - l.y + 1 }, host, { A: ctx.obj({ S: 'URI', URI: PDFString.of(`mailto:${m[0]}`) }) }, m[0])) urlLinks++
    }
  }
  // the list of images: entry n links to the n-th picture of the plates (the pictures are listed in book order)
  let imgLinks = 0
  const il = imageList(st, book)
  if (il && il.items.length) {
    const max = Math.max(...il.items.map((x) => x.n))
    const positional = il.figures.length >= max && il.figures.length <= max + 3
    if (!positional && il.byN.size < il.items.length) review.push({ level: 'warn', msg: `The image list has ${max} numbered entries but ${il.figures.length} pictures follow it: entries were not linked to their pictures.` })
    else
      for (const { body, ls, n } of il.items) {
        const f = il.byN.get(n) ?? il.figures.slice(il.figures.length - max)[n - 1]
        if (!f) continue
        const byPage = new Map<number, PLine[]>()
        for (const l of ls) byPage.set(l.page, [...(byPage.get(l.page) ?? []), l])
        for (const [pg, pls] of byPage)
          addLink(pg, boxOf(pls), body, { Dest: ctx.obj([pageRefs[f.page], PDFName.of('XYZ'), ctx.obj(null), PDFNumber.of(f.box.y1 + 4), ctx.obj(null)]) }, `Go to picture ${n}`)
        imgLinks++
      }
  }
  // a list of illustrations: the figure number links to its figure, the page number to its page (PLK-004, PLK-005)
  const byLabel = new Map<string, number>()
  for (const f of st.figures) {
    const label = f.node ? figureLabel(f.caption) : undefined
    if (label && !byLabel.has(label)) byLabel.set(label, st.figures.indexOf(f))
  }
  const entries = st.nodes.filter((n) => n.illus)
  let figLinks = 0
  for (const li of entries) {
    const { label, numLine, pageLine } = li.illus!
    const f = st.figures[byLabel.get(label) ?? -1]
    if (f && li.kids[0]) {
      addLink(numLine.page, boxOf([numLine]), li.kids[0], { Dest: ctx.obj([pageRefs[f.page], PDFName.of('XYZ'), ctx.obj(null), PDFNumber.of(f.box.y1 + 4), ctx.obj(null)]) }, `Go to figure ${label}`)
      figLinks++
    }
    const dest = pageLine ? book.numbers.indexOf(Number(pageLine.text.trim())) : -1
    if (pageLine && dest >= 0 && li.kids[1]) addLink(pageLine.page, boxOf([pageLine]), li.kids[1], { Dest: ctx.obj([pageRefs[dest], PDFName.of('XYZ'), ctx.obj(null), PDFNumber.of(pageTop(book.pages[dest])), ctx.obj(null)]) }, `Page ${pageLine.text.trim()}`)
  }
  if (figLinks) review.push({ level: 'info', msg: `Linked ${figLinks} list-of-illustrations entr${figLinks === 1 ? 'y' : 'ies'} to their figures.` })
  if (entries.length > figLinks) review.push({ level: 'warn', msg: `PLK-004: ${entries.length - figLinks} of ${entries.length} entries of the list of illustrations name a figure that was not found, so they are not linked (for example “${entries.find((e) => !st.figures[byLabel.get(e.illus!.label) ?? -1])?.illus?.label}”).` })
  if (imgLinks) review.push({ level: 'info', msg: `Linked ${imgLinks} image-list entries to their pictures.` })
  if (labelsCut) review.push({ level: 'info', msg: `Separated ${labelsCut} list number(s) from their text, so each is a label of its own (Lbl) and the words its body (LBody).` })
  if (cutLeft) review.push({ level: 'warn', msg: `PTC-002: ${cutLeft} contents run(s) of bulleted topics could not be cut into one entry per topic (the bullets in the page do not match the text), so each stays one entry.` })
  if (droppedLinks) review.push({ level: 'info', msg: `PNT-004: removed ${droppedLinks} link rectangle(s) stacked under another link on the same picture; a reader can click only the topmost.` })
  if (tocLinks + urlLinks) review.push({ level: 'info', msg: `Added ${tocLinks} contents link(s) and ${urlLinks} web link(s).` })

  // The reference number already sits in a Link. The annotation jumps to the note, and the note number jumps back.
  let noteLinks = 0
  const annotate = (page: number, rect: Box, dest: PDFObject, text: string, link: SNode) => {
    const annot = ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: [rect.x0, rect.y0, rect.x1, rect.y1], Border: [0, 0, 0], P: pageRefs[page], Contents: PDFHexString.fromText(text), StructParent: annotKey, Dest: dest }))
    const arr = pages[page].node.lookupMaybe(PDFName.of('Annots'), PDFArray)
    if (arr) arr.push(annot)
    else pages[page].node.set(PDFName.of('Annots'), ctx.obj([annot]))
    linkNodes.push({ node: link, annot, page, key: annotKey++ })
    annotKids.set(link, [{ ref: annot, page }])
  }
  // note links switched off: the number stays tagged as part of the text, without a Link that has nowhere to go
  if (opts.noteLinks === false) for (const plan of notePlans) (plan.link.tag = 'Span'), plan.backLink && (plan.backLink.tag = 'Span')
  for (const plan of opts.noteLinks === false ? [] : notePlans) {
    const refBox = boxOf([plan.refLine])
    const nl = plan.noteLine
    const Hn = pageTop(book.pages[nl.page])
    const numW = Math.min(nl.x1 - nl.x0, Math.max(8, ((nl.x1 - nl.x0) * (plan.id.length + 1)) / Math.max(nl.text.trim().length, plan.id.length + 1)))
    const back = { x0: nl.x0, x1: nl.x0 + numW, y0: Hn - nl.base - 3, y1: Hn - nl.y + 1 }
    if (refBox.x1 - refBox.x0 < 2 || back.x1 - back.x0 < 2) continue
    const refTop = pageTop(book.pages[plan.refLine.page]) - plan.refLine.y + plan.refLine.size
    const noteTop = Hn - nl.y + nl.size
    annotate(plan.refLine.page, refBox, ctx.obj([pageRefs[nl.page], PDFName.of('XYZ'), ctx.obj(null), PDFNumber.of(noteTop), ctx.obj(null)]), `Note ${plan.id}`, plan.link)
    const dest = ctx.obj([pageRefs[plan.refLine.page], PDFName.of('XYZ'), ctx.obj(null), PDFNumber.of(refTop), ctx.obj(null)])
    if (plan.backLink) annotate(nl.page, back, dest, `Return from note ${plan.id}`, plan.backLink)
    else addLink(nl.page, back, plan.note, { Dest: dest }, `Return from note ${plan.id}`)
    noteLinks++
  }
  if (noteLinks) review.push({ level: 'info', msg: `Linked ${noteLinks} note number(s) to their notes and back.` })

  // Index locators ("Abdera, 55", "60, 305n.129"): each printed page number is a link to that page.
  // "n.129" is the note on that page; which target the client wants for the note is still open, so the link goes to the page.
  let indexLinks = 0
  let indexNoteLinks = 0
  const linkIndex = (n: SNode) => {
    if (n.indexEntry) {
      for (const l of n.lines) {
        const w = Math.max(l.x1 - l.x0, 1)
        const H = pageTop(book.pages[l.page])
        for (const span of indexNumberSpans(l.text)) {
          const dest = book.numbers.indexOf(span.pageNo)
          // "301n.66": the note numbered 66 that is printed on page 301 (U3: the notes are pages of their own). No such note found: the page number's own link is enough.
          const plan = span.note === undefined ? undefined : notePlans.find((q) => q.id === String(span.note) && book.numbers[q.noteLine.page] === span.pageNo)
          if (span.note !== undefined ? !plan : dest < 0) continue
          const a = l.x0 + (w * span.start) / Math.max(l.text.length, 1)
          const b = l.x0 + (w * span.end) / Math.max(l.text.length, 1)
          const rect = { x0: a, x1: Math.max(b, a + 4), y0: H - l.base - 3, y1: H - l.y + 1 }
          if (plan) addLink(l.page, rect, n, { Dest: ctx.obj([pageRefs[plan.noteLine.page], PDFName.of('XYZ'), ctx.obj(null), PDFNumber.of(pageTop(book.pages[plan.noteLine.page]) - plan.noteLine.y + plan.noteLine.size), ctx.obj(null)]) }, `Note ${span.note} on page ${span.pageNo}`) && indexNoteLinks++
          else addLink(l.page, rect, n, { Dest: ctx.obj([pageRefs[dest], PDFName.of('XYZ'), ctx.obj(null), PDFNumber.of(pageTop(book.pages[dest])), ctx.obj(null)]) }, `Page ${span.pageNo}`)
          indexLinks++
        }
      }
    }
    n.kids.forEach(linkIndex)
  }
  if (opts.indexLinks !== false) linkIndex(st.root)
  if (indexLinks) review.push({ level: 'info', msg: `Linked ${indexLinks} index page number(s) to their pages${indexNoteLinks ? `, ${indexNoteLinks} of them to a note` : ''}.` })

  // ---- 4. structure tree ----
  const hasContent = (n: SNode): boolean => (mcrs.get(n)?.length ?? 0) > 0 || annotKids.has(n) || n.kids.some(hasContent)
  const hasLBodyContent = (n: SNode): boolean =>
    annotKids.has(n) ||
    n.kids.some(hasContent) ||
    ((mcrs.get(n)?.length ?? 0) > 0 && (n.lines.length === 0 || n.lines.some((l) => l.text.trim().length > 0)))
  let dropped = 0
  const prune = (n: SNode) => {
    n.kids.forEach(prune)
    n.kids = n.kids.filter((k) => {
      if (k.tag === 'LI') return k.kids.some((c) => c.tag === 'LBody' && hasLBodyContent(c))
      if (k.tag === 'L') return k.kids.some((c) => c.tag === 'LI')
      // an empty header or cell stays, so a table keeps its columns
      const structural = (k.tag === 'THead' || k.tag === 'TBody' || k.tag === 'TFoot' || k.tag === 'TR' || k.tag === 'TD' || k.tag === 'TH') && hasContent(n)
      const keep = hasContent(k) || structural
      if (!keep && k.tag === 'Figure') dropped++
      return keep
    })
  }
  prune(st.root)
  if (dropped) review.push({ level: 'warn', msg: `${dropped} detected figure(s) had nothing drawn in them and were left out.` })
  const refOf = new Map<SNode, PDFRef>()
  const walk = (n: SNode, f: (n: SNode) => void) => (f(n), n.kids.forEach((k) => walk(k, f)))
  const parentOf = new Map<SNode, SNode>()
  walk(st.root, (n) => {
    refOf.set(n, ctx.nextRef())
    for (const c of n.kids) parentOf.set(c, n)
  })
  const rootRef = ctx.nextRef()
  const firstPage = (n: SNode): number | undefined => mcrs.get(n)?.[0]?.page ?? annotKids.get(n)?.[0]?.page ?? n.kids.map(firstPage).find((p) => p !== undefined)
  const perPage: PDFRef[][] = pages.map(() => [])
  let missingAlt = 0
  walk(st.root, (n) => {
    const pg = firstPage(n)
    const k: PDFObject[] = []
    for (const m of mcrs.get(n) ?? []) {
      k.push(m.page === pg ? PDFNumber.of(m.mcid) : ctx.obj({ Type: 'MCR', Pg: pageRefs[m.page], MCID: m.mcid }))
      perPage[m.page][m.mcid] = refOf.get(n)!
    }
    for (const a of annotKids.get(n) ?? []) k.push(ctx.obj({ Type: 'OBJR', Obj: a.ref, Pg: pageRefs[a.page] }))
    for (const c of n.kids) k.push(refOf.get(c)!)
    const parent = parentOf.get(n)
    const dict: Record<string, PDFObject | string> = { Type: 'StructElem', S: n.tag, P: parent ? refOf.get(parent)! : rootRef, K: ctx.obj(k) }
    if (pg !== undefined) dict.Pg = pageRefs[pg]
    if (n.tag === 'Figure') {
      if (n.alt) dict.Alt = PDFHexString.fromText(n.alt)
      else missingAlt++
    }
    if (n.tag === 'Link' && n.text) dict.Alt = PDFHexString.fromText(n.text)
    if (n.tag === 'Note') {
      const id = (n.text || n.lines.map((l) => l.text).join(' ')).trim().match(/^(\d{1,3}|[*†‡])/)?.[1]
      const page = n.lines[0]?.page ?? 0
      if (id) dict.ID = PDFString.of(`note-${page}-${id}`)
    }
    if (n.cellId && !dict.ID) dict.ID = PDFString.of(n.cellId)
    if (n.tag === 'TH' || n.tag === 'TD') {
      const attrs: Record<string, PDFObject> = {}
      if (n.tag === 'TH') attrs.Scope = PDFName.of(n.scope ?? 'Column')
      if ((n.rowSpan ?? 0) > 1) attrs.RowSpan = PDFNumber.of(n.rowSpan!)
      if ((n.colSpan ?? 0) > 1) attrs.ColSpan = PDFNumber.of(n.colSpan!)
      if (n.headers?.length) attrs.Headers = ctx.obj(n.headers.map((h) => PDFString.of(h)))
      if (Object.keys(attrs).length) dict.A = ctx.obj({ O: 'Table', ...attrs })
    }
    const ownText = n.lines.map((l) => l.text).join(' ').replace(/\s+/g, ' ').trim()
    const span = ownText ? confidentLanguage(ownText) : undefined
    const docLang = meta.lang.replace(/_/g, '-').slice(0, 2).toLowerCase()
    if (span && span !== docLang) dict.Lang = PDFString.of(span)
    ctx.assign(refOf.get(n)!, ctx.obj(dict))
  })
  for (const l of linkNodes) parentTree.push([l.key, refOf.get(l.node)!])
  pages.forEach((_, i) => parentTree.push([i, ctx.obj(Array.from(perPage[i], (r) => r ?? refOf.get(st.root)!))]))
  parentTree.sort((a, b) => a[0] - b[0])
  const nums: PDFObject[] = []
  for (const [k, v] of parentTree) nums.push(PDFNumber.of(k), v)
  ctx.assign(rootRef, ctx.obj({ Type: 'StructTreeRoot', K: refOf.get(st.root)!, ParentTree: ctx.obj({ Nums: ctx.obj(nums) }), ParentTreeNextKey: annotKey }))
  doc.catalog.set(PDFName.of('StructTreeRoot'), rootRef)
  doc.catalog.set(PDFName.of('MarkInfo'), ctx.obj({ Marked: true }))
  if (missingAlt) review.push({ level: 'error', msg: `${missingAlt} figure(s) have no alternative text — PDF/UA requires it.` })
  if (lostPictures.length) {
    const where = [...new Set(lostPictures.map((x) => x.page))]
    review.push({ level: 'error', msg: `PFG-001: ${lostPictures.length} painted picture(s) are neither in the structure tree nor marked decorative, on page${where.length === 1 ? '' : 's'} ${where.slice(0, 12).join(', ')}${where.length > 12 ? '…' : ''}.` })
  }
  review.push(...runningHeadGuard(st, book, opts.runningHeads), ...headingGuards(st, book, { headingLevels: opts.headingLevels }), ...structureGuards(st))
  if (unmatchedText) review.push({ level: 'warn', msg: `${unmatchedText} text fragment(s) could not be placed in the reading order and were marked as decoration (check running heads / page furniture).` })

  // ---- 5. bookmarks from the headings (+ named front pages that have no heading) ----
  const heads = st.headings.filter((h) => refOf.has(h) && h.lines.length)
  const headed = new Set(heads.map((h) => h.lines[0].page))
  // "Plate" is the appended section. Keep it even when that page also has a heading.
  const front = (opts.frontPages ?? []).filter((f) => f.label === 'Plate' || !headed.has(f.page))
  const marks: SNode[] = [
    ...front.map((f) => ({ id: -2, tag: 'H1', kids: [], lines: [{ page: f.page, x0: 0, y: 0, size: 0 } as unknown as PLine], text: f.label })),
    ...heads,
  ].filter((m) => m.id === -2 || Number(m.tag.slice(1)) <= (opts.bookmarkLevels ?? 6)).sort((a, b) => a.lines[0].page - b.lines[0].page)
  if (marks.length) {
    type Item = { h: SNode; level: number; ref: PDFRef; kids: Item[]; parent?: Item }
    const top: Item[] = []
    const stack: Item[] = []
    for (const h of marks) {
      const level = Number(h.tag.slice(1))
      const it: Item = { h, level, ref: ctx.nextRef(), kids: [] }
      while (stack.length && stack[stack.length - 1].level >= level) stack.pop()
      const parent = stack[stack.length - 1]
      ;(parent ? parent.kids : top).push(it)
      it.parent = parent
      stack.push(it)
    }
    const outlines = ctx.nextRef()
    const count = (xs: Item[]): number => xs.reduce((n, x) => n + 1 + count(x.kids), 0)
    const emit = (xs: Item[], parentRef: PDFRef) =>
      xs.forEach((x, i) => {
        const l = x.h.lines[0]
        const dict: Record<string, PDFObject> = {
          Title: PDFHexString.fromText((x.h.text ?? '').replace(/\s+/g, ' ').trim()),
          Parent: parentRef,
          Dest: ctx.obj([pageRefs[l.page], PDFName.of('XYZ'), PDFNumber.of(Math.max(0, l.x0 - 10)), PDFNumber.of(pageTop(book.pages[l.page]) - l.y + l.size), ctx.obj(null)]),
        }
        if (i > 0) dict.Prev = xs[i - 1].ref
        if (i < xs.length - 1) dict.Next = xs[i + 1].ref
        if (x.kids.length) Object.assign(dict, { First: x.kids[0].ref, Last: x.kids[x.kids.length - 1].ref, Count: PDFNumber.of(-count(x.kids)) })
        ctx.assign(x.ref, ctx.obj(dict))
        emit(x.kids, x.ref)
      })
    emit(top, outlines)
    ctx.assign(outlines, ctx.obj({ Type: 'Outlines', First: top[0].ref, Last: top[top.length - 1].ref, Count: PDFNumber.of(count(top)) }))
    doc.catalog.set(PDFName.of('Outlines'), outlines)
    doc.catalog.set(PDFName.of('PageMode'), PDFName.of('UseOutlines'))
  }

  // ---- 6. document metadata ----
  doc.setTitle(meta.title, { showInWindowTitleBar: true })
  if (meta.author) doc.setAuthor(meta.author)
  if (meta.subject) doc.setSubject(meta.subject)
  if (meta.keywords) doc.setKeywords([meta.keywords])
  doc.setLanguage(meta.lang)
  doc.setProducer('Publishing Automation — PDF/UA tagging')
  doc.setModificationDate(new Date())
  // the packet is UTF-8 (it holds a byte-order mark and dashes): a plain string would be cut to one byte per character
  const xmp = ctx.stream(new TextEncoder().encode(xmpPacket(meta)), { Type: 'Metadata', Subtype: 'XML' })
  doc.catalog.set(PDFName.of('Metadata'), ctx.register(xmp))

  return {
    pdf: doc.save({ useObjectStreams: false, updateFieldAppearances: false }),
    review,
    stats: { taggedOps, artifactOps, slugOps, pictures, untaggedPictures: lostPictures.length, unmatchedText, figures: st.figures.filter((f) => f.node && refOf.has(f.node)).length, headings: heads.length, links: linkNodes.length, missingAlt },
  }
}

/**
 * PAR-001 / PRO-003: no running head or folio is left in the reading order. A short line in the top or foot band whose words
 * (numbers aside) come back on three or more pages is page furniture; it must be an artifact, not a P, a Note or a list item.
 */
export function runningHeadGuard(st: Pick<Structure, 'owner'>, book: Pick<PdfBook, 'pages' | 'bodySize'>, mode?: 'artifact' | 'keep'): ReviewItem[] {
  if (mode === 'keep') return []
  const seen = new Map<string, Set<number>>()
  for (const [l, node] of st.owner) {
    const p = book.pages[l.page]
    if (!p || node.tag === 'Figure' || /^H\d$/.test(node.tag) || l.size > book.bodySize * 1.3 || l.text.trim().length >= 90) continue
    if (!(l.y < p.height * 0.13 || l.y > p.height * 0.87)) continue
    // a contents page number shares its baseline with the entry ("Title  64"); a folio has the band to itself
    if (/^(?:\d{1,4}|[ivxlcdm]{1,7})$/i.test(l.text.trim()) && p.lines.some((o) => o !== l && Math.abs(o.base - l.base) < 3 && o.text.trim().length > 12)) continue
    const shape = l.text.replace(/\d+/g, '#').replace(/\s+/g, ' ').trim().toLowerCase()
    if (!/\p{L}{3}/u.test(shape) && shape !== '#') continue
    const k = `${l.y < p.height / 2 ? 'top' : 'foot'}|${shape}`
    seen.set(k, (seen.get(k) ?? new Set()).add(l.page))
  }
  return [...seen]
    .filter(([, pages]) => pages.size >= 3)
    .slice(0, 5)
    .map(([k, pages]) => ({ level: 'error' as const, msg: `PAR-001: the running head or folio “${k.split('|')[1]}” is still in the reading order on ${pages.size} pages (from page ${Math.min(...pages) + 1}). It belongs in artifacts, not in the tag tree.` }))
}

const xe = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export function xmpPacket(meta: UaMeta): string {
  const now = new Date().toISOString()
  return `<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
<rdf:Description rdf:about=""
 xmlns:dc="http://purl.org/dc/elements/1.1/"
 xmlns:pdf="http://ns.adobe.com/pdf/1.3/"
 xmlns:xmp="http://ns.adobe.com/xap/1.0/"
 xmlns:pdfuaid="http://www.aiim.org/pdfua/ns/id/">
<dc:format>application/pdf</dc:format>
<dc:title><rdf:Alt><rdf:li xml:lang="x-default">${xe(meta.title)}</rdf:li></rdf:Alt></dc:title>
${meta.author ? `<dc:creator><rdf:Seq><rdf:li>${xe(meta.author)}</rdf:li></rdf:Seq></dc:creator>` : ''}
${meta.subject ? `<dc:description><rdf:Alt><rdf:li xml:lang="x-default">${xe(meta.subject)}</rdf:li></rdf:Alt></dc:description>` : ''}
<dc:language><rdf:Bag><rdf:li>${xe(meta.lang)}</rdf:li></rdf:Bag></dc:language>
${meta.keywords ? `<pdf:Keywords>${xe(meta.keywords)}</pdf:Keywords>` : ''}
<pdf:Producer>Publishing Automation — PDF/UA tagging</pdf:Producer>
<xmp:ModifyDate>${now}</xmp:ModifyDate>
<xmp:MetadataDate>${now}</xmp:MetadataDate>
<pdfuaid:part>1</pdfuaid:part>
</rdf:Description>
</rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`
}

export type { PDFPage, PDFRawStream }
