// Puts the JRE and epubcheck.jar in tools/ when they are missing (tools/ is git-ignored; the installer packs it).
//   node scripts/fetch-tools.mjs [--from <dir>] [--ace] [--ort] [--models[=egret,ppv3,qwen-gguf,qwen-mmproj]] [--llama] [--verapdf]
// --ace (npm run tools:ace) also installs Ace by DAISY into tools/ace (npm, pinned in the lock file, about 450 MB with
// its headless Chrome). It is optional and never packed into the installer; without it the app uses axe-core alone.
// --ort installs onnxruntime-node into tools/ort; --models downloads pinned layout/VLM models into tools/models;
// --llama downloads llama-server into tools/llama; --verapdf downloads veraPDF greenfield into tools/verapdf-*.
// --from copies a folder that already holds jdk-*/ and epubcheck-*/ (an offline build machine); otherwise the pinned
// archives in scripts/tools.lock.json are downloaded. Every archive is checked against its sha256 before it is unpacked,
// and the jar is checked after, so a changed or truncated download stops the build.
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync, cpSync, createWriteStream, createReadStream, renameSync, rmSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { unzipSync } from 'fflate'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const tools = process.env.TOOLS_DIR ? resolve(process.env.TOOLS_DIR) : join(root, 'tools')
const lock = JSON.parse(readFileSync(join(root, 'scripts/tools.lock.json'), 'utf8'))
const sha = (b) => createHash('sha256').update(b).digest('hex')
const javaExe = join(tools, lock.jre.dir, 'bin', process.platform === 'win32' ? 'java.exe' : 'java')
const jar = join(tools, lock.epubcheck.dir, 'epubcheck.jar')
const from = process.argv.includes('--from') ? resolve(process.argv[process.argv.indexOf('--from') + 1]) : undefined

async function fetchZip(spec, destRoot = tools) {
  const r = await fetch(spec.url, { redirect: 'follow' })
  if (!r.ok) throw new Error(`${spec.url}: HTTP ${r.status}`)
  const bytes = new Uint8Array(await r.arrayBuffer())
  if (sha(bytes) !== spec.sha256) throw new Error(`${spec.dir}: the download does not match the pinned sha256 (${sha(bytes)}). Not unpacked.`)
  for (const [name, data] of Object.entries(unzipSync(bytes))) {
    if (name.endsWith('/')) continue
    const out = join(destRoot, name)
    mkdirSync(dirname(out), { recursive: true })
    writeFileSync(out, data)
  }
}

async function shaFile(filePath) {
  return new Promise((resolveHash, rejectHash) => {
    const h = createHash('sha256')
    const s = createReadStream(filePath)
    s.on('data', (chunk) => h.update(chunk))
    s.on('end', () => resolveHash(h.digest('hex')))
    s.on('error', rejectHash)
  })
}

async function fetchVerifiedFile(label, url, dest, expectedSha256, expectedBytes) {
  if (existsSync(dest)) {
    const existing = await shaFile(dest)
    if (existing === expectedSha256) return false
  }
  mkdirSync(dirname(dest), { recursive: true })
  const tmp = `${dest}.tmp`
  const r = await fetch(url, { redirect: 'follow' })
  if (!r.ok || !r.body) throw new Error(`${url}: HTTP ${r.status}`)
  const h = createHash('sha256')
  let total = 0
  const out = createWriteStream(tmp)
  try {
    for await (const chunk of Readable.fromWeb(r.body)) {
      const buf = Buffer.from(chunk)
      h.update(buf)
      total += buf.length
      if (!out.write(buf)) await new Promise((res) => out.once('drain', res))
    }
    await new Promise((res, rej) => out.end((err) => (err ? rej(err) : res())))
    const actualSha = h.digest('hex')
    if (actualSha !== expectedSha256) {
      throw new Error(`${label}: sha256 mismatch (got ${actualSha}, expected ${expectedSha256})`)
    }
    if (expectedBytes && total !== expectedBytes) {
      throw new Error(`${label}: size mismatch (got ${total}, expected ${expectedBytes})`)
    }
    renameSync(tmp, dest)
    return true
  } catch (err) {
    rmSync(tmp, { force: true })
    throw err
  }
}

function installedPkgVersion(dir, pkgName, markerRelPath) {
  try {
    const marker = join(dir, 'node_modules', pkgName, markerRelPath)
    const pkgJson = join(dir, 'node_modules', pkgName, 'package.json')
    return existsSync(marker) && existsSync(pkgJson) ? JSON.parse(readFileSync(pkgJson, 'utf8')).version : undefined
  } catch {
    return undefined
  }
}

function installNpmTool(spec, pkgName, markerRelPath, enabled) {
  const dir = join(tools, spec.dir)
  const wanted = spec.package.slice(spec.package.lastIndexOf('@') + 1)
  if (enabled && installedPkgVersion(dir, pkgName, markerRelPath) !== wanted) {
    mkdirSync(dir, { recursive: true })
    if (!existsSync(join(dir, 'package.json'))) writeFileSync(join(dir, 'package.json'), '{"private":true}\n')
    console.log(`installing ${spec.package} into ${dir} …`)
    execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['install', '--no-audit', '--no-fund', '--save-exact', spec.package], { cwd: dir, stdio: 'inherit', shell: process.platform === 'win32' })
    if (installedPkgVersion(dir, pkgName, markerRelPath) !== wanted) throw new Error(`${spec.package} did not install into ${dir}`)
  }
  return { version: installedPkgVersion(dir, pkgName, markerRelPath), wanted }
}

mkdirSync(tools, { recursive: true })
for (const [spec, ok] of [[lock.jre, existsSync(javaExe)], [lock.epubcheck, existsSync(jar)]]) {
  if (ok) continue
  if (from) {
    if (!existsSync(join(from, spec.dir))) throw new Error(`${join(from, spec.dir)} is missing`)
    cpSync(join(from, spec.dir), join(tools, spec.dir), { recursive: true })
    console.log(`copied ${spec.dir} from ${from}`)
  } else {
    console.log(`fetching ${spec.dir} …`)
    await fetchZip(spec)
  }
}
if (sha(readFileSync(jar)) !== lock.epubcheck.jarSha256) throw new Error('epubcheck.jar does not match the pinned sha256')
if (!existsSync(javaExe)) throw new Error(`${javaExe} is missing`)

// Ace is optional: installed only on --ace, again when the pinned version changes, and checked after the install
const ace = installNpmTool(lock.ace, '@daisy/ace', 'bin/ace-puppeteer.js', process.argv.includes('--ace'))

// ORT is optional: installed only on --ort
if (lock.ort) {
  installNpmTool(lock.ort, 'onnxruntime-node', 'package.json', process.argv.includes('--ort'))
}

// Optional models: --models (all) or --models=egret,ppv3
const modelsArg = process.argv.find((a) => a === '--models' || a.startsWith('--models='))
if (modelsArg && lock.models) {
  const modelsDir = join(tools, lock.models.dir)
  mkdirSync(modelsDir, { recursive: true })
  const allKeys = Object.keys(lock.models.items)
  const wantedKeys = modelsArg.includes('=')
    ? modelsArg.slice('--models='.length).split(',').map((s) => s.trim()).filter(Boolean)
    : allKeys
  for (const key of wantedKeys) {
    const item = lock.models.items[key]
    if (!item) throw new Error(`Unknown model key "${key}". Available: ${allKeys.join(', ')}`)
    const dest = join(modelsDir, item.file)
    if (from && existsSync(join(from, lock.models.dir, item.file)) && !existsSync(dest)) {
      cpSync(join(from, lock.models.dir, item.file), dest)
      if ((await shaFile(dest)) !== item.sha256) throw new Error(`${item.file} copied from ${from} failed sha256 check`)
      console.log(`copied model ${item.file} from ${from}`)
    } else {
      console.log(`checking/fetching model ${key} (${item.file}) …`)
      const downloaded = await fetchVerifiedFile(key, item.url, dest, item.sha256, item.bytes)
      console.log(downloaded ? `downloaded ${item.file} (sha256 ok)` : `${item.file} already up to date`)
    }
  }
}

// Optional llama-server: --llama
if (process.argv.includes('--llama') && lock.llama) {
  const llamaDir = join(tools, lock.llama.dir)
  const llamaBin = join(llamaDir, process.platform === 'win32' ? 'llama-server.exe' : 'llama-server')
  if (!existsSync(llamaBin)) {
    if (from && existsSync(join(from, lock.llama.dir))) {
      cpSync(join(from, lock.llama.dir), llamaDir, { recursive: true })
      console.log(`copied ${lock.llama.dir} from ${from}`)
    } else {
      console.log(`fetching ${lock.llama.dir} …`)
      await fetchZip(lock.llama, llamaDir)
    }
  }
}

// Optional veraPDF: --verapdf
if (process.argv.includes('--verapdf') && lock.verapdf) {
  const veraDir = join(tools, lock.verapdf.dir)
  const veraJar = join(veraDir, lock.verapdf.file)
  if (from && existsSync(join(from, lock.verapdf.dir)) && !existsSync(veraJar)) {
    cpSync(join(from, lock.verapdf.dir), veraDir, { recursive: true })
    console.log(`copied ${lock.verapdf.dir} from ${from}`)
  } else {
    console.log(`checking/fetching ${lock.verapdf.dir} …`)
    await fetchVerifiedFile('verapdf', lock.verapdf.url, veraJar, lock.verapdf.sha256, lock.verapdf.bytes)
  }
  if ((await shaFile(veraJar)) !== lock.verapdf.sha256) throw new Error(`${lock.verapdf.file} does not match the pinned sha256`)
}

console.log(`tools/ ready: ${lock.jre.dir}, ${lock.epubcheck.dir} (jar sha256 ok)${ace.version ? `, @daisy/ace@${ace.version}${ace.version === ace.wanted ? '' : ` (pinned ${ace.wanted}: npm run tools:ace)`}` : '; Ace by DAISY is not installed (optional: npm run tools:ace)'}`)
