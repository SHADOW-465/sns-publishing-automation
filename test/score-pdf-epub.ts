// Accuracy scorer: print PDF vs the built (unzipped) EPUB, each metric 0-100, overall = weighted mean.
//   node --import ./test/setup.ts test/score-pdf-epub.ts <print.pdf> <epubDir> [gt.json] [--out score.json]
// Reads the PDF with pdf.js geometry only (no analyze.ts), so it does not share the converter's mistakes.
import { resolve, dirname, join } from 'node:path'
import { readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs'
import { JSDOM } from 'jsdom'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import { pageLayout, splitSpread, isTwoUpSpread, type Line } from '../src/engine/pdf/layout.ts'

export type Align = 'left' | 'center' | 'right' | 'justify'
export interface PPara { words: string[]; align?: Align; size: number; page: number; lines: number; bold?: boolean; italic?: boolean; heading?: boolean; indented?: boolean }
export interface Gt {
  title?: string; subtitle?: string; authors?: string[]; printIsbn?: string; eIsbn?: string
  contents?: string[]
  headings?: { text: string; level: number }[]
  frontPages?: { page: number; role: string; align?: Align }[]
  lists?: string[] // first words of paragraphs that are lists, not verse
}

export const norm = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '')
const words = (s: string) => s.split(/\s+/).map(norm).filter(Boolean)

// ---------------------------------------------------------------- PDF side
export interface PdfRead { paras: PPara[]; words: string[]; heads: Set<string>; bodySize: number; bigLines: { text: string; size: number; page: number }[]; contentsEntries: string[]; pageLines: Line[][] }

/** Alignment of one paragraph from its lines' x-extents against the text column [L, R]. */
export function measureAlign(lines: { x0: number; x1: number }[], L: number, R: number, em: number): Align | undefined {
  const W = R - L
  const tol = Math.max(2, em * 0.25)
  const mid = (l: { x0: number; x1: number }) => (l.x0 + l.x1) / 2
  const cm = (L + R) / 2
  if (lines.length === 1) {
    const l = lines[0]
    if (l.x1 - l.x0 > W * 0.9) return undefined // fills the measure: no evidence either way
    if (Math.abs(mid(l) - cm) < tol * 1.5 && l.x0 - L > em * 2 && R - l.x1 > em * 2) return 'center'
    if (Math.abs(l.x1 - R) < tol && l.x0 - L > em * 3) return 'right'
    return 'left'
  }
  const body = lines.slice(0, -1)
  const full = body.filter((l) => Math.abs(l.x1 - R) <= tol * 1.5).length
  if (full >= body.length * 0.7 && body.length >= 2 && body.filter((l) => l.x0 <= L + em * 1.6).length >= body.length * 0.7) return 'justify'
  if (lines.every((l) => Math.abs(mid(l) - cm) < tol * 1.5) && new Set(lines.map((l) => Math.round(l.x0 / 4))).size > 1) return 'center'
  if (body.length && body.filter((l) => Math.abs(l.x1 - R) <= tol).length >= body.length * 0.8 && new Set(lines.map((l) => Math.round(l.x0 / 4))).size > 2) return 'right'
  return 'left'
}

const mode = (xs: number[], bin = 1) => {
  const m = new Map<number, number>()
  for (const x of xs) m.set(Math.round(x / bin) * bin, (m.get(Math.round(x / bin) * bin) ?? 0) + 1)
  return [...m.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0
}

/** reading order of a page: when a clear gutter splits the lines into two columns, left column first (index pages) */
function columns(ls: Line[], width: number): Line[] {
  for (let g = width * 0.38; g <= width * 0.62; g += 3) {
    const left = ls.filter((l) => l.x1 <= g)
    const right = ls.filter((l) => l.x0 >= g)
    if (left.length >= 10 && right.length >= 10 && left.length + right.length >= ls.length * 0.9) {
      const by = (a: Line, b: Line) => a.base - b.base || a.x0 - b.x0
      return [...left.sort(by), ...right.sort(by), ...ls.filter((l) => l.x1 > g && l.x0 < g)]
    }
  }
  return ls.slice().sort((a, b) => a.base - b.base || a.x0 - b.x0)
}

export async function readPdf(data: Uint8Array): Promise<PdfRead> {
  const doc = await (pdfjs as any).getDocument({ data: data.slice(), disableFontFace: true, isEvalSupported: false }).promise
  const pages: { lines: Line[]; width: number; height: number }[] = []
  for (let i = 1; i <= doc.numPages; i++) {
    const lay = await pageLayout(pdfjs, await doc.getPage(i), i - 1)
    for (const h of isTwoUpSpread(lay) ? splitSpread(lay, i - 1) : [lay]) pages.push({ lines: h.lines, width: h.width, height: h.height })
  }
  // running heads / folios: lines in the top or bottom band that repeat (digits stripped) or are only a number
  const seen = new Map<string, number>()
  const band = (l: Line, h: number) => l.y < h * 0.09 || l.y > h * 0.9
  for (const p of pages) for (const l of new Set(p.lines.filter((l) => band(l, p.height)).map((l) => l.text.replace(/\d+/g, '#').trim().toLowerCase()))) seen.set(l, (seen.get(l) ?? 0) + 1)
  const heads = new Set<string>()
  const isFurniture = (l: Line, h: number) => {
    if (!band(l, h)) return false
    const k = l.text.replace(/\d+/g, '#').trim().toLowerCase()
    const f = /^[\divxlc#\s.\-–—]+$/i.test(k) || (seen.get(k) ?? 0) >= 3
    if (f && !/^[\divxlc#\s.\-–—]+$/i.test(k)) heads.add(norm(l.text))
    return f
  }
  const sizeCount = new Map<number, number>()
  const body = pages.map((p) => columns(p.lines.filter((l) => !isFurniture(l, p.height)), p.width))
  // the copyright page is rewritten on purpose (print-only lines go, the e-book rights statement and e-ISBN replace theirs): it is not scored
  const imprintHits = body.map((ls, i) => (i < 8 || i >= body.length - 4 ? ls.filter((l) => /©|\bisbn\b|all rights reserved|library of congress|printed (in|and bound)|cataloging|cataloguing/i.test(l.text)).length : 0))
  const top = Math.max(...imprintHits)
  if (top >= 3) body[imprintHits.indexOf(top)] = []
  for (const ls of body) for (const l of ls) sizeCount.set(Math.round(l.size * 2) / 2, (sizeCount.get(Math.round(l.size * 2) / 2) ?? 0) + l.text.length)
  const bodySize = [...sizeCount.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 10
  const paras: PPara[] = []
  const all: string[] = []
  const bigLines: PdfRead['bigLines'] = []
  body.forEach((ls, pi) => {
    const p = pages[pi]
    const rows = ls
    const wide = rows.filter((l) => l.x1 - l.x0 > p.width * 0.4)
    const L = wide.length ? mode(wide.map((l) => l.x0), 2) : mode(rows.map((l) => l.x0), 2)
    const R = wide.length ? mode(wide.map((l) => l.x1), 2) : mode(rows.map((l) => l.x1), 2)
    let cur: Line[] = []
    let pitch = 0
    const flush = () => {
      if (!cur.length) return
      const text = cur.map((l) => l.text).join(' ')
      const ws = words(text)
      if (ws.length) {
        const runs = cur.flatMap((l) => l.runs).filter((r) => r.text.trim())
        const chars = runs.reduce((n, r) => n + r.text.trim().length, 0) || 1
        const boldChars = runs.filter((r) => r.bold).reduce((n, r) => n + r.text.trim().length, 0)
        const italChars = runs.filter((r) => r.italic).reduce((n, r) => n + r.text.trim().length, 0)
        const align = measureAlign(cur, L, R, cur[0].size)
        const heading = cur[0].size > bodySize * 1.15 && ws.length <= 20
        const indented = cur.length >= 2 && align !== 'center' && align !== 'right' && cur[0].x0 - L >= cur[0].size * 0.6 && cur[1].x0 <= L + cur[0].size * 0.4
        paras.push({ words: ws, align, size: cur[0].size, page: pi, lines: cur.length, bold: boldChars >= chars * 0.8, italic: italChars >= chars * 0.8, heading, indented })
      }
      cur = []
    }
    let prev: Line | undefined
    for (const l of rows) {
      const gap = prev ? l.base - prev.base : 0
      if (prev) pitch = pitch ? Math.min(pitch, gap > 0 ? gap : pitch) : gap
      const newPara = !prev || gap > Math.max(prev.size * 1.55, (pitch || 0) * 1.4) || l.x0 - prev.x0 > l.size * 0.8 || Math.abs(l.size - prev.size) > 0.6 || prev.x1 < R - l.size * 3
      if (newPara) flush()
      cur.push(l)
      prev = l
      if (l.size > bodySize * 1.15 && l.text.length < 90) bigLines.push({ text: l.text, size: l.size, page: pi })
    }
    flush()
  })
  // word stream with line-end hyphen joins ("immunol-" + "ogy" → immunology)
  for (const ls of body)
    for (let k = 0; k < ls.length; k++) {
      const t = ls[k].text.trim()
      const nx = ls[k + 1]?.text.trim()
      if (/\p{L}-$/u.test(t) && nx) {
        const ws = t.split(/\s+/)
        const last = ws.pop()!
        all.push(...ws.map(norm).filter(Boolean))
        const nw = nx.split(/\s+/)
        all.push(norm(last + nw.shift()!))
        ls[k + 1] = { ...ls[k + 1], text: nw.join(' ') }
      } else all.push(...words(t))
    }
  // printed contents (no ground truth): heading line, then lines ending in a number
  const contentsEntries: string[] = []
  const ci = body.findIndex((ls) => ls.slice(0, 4).some((l) => /^(table of )?contents$|^inhalt(sverzeichnis)?$|^[ií]ndice$|^sommaire$|^indice$|^table des mati[eè]res$/i.test(l.text.trim())))
  if (ci >= 0)
    for (let pi = ci; pi < Math.min(body.length, ci + 4); pi++) {
      let hits = 0
      for (const l of body[pi]) {
        const m = /^(.{3,}?)[\s.·…]*\b(\d{1,4}|[ivxlc]{1,6})$/i.exec(l.text.trim())
        if (m) (hits++, contentsEntries.push(m[1].replace(/[.\s·…]+$/, '')))
      }
      if (pi > ci && hits < 3) break
    }
  return { paras, words: all, heads, bodySize, bigLines, contentsEntries, pageLines: body }
}

// ---------------------------------------------------------------- EPUB side
export interface EBlock { tag: string; cls: string; text: string; words: string[]; align: Align; file: string; bold?: boolean; italic?: boolean; heading?: boolean; indented?: boolean }
export interface EpubRead { blocks: EBlock[]; words: string[]; navTitles: string[]; headings: { text: string; level: number }[]; opf: Record<string, string[]>; pagebreaks: string[]; raw: string }

interface CssRule { sel: string; align?: string; bold?: boolean; italic?: boolean; indent?: number }
function cssRules(css: string): CssRule[] {
  const out: CssRule[] = []
  for (const m of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}@]+)\{([^{}]*)\}/g)) {
    const body = m[2]
    const a = /text-align\s*:\s*(left|right|center|justify|start|end)/i.exec(body)
    const fw = /font-weight\s*:\s*(bold|[6-9]00|normal)/i.exec(body)
    const fs = /font-style\s*:\s*(italic|oblique|normal)/i.exec(body)
    const ti = /text-indent\s*:\s*(-?[\d.]+)/i.exec(body)
    if (a || fw || fs || ti) {
      for (const s of m[1].split(',')) {
        out.push({
          sel: s.trim(),
          align: a ? a[1].toLowerCase() : undefined,
          bold: fw ? /^(bold|[6-9]00)$/i.test(fw[1]) : undefined,
          italic: fs ? /^(italic|oblique)$/i.test(fs[1]) : undefined,
          indent: ti ? parseFloat(ti[1]) : undefined,
        })
      }
    }
  }
  return out
}

function matchCss(el: Element, css: CssRule[]): { align: Align; bold: boolean; italic: boolean; indent: number } {
  const tag = el.tagName.toLowerCase()
  const cls = (el.getAttribute('class') ?? '').split(/\s+/).filter(Boolean)
  const rank = (sel: string) => (sel.includes('.') ? 2 : 0) + (/^[a-z0-9]+/.test(sel) ? 1 : 0)
  let align = ''
  let bestA = -1
  let bold: boolean | undefined
  let bestB = -1
  let italic: boolean | undefined
  let bestI = -1
  let indent = 0
  let bestT = -1
  const style = el.getAttribute('style') ?? ''
  const inlA = /text-align\s*:\s*(\w+)/i.exec(style)
  if (inlA) align = inlA[1].toLowerCase()
  for (const r of css) {
    const parts = r.sel.split(/\s+/)
    const last = parts[parts.length - 1]
    const m = /^([a-z0-9]*)((?:\.[\w-]+)*)$/i.exec(last)
    if (!m) continue
    if (m[1] && m[1].toLowerCase() !== tag) continue
    const cs = m[2].split('.').filter(Boolean)
    if (!cs.every((c) => cls.includes(c))) continue
    if (parts.length > 1 && !el.closest(parts.slice(0, -1).join(' ').replace(/\s*>\s*/g, ' > '))) continue
    const rk = rank(last) + parts.length
    if (!inlA && r.align !== undefined && rk >= bestA) (bestA = rk), (align = r.align)
    if (r.bold !== undefined && rk >= bestB) (bestB = rk), (bold = r.bold)
    if (r.italic !== undefined && rk >= bestI) (bestI = rk), (italic = r.italic)
    if (r.indent !== undefined && rk >= bestT) (bestT = rk), (indent = r.indent)
  }
  if (!align) for (let p = el.parentElement; p && !align; p = p.parentElement) { const i = /text-align\s*:\s*(\w+)/i.exec(p.getAttribute('style') ?? ''); if (i) align = i[1].toLowerCase() }
  return {
    align: align === 'center' || align === 'right' || align === 'justify' ? align : 'left',
    bold: bold ?? /^h[1-6]$/.test(tag),
    italic: italic ?? false,
    indent,
  }
}

export function readEpub(dir: string): EpubRead {
  const opfPath = (function find(d: string): string {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name)
      if (e.isDirectory()) { const r = find(p); if (r) return r } else if (e.name.endsWith('.opf')) return p
    }
    return ''
  })(dir)
  const base = dirname(opfPath)
  const opf = new JSDOM(readFileSync(opfPath, 'utf8'), { contentType: 'application/xml' }).window.document
  const meta: Record<string, string[]> = {}
  for (const n of opf.querySelectorAll('metadata > *')) (meta[n.localName] ??= []).push((n.textContent ?? '').trim())
  const manifest = new Map<string, { href: string; props: string }>()
  for (const i of opf.querySelectorAll('manifest > item')) manifest.set(i.getAttribute('id')!, { href: i.getAttribute('href')!, props: i.getAttribute('properties') ?? '' })
  const css: CssRule[] = []
  for (const [, m] of manifest) if (m.href.endsWith('.css') && existsSync(join(base, m.href))) css.push(...cssRules(readFileSync(join(base, m.href), 'utf8')))
  const blocks: EBlock[] = []
  const headings: EpubRead['headings'] = []
  const navTitles: string[] = []
  const pagebreaks: string[] = []
  let raw = ''
  const navItem = [...manifest.values()].find((m) => m.props.split(/\s+/).includes('nav'))
  if (navItem && existsSync(join(base, navItem.href))) {
    const nd = new JSDOM(readFileSync(join(base, navItem.href), 'utf8'), { contentType: 'application/xhtml+xml' }).window.document
    for (const n of [...nd.getElementsByTagName('nav')])
      if (/toc/.test(n.getAttribute('epub:type') ?? '')) for (const a of [...n.getElementsByTagName('a')]) navTitles.push((a.textContent ?? '').replace(/\s+/g, ' ').trim())
  }
  for (const ir of opf.querySelectorAll('spine > itemref')) {
    const m = manifest.get(ir.getAttribute('idref')!)
    if (!m || !existsSync(join(base, m.href))) continue
    const html = readFileSync(join(base, m.href), 'utf8')
    const doc = new JSDOM(html, { contentType: 'application/xhtml+xml' }).window.document
    raw += html
    const isPb = (x: Element) => /pagebreak/.test(x.getAttribute('epub:type') ?? '') || x.getAttribute('role') === 'doc-pagebreak'
    for (const pb of [...doc.querySelectorAll('*')].filter(isPb)) pagebreaks.push(`${pb.getAttribute('title') ?? ''}|${pb.textContent ?? ''}|${pb.id}`)
    for (const el of doc.querySelectorAll('h1,h2,h3,h4,h5,h6,p,li,blockquote,dd,dt,td,th,figcaption')) {
      if (el.tagName.toLowerCase() === 'blockquote' && el.querySelector('p')) continue
      const clone = el.cloneNode(true) as Element
      for (const x of [...clone.querySelectorAll('*')].filter((x) => isPb(x) || x.getAttribute('aria-hidden') === 'true' || /^(ul|ol)$/.test(x.localName))) x.remove()
      for (const br of [...clone.querySelectorAll('br')]) br.replaceWith(' ')
      const text = (clone.textContent ?? '').replace(/\s+/g, ' ').trim()
      if (!text) continue
      const tag = el.tagName.toLowerCase()
      const st = matchCss(el, css)
      const totalChars = text.length || 1
      const strongChars = [...clone.querySelectorAll('strong,b')].reduce((n, x) => n + (x.textContent ?? '').trim().length, 0)
      const emChars = [...clone.querySelectorAll('em,i')].reduce((n, x) => n + (x.textContent ?? '').trim().length, 0)
      const bold = st.bold || strongChars >= totalChars * 0.8
      const italic = st.italic || emChars >= totalChars * 0.8
      blocks.push({ tag, cls: (el.getAttribute('class') ?? ''), text, words: words(text), align: st.align, file: m.href, bold, italic, heading: /^h[1-6]$/.test(tag), indented: st.indent > 0.2 })
      if (/^h[1-6]$/.test(tag)) headings.push({ text, level: Number(tag[1]) })
    }
  }
  return { blocks, words: blocks.flatMap((b) => b.words), navTitles, headings, opf: meta, pagebreaks, raw }
}

// ---------------------------------------------------------------- metrics
/** share of PDF words found in order in the EPUB (windowed match, resyncs after a lost word) */
export function wordMatch(pdf: string[], epub: string[], W = 40): { matched: number; lost: string[]; lostIdx: number[] } {
  let j = 0
  let matched = 0
  const lost: string[] = []
  const lostIdx: number[] = []
  let streak = 0
  for (let i = 0; i < pdf.length; i++) {
    let hit = -1
    for (let k = j; k < Math.min(epub.length, j + W); k++) {
      if (epub[k] !== pdf[i]) continue
      if (k === j || pdf[i + 1] === undefined || epub[k + 1] === pdf[i + 1] || epub[k + 1] === pdf[i + 2]) { hit = k; break }
    }
    if (hit >= 0) { matched++; j = hit + 1; streak = 0 } else {
      lost.push(pdf[i]); lostIdx.push(i)
      // lost the thread (reordered block, missing page): re-find it with a 4-word match further on, or back to the start of the run
      if (++streak >= 6 && i + 3 < pdf.length) {
        // ponytail: linear rescans are fine at book size
        const at = (k: number) => epub[k] === pdf[i] && epub[k + 1] === pdf[i + 1] && epub[k + 2] === pdf[i + 2] && epub[k + 3] === pdf[i + 3]
        let k = -1
        for (let x = j; x < epub.length - 3 && k < 0; x++) if (at(x)) k = x
        for (let x = 0; x < j && k < 0; x++) if (at(x)) k = x
        if (k >= 0) { j = k; streak = 0 }
      }
    }
  }
  return { matched, lost, lostIdx }
}

const key = (w: string[]) => w.slice(0, 3).join(' ')

export interface Score { overall: number; metrics: Record<string, number | null>; detail: Record<string, unknown> }

export function score(pdf: PdfRead, ep: EpubRead, gt?: Gt): Score {
  const detail: Record<string, unknown> = {}
  const metrics: Record<string, number | null> = {}
  // text fidelity
  const wm = wordMatch(pdf.words, ep.words)
  metrics.text = pdf.words.length ? (100 * wm.matched) / pdf.words.length : 100
  detail.text = { pdfWords: pdf.words.length, epubWords: ep.words.length, lost: wm.lost.length, lostSample: wm.lost.slice(0, 40) }
  // paragraphs
  const eStarts = new Map<string, EBlock[]>()
  for (const b of ep.blocks) if (b.words.length) (eStarts.get(key(b.words)) ?? eStarts.set(key(b.words), []).get(key(b.words))!).push(b)
  const pKeys = new Set(pdf.paras.map((p) => key(p.words)))
  const pdfParas = pdf.paras.filter((p) => p.words.length >= 2)
  const rec = pdfParas.filter((p) => eStarts.has(key(p.words))).length / Math.max(1, pdfParas.length)
  const epBlocks = ep.blocks.filter((b) => b.words.length >= 2)
  const prec = epBlocks.filter((b) => pKeys.has(key(b.words))).length / Math.max(1, epBlocks.length)
  metrics.paragraphs = rec + prec ? (100 * 2 * rec * prec) / (rec + prec) : 0
  detail.paragraphs = { pdf: pdfParas.length, epub: epBlocks.length, recall: +rec.toFixed(3), precision: +prec.toFixed(3) }
  // alignment
  let agree = 0
  let total = 0
  const bad: string[] = []
  for (const p of pdfParas) {
    if (!p.align) continue
    const b = eStarts.get(key(p.words))?.[0]
    if (!b) continue
    total++
    if (b.align === p.align || (p.align === 'left' && b.align === 'justify' && p.lines === 1)) agree++
    else if (bad.length < 25) bad.push(`p${p.page + 1} pdf=${p.align} epub=${b.align}: ${p.words.slice(0, 5).join(' ')}`)
  }
  metrics.alignment = total ? (100 * agree) / total : null
  detail.alignment = { compared: total, agree, disagreeSample: bad }
  // headings
  const skips = ep.headings.reduce((n, h, i) => n + (i && h.level > ep.headings[i - 1].level + 1 ? 1 : 0), 0)
  if (gt?.headings?.length) {
    let pts = 0
    const miss: string[] = []
    for (const g of gt.headings) {
      const h = ep.headings.find((e) => norm(e.text) === norm(g.text)) ?? ep.headings.find((e) => norm(e.text).includes(norm(g.text)))
      if (h) pts += h.level === g.level ? 1 : 0.5
      else miss.push(g.text)
    }
    metrics.headings = Math.max(0, (100 * pts) / gt.headings.length - 5 * skips)
    detail.headings = { gt: gt.headings.length, epub: ep.headings.length, skips, missing: miss.slice(0, 20) }
  } else {
    const uniq = [...new Map(pdf.bigLines.map((b) => [norm(b.text), b])).values()].filter((b) => norm(b.text).length > 2)
    const found = uniq.filter((b) => ep.headings.some((h) => norm(h.text).includes(norm(b.text)) || norm(b.text).includes(norm(h.text)))).length
    metrics.headings = uniq.length ? Math.max(0, (100 * found) / uniq.length - 5 * skips) : null
    detail.headings = { pdfBig: uniq.length, found, skips }
  }
  // TOC
  const want = gt?.contents ?? (pdf.contentsEntries.length >= 3 ? pdf.contentsEntries : undefined)
  if (want) {
    const nav = ep.navTitles.map(norm)
    const hit = want.filter((w) => nav.some((n) => n === norm(w) || (norm(w).length > 4 && (n.includes(norm(w)) || norm(w).includes(n) && n.length > 4)))).length
    const ratio = Math.min(nav.length, want.length) / Math.max(1, Math.max(nav.length, want.length))
    metrics.toc = 80 * (hit / want.length) + 20 * ratio
    detail.toc = { printed: want.length, nav: nav.length, found: hit, source: gt?.contents ? 'gt' : 'pdf' }
  } else metrics.toc = null
  // metadata
  if (gt && (gt.title || gt.authors || gt.printIsbn || gt.eIsbn)) {
    const checks: [string, boolean][] = []
    const t = (ep.opf.title ?? [])[0] ?? ''
    if (gt.title) checks.push(['title', [gt.title, gt.subtitle ? `${gt.title}: ${gt.subtitle}` : ''].filter(Boolean).some((x) => norm(x) === norm(t) || norm(t).startsWith(norm(gt.title!)))])
    if (gt.authors) {
      const cr = (ep.opf.creator ?? []).map(norm).join('|')
      checks.push(['authors', gt.authors.every((a) => cr.includes(norm(a)))])
    }
    const digits = (s: string) => s.replace(/[^\dxX]/g, '')
    const hay = digits(ep.raw + Object.values(ep.opf).flat().join(' '))
    const ids = (ep.opf.identifier ?? []).map(digits)
    const src = digits((ep.opf.source ?? []).join(' '))
    if (gt.printIsbn) checks.push(['printIsbn', hay.includes(digits(gt.printIsbn))])
    if (gt.eIsbn) checks.push(['eIsbn', ids.includes(digits(gt.eIsbn)) || hay.includes(digits(gt.eIsbn)) || src.includes(digits(gt.eIsbn))])
    metrics.metadata = (100 * checks.filter((c) => c[1]).length) / checks.length
    detail.metadata = Object.fromEntries(checks)
  } else metrics.metadata = null
  // artifacts
  const art: Record<string, string[]> = { ornaments: [], hyphenSplits: [], negativePages: [], runningHeads: [], listsAsVerse: [] }
  const listKeys = (gt?.lists ?? []).map((l) => norm(l))
  for (const b of ep.blocks) {
    if (/[-✀-➿]|(^|\s)[\]}{[](\s|$)|^[\]}]/.test(b.text)) art.ornaments.push(b.text.slice(0, 50))
    for (const m of b.text.matchAll(/(\S*\p{Ll}-) (\p{Ll}+)/gu)) if (!/^(and|or|to|und|oder|y|o|e|et|ou|bis)$/.test(m[2])) art.hyphenSplits.push(m[0])
    if (pdf.heads.has(norm(b.text)) && b.words.length < 12) art.runningHeads.push(b.text.slice(0, 50))
    if (b.cls.includes('verse') && b.words.length <= 8 && !/\d$/.test(b.text) && listKeys.some((k) => norm(b.text).startsWith(k))) art.listsAsVerse.push(b.text.slice(0, 50))
  }
  for (const p of ep.pagebreaks) if (/-\d/.test(p.replace(/\w-\w/g, ''))) art.negativePages.push(p)
  const count = Object.values(art).reduce((n, a) => n + a.length, 0)
  metrics.artifacts = Math.max(0, 100 - 4 * count)
  detail.verseBlocks = ep.blocks.filter((b) => b.cls.includes('verse')).length
  detail.artifacts = Object.fromEntries(Object.entries(art).map(([k, v]) => [k, { n: v.length, sample: v.slice(0, 6) }]))
  // per-block style comparison vs PDF across all pages: alignment, bold/italic, heading-vs-body, indent
  let styleOk = 0
  let styleTot = 0
  const dim = { align: [0, 0], bold: [0, 0], italic: [0, 0], heading: [0, 0], indent: [0, 0] }
  const byPage = new Map<number, { ok: number; tot: number; sample: string[] }>()
  for (const p of pdfParas) {
    const b = eStarts.get(key(p.words))?.[0]
    if (!b) continue
    const pg = byPage.get(p.page + 1) ?? byPage.set(p.page + 1, { ok: 0, tot: 0, sample: [] }).get(p.page + 1)!
    const chk = (k: keyof typeof dim, pass: boolean, msg: string) => {
      dim[k][1]++
      styleTot++
      pg.tot++
      if (pass) (dim[k][0]++, styleOk++, pg.ok++)
      else if (pg.sample.length < 3) pg.sample.push(msg)
    }
    if (p.align) {
      const aOk = b.align === p.align || (p.align === 'left' && b.align === 'justify' && p.lines === 1)
      chk('align', aOk, `align pdf=${p.align} epub=${b.align} (${p.words.slice(0, 4).join(' ')})`)
    }
    if (p.bold !== undefined && b.bold !== undefined) chk('bold', p.bold === b.bold, `bold pdf=${p.bold} epub=${b.bold} (${p.words.slice(0, 4).join(' ')})`)
    if (p.italic !== undefined && b.italic !== undefined) chk('italic', p.italic === b.italic, `italic pdf=${p.italic} epub=${b.italic} (${p.words.slice(0, 4).join(' ')})`)
    if (p.heading !== undefined && b.heading !== undefined) chk('heading', p.heading === b.heading, `head pdf=${p.heading} epub=${b.heading} (${p.words.slice(0, 4).join(' ')})`)
    if (p.lines >= 2 && p.indented !== undefined && b.indented !== undefined && !b.heading) {
      chk('indent', p.indented === b.indented, `indent pdf=${p.indented} epub=${b.indented} (${p.words.slice(0, 4).join(' ')})`)
    }
  }
  metrics.styleMatch = styleTot ? (100 * styleOk) / styleTot : null
  const worstPages = [...byPage.entries()]
    .filter(([, v]) => v.tot >= 3 && v.ok < v.tot)
    .map(([page, v]) => ({ page, pct: +(100 * v.ok / v.tot).toFixed(1), ok: v.ok, tot: v.tot, sample: v.sample }))
    .sort((a, b) => a.pct - b.pct || b.tot - a.tot)
    .slice(0, 10)
  detail.style = {
    matched: styleOk, total: styleTot,
    dims: Object.fromEntries(Object.entries(dim).map(([k, [ok, tot]]) => [k, tot ? +(100 * ok / tot).toFixed(1) : null])),
    worstPages,
  }
  // added text check: EPUB words not present in the PDF (excluding copyright rewrite, cover, nav)
  const pdfBag = new Map<string, number>()
  for (const w of pdf.words) pdfBag.set(w, (pdfBag.get(w) ?? 0) + 1)
  const added: string[] = []
  for (const b of ep.blocks) {
    if (/^(?:copyright|cover|nav)\.xhtml$/i.test(b.file)) continue
    for (const w of b.words) {
      const n = pdfBag.get(w) ?? 0
      if (n > 0) pdfBag.set(w, n - 1)
      else added.push(`${b.file}:${w}`)
    }
  }
  detail.addedText = { count: added.length, sample: added.slice(0, 30) }
  const W: Record<string, number> = { text: 30, paragraphs: 15, alignment: 15, headings: 10, toc: 10, metadata: 10, artifacts: 10 }
  let s = 0
  let w = 0
  for (const [k, v] of Object.entries(metrics)) if (v !== null && W[k]) (s += v * W[k], (w += W[k]))
  return { overall: w ? s / w : 0, metrics, detail }
}

export const table = (name: string, sc: Score) =>
  `| ${name} | ${sc.overall.toFixed(1)} | ` + ['text', 'paragraphs', 'alignment', 'headings', 'toc', 'metadata', 'artifacts', 'styleMatch'].map((k) => (sc.metrics[k] == null ? '–' : sc.metrics[k]!.toFixed(1))).join(' | ') + ' |'
export const TABLE_HEAD = '| book | overall | text | paragraphs | alignment | headings | toc | metadata | artifacts | style |\n|---|---|---|---|---|---|---|---|---|---|'

if (process.argv[1]?.endsWith('score-pdf-epub.ts')) {
  const args = process.argv.slice(2)
  const oi = args.indexOf('--out')
  const out = oi >= 0 ? args.splice(oi, 2)[1] : ''
  const [pdf, dir, gtp] = args
  const gt = gtp ? (JSON.parse(readFileSync(resolve(gtp), 'utf8')) as Gt) : undefined
  const sc = score(await readPdf(new Uint8Array(readFileSync(resolve(pdf)))), readEpub(resolve(dir)), gt)
  if (out) writeFileSync(resolve(out), JSON.stringify(sc, null, 1))
  console.log(TABLE_HEAD + '\n' + table(dir, sc))
}
