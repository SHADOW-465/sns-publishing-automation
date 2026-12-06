import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Plugin } from 'vite'

export interface VerapdfResult {
  compliant: boolean
  errors: string[]
  warnings: string[]
  profile: 'ua1'
}

export function verapdfPaths(): {
  dir: string
  java: string | null
  jreDir: string | null
  jar: string | null
  bin: string | null
} | null
export function parseVerapdfOutput(raw: string): VerapdfResult | null
export function runVerapdf(pdfBytes: Uint8Array): Promise<VerapdfResult | null>
export function verapdfHandler(req: IncomingMessage, res: ServerResponse): void
export function verapdfPlugin(): Plugin
