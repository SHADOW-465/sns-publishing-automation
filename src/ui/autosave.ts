// The open book, kept in this browser so a reload does not lose the work.
// JSON (step, edits, notes) goes in localStorage. The input files go in IndexedDB,
// because a print PDF will not fit in the 5 MB localStorage cap.
import type { DecisionNote } from '../engine/review/decisions.ts'
import type { FileRole, SmartOutput } from './smart-drop.ts'

export const AUTOSAVE_MS = 600
const TEXT_KEY = 'automation:autosave:v1'
const DB_NAME = 'sns-autosave'
const STORE = 'files'

const ROUTES = new Set(['indd', 'word', 'pdfua'])
const OUTPUTS = new Set<SmartOutput>(['accessible-epub', 'standard-epub', 'accessible-pdf', 'check'])
const ROLES = new Set<FileRole>(['indesign', 'word', 'pdf', 'plates', 'extra', 'cover', 'bookDetails', 'pictureWords'])

export interface SavedSession {
  version: 1
  savedAt: string
  route: 'indd' | 'word' | 'pdfua'
  step: 0 | 1 | 2
  title: string
  client: string
  output: SmartOutput
  clientWritesAlt: boolean
  fileMeta: { id: string; name: string; role: FileRole; size: number }[]
  edits: Record<string, unknown>
  ignoredIds: string[]
  notes: DecisionNote[]
  editSeconds?: number
}

export interface AutosaveBackend {
  getText(): Promise<string | null> | string | null
  setText(value: string): Promise<void> | void
  removeText(): Promise<void> | void
  putBlob(id: string, data: Uint8Array): Promise<void> | void
  getBlob(id: string): Promise<Uint8Array | null> | Uint8Array | null
  clearBlobs(): Promise<void> | void
}

export type SaveResult = { ok: true; filesCached: boolean } | { ok: false; filesCached: false }

export interface LoadedSession {
  session: SavedSession
  files: Map<string, Uint8Array>
}

/** In-memory storage for Node tests. Copies bytes so a later edit of the original does not leak in. */
export function memoryAutosaveBackend(): AutosaveBackend {
  let text: string | null = null
  const blobs = new Map<string, Uint8Array>()
  return {
    getText: () => text,
    setText: (value) => { text = value },
    removeText: () => { text = null },
    putBlob: (id, data) => { blobs.set(id, new Uint8Array(data)) },
    getBlob: (id) => {
      const found = blobs.get(id)
      return found ? new Uint8Array(found) : null
    },
    clearBlobs: () => { blobs.clear() },
  }
}

let generation = 0

/** The route that called this last is the open book. Older routes stop writing over it. */
export function beginBook(): number {
  generation += 1
  return generation
}

export function bookGeneration(): number {
  return generation
}

export function isPlain(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

export function stringList(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
}

/** True when the stored text is not a version-1 session. Never throws. */
export function isSessionCorrupt(raw: string): boolean {
  try {
    const v = JSON.parse(raw) as Partial<SavedSession> | null
    if (!isPlain(v)) return true
    if (v.version !== 1) return true
    if (typeof v.savedAt !== 'string' || !v.savedAt) return true
    if (!ROUTES.has(String(v.route))) return true
    if (v.step !== 0 && v.step !== 1 && v.step !== 2) return true
    if (typeof v.title !== 'string' || typeof v.client !== 'string') return true
    if (typeof v.clientWritesAlt !== 'boolean') return true
    if (!OUTPUTS.has(v.output as SmartOutput)) return true
    if (!Array.isArray(v.fileMeta) || v.fileMeta.some((m) => !isFileMeta(m))) return true
    if (!isPlain(v.edits)) return true
    if (!Array.isArray(v.ignoredIds) || v.ignoredIds.some((id) => typeof id !== 'string')) return true
    if (!Array.isArray(v.notes) || v.notes.some((n) => !isPlain(n))) return true
    if (v.editSeconds !== undefined && (typeof v.editSeconds !== 'number' || !Number.isFinite(v.editSeconds) || v.editSeconds < 0)) return true
    return false
  } catch {
    return true
  }
}

function isFileMeta(v: unknown): v is SavedSession['fileMeta'][number] {
  if (!isPlain(v)) return false
  const m = v as SavedSession['fileMeta'][number]
  return typeof m.id === 'string' && m.id.length > 0 && typeof m.name === 'string' && ROLES.has(m.role) && typeof m.size === 'number' && Number.isFinite(m.size)
}

/** One id per input file, shared by the JSON record and the blob store. */
export function collectInputs(items: { name: string; role: FileRole; data: Uint8Array }[]): { fileMeta: SavedSession['fileMeta']; files: Map<string, Uint8Array> } {
  const files = new Map<string, Uint8Array>()
  const fileMeta: SavedSession['fileMeta'] = []
  items.forEach((item, index) => {
    const id = `${item.role}:${index}:${item.name}`
    files.set(id, item.data)
    fileMeta.push({ id, name: item.name, role: item.role, size: item.data.byteLength })
  })
  return { fileMeta, files }
}

export function filesForRole(session: SavedSession, files: Map<string, Uint8Array>, role: FileRole): { name: string; data: Uint8Array }[] {
  const out: { name: string; data: Uint8Array }[] = []
  for (const meta of session.fileMeta) {
    if (meta.role !== role) continue
    const data = files.get(meta.id)
    if (data) out.push({ name: meta.name, data })
  }
  return out
}

/** A calm line when storage could not take the whole session. Empty when the save is complete. */
export function saveNote(result: SaveResult): string {
  if (!result.ok) return 'This browser could not store the saved work. Keep this tab open.'
  if (!result.filesCached) return 'Your edits are saved. The book files could not be stored in this browser. Keep the original files if you reload.'
  return ''
}

let tail: Promise<void> = Promise.resolve()

function enqueue<T>(work: () => Promise<T>): Promise<T> {
  const run = tail.then(work, work)
  tail = run.then(() => undefined, () => undefined)
  return run
}

export function saveSession(session: SavedSession, files: ReadonlyMap<string, Uint8Array>, backend: AutosaveBackend = browserAutosaveBackend()): Promise<SaveResult> {
  return enqueue(async () => {
    let json: string
    try {
      json = JSON.stringify(session)
    } catch {
      return { ok: false, filesCached: false }
    }
    try {
      await backend.setText(json)
    } catch {
      return { ok: false, filesCached: false }
    }
    try {
      await backend.clearBlobs()
      for (const [id, data] of files) await backend.putBlob(id, data)
      return { ok: true, filesCached: true }
    } catch {
      // The edits are already in localStorage. A full IndexedDB must not crash the page.
      return { ok: true, filesCached: false }
    }
  })
}

export function loadSession(backend: AutosaveBackend = browserAutosaveBackend()): Promise<LoadedSession | null> {
  return enqueue(async () => {
    try {
      const raw = await backend.getText()
      if (!raw || isSessionCorrupt(raw)) return null
      const session = JSON.parse(raw) as SavedSession
      const files = new Map<string, Uint8Array>()
      for (const meta of session.fileMeta) {
        try {
          const data = await backend.getBlob(meta.id)
          if (data) files.set(meta.id, data instanceof Uint8Array ? new Uint8Array(data) : data)
        } catch {
          // A missing blob still leaves the edits readable.
        }
      }
      return { session, files }
    } catch {
      return null
    }
  })
}

export function clearSession(backend: AutosaveBackend = browserAutosaveBackend()): Promise<void> {
  return enqueue(async () => {
    try { await backend.removeText() } catch { /* already gone */ }
    try { await backend.clearBlobs() } catch { /* files were never stored */ }
  })
}

function browserAutosaveBackend(): AutosaveBackend {
  return {
    getText: () => {
      try { return localStorage.getItem(TEXT_KEY) } catch { return null }
    },
    setText: (value) => { localStorage.setItem(TEXT_KEY, value) },
    removeText: () => { localStorage.removeItem(TEXT_KEY) },
    putBlob: (id, data) => blobPut(id, data),
    getBlob: (id) => blobGet(id),
    clearBlobs: () => blobClear(),
  }
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'))
      return
    }
    const req = indexedDB.open(DB_NAME, 1)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE)
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('IndexedDB unavailable'))
  })
}

async function blobPut(id: string, data: Uint8Array): Promise<void> {
  const db = await openDb()
  try {
    const copy = new Uint8Array(data)
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite')
      tx.objectStore(STORE).put(copy, id)
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB unavailable'))
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB unavailable'))
    })
  } finally {
    db.close()
  }
}

async function blobGet(id: string): Promise<Uint8Array | null> {
  const db = await openDb()
  try {
    const value = await new Promise<unknown>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly')
      const req = tx.objectStore(STORE).get(id)
      tx.oncomplete = () => resolve(req.result)
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB unavailable'))
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB unavailable'))
    })
    if (value instanceof Uint8Array) return new Uint8Array(value)
    if (value instanceof ArrayBuffer) return new Uint8Array(value)
    return null
  } finally {
    db.close()
  }
}

async function blobClear(): Promise<void> {
  const db = await openDb()
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite')
      tx.objectStore(STORE).clear()
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error ?? new Error('IndexedDB unavailable'))
      tx.onabort = () => reject(tx.error ?? new Error('IndexedDB unavailable'))
    })
  } finally {
    db.close()
  }
}
