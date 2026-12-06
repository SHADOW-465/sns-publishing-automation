// Runs W3C EPUBCheck from tools/ (portable JRE + epubcheck.jar, see README). Returns null when
// the tools are not installed, so tests can skip instead of failing.
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { JVM_ARGS } from '../server/epubcheck-service.mjs'

const TOOLS = resolve(dirname(fileURLToPath(import.meta.url)), '../tools')

function paths() {
  if (!existsSync(TOOLS)) return null
  const jre = readdirSync(TOOLS).find((d) => d.startsWith('jdk-'))
  const ec = readdirSync(TOOLS).find((d) => d.startsWith('epubcheck-'))
  return jre && ec ? { java: join(TOOLS, jre, 'bin', 'java'), jar: join(TOOLS, ec, 'epubcheck.jar') } : null
}

export function epubcheck(epub: Uint8Array | string): { errors: string[]; warnings: string[]; output: string } | null {
  const p = paths()
  if (!p) return null
  let tmpDir: string | undefined
  let file = epub as string
  try {
    if (typeof epub !== 'string') {
      tmpDir = mkdtempSync(join(tmpdir(), 'epc-'))
      file = join(tmpDir, 'book.epub')
      writeFileSync(file, epub)
    }
    let output: string
    try {
      output = execFileSync(p.java, [...JVM_ARGS, '-jar', p.jar, file], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (e) {
      const x = e as { stdout?: string; stderr?: string }
      output = (x.stdout ?? '') + (x.stderr ?? '')
    }
    const lines = output.split(/\r?\n/)
    return { errors: lines.filter((l) => /^(ERROR|FATAL)/.test(l)), warnings: lines.filter((l) => /^WARNING/.test(l)), output }
  } finally {
    if (tmpDir) rmSync(tmpDir, { recursive: true, force: true })
  }
}

// CLI: node test/epubcheck.ts book.epub
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const r = epubcheck(resolve(process.argv[2]))
  if (!r) throw new Error('EPUBCheck not installed in tools/ (see README)')
  console.log(r.output)
  process.exitCode = r.errors.length ? 1 : 0
}

/** The gate's validator on this machine: local EPUBCheck, or null (not installed). */
export const localValidator = async (epub: Uint8Array) => {
  const r = epubcheck(epub)
  return r && { errors: r.errors, warnings: r.warnings }
}
