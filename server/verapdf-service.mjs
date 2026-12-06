// veraPDF PDF/UA-1 validation as a local service (reusing bundled JRE and toolDirs from epubcheck-service).
// Plain ESM, self-contained (no imports from src/).
//   GET  /api/verapdf  → { available: boolean }
//   POST /api/verapdf  → { compliant, errors, warnings, profile: 'ua1' } | 503 { error }
import { execFile } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { JVM_ARGS, toolDirs } from './epubcheck-service.mjs'
import { withHeavyLock } from './heavy-lock.mjs'

/**
 * Find the bundled JRE in `toolDirs()`.
 * @returns {{ java: string, jreDir: string } | null}
 */
function findJre() {
  const exe = process.platform === 'win32' ? 'java.exe' : 'java'
  for (const dir of toolDirs()) {
    if (!existsSync(dir)) continue
    const jre = readdirSync(dir).find((d) => d.startsWith('jdk-'))
    if (!jre) continue
    const jreDir = join(dir, jre)
    const java = join(jreDir, 'bin', exe)
    if (existsSync(java)) return { java, jreDir }
  }
  return null
}

/**
 * Find a `greenfield-apps-*.jar` / `verapdf-greenfield*.jar` or `verapdf(.bat)` inside a veraPDF root folder.
 * @param {string} vdir
 * @returns {{ jar: string | null, bin: string | null }}
 */
function inspectVerapdfDir(vdir) {
  const binName = process.platform === 'win32' ? 'verapdf.bat' : 'verapdf'
  let bin = null
  for (const sub of ['', 'bin']) {
    const candidate = sub ? join(vdir, sub, binName) : join(vdir, binName)
    if (existsSync(candidate)) {
      bin = candidate
      break
    }
  }
  let jar = null
  for (const sub of ['', 'bin', 'lib']) {
    const target = sub ? join(vdir, sub) : vdir
    if (!existsSync(target)) continue
    let entries
    try {
      entries = readdirSync(target)
    } catch {
      continue
    }
    const found = entries.find((f) => /^(greenfield-apps-.*|verapdf-greenfield.*)\.jar$/i.test(f))
    if (found) {
      jar = join(target, found)
      break
    }
  }
  return { jar, bin }
}

/** @returns {{ dir: string, java: string | null, jreDir: string | null, jar: string | null, bin: string | null } | null} */
export function verapdfPaths() {
  const jre = findJre()
  const roots = [process.env.VERAPDF_HOME, ...toolDirs()].filter(Boolean)
  for (const dir of roots) {
    if (!existsSync(dir)) continue
    if (dir === process.env.VERAPDF_HOME) {
      const direct = inspectVerapdfDir(dir)
      if (direct.bin || (direct.jar && jre)) {
        return { dir, java: jre?.java ?? null, jreDir: jre?.jreDir ?? null, jar: direct.jar, bin: direct.bin }
      }
    }
    let entries
    try {
      entries = readdirSync(dir)
    } catch {
      continue
    }
    const vdirName = entries.find((d) => d.startsWith('verapdf-'))
    if (!vdirName) continue
    const vdir = join(dir, vdirName)
    const found = inspectVerapdfDir(vdir)
    if (found.bin || (found.jar && jre)) {
      return { dir: vdir, java: jre?.java ?? null, jreDir: jre?.jreDir ?? null, jar: found.jar, bin: found.bin }
    }
  }
  return null
}

/** @param {string} s */
function decodeXml(s) {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .trim()
}

/**
 * @param {string} attrs
 * @param {string} name
 */
function xmlAttr(attrs, name) {
  const m = attrs.match(new RegExp(`\\b${name}="([^"]*)"`, 'i'))
  return m ? decodeXml(m[1]) : ''
}

/**
 * @param {string} body
 * @param {string} tag
 */
function xmlTag(body, tag) {
  const m = body.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i'))
  return m ? decodeXml(m[1]) : ''
}

/**
 * Parse veraPDF `--format json` or XML MRR output into `{ compliant, errors, warnings, profile: 'ua1' }`.
 * Returns `null` if `raw` does not contain a recognizable veraPDF report.
 * @param {string} raw
 * @returns {{ compliant: boolean, errors: string[], warnings: string[], profile: 'ua1' } | null}
 */
export function parseVerapdfOutput(raw) {
  const text = String(raw ?? '').trim()
  if (!text) return null

  const jsonStart = text.indexOf('{')
  const xmlStart = text.indexOf('<')
  if (jsonStart >= 0 && (xmlStart < 0 || jsonStart < xmlStart)) {
    try {
      const data = JSON.parse(text.slice(jsonStart))
      const job = data?.report?.jobs?.[0]
      const vr =
        job?.validationReport ??
        (Array.isArray(job?.validationResult) ? job.validationResult[0] : job?.validationResult) ??
        data?.validationReport ??
        (Array.isArray(data?.validationResult) ? data.validationResult[0] : data?.validationResult)
      if (!vr || (vr.isCompliant === undefined && vr.compliant === undefined)) return null

      const rawComp = vr.isCompliant ?? vr.compliant
      const compliant = rawComp === true || rawComp === 'true'
      /** @type {string[]} */
      const errors = []
      /** @type {string[]} */
      const warnings = []
      const summaries = vr.ruleSummaries ?? vr.details?.ruleSummaries ?? vr.testAssertions ?? []

      for (const s of summaries) {
        const st = String(s?.ruleStatus ?? s?.status ?? '').toUpperCase()
        if (st !== 'FAILED' && st !== 'WARNING') continue
        const rid = s.ruleId ?? s
        const clause = [rid?.clause, rid?.testNumber].filter(Boolean).join('-')
        const spec = rid?.specification ? String(rid.specification) : ''
        const prefix = [spec, clause].filter(Boolean).join(' ')
        const msg = s.description ?? s.errorMessage ?? s.checks?.[0]?.errorMessage ?? ''
        const line = [prefix && `[${prefix}]`, msg || 'Rule failed'].filter(Boolean).join(' ')
        if (st === 'FAILED') errors.push(line)
        else warnings.push(line)
      }

      if (!compliant && errors.length === 0) errors.push('PDF/UA-1 validation failed')
      return { compliant, errors: [...new Set(errors)], warnings: [...new Set(warnings)], profile: 'ua1' }
    } catch {
      /* fall through to XML check if JSON parse fails */
    }
  }

  const vrMatch = text.match(/<(?:validationReport|validationResult)\b([^>]*)>/i)
  if (!vrMatch) return null
  const compStr = xmlAttr(vrMatch[1], 'isCompliant') || xmlAttr(vrMatch[1], 'compliant')
  if (compStr !== 'true' && compStr !== 'false') return null

  const compliant = compStr === 'true'
  /** @type {string[]} */
  const errors = []
  /** @type {string[]} */
  const warnings = []

  const ruleRe = /<rule\b([^>]*)>([\s\S]*?)<\/rule>/gi
  let m
  while ((m = ruleRe.exec(text)) !== null) {
    const attrs = m[1]
    const body = m[2]
    const status = xmlAttr(attrs, 'status').toLowerCase()
    if (status !== 'failed' && status !== 'warning') continue
    const spec = xmlAttr(attrs, 'specification')
    const clause = [xmlAttr(attrs, 'clause'), xmlAttr(attrs, 'testNumber')].filter(Boolean).join('-')
    const prefix = [spec, clause].filter(Boolean).join(' ')
    const desc = xmlTag(body, 'description')
    const errMsg = xmlTag(body, 'errorMessage')
    const msg = desc || errMsg || 'Rule failed'
    const line = [prefix && `[${prefix}]`, msg].filter(Boolean).join(' ')
    if (status === 'failed') errors.push(line)
    else warnings.push(line)
  }

  if (!compliant && errors.length === 0) errors.push('PDF/UA-1 validation failed')
  return { compliant, errors: [...new Set(errors)], warnings: [...new Set(warnings)], profile: 'ua1' }
}

/**
 * Validate PDF bytes against PDF/UA-1 using veraPDF under the heavy-job FIFO lock.
 * @param {Uint8Array} pdfBytes
 * @returns {Promise<{ compliant: boolean, errors: string[], warnings: string[], profile: 'ua1' } | null>}
 */
export async function runVerapdf(pdfBytes) {
  const p = verapdfPaths()
  if (!p) return null

  return withHeavyLock('verapdf', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'verapdf-'))
    const file = join(dir, 'doc.pdf')
    writeFileSync(file, pdfBytes)
    try {
      const cliArgs = ['--flavour', 'ua1', '--format', 'json', file]
      const env = {
        ...process.env,
        ...(p.jreDir
          ? {
              JAVA_HOME: p.jreDir,
              PATH: `${join(p.jreDir, 'bin')}${delimiter}${process.env.PATH ?? ''}`,
            }
          : {}),
        JAVA_OPTS: JVM_ARGS.join(' '),
      }
      const output = await new Promise((done) => {
        if (p.jar && p.java) {
          execFile(p.java, [...JVM_ARGS, '-Djava.awt.headless=true', '-cp', p.jar, 'org.verapdf.apps.GreenfieldCliWrapper', ...cliArgs], { encoding: 'utf8', env, timeout: 240_000, maxBuffer: 32 << 20 }, (_e, out, err) => done(`${out}${err}`))
        } else {
          const isBat = process.platform === 'win32' && /\.bat$/i.test(p.bin ?? '')
          execFile(/** @type {string} */ (p.bin), cliArgs, { encoding: 'utf8', env, shell: isBat, timeout: 240_000, maxBuffer: 32 << 20 }, (_e, out, err) => done(`${out}${err}`))
        }
      })
      const parsed = parseVerapdfOutput(output)
      if (!parsed) {
        console.warn(`veraPDF did not run: ${String(output).trim().slice(0, 500)}`)
        return null
      }
      return parsed
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
}

/**
 * Connect-style handler for `/api/verapdf`.
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 */
export function verapdfHandler(req, res) {
  res.setHeader('content-type', 'application/json')
  if (req.method !== 'POST') return void res.end(JSON.stringify({ available: !!verapdfPaths() }))
  const chunks = []
  req.on('data', (c) => chunks.push(c))
  req.on('end', async () => {
    try {
      const r = await runVerapdf(new Uint8Array(Buffer.concat(chunks)))
      res.statusCode = r ? 200 : 503
      res.end(JSON.stringify(r ?? { error: 'veraPDF is not installed in tools/' }))
    } catch (err) {
      res.statusCode = 500
      res.end(JSON.stringify({ error: String(err?.message ?? err) }))
    }
  })
}

/** @returns {import('vite').Plugin} */
export function verapdfPlugin() {
  return {
    name: 'verapdf-service',
    configureServer: (s) => void s.middlewares.use('/api/verapdf', verapdfHandler),
    configurePreviewServer: (s) => void s.middlewares.use('/api/verapdf', verapdfHandler),
  }
}
