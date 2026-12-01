// Fonts in the e-book: the free fallbacks a book uses (bundled, OFL) and the real fonts a client supplies (settings().fontFiles),
// as @font-face rules plus files for OEBPS/fonts/. Loads from disk in node (CLI) and by URL in the browser (Vite).
import { settings, type FontFileRef } from '../settings.ts'
import { BUNDLED, fontsUsed, type FontChoice } from './substitutes.ts'
import { detectedOf, saveDetectedFonts } from './detected.ts'

type Style = 'regular' | 'italic' | 'bold' | 'boldItalic'
const STYLES: [Style, string, number, boolean][] = [['regular', 'regular', 400, false], ['italic', 'italic', 400, true], ['bold', 'bold', 700, false], ['boldItalic', 'bolditalic', 700, true]]

// one literal new URL('…', import.meta.url) per file: Vite only bundles (and rewrites) URLs written out in full;
// a helper that builds the path at run time leaves the browser build with undefined URLs. Node reads the file: URL itself.
const FILES: Record<string, Record<string, URL>> = {
  EBGaramond: {
    regular: new URL('../../assets/fonts/EBGaramond/EBGaramond-regular.woff2', import.meta.url),
    italic: new URL('../../assets/fonts/EBGaramond/EBGaramond-italic.woff2', import.meta.url),
    bold: new URL('../../assets/fonts/EBGaramond/EBGaramond-bold.woff2', import.meta.url),
    bolditalic: new URL('../../assets/fonts/EBGaramond/EBGaramond-bolditalic.woff2', import.meta.url),
    licence: new URL('../../assets/fonts/EBGaramond/OFL.txt', import.meta.url),
  },
  AlegreyaSans: {
    regular: new URL('../../assets/fonts/AlegreyaSans/AlegreyaSans-regular.woff2', import.meta.url),
    italic: new URL('../../assets/fonts/AlegreyaSans/AlegreyaSans-italic.woff2', import.meta.url),
    bold: new URL('../../assets/fonts/AlegreyaSans/AlegreyaSans-bold.woff2', import.meta.url),
    bolditalic: new URL('../../assets/fonts/AlegreyaSans/AlegreyaSans-bolditalic.woff2', import.meta.url),
    licence: new URL('../../assets/fonts/AlegreyaSans/OFL.txt', import.meta.url),
  },
  Cabin: {
    regular: new URL('../../assets/fonts/Cabin/Cabin-regular.woff2', import.meta.url),
    italic: new URL('../../assets/fonts/Cabin/Cabin-italic.woff2', import.meta.url),
    bold: new URL('../../assets/fonts/Cabin/Cabin-bold.woff2', import.meta.url),
    bolditalic: new URL('../../assets/fonts/Cabin/Cabin-bolditalic.woff2', import.meta.url),
    licence: new URL('../../assets/fonts/Cabin/OFL.txt', import.meta.url),
  },
}

export interface FontFile { path: string; data: Uint8Array; mime: string }
export interface FontRow { pdfFont: string; text: string }
export interface FontPackage { css: string; files: FontFile[]; rows: FontRow[] }

/** the offline desktop build serves its files from file:, which only XMLHttpRequest can read */
function readXhr(url: string): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest()
    x.open('GET', url)
    x.responseType = 'arraybuffer'
    x.onload = () => (x.response ? resolve(new Uint8Array(x.response as ArrayBuffer)) : reject(new Error(`font file ${url}: empty`)))
    x.onerror = () => reject(new Error(`font file ${url}: not readable`))
    x.send()
  })
}

async function readUrl(u: URL | string): Promise<Uint8Array> {
  const s = String(u)
  const isNode = typeof process !== 'undefined' && !!process.versions?.node
  // the browser (and the offline desktop build on file:) always fetches; only node reads from disk
  if (/^(https?|blob|data):/.test(s) || !isNode) {
    if (s.startsWith('file:') && typeof XMLHttpRequest !== 'undefined') return readXhr(s) // fetch() refuses file: URLs
    const r = await fetch(s)
    if (!r.ok) throw new Error(`font file ${s}: HTTP ${r.status}`)
    return new Uint8Array(await r.arrayBuffer())
  }
  // node (the CLI): a file: URL or a path. The module names are variables so the browser build leaves them alone.
  const [fsName, urlName] = ['node:fs/promises', 'node:url']
  const { readFile } = (await import(/* @vite-ignore */ fsName)) as typeof import('node:fs/promises')
  const { fileURLToPath } = (await import(/* @vite-ignore */ urlName)) as typeof import('node:url')
  return new Uint8Array(await readFile(s.startsWith('file:') ? fileURLToPath(s) : s))
}

const ascii = (b: Uint8Array) => String.fromCharCode(...b.slice(0, 4))
/** file type from the first bytes: extension and EPUB media type */
export function fontKind(b: Uint8Array): { ext: string; mime: string; format: string } {
  const m = ascii(b)
  if (m === 'wOF2') return { ext: 'woff2', mime: 'font/woff2', format: 'woff2' }
  if (m === 'wOFF') return { ext: 'woff', mime: 'font/woff', format: 'woff' }
  if (m === 'OTTO') return { ext: 'otf', mime: 'font/otf', format: 'opentype' }
  return { ext: 'ttf', mime: 'font/ttf', format: 'truetype' }
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '')
const face = (family: string, weight: number, italic: boolean, path: string, format: string) =>
  `@font-face { font-family: "${family}"; font-weight: ${weight}; font-style: ${italic ? 'italic' : 'normal'}; src: url('../${path}') format('${format}'); }`

/** the real files the client supplied for this PDF font family, if any */
function suppliedFor(c: FontChoice): Partial<Record<Style, FontFileRef>> | undefined {
  for (const [k, v] of Object.entries(settings().fontFiles ?? {})) if (norm(k) === norm(c.facts.psFamily) || norm(k) === norm(c.facts.family)) return v
}

/** Everything the fonts of this build need in the e-book: call after the build has asked for its stacks (fontStack). */
export async function fontPackage(): Promise<FontPackage> {
  const css: string[] = []
  const files = new Map<string, FontFile>()
  const rows: FontRow[] = []
  saveDetectedFonts(detectedOf(fontsUsed())) // Settings → Fonts lists these after a reload
  const fallbacks = new Set<string>()
  for (const c of fontsUsed()) {
    const label = c.facts.base
    const real = suppliedFor(c)
    if (real) {
      const names = [...new Set([c.facts.family, c.facts.psFamily])]
      for (const [style, , weight, italic] of STYLES) {
        const ref = real[style]
        if (!ref) continue
        const data = typeof ref === 'string' ? await readUrl(ref) : ref
        const k = fontKind(data)
        const path = `fonts/${c.facts.psFamily}-${style}.${k.ext}`
        files.set(path, { path, data, mime: k.mime })
        for (const n of names) css.push(face(n, weight, italic, path, k.format))
      }
      rows.push({ pdfFont: label, text: `real font embedded (client supplied)${c.fallback ? `; fallback ${c.fallback.family} (${c.fallback.licence})` : ''}` })
    } else rows.push({ pdfFont: label, text: c.fallback ? `uses PDF name first; fallback ${c.fallback.family} (${c.fallback.licence}), ${c.by === 'table' ? 'table match' : c.by === 'fontMap' ? 'font map' : 'by classification'}: ${c.why}` : `uses PDF name first; system fallback ${c.generic} (${c.why})` })
    if (c.fallback) fallbacks.add(c.fallback.family)
  }
  for (const fam of fallbacks) {
    const b = BUNDLED[fam]
    const src = FILES[b.dir]
    try {
      for (const [, key, weight, italic] of STYLES) {
        const path = `fonts/${b.dir}-${key}.woff2`
        files.set(path, { path, data: await readUrl(src[key]), mime: 'font/woff2' })
        css.push(face(b.family, weight, italic, path, 'woff2'))
      }
      files.set(`fonts/${b.dir}-OFL.txt`, { path: `fonts/${b.dir}-OFL.txt`, data: await readUrl(src.licence), mime: 'text/plain' })
    } catch {
      // the files could not be read here (a packaged shell without them): the stacks still end in the generic family
      for (const r of rows) if (r.text.includes(`fallback ${fam}`)) r.text += ' (files unavailable: not embedded)'
    }
  }
  return { css: css.join('\n'), files: [...files.values()], rows }
}

/** The "Fonts" section of the export report. */
export function fontsSection(rows: FontRow[]): string {
  return rows.length ? ['## Fonts', '', ...rows.map((r) => `- **${r.pdfFont}:** ${r.text}`), ''].join('\n') : ''
}
