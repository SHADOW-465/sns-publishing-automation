import { useEffect, useState } from 'react'
import { isbn13Valid, type BookMeta } from '../engine/epub/package.ts'
import { settings } from '../engine/settings.ts'
import { imageMime } from '../engine/epub/image.ts'

// The same file asked for twice within 2 s (a double click, or two re-renders settling after Fix with AI) downloads once
const recentDownloads = new Map<string, number>()
export function download(data: Uint8Array | string, name: string, type: string) {
  const key = name
  const now = Date.now()
  if (now - (recentDownloads.get(key) ?? 0) < 2000) return
  recentDownloads.set(key, now)
  const url = URL.createObjectURL(new Blob([data as BlobPart], { type }))
  const a = Object.assign(document.createElement('a'), { href: url, download: name })
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 5000)
}

/** per-publisher settings remembered in this browser (style profiles, copyright wording) */
export function remember<T>(key: string, publisher: string, value?: T): T | undefined {
  if (!publisher.trim()) return undefined // no publisher chosen: nothing is saved or applied under a blank name
  const k = `automation:${key}:${publisher.trim().toLowerCase()}`
  try {
    if (value !== undefined) localStorage.setItem(k, JSON.stringify(value))
    const s = localStorage.getItem(k)
    return s ? (JSON.parse(s) as T) : undefined
  } catch {
    return undefined // storage unavailable: settings just aren't remembered
  }
}

const META_FIELDS: [keyof BookMeta, string, string?][] = [
  ['title', 'Title'],
  ['subtitle', 'Subtitle'],
  ['authors', 'Author(s)', 'comma separated'],
  ['publisher', 'Publisher'],
  ['language', 'Language', 'e.g. es-ES, en-GB'],
  ['eisbn', 'E-book ISBN', 'e.g. 979-13-88228-26-1'],
  ['printIsbn', 'Print ISBN', 'used as the page-number source'],
  ['rights', 'Rights'],
  ['series', 'Series', 'leave empty if the book is not in a series'],
  ['seriesPosition', 'Number in the series', 'e.g. 3'],
  ['published', 'Publication date', 'e.g. 2026-10-15'],
  ['certifiedBy', 'Accessibility certified by', 'Leave empty until someone certifies this book'],
  ['conformsTo', 'Conforms to', 'Leave empty until a standard is confirmed'],
]

export function BookDetails({ meta, onChange, note, sources = {}, certifyBlocked = false }: { meta: BookMeta; onChange: (m: BookMeta) => void; note: string; sources?: Partial<Record<keyof BookMeta, string>>; certifyBlocked?: boolean }) {
  const ok = isbn13Valid(meta.eisbn)
  const caps = (s: string) => s === s.toUpperCase() && /\p{L}{3}/u.test(s)
  const suspicious = (k: keyof BookMeta) =>
    (k === 'title' && (/_|\.(indd|pdf|docx?)\b/i.test(meta.title) || !meta.title.trim() || caps(meta.title))) ||
    (k === 'authors' && (!meta.authors.trim() || caps(meta.authors))) ||
    (k === 'publisher' && !meta.publisher.trim()) ||
    /check/.test(sources[k] ?? '')
  return (
    <section className="card">
      <h2>Book details</h2>
      <p className="muted">{note}</p>
      <div className="form">
        {META_FIELDS.map(([k, label, hint]) => (
          <label key={k} id={`meta-${k}`} className={(k === 'eisbn' && !ok) || suspicious(k) ? 'bad' : ''}>
            <span>{label}</span>
            <input value={(meta[k] as string | undefined) ?? ''} placeholder={hint} disabled={certifyBlocked && (k === 'certifiedBy' || k === 'conformsTo')} onChange={(e) => onChange({ ...meta, [k]: e.target.value })} />
            {k === 'eisbn' && !ok && <small className="err">Enter a valid 13-digit e-book ISBN. It is not in the source files.</small>}
            {(k === 'certifiedBy' || k === 'conformsTo') && certifyBlocked && <small className="err">Drafted picture words still need approval, so this book cannot be marked as certified.</small>}
            {(k === 'certifiedBy' || k === 'conformsTo') && !certifyBlocked && !String(meta[k]).trim() && <small className="src">Not filled in, so this book is not marked as certified.</small>}
            {sources[k] && <small className="src">from the {sources[k]}</small>}
          </label>
        ))}
      </div>
      <p className="badge info">Output: {(meta.profile ?? settings().defaultProfile) === 'standard' ? 'Standard e-book' : 'Accessible e-book'}</p>
    </section>
  )
}

/** Object URLs for in-memory files, created and revoked with the component (StrictMode-safe). */
export function useObjectUrls(entries: [string, Uint8Array][], type?: string): Map<string, string> {
  const [urls, setUrls] = useState(() => new Map<string, string>())
  useEffect(() => {
    const missing = entries.filter(([, d]) => !d).map(([k]) => k)
    if (missing.length) console.warn('useObjectUrls: no data for', missing.join(', '))
    const m = new Map(entries.filter(([, d]) => !!d).map(([k, d]): [string, string] => {
      // a zip entry is often a view into a larger buffer; copy it or the blob can be the wrong bytes
      const copy = new ArrayBuffer(d.byteLength)
      new Uint8Array(copy).set(d)
      const mime = imageMime(new Uint8Array(copy), type ?? '')
      return [k, URL.createObjectURL(new Blob([copy], { type: mime || undefined }))]
    }))
    setUrls(m)
    return () => m.forEach((u) => URL.revokeObjectURL(u))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entries])
  return urls
}
