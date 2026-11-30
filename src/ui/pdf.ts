// pdf.js for the browser: parsing runs in a worker so the page stays responsive.
import * as pdfjs from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { readPrintPages } from '../engine/pdf/pages.ts'
import { setPdfWasmUrl } from '../engine/pdf/wasm.ts'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl
// JBIG2 / JPEG 2000 decoders: copied next to the app by vite.config.ts (relative, so it also works from file:// in the desktop shell)
setPdfWasmUrl(new URL('pdfjs-wasm/', document.baseURI).href)

export { pdfjs }
export const printPagesOf = (data: Uint8Array, onProgress?: (done: number, total: number) => void) => readPrintPages(pdfjs as never, data, onProgress)
