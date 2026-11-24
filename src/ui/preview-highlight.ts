// Marks one problem on a book page. Pure: it only returns a new HTML string.
// Text is wrapped in a text node, never inside a tag, so attributes stay intact.

export type PreviewHighlight = { text?: string; anchor?: string; imgSrc?: string; tone: 'red' | 'amber' }

const HL_CSS = '<style data-sns-hl="css">.sns-hl-red{outline:3px solid #e10600;background:rgba(225,6,0,.16);box-shadow:0 0 0 6px rgba(225,6,0,.28);border-radius:999px}.sns-hl-amber{outline:3px solid #f5a300;background:rgba(245,163,0,.22)}</style>'

function withStyle(html: string): string {
  if (html.includes('data-sns-hl="css"')) return html
  const head = html.indexOf('</head>')
  if (head >= 0) return html.slice(0, head) + HL_CSS + html.slice(head)
  return HL_CSS + html
}

/** First exact match that sits in a text node (outside `<...>` and style/script). */
function textIndex(html: string, needle: string): number {
  let i = 0
  while (i < html.length) {
    const head = html.slice(i, i + 8).toLowerCase()
    if (head.startsWith('<script') || head.startsWith('<style')) {
      const close = head.startsWith('<script') ? '</script>' : '</style>'
      const end = html.toLowerCase().indexOf(close, i)
      i = end < 0 ? html.length : end + close.length
      continue
    }
    if (html[i] === '<') {
      const end = html.indexOf('>', i)
      i = end < 0 ? html.length : end + 1
      continue
    }
    if (html.startsWith(needle, i)) return i
    i++
  }
  return -1
}

function stamp(tag: string, tone: PreviewHighlight['tone']): string {
  if (/\bdata-sns-hl\s*=/.test(tag)) return tag
  const end = tag.endsWith('/>') ? '/>' : '>'
  let body = tag.slice(0, tag.length - end.length).trimEnd()
  if (/\bclass\s*=\s*(["'])([^"']*)\1/.test(body)) {
    body = body.replace(/\bclass\s*=\s*(["'])([^"']*)\1/, (_, q: string, c: string) => `class=${q}${c} sns-hl-${tone}${q}`)
  } else {
    body += ` class="sns-hl-${tone}"`
  }
  return `${body} data-sns-hl="1"${end}`
}

function srcHits(src: string, imgSrc: string): boolean {
  const clean = src.split(/[?#]/)[0]
  if (clean === imgSrc || clean.endsWith('/' + imgSrc)) return true
  try {
    const decoded = decodeURIComponent(clean)
    return decoded === imgSrc || decoded.endsWith('/' + imgSrc)
  } catch {
    return false
  }
}

function markImg(html: string, imgSrc: string, tone: PreviewHighlight['tone']): string | undefined {
  const re = /<img\b[^>]*>/gi
  let done = false
  const next = html.replace(re, (tag) => {
    if (done) return tag
    const m = tag.match(/\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)')/i)
    const value = m?.[1] ?? m?.[2] ?? ''
    if (!value || !srcHits(value, imgSrc)) return tag
    done = true
    return stamp(tag, tone)
  })
  return done ? next : undefined
}

function findOpenTag(html: string, anchor: string): { start: number; end: number; tag: string } | undefined {
  const needles = [`id="${anchor}"`, `id='${anchor}'`]
  let from = 0
  while (from < html.length) {
    let at = -1
    for (const n of needles) {
      const i = html.indexOf(n, from)
      if (i >= 0 && (at < 0 || i < at)) at = i
    }
    if (at < 0) return
    const lt = html.lastIndexOf('<', at)
    const gt = html.indexOf('>', at)
    if (lt >= 0 && gt > at && html.lastIndexOf('>', at) < lt && /^<[A-Za-z]/.test(html.slice(lt, lt + 2))) {
      return { start: lt, end: gt + 1, tag: html.slice(lt, gt + 1) }
    }
    from = at + 1
  }
}

function markAnchor(html: string, anchor: string, tone: PreviewHighlight['tone']): string | undefined {
  const hit = findOpenTag(html, anchor)
  if (!hit) return
  const name = /^<([A-Za-z][\w:-]*)/.exec(hit.tag)?.[1] ?? ''
  const voidEl = /^(?:area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/i.test(name)
  const selfClosing = /\/>$/.test(hit.tag) || voidEl
  const splice = (start: number, end: number, tag: string) => html.slice(0, start) + stamp(tag, tone) + html.slice(end)
  if (!selfClosing && name) {
    const close = new RegExp(`^([\\s\\S]*?)</${name}\\s*>`, 'i').exec(html.slice(hit.end))
    if (close) {
      const inner = close[1].replace(/<[^>]*>/g, '').replace(/\s+/g, '')
      if (inner) return splice(hit.start, hit.end, hit.tag)
      const after = hit.end + close[0].length
      const sib = /^(\s*)(<[A-Za-z][\w:-]*\b[^>]*>)/.exec(html.slice(after))
      if (sib) {
        const start = after + sib[1].length
        return splice(start, start + sib[2].length, sib[2])
      }
    }
  }
  return splice(hit.start, hit.end, hit.tag)
}

/** Paint one red or amber mark. If nothing matches, the HTML string comes back unchanged. */
export function applyHighlightToHtml(html: string, highlight?: PreviewHighlight): string {
  if (!highlight) return html
  const { tone } = highlight
  if (highlight.imgSrc) {
    const next = markImg(html, highlight.imgSrc, tone)
    return next ? withStyle(next) : html
  }
  if (highlight.text) {
    const at = textIndex(html, highlight.text)
    if (at < 0) return html
    const mark = `<mark data-sns-hl="1" class="sns-hl-${tone}">${highlight.text}</mark>`
    return withStyle(html.slice(0, at) + mark + html.slice(at + highlight.text.length))
  }
  if (highlight.anchor) {
    const next = markAnchor(html, highlight.anchor, tone)
    return next ? withStyle(next) : html
  }
  return html
}
