import { text, type Files } from '../engine/zip.ts'
import { parseXml, resolvePath, epubType } from '../engine/xml.ts'
import type { SectionType } from '../engine/epub/locale.ts'

const TYPES = new Set<string>(['halftitle', 'title', 'copyright', 'dedication', 'epigraph', 'toc', 'introduction', 'preface', 'foreword', 'prologue', 'part', 'chapter', 'conclusion', 'epilogue', 'afterword', 'glossary', 'appendix', 'bibliography', 'notes', 'index', 'acknowledgments'])
const ALIAS: Record<string, SectionType> = { halftitlepage: 'halftitle', titlepage: 'title', 'copyright-page': 'copyright', endnotes: 'notes', contributors: 'about' }

/** Reading order of any EPUB, with a label per file: its entry in the navigation, else its first h1/h2 heading, else its <title>. */
export function spineOf(files: Files): { base: string; sections: { file: string; type: SectionType; nav: string }[] } {
  const opfPath = text(files.get('META-INF/container.xml') ?? new Uint8Array()).match(/full-path="([^"]+)"/)?.[1]
  if (!opfPath || !files.has(opfPath)) return { base: '', sections: [] }
  const opf = parseXml(text(files.get(opfPath)!))
  const items = new Map(Array.from(opf.getElementsByTagName('item')).map((i) => [i.getAttribute('id'), { href: resolvePath(opfPath, i.getAttribute('href') ?? ''), props: i.getAttribute('properties') ?? '' }]))
  const navItem = [...items.values()].find((i) => i.props.includes('nav'))
  const labels = new Map<string, string>()
  if (navItem && files.has(navItem.href)) {
    try {
      const nav = parseXml(text(files.get(navItem.href)!))
      for (const a of Array.from(nav.querySelectorAll('a'))) {
        const rawHref = (a.getAttribute('href') ?? '').split('#')[0]
        if (!rawHref) continue
        const h = resolvePath(navItem.href, rawHref)
        const label = (a.textContent ?? '').trim()
        if (label && !labels.has(h)) labels.set(h, label)
      }
    } catch {
      /* broken nav: the report already says so */
    }
  }
  const base = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : ''
  const sections = Array.from(opf.getElementsByTagName('itemref'))
    .map((r) => items.get(r.getAttribute('idref')))
    .filter((i): i is { href: string; props: string } => !!i && files.has(i.href) && i.href.startsWith(base))
    .map((i) => {
      const file = i.href.slice(base.length)
      const stem = (file.split(/[/\\]/).pop() ?? file).replace(/\.(?:xhtml|html|htm|xml)$/i, '').toLowerCase()
      let type: SectionType = 'other'
      let title = ''
      let heading = ''
      try {
        const d = parseXml(text(files.get(i.href)!))
        title = (d.querySelector('title')?.textContent ?? '').trim()
        const body = d.body ?? d.querySelector('body')
        heading = (body?.querySelector('h1, h2')?.textContent ?? '').replace(/\s+/g, ' ').trim()
        const t = [body, ...Array.from(d.querySelectorAll('section'))].map((e) => (e ? epubType(e) : '')).join(' ').split(/\s+/)
        const hit = t.map((x) => ALIAS[x] ?? x).find((x) => TYPES.has(x))
        if (hit) type = hit as SectionType
        if (/cover/i.test(i.href) && type === 'other') type = 'cover' as SectionType
      } catch {
        /* not well-formed: reported */
      }
      const navLabel = labels.get(i.href)?.trim() ?? ''
      const usableTitle = title && title.toLowerCase() !== stem ? title : ''
      return { file, type, nav: navLabel || heading || usableTitle }
    })
  return { base, sections }
}
