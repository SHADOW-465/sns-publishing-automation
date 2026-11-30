// pdf.js decodes JBIG2 (scanned line art, ornaments, QR codes) and JPEG 2000 pictures with WebAssembly it loads from `wasmUrl`.
// Without it those pictures are silently dropped ("JBig2 failed to initialize ... wasmUrl"). Node finds the files in node_modules;
// the browser / desktop build is told where the app serves them (src/ui/pdf.ts, vite.config.ts copies them to pdfjs-wasm/).

let configured: string | undefined

/** The URL (ending in "/") the wasm files are served from; set by the browser build. */
export function setPdfWasmUrl(url: string): void {
  configured = url
}

function nodeDefault(): string | undefined {
  const isNode = typeof process !== 'undefined' && !!process.versions?.node
  if (!isNode) return undefined
  try {
    // …/src/engine/pdf/wasm.ts → …/node_modules/pdfjs-dist/wasm/ as a plain path (pdf.js reads it with fs in node)
    return decodeURIComponent(new URL('../../../node_modules/pdfjs-dist/wasm/', import.meta.url).pathname).replace(/^\/([A-Za-z]:)/, '$1')
  } catch {
    return undefined
  }
}

/** getDocument() options for a PDF held in memory. */
export function pdfOpen(data: Uint8Array): { data: Uint8Array; disableFontFace: boolean; isEvalSupported: boolean; wasmUrl?: string } {
  const wasmUrl = configured ?? nodeDefault()
  return { data: data.slice(), disableFontFace: true, isEvalSupported: false, ...(wasmUrl ? { wasmUrl } : {}) }
}
