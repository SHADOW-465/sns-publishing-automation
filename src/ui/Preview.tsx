import { useEffect, useMemo, useRef } from 'react'
import { text, type Files } from '../engine/zip.ts'
import { resolvePath } from '../engine/xml.ts'
import { useObjectUrls } from './shared.tsx'
import { applyHighlightToHtml, type PreviewHighlight } from './preview-highlight.ts'

export { applyHighlightToHtml, type PreviewHighlight }

function scrollPreview(frame: HTMLIFrameElement | null, anchor?: string) {
  const root = frame?.contentDocument
  if (!root) return
  const hit = root.querySelector('[data-sns-hl="1"]') ?? (anchor ? root.getElementById(anchor) : null)
  hit?.scrollIntoView?.({ block: 'center', behavior: 'smooth' })
}

/** Renders one XHTML file of an EPUB with its own stylesheets and images (sandboxed, no scripts).
 *  `file` is relative to `base` (our EPUBs keep everything in OEBPS/; others may not). */
export function Preview({ files, file, base = 'OEBPS/', anchor, highlight, onFrameLoad }: { files: Files; file?: string; base?: string; anchor?: string; highlight?: PreviewHighlight; /** the page (re)loaded: the editor attaches its listeners here */ onFrameLoad?: (frame: HTMLIFrameElement) => void }) {
  // pictures and the book's own fonts: without the fonts the page is drawn in the browser's Arial and Times and cannot be judged against print
  const assets = useMemo(() => [...files].filter(([p]) => /\.(jpe?g|png|gif|svg|webp|woff2?|ttf|otf)$/i.test(p)), [files])
  const urls = useObjectUrls(assets)

  const frame = useRef<HTMLIFrameElement>(null)

  const doc = useMemo(() => {
    const path = file ? base + file : ''
    const src = path ? files.get(path) : undefined
    if (!src) return ''
    const at = (href: string) => resolvePath(path, href)
    const html = text(src)
      .replace(/<\?xml[^>]*>/, '')
      .replace(/<link[^>]*href="([^"]+\.css)"[^>]*\/?>/g, (_, href: string) => {
        const cssPath = at(href)
        const raw = files.has(cssPath) ? text(files.get(cssPath)!) : ''
        const resolved = raw.replace(/url\((['"]?)([^)'"]+)\1\)/g, (m, q: string, u: string) => {
          if (/^(?:data:|https?:|blob:)/i.test(u.trim())) return m
          const blob = urls.get(resolvePath(cssPath, u.trim()))
          return blob ? `url(${q}${blob}${q})` : m
        })
        return `<style>${resolved}</style>`
      })
      .replace('</head>', '<style>body{max-width:40em;margin:auto} .pb{color:#b45309;font:11px sans-serif;border:1px dashed;padding:0 3px;margin:0 2px}</style></head>')
      // show page markers so the reviewer can check them against the print book
      .replace(/<span([^>]*)id="page-([^"]+)"([^>]*)\/>/g, (_, a: string, n: string, b: string) => `<span${a}id="page-${n}"${b} class="pb">${n}</span>`)
    // Mark the problem before image paths become blob URLs, so imgSrc still matches.
    const marked = applyHighlightToHtml(html, highlight)
    return marked.replace(/(src|xlink:href)="([^"]+)"/g, (m, a: string, p: string) => (/^[a-z]+:/i.test(p) ? m : `${a}="${urls.get(at(p)) ?? p}"`))
  }, [files, file, base, urls, highlight])

  // the same file asked for at another spot: the page does not reload, so scroll it
  useEffect(() => { scrollPreview(frame.current, anchor) }, [anchor, highlight, doc])

  return (
    <iframe
      ref={frame}
      className="preview"
      title={`Preview of ${file}`}
      sandbox="allow-same-origin"
      srcDoc={doc}
      onLoad={(e) => (scrollPreview(e.currentTarget, anchor), onFrameLoad?.(e.currentTarget))}
    />
  )
}
