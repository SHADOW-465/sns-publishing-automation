import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { epubcheckPlugin } from './server/epubcheck-service.mjs'
import { acePlugin } from './server/ace-service.mjs'
import { detectorPlugin } from './server/detector-service.mjs'
import { llamaPlugin } from './server/llama-service.mjs'
import { verapdfPlugin } from './server/verapdf-service.mjs'
import { readFileSync } from 'node:fs'

// pdf.js decodes JBIG2 and JPEG 2000 pictures with wasm it fetches from pdfjs-wasm/ (src/ui/pdf.ts points it there)
const WASM_FILES = ['jbig2.wasm', 'jbig2_nowasm_fallback.js', 'openjpeg.wasm', 'openjpeg_nowasm_fallback.js']
const wasmFile = (f: string) => readFileSync(new URL(`./node_modules/pdfjs-dist/wasm/${f}`, import.meta.url))
const pdfjsWasm = () => ({
  name: 'pdfjs-wasm',
  generateBundle(this: { emitFile: (f: { type: 'asset'; fileName: string; source: Uint8Array }) => void }) {
    for (const f of WASM_FILES) this.emitFile({ type: 'asset', fileName: `pdfjs-wasm/${f}`, source: wasmFile(f) })
  },
  configureServer(server: { middlewares: { use: (path: string, fn: (req: { url?: string }, res: { setHeader: (k: string, v: string) => void; end: (b: Uint8Array) => void; statusCode: number }, next: () => void) => void) => void } }) {
    server.middlewares.use('/pdfjs-wasm/', (req, res, next) => {
      const f = (req.url ?? '').replace(/^\//, '').replace(/\?.*$/, '')
      if (!WASM_FILES.includes(f)) return next()
      res.setHeader('Content-Type', f.endsWith('.wasm') ? 'application/wasm' : 'text/javascript')
      res.end(wasmFile(f))
    })
  },
})

export default defineConfig({
  // EPUBCheck runs from the bundled JRE in tools/ and is offered to the app at /api/epubcheck, Ace from tools/ace at /api/ace (dev and preview)
  plugins: [react(), epubcheckPlugin(), acePlugin(), verapdfPlugin(), detectorPlugin(), llamaPlugin(), pdfjsWasm()],
  envPrefix: ['VITE_', 'NEXT_PUBLIC_'], // vite reads .env.local itself; the Supabase URL and anon/publishable key are public by design
  base: './', // relative asset paths so the build also runs from file:// inside a desktop shell
})
