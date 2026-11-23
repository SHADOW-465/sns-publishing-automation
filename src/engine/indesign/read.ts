import { decide, evidence, findPairs, scoreStyle, type Evidence, type Canon } from '../structure/score.ts'
import { styleStats, type StyleStats } from '../structure/features.ts'
import { nameRole, NAMED_HEAD, TOC_NAME, IMPRINT_NAME, classifyStyleName } from '../structure/dict.ts'
import { sectionTypeOf } from '../epub/locale.ts'
import { indesignFeatures, CHAPTER_WORD, PART_WORD, BULLET, TOC_LINE, IMPRINT } from './features.ts'
import { StyleSheet, isOverride, px, em, type Decls } from './css.ts'
import { type Files, text } from '../zip.ts'
import { parseXml, resolvePath, tag, classesOf, textOf, pageBreakOf, epubType } from '../xml.ts'
import { pickLanguage } from '../lang.ts'
import { settings } from '../settings.ts'
import { adoptLinks, type LinksUsed } from './links.ts'
import { rootExport } from './package.ts'

// ---------------------------------------------------------------------------------------------
// Reading an InDesign "Export > EPUB (reflowable)" package and flattening it to a block stream.
// ---------------------------------------------------------------------------------------------

export type Block =
  | { t: 'pb'; n: string }
  | { t: 'p'; el: Element; key: string; classes: string[]; text: string; page: string; list?: { ordered: boolean; depth: number; start?: number } }
  | { t: 'table'; el: Element; page: string }
  | { t: 'img'; src: string; page: string; alt: string; /** in a layout div InDesign made for a frame (position unreliable), or in the text flow where it was anchored */ frame: 'layout' | 'flow' }

export interface Export {
  opfPath: string
  lang: string
  opfTitle: string
  /** dc:creator values, when the export has them */
  opfCreators: string[]
  css: StyleSheet
  blocks: Block[]
  footnotes: Map<string, Element>
  /** ids of the notes InDesign collected as end notes (epub:type endnotes): they belong on a notes page, not under the chapter */
  endnotes: Set<string>
  /** zip path -> bytes, images only */
  images: Map<string, Uint8Array>
  coverImage?: string
  /** pictures replaced by the originals of the package's Links folder, and Links files this tool cannot read */
  links: LinksUsed
  /** the entries of the export's own navigation document (InDesign writes one when a contents style is set), with their depth */
  nav: { text: string; level: number }[]
}

export function readExport(given: Files): Export {
  const files = rootExport(given) // a folder, or a zip made on a Mac, keeps the export inside another folder; a package may hold the .epub itself
  const container = files.get('META-INF/container.xml')
  if (!container) throw new Error('Not an EPUB export: META-INF/container.xml is missing.')
  const opfPath = text(container).match(/full-path="([^"]+)"/)?.[1]
  if (!opfPath || !files.has(opfPath)) throw new Error('Package document (OPF) not found in the export.')
  const opf = parseXml(text(files.get(opfPath)!), opfPath)

  const items = new Map<string, { href: string; type: string; props: string }>()
  for (const it of Array.from(opf.getElementsByTagName('item'))) {
    items.set(it.getAttribute('id')!, {
      href: resolvePath(opfPath, it.getAttribute('href')!),
      type: it.getAttribute('media-type') ?? '',
      props: it.getAttribute('properties') ?? '',
    })
  }
  const spine = Array.from(opf.getElementsByTagName('itemref')).map((r) => items.get(r.getAttribute('idref')!)!)
  const coverImage = [...items.values()].find((i) => i.props.includes('cover-image'))?.href

  let cssText = ''
  for (const it of items.values()) if (it.type === 'text/css' && files.has(it.href)) cssText += text(files.get(it.href)!) + '\n'
  const css = new StyleSheet(cssText)

  const images = new Map<string, Uint8Array>()
  for (const it of items.values()) if (it.type.startsWith('image/') && files.has(it.href)) images.set(it.href, files.get(it.href)!)

  // the originals in a Links folder beside the export (an InDesign package) come before anything the PDF holds
  const links = adoptLinks(files, images, coverImage)

  const pkg = opf.documentElement
  // InDesign lists every language used in the document (en-GB, en-US, es-ES…): the text decides
  const declared = [
    pkg.getAttribute('xml:lang') || pkg.getAttributeNS('http://www.w3.org/XML/1998/namespace', 'lang') || '',
    ...Array.from(opf.getElementsByTagName('dc:language')).map((e) => (e.textContent ?? '').trim()),
  ].filter(Boolean)

  const nav: { text: string; level: number }[] = []
  for (const it of items.values()) {
    if (!it.props.includes('nav') || !files.has(it.href)) continue
    const nd = parseXml(text(files.get(it.href)!), it.href)
    const root = Array.from(nd.getElementsByTagName('nav')).find((n) => /toc/.test(epubType(n))) ?? nd.getElementsByTagName('nav')[0]
    for (const a of Array.from(root?.getElementsByTagName('a') ?? [])) {
      let level = 0
      for (let n: Element | null = a.parentElement; n && n !== root; n = n.parentElement) if (tag(n) === 'ol') level++
      const t = textOf(a)
      if (t) nav.push({ text: t, level: Math.max(1, level) })
    }
  }

  const blocks: Block[] = []
  const footnotes = new Map<string, Element>()
  const endnotes = new Set<string>()
  let page = ''
  // how often each language tag is used on the text itself (not on <html>): decides pt-PT over a pt-BR document default
  const langUse = new Map<string, number>()
  for (const it of spine) {
    if (!it || it.props.includes('nav') || !files.has(it.href)) continue
    for (const m of text(files.get(it.href)!).matchAll(/<(?!html\b)[a-z][a-z0-9]*\b[^>]*\sxml:lang="([^"]+)"/g)) langUse.set(m[1], (langUse.get(m[1]) ?? 0) + 1)
    const doc = parseXml(text(files.get(it.href)!), it.href)
    // the cover page InDesign generates holds only the placeholder cover image
    if (it.href === resolvePath(opfPath, 'cover.xhtml') || /cover/i.test(doc.body?.id ?? '')) continue
    // a list whose items are all harvested notes: not body text (the bibliography beside it still is)
    const pureNoteList = (el: Element) => {
      const items = Array.from(el.children).filter((ch) => tag(ch) === 'li')
      return items.length > 0 && items.every((li) => !!li.id && footnotes.has(li.id))
    }
    const visit = (c: Element) => {
      const n = pageBreakOf(c)
      if (n !== null) {
        blocks.push({ t: 'pb', n })
        page = n
        return
      }
      const tg = tag(c)
      const et = epubType(c)
      if (/footnotes|endnotes/.test(et) || classesOf(c).includes('_idFootnotes') || et === 'footnote') {
        for (const li of Array.from(c.querySelectorAll('li, aside'))) if (li.id) (footnotes.set(li.id, li), /endnotes/.test(et) && endnotes.add(li.id))
        if (et === 'footnote' && c.id) footnotes.set(c.id, c)
        // InDesign often marks a whole frame "endnotes" that also holds the bibliography and credits
        if (et !== 'footnote') walk(c)
        return
      }
      if ((tg === 'ol' || tg === 'ul') && pureNoteList(c)) {
        // a printed page can start mid-note; keep that marker here, not at the note's reference
        for (const el of Array.from(c.querySelectorAll('*'))) {
          const pn = pageBreakOf(el)
          if (pn !== null) {
            blocks.push({ t: 'pb', n: pn })
            page = pn
          }
        }
        return
      }
      if (/^(p|h[1-6])$/.test(tg) && !textOf(c).trim() && c.querySelector('img')) {
        // a paragraph holding only an anchored picture (<p><span><img/></span></p>): the picture, in its place
        for (const el of Array.from(c.querySelectorAll('img, *'))) {
          const pn = pageBreakOf(el)
          if (pn !== null) (blocks.push({ t: 'pb', n: pn }), (page = pn))
          else if (tag(el) === 'img') blocks.push({ t: 'img', src: resolvePath(it.href, el.getAttribute('src') ?? ''), page, alt: (el.getAttribute('alt') ?? '').trim(), frame: 'flow' })
        }
        return
      }
      if (/^(p|h[1-6])$/.test(tg)) {
        // inline page markers inside the paragraph still count for "page of this block"
        blocks.push({ t: 'p', el: c, key: styleKey(c), classes: classesOf(c), text: textOf(c), page })
        const inner: string[] = []
        const walkBreaks = (el: Element) => {
          for (const n of Array.from(el.childNodes)) {
            if (n.nodeType !== 1) continue
            const ch = n as Element
            const pn = pageBreakOf(ch)
            if (pn !== null) inner.push(pn)
            else walkBreaks(ch)
          }
        }
        walkBreaks(c)
        if (inner.length) page = inner[inner.length - 1]!
      } else if (tg === 'ul' || tg === 'ol') {
          // a real list: every item keeps its place (and depth) in it
          const list = (l: Element, depth: number) => {
            let first = true
            for (const li of Array.from(l.children)) {
              if (tag(li) !== 'li') continue
              const own = li.cloneNode(true) as Element
              for (const n of Array.from(own.querySelectorAll('ul, ol'))) n.remove()
              const start = first && tag(l) === 'ol' && l.getAttribute('start') ? Number(l.getAttribute('start')) : undefined
              blocks.push({ t: 'p', el: own, key: styleKey(li) || styleKey(l) || 'li', classes: classesOf(li).length ? classesOf(li) : classesOf(l), text: textOf(own), page, list: { ordered: tag(l) === 'ol', depth, start } })
              for (const n of Array.from(li.children).filter((x) => /^(ul|ol)$/.test(tag(x)))) list(n, depth + 1)
              first = false
            }
          }
          list(c, 0)
        } else if (tg === 'li') {
          blocks.push({ t: 'p', el: c, key: styleKey(c) || 'li', classes: classesOf(c), text: textOf(c), page })
        } else if (tg === 'table') {
          blocks.push({ t: 'table', el: c, page })
        } else if (tg === 'img') {
          blocks.push({ t: 'img', src: resolvePath(it.href, c.getAttribute('src') ?? ''), page, alt: (c.getAttribute('alt') ?? '').trim(), frame: c.closest('[class*="_idGenObjectLayout"]') ? 'layout' : 'flow' })
        } else if (tg !== 'hr' && tg !== 'script' && tg !== 'style') {
          walk(c)
        }
    }
    const walk = (el: Element) => {
      for (const c of Array.from(el.children)) visit(c)
    }
    walk(doc.body ?? doc.documentElement)
  }

  const lang = pickLanguage(declared, blocks.slice(0, 3000).map((b) => (b.t === 'p' ? b.text : '')).join(' '), langUse)
  const creators = Array.from(opf.getElementsByTagName('dc:creator')).map((e) => (e.textContent ?? '').trim()).filter(Boolean)
  return { opfPath, lang, opfTitle: opf.getElementsByTagName('dc:title')[0]?.textContent ?? '', opfCreators: creators, css, blocks, footnotes, endnotes, images, coverImage, links, nav }
}

/** Paragraph grouping key: the named paragraph style, or the override classes if it has none. */
export function styleKey(el: Element): string {
  const cls = classesOf(el)
  return cls.find((c) => !isOverride(c)) ?? (cls.join(' ') || '(no style)')
}

// ---------------------------------------------------------------------------------------------
// Style profile: what each paragraph style means. Inferred automatically, confirmed by a human.
// ---------------------------------------------------------------------------------------------

export const ROLES = [
  'p', 'h2', 'h3', 'h4', 'h5', 'chapter-label', 'chapter-title', 'part-label', 'part-title',
  'section-title', 'bullet', 'toc', 'imprint', 'drop',
] as const
export type Role = (typeof ROLES)[number]

export const ROLE_HELP: Record<Role, string> = {
  p: 'Paragraph (kept, with its own CSS class)',
  h2: 'Subheading (h2)',
  h3: 'Subheading (h3)',
  h4: 'Sub-subheading (h4)',
  h5: 'Minor heading (h5)',
  'chapter-label': 'Starts a chapter: label such as "Chapter 1" / "Capítulo 1"',
  'chapter-title': 'Chapter title (joined to the label above it, or starts a chapter on its own)',
  'part-label': 'Starts a part: label such as "Part One"',
  'part-title': 'Part title (joined to the part label)',
  'section-title': 'Starts a front/back-matter section (Dedication, Introduction, Glossary…)',
  bullet: 'Bulleted list item',
  toc: 'Table-of-contents entry (page number is removed, entry becomes a link)',
  imprint: 'Copyright / imprint line (moved to the copyright page)',
  drop: 'Remove from the EPUB',
}

export interface StyleInfo {
  key: string
  count: number
  samples: string[]
  role: Role
  outClass: string
  /** true when the guess is weak and a human should look at it */
  unsure: boolean
  reason: string
  /** 0-1 from the evidence below (structure/score.ts); under 0.6 a person should look */
  confidence?: number
  evidence?: Evidence[]
  /** silent (≥ 0.85), listed under "check these first" (0.6–0.85), or blocked until a person decides (< 0.6) */
  action?: 'silent' | 'listed' | 'blocked'
}

export type Profile = Record<string, { role: Role; outClass: string }>

const PAGE_NUM_CLASS = /seitenzahl|pagenum(?:ber)?|page[-_ ]?number|toc[-_ ]?page/i

/** Walk this element's descendants. Returns true when `fn` returns true (stop). Local childNodes only: jsdom's querySelectorAll is quadratic on a long file. */
function walkEls(el: Element, fn: (e: Element) => boolean | void): boolean {
  for (const n of Array.from(el.childNodes)) {
    if (n.nodeType !== 1) continue
    const c = n as Element
    if (fn(c) === true || walkEls(c, fn)) return true
  }
  return false
}

const pageNumberSpan = (el: Element) => {
  const cls = el.getAttribute('class') ?? ''
  if (PAGE_NUM_CLASS.test(cls)) return true
  return /optisch|toc|ihv/i.test(cls) && /^\s*(\d{1,4}|[ivxlcdm]{1,8})\s*$/i.test(el.textContent ?? '')
}

/** A contents page-number span: a named page-number class, or a trailing optical span that is only the number.
 *  A chapter number earlier in the line ("Capítulo 1") is not a page number. */
const isTocPageSpan = (el: Element) => {
  if (!pageNumberSpan(el)) return false
  if (PAGE_NUM_CLASS.test(el.getAttribute('class') ?? '')) return true
  let n: Node | null = el
  while (n && (n as Element).localName !== 'body') {
    // a page number split over two spans ("1" "21" → 121) is still a page number; words after it are the title
    for (let s = n.nextSibling; s; s = s.nextSibling) {
      if (s.nodeType === 1 && pageNumberSpan(s as Element)) continue
      if ((s.textContent ?? '').trim()) return false
    }
    const parent: Node | null = n.parentNode
    if (!parent || /^(p|h[1-6]|body)$/.test((parent as Element).localName ?? '')) break
    n = parent
  }
  return true
}

/** Contents entry with the printed page number taken off. A number that is part of the title ("Capítulo 3") stays. */
/** A contents line laid out with tabs whose page number has no tab of its own and is glued to the title
 *  ("Normandy</a>12", "Successors1</a>4"): the digits after the last link, plus the digits that end it. */
export function fusedTocPage(el: Element): { page: string; cut: number } | undefined {
  const all = el.textContent ?? ''
  if (!all.includes('\t') || /\t\s*(\d+|[ivxlcdm]+)\s*$/i.test(all)) return undefined
  const kids = Array.from(el.childNodes).filter((n) => (n.textContent ?? '').trim() !== '' || n.nodeType === 1)
  const last = kids[kids.length - 1]
  const prev = kids[kids.length - 2]
  if (!last || last.nodeType !== 3 || !/^\s*\d{1,3}\s*$/.test(last.textContent ?? '')) return undefined
  if (!prev || prev.nodeType !== 1 || !/\p{L}/u.test(prev.textContent ?? '')) return undefined
  const head = (prev.textContent ?? '').trim().match(/(\d{0,2})$/)![1]
  const tail = (last.textContent ?? '').trim()
  return { page: head + tail, cut: head.length + tail.length }
}

export function tocEntryText(el: Element): string {
  const fused = fusedTocPage(el)
  if (fused) return textOf(el).trim().replace(new RegExp(`\\s*${fused.page}$`), '').trim()
  const clone = el.cloneNode(true) as Element
  const drop: Element[] = []
  walkEls(clone, (s) => { if (s.hasAttribute('class') && isTocPageSpan(s)) drop.push(s) })
  for (const s of drop) s.remove()
  // textOf turns the tab before a page number into a space, so remember the tab first
  const hadTab = /\t\s*(\d+|[ivxlcdm]+)\s*$/i.test(clone.textContent ?? '')
  const t = textOf(clone)
  return (hadTab ? t.replace(/\s+(\d+|[ivxlcdm]+)\s*$/i, '') : t).trim()
}

const hasPageSpan = (el: Element) =>
  walkEls(el, (s) => (PAGE_NUM_CLASS.test(s.getAttribute('class') ?? '') && /\d/.test(s.textContent ?? '') ? true : undefined))

const headingRoleOfTag = (tg: string): Role | undefined =>
  tg === 'h1' ? 'chapter-title' : tg === 'h2' ? 'h2' : tg === 'h3' ? 'h3' : tg === 'h4' ? 'h4' : tg === 'h5' || tg === 'h6' ? 'h5' : undefined


export const cssClassName = (s: string) => s.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^(\d)/, 'c$1')

export function inferProfile(ex: Export, saved: Profile = {}): StyleInfo[] {
  type Group = { blocks: Extract<Block, { t: 'p' }>[]; next: Map<string, number> }
  const byKey = new Map<string, Group>()
  const ps = ex.blocks.filter((b): b is Extract<Block, { t: 'p' }> => b.t === 'p')
  const nonEmpty = ps.filter((b) => b.text)
  for (let i = 0; i < nonEmpty.length; i++) {
    const b = nonEmpty[i]
    const e: Group = byKey.get(b.key) ?? { blocks: [], next: new Map() }
    e.blocks.push(b)
    const nx = nonEmpty[i + 1]
    if (nx) e.next.set(nx.key, (e.next.get(nx.key) ?? 0) + 1)
    byKey.set(b.key, e)
  }
  for (const b of ps) if (!byKey.has(b.key)) byKey.set(b.key, { blocks: [], next: new Map() })

  const decl = (k: string): Decls => {
    const b = byKey.get(k)!.blocks[0] ?? ps.find((p) => p.key === k)!
    // an <h1 class="h1"> is styled by `h1.h1`, not `p.h1`
    const tg = tag(b.el)
    return ex.css.decls(/^h[1-6]$/.test(tg) ? tg : 'p', b.classes)
  }
  const chars = (k: string) => byKey.get(k)!.blocks.reduce((n, b) => n + b.text.length, 0)
  const avgLen = (k: string) => chars(k) / Math.max(1, byKey.get(k)!.blocks.length)
  const share = (k: string, re: RegExp, src: 'text' | 'raw' = 'text') => {
    const bl = byKey.get(k)!.blocks
    if (!bl.length) return 0
    return bl.filter((b) => re.test(src === 'raw' ? (b.el.textContent ?? '') : b.text)).length / bl.length
  }
  const keys = [...byKey.keys()]
  const bodyKey = keys.filter((k) => avgLen(k) > 80).sort((a, b) => chars(b) - chars(a))[0] ?? keys[0]
  const bodySize = em(decl(bodyKey)['font-size'])
  const bodySans = isSans(decl(bodyKey)['font-family'])

  const size = (k: string) => em(decl(k)['font-size']) / bodySize
  const centered = (k: string) => decl(k)['text-align'] === 'center'
  const display = (k: string) => centered(k) && size(k) >= 1.15 && avgLen(k) < 120
  const follower = (k: string) => {
    const nx = [...byKey.get(k)!.next.entries()].sort((a, b) => b[1] - a[1])[0]
    return nx && nx[1] / byKey.get(k)!.blocks.length >= 0.7 ? nx[0] : undefined
  }

  const infos: StyleInfo[] = []
  const roles = new Map<string, [Role, string, boolean]>()
  // the first-match answer: no longer the decision, only one weak vote for the scorer below
  const mark = (k: string, role: Role, reason: string, unsure: boolean) => {
    if (!roles.has(k)) roles.set(k, [role, reason, unsure])
  }
  const isTocLine = (b: Extract<Block, { t: 'p' }>) => TOC_LINE.test(b.el.textContent ?? '') || hasPageSpan(b.el) || (TOC_NAME.test(b.key) && /\d/.test(b.el.textContent ?? ''))
  // the export already tagged the heading, or the style is named h1 / h2 / impressum / toc
  for (const k of keys) {
    const bl = byKey.get(k)!.blocks.filter((b) => b.text)
    if (!bl.length || k === bodyKey) continue
    const tg = tag(bl[0].el)
    const fromTag = bl.every((b) => tag(b.el) === tg) ? headingRoleOfTag(tg) : undefined
    if (fromTag && avgLen(k) < 180) mark(k, fromTag, `paragraphs are <${tg}> elements`, false)
    const cl = classifyStyleName(k)
    const followedByBody = (byKey.get(k)!.next.get(bodyKey) ?? 0) / Math.max(1, bl.length)
    const mostlyToc = bl.length >= 3 && followedByBody < 0.5 && bl.filter((b) => isTocLine(b) || (/[\p{L})]\s*\d{1,4}\s*$/u.test(b.text) && !/^(chapter|cap[ií]tulo|kapitel|chapitre|capitolo|part|parte|teil|section)\s+\d+$/i.test(b.text.trim()))).length / bl.length >= 0.6
    if (TOC_NAME.test(k)) mark(k, 'toc', `style name “${k}” is a contents entry`, false)
    if (cl && k !== bodyKey && (cl.role === 'drop' || cl.role === 'p' || avgLen(k) < 180)) {
      if (cl.role === 'chapter-title' && mostlyToc) mark(k, 'toc', `entries end in page numbers`, false)
      else mark(k, cl.role, cl.reason, false)
    }
    const named = NAMED_HEAD.find(([, re]) => re.test(k))
    if (named && avgLen(k) < 180 && !(named[0] === 'chapter-title' && mostlyToc)) mark(k, named[0], `style name “${k}” is a heading`, false)
    const dn = nameRole(k)
    if (dn && k !== bodyKey && !(dn[0] === 'chapter-title' && mostlyToc)) mark(k, dn[0], `style name “${k}” is a ${dn[2]}`, false)
    if (IMPRINT_NAME.test(k)) mark(k, 'imprint', `style name “${k}” is the imprint`, false)
  }
  // pass 1: label/title pairs
  for (const k of keys) {
    const f = follower(k)
    if (!f || byKey.get(k)!.blocks.length < 2 || f === k || roles.has(k) || roles.has(f)) continue
    if (centered(k) && avgLen(k) < 40 && display(f)) {
      const part = share(k, PART_WORD) >= 0.6
      roles.set(k, [part ? 'part-label' : 'chapter-label', 'short centred line always followed by a large title style', false])
      roles.set(f, [part ? 'part-title' : 'chapter-title', `title that follows "${k}"`, false])
    }
  }
  // pass 1b: no chapter style yet (a book whose chapter heads are one line, "I. Coordenadas…").
  // The contents page names every chapter: a title line, then its author/page line, or one line "Title <tab> page".
  // A named contents style found earlier must not block this.
  if (![...roles.values()].some(([r]) => r === 'chapter-title')) {
    const norm = (t: string) => t.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/[^a-z0-9]+/g, '')
    const isToc = (b: Extract<Block, { t: 'p' }>) => TOC_LINE.test(b.el.textContent ?? '') || hasPageSpan(b.el)
    const entries = new Set<string>()
    let last = -1
    nonEmpty.forEach((b, i) => {
      if (!isToc(b)) return
      last = i
      const before = nonEmpty[i - 1]
      // a title line, then its author/page line; or one line "Title <tab> page"
      const t = before && !isToc(before) && before.key !== b.key ? before.text : tocEntryText(b.el)
      if (norm(t).length > 3) entries.add(norm(t))
    })
    if (entries.size >= 3) {
      const hits = new Map<string, number>()
      for (const b of nonEmpty.slice(last + 1)) if (!isToc(b) && entries.has(norm(b.text))) hits.set(b.key, (hits.get(b.key) ?? 0) + 1)
      for (const [k, n] of hits) {
        const total = byKey.get(k)!.blocks.length
        if (n >= 3 && n >= total * 0.5 && k !== bodyKey) mark(k, 'chapter-title', 'its lines are the chapters named in the contents', false)
      }
    }
  }
  const counted = new Map<string, { role: Canon; note: string; weight: number }>()
  // pass 1c: structural fallback independent of names (Req 2)
  {
    const bd = settings().bookDetails
    const bdChapters = bd ? bd.files.filter((f) => /chapter\d+/i.test(f.file) || (f.epubType === 'chapter' && !/^(intro|prolog|preface)/i.test(f.title))).length : 0
    const isToc = (b: Extract<Block, { t: 'p' }>) => TOC_LINE.test(b.el.textContent ?? '') || hasPageSpan(b.el) || (TOC_NAME.test(b.key) && /\d/.test(b.el.textContent ?? ''))
    const tocEntries: string[] = []
    nonEmpty.forEach((b, i) => {
      if (!isToc(b)) return
      const before = nonEmpty[i - 1]
      const t = before && !isToc(before) && before.key !== b.key ? before.text : tocEntryText(b.el)
      if (t.trim().length > 2) tocEntries.push(t.trim())
    })
    const tocChapters = tocEntries.filter((t) => {
      const st = sectionTypeOf(t)
      return !st || st === 'chapter'
    }).length
    const expectedChapters = bdChapters > 0 ? bdChapters : tocChapters >= 2 ? tocChapters : 0
    // only when the names and tags found no chapter at all, and never over a style they already decided
    const haveChapters = [...roles.values()].some(([r]) => r === 'chapter-title' || r === 'chapter-label')
    if (expectedChapters >= 2 && !haveChapters) {
      const candidates = keys.filter((k) => {
        if (k === bodyKey || avgLen(k) > 150 || roles.has(k)) return false
        const bl = byKey.get(k)!.blocks
        return bl.length === expectedChapters && (display(k) || isHeading(ex, k, decl(k), bl, bodySans, avgLen(k)) || size(k) >= 1.1)
      })
      candidates.sort((a, b) => size(b) - size(a))
      for (const topKey of candidates) {
        const topBlocks = byKey.get(topKey)!.blocks
        const firstTop = nonEmpty.indexOf(topBlocks[0])
        const lastTop = nonEmpty.indexOf(topBlocks[topBlocks.length - 1])
        if (firstTop < 0 || lastTop < 0) continue
        const nestedKey = keys.find((subKey) => {
          if (subKey === topKey || subKey === bodyKey || avgLen(subKey) > 150 || roles.has(subKey)) return false
          const subBlocks = byKey.get(subKey)!.blocks
          if (subBlocks.length < 2) return false
          const subInNonEmpty = subBlocks.map((b) => nonEmpty.indexOf(b)).filter((idx) => idx >= 0)
          const between = subInNonEmpty.filter((idx) => idx > firstTop && idx < lastTop)
          return between.length >= 2 && (display(subKey) || isHeading(ex, subKey, decl(subKey), subBlocks, bodySans, avgLen(subKey))) && size(subKey) <= size(topKey)
        })
        if (nestedKey) {
          const src = bdChapters > 0 ? 'Book_Details' : 'printed contents'
          const topWhy = `its ${expectedChapters} lines match the ${expectedChapters} chapters in the ${src}`
          roles.set(topKey, ['chapter-title', topWhy, false])
          roles.set(nestedKey, ['h2', 'heading style nested under the chapter style', false])
          // a real vote, not only the weak first-match one: the chapter count is what the book itself says
          const w = bdChapters > 0 ? 0.8 : 0.7
          counted.set(topKey, { role: 'chapter-title', note: topWhy, weight: w })
          counted.set(nestedKey, { role: 'h2', note: 'heading style used inside the chapters', weight: w })
          break
        }
      }
    }
  }
  const typo: string[] = []
  for (const k of keys) {
    if (roles.has(k)) continue
    const bl = byKey.get(k)!.blocks
    const d = decl(k)
    const indent = px(d['text-indent'])
    const left = px(d['margin-left'])
    let r: [Role, string, boolean]
    const tocLines = bl.filter((b) => b.text && isTocLine(b)).length
    if (!bl.length) r = ['drop', 'only ever empty', false]
    else if (tocLines / Math.max(1, bl.filter((b) => b.text).length) >= 0.6) r = ['toc', 'lines end with a page number', false]
    else if (share(k, BULLET, 'raw') >= 0.6) r = ['bullet', 'lines start with a bullet character', false]
    else if (k !== bodyKey && (IMPRINT_NAME.test(k) || share(k, IMPRINT) >= 0.5)) r = ['imprint', 'ISBN / © / legal lines', !IMPRINT_NAME.test(k)]
    else if (display(k)) r = ['section-title', 'large centred heading not paired with a label', false]
    else if (k !== bodyKey && isHeading(ex, k, d, bl, bodySans, avgLen(k))) r = ['h3', 'short, bold/small-caps/sans line with space around it', bl.length < 3]
    else if (CHAPTER_WORD.test(bl[0]?.text ?? '') && centered(k) && bl.length < 3) r = ['p', 'centred short line', true]
    else r = ['p', k === bodyKey ? 'main body text style' : indent < 0 ? 'hanging indent' : left > 0 ? 'indented block' : 'paragraph', false]
    roles.set(k, r)
    if (r[0] === 'h3' && r[1].startsWith('short, bold')) typo.push(k)
  }
  // every signal votes (structure/score.ts); the first-match answer is one weak vote among them
  const feats = indesignFeatures(ex, { bodyKey, decl, isTocLine, tocText: (b) => tocEntryText(b.el), nav: ex.nav })
  const stats = new Map<string, StyleStats>()
  for (const k of keys) {
    const bl = byKey.get(k)!.blocks.filter((b) => b.text)
    const look = k !== bodyKey && bl.length > 0 && isHeading(ex, k, decl(k), bl, bodySans, avgLen(k))
    stats.set(k, styleStats(k, bl.map((b) => Object.assign(feats.get(b)!, { headingLook: look }))))
  }
  const ctx = {
    bodyKey, pairs: findPairs(stats),
    chapters: Math.max(6, ex.nav.filter((n) => n.level === 1).length),
    fallback: new Map([...roles].map(([k, [role, reason]]) => [k, { role: role as Canon, reason }] as const)),
    counted,
  }
  for (const k of keys) {
    const [role] = roles.get(k)!
    const auto = { role, outClass: outClassFor(ex, k, role, decl(k)) }
    const s = saved[k]
    const ev: Evidence<Canon>[] = s ? [evidence<Canon>('saved', s.role, 'saved decision for this style')] : scoreStyle(stats.get(k)!, ctx)
    const dec = decide(ev)
    const pick = (dec.role in ROLE_HELP ? dec.role : auto.role) as Role
    const why = ev.filter((e) => e.role === pick && e.signal !== 'fallback').sort((a, b) => b.weight - a.weight).map((e) => e.note)
    infos.push({
      key: k,
      count: byKey.get(k)!.blocks.length,
      samples: byKey.get(k)!.blocks.slice(0, 3).map((b) => b.text.slice(0, 140)),
      role: s?.role ?? pick,
      outClass: s?.outClass || auto.outClass,
      unsure: s ? false : dec.action === 'blocked',
      action: s ? 'silent' : dec.action,
      confidence: s ? 1 : dec.confidence,
      evidence: ev as Evidence[],
      reason: s ? 'from saved publisher profile' : (why.join('; ') || roles.get(k)![1]),
    })
  }
  // HD-09: styles that only look like headings take a level by size rank (the biggest h3, then h4, h5), ranked among the
  // ones still h3 once every vote and saved decision is in, so a style decided as text pushes no subhead down a level
  const typoH3 = infos.filter((i) => i.role === 'h3' && !saved[i.key] && typo.includes(i.key))
  if (settings().headingLevels === 'size' && typoH3.length > 1) {
    const size = (k: string) => Math.round(em(decl(k)['font-size']) * 100)
    const sizes = [...new Set(typoH3.map((i) => size(i.key)))].sort((a, b) => b - a)
    for (const i of typoH3) i.role = (['h3', 'h4', 'h5'] as const)[Math.min(2, sizes.indexOf(size(i.key)))]
  }
  return infos.sort((a, b) => b.count - a.count)
}

const isSans = (fam = '') => /sans|avenir|helvetica|arial|futura|gill|myriad|frutiger|univers|verdana|din\b/i.test(fam)

function isHeading(ex: Export, k: string, d: Decls, bl: Extract<Block, { t: 'p' }>[], bodySans: boolean, avg: number) {
  if (avg > 150 || px(d['margin-left']) > 0 || d['text-align'] === 'center') return false
  if (bl.filter((b) => /[.;,]$/.test(b.text)).length / bl.length > 0.3) return false
  const face = ex.css.paragraphFace(bl[0].classes)
  const spaced = d['page-break-after'] === 'avoid' || px(d['margin-top']) >= 10 || px(d['margin-bottom']) >= 10
  const distinct = face.bold || face.smallCaps || isSans(d['font-family']) !== bodySans
  if (distinct && spaced && !isOverride(k)) return true
  // override-only paragraphs that are entirely bold: a heading typed by hand
  return bl.every((b) => b.text.length < 90 && fullyBold(ex, b.el))
}

function fullyBold(ex: Export, p: Element) {
  let total = 0
  let bold = 0
  const base = ex.css.paragraphFace(classesOf(p))
  const walk = (el: Element, face: typeof base) => {
    for (const n of Array.from(el.childNodes)) {
      if (n.nodeType === 3) {
        const len = (n.textContent ?? '').trim().length
        total += len
        if (face.bold) bold += len
      } else if (n.nodeType === 1) walk(n as Element, ex.css.spanFace(classesOf(n as Element), face))
    }
  }
  walk(p, base)
  return total > 0 && bold === total
}

function outClassFor(ex: Export, k: string, role: Role, d: Decls): string {
  if (!isOverride(k.split(' ')[0]) && k !== '(no style)' && k !== 'li') return cssClassName(k)
  if (role === 'h2' || role === 'h3' || role === 'h4' || role === 'h5') return 'sec1'
  const indent = px(d['text-indent'])
  const left = px(d['margin-left'])
  // a hanging indent starts its first line at the margin (bibliographies); an indented block whose
  // first line still sits inside the margin reads as an extract (Pregunta/Respuesta, client feedback V3)
  if (indent < 0 && left + indent <= 2) return 'hang'
  if (left > 0) return settings().blockClass
  if (d['text-align'] === 'center') return 'center'
  return indent > 0 ? 'indent' : 'noindent'
}
