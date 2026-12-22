// Recognises a dropped book file by its name and, for Excel, by what is inside it.
import { readRequirements } from '../engine/spec/requirements.ts'

export type FileRole = 'indesign' | 'word' | 'pdf' | 'plates' | 'extra' | 'cover' | 'bookDetails' | 'pictureWords'

export interface DroppedItem {
  id: string
  name: string
  data: Uint8Array
  role: FileRole
}

export type SmartOutput = 'accessible-epub' | 'standard-epub' | 'accessible-pdf' | 'check'

/** One hand-off from “Add book” into a route. A new `id` means a new start. */
export interface FlowLaunch {
  id: number
  items: DroppedItem[]
  client: string
  output: SmartOutput
  clientWritesAlt: boolean
}

export function launchFile(items: DroppedItem[], role: FileRole): { name: string; data: Uint8Array } | undefined {
  const item = items.find((i) => i.role === role)
  return item ? { name: item.name, data: item.data } : undefined
}

export function launchFiles(items: DroppedItem[], role: FileRole): { name: string; data: Uint8Array }[] {
  return items.filter((i) => i.role === role).map((i) => ({ name: i.name, data: i.data }))
}

export const ROLE_LABELS: Record<FileRole, string> = {
  indesign: 'InDesign book',
  word: 'Word manuscript',
  pdf: 'Print PDF',
  plates: 'Plates PDF',
  extra: 'Extra PDF',
  cover: 'Cover image',
  bookDetails: 'Book sheet',
  pictureWords: 'Picture words',
}

const UNSUPPORTED = 'This file type is not used here. Drop an InDesign export (.epub/.zip/folder), print PDF, Word file (.docx), cover image (JPG/PNG), or book sheet (.xlsx).'
const BAD_ZIP = 'This .zip does not look like a zip file. Drop an InDesign export (.epub or a real .zip).'

const PICTURE_DOCX = /(?:^|[_ -])(alt|alt[-_ ]?text|desc|descriptions?|bild|bilder|picture|imagenes?)(?:[_ .-]|$)/i
const PLATES_PDF = /(?:^|[_ -])(plates?|laminas?|tafeln?)(?:[_ .-]|$)/i
const BOOK_DETAILS = /book[_ -]?details/i

const baseName = (name: string) => {
  const cut = Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\'))
  return cut >= 0 ? name.slice(cut + 1) : name
}

const extOf = (name: string) => {
  const base = baseName(name).toLowerCase()
  const dot = base.lastIndexOf('.')
  return dot >= 0 ? base.slice(dot) : ''
}

/** ZIP local header, empty archive, or spanned marker. */
function looksLikeZip(data: Uint8Array): boolean {
  if (data.length < 4 || data[0] !== 0x50 || data[1] !== 0x4b) return false
  return (data[2] === 0x03 && data[3] === 0x04) || (data[2] === 0x05 && data[3] === 0x06) || (data[2] === 0x07 && data[3] === 0x08)
}

function xlsxRole(name: string, data: Uint8Array): FileRole {
  const named = BOOK_DETAILS.test(baseName(name))
  if (!data.length) return named ? 'bookDetails' : 'pictureWords'
  try {
    const read = readRequirements(name, data)
    if (read.bookDetails || named) return 'bookDetails'
    return 'pictureWords'
  } catch {
    return named ? 'bookDetails' : 'pictureWords'
  }
}

export function classifyFile(file: { name: string; data: Uint8Array }, existing: DroppedItem[]): { role?: FileRole; reject?: string } {
  const ext = extOf(file.name)
  const base = baseName(file.name)
  if (ext === '.epub') return { role: 'indesign' }
  if (ext === '.zip') return looksLikeZip(file.data) ? { role: 'indesign' } : { reject: BAD_ZIP }
  if (ext === '.jpg' || ext === '.jpeg' || ext === '.png') return { role: 'cover' }
  if (ext === '.xlsx') return { role: xlsxRole(file.name, file.data) }
  if (ext === '.xls' || ext === '.csv') return { role: 'pictureWords' }
  if (ext === '.docx') return { role: PICTURE_DOCX.test(base) ? 'pictureWords' : 'word' }
  if (ext === '.pdf') {
    if (PLATES_PDF.test(base)) return { role: 'plates' }
    if (!existing.some((item) => item.role === 'pdf')) return { role: 'pdf' }
    return { role: 'extra' }
  }
  return { reject: UNSUPPORTED }
}

export function resolveRoute(items: DroppedItem[], output: SmartOutput): { ok: true; tab: 'indd' | 'word' | 'pdfua' | 'check' } | { ok: false; message: string; suggestOutput?: SmartOutput } {
  const has = (role: FileRole) => items.some((item) => item.role === role)
  if (output === 'check') {
    if (has('indesign')) return { ok: true, tab: 'check' }
    return { ok: false, message: 'Drop an e-book file (.epub or .zip) to check it.' }
  }
  if (output === 'accessible-pdf') {
    if (has('pdf')) return { ok: true, tab: 'pdfua' }
    if (has('indesign') || has('word')) {
      const what = has('indesign') ? 'an InDesign book' : 'a Word manuscript'
      return { ok: false, message: `You added ${what}. That makes an e-book. An accessible PDF needs a print PDF.`, suggestOutput: 'accessible-epub' }
    }
    return { ok: false, message: 'Drop a print PDF to make an accessible PDF.' }
  }
  if (has('indesign')) return { ok: true, tab: 'indd' }
  if (has('word') || has('pdf')) return { ok: true, tab: 'word' }
  return { ok: false, message: 'Drop an InDesign export, a Word manuscript, or a print PDF.' }
}

export interface MissingFile { role: FileRole; label: string; why: string }

/** Step 1: what an e-book usually needs and has not been added. A reminder, never a stop. Empty until there is a book to start. */
export function missingFiles(items: DroppedItem[], output: SmartOutput): MissingFile[] {
  if (output !== 'accessible-epub' && output !== 'standard-epub') return []
  if (!resolveRoute(items, output).ok) return []
  const has = (role: FileRole) => items.some((item) => item.role === role)
  const out: MissingFile[] = []
  if (!has('pdf')) out.push({ role: 'pdf', label: 'Print PDF', why: 'Without it the e-book cannot be compared with the printed page.' })
  if (!has('cover')) out.push({ role: 'cover', label: 'Cover image', why: has('indesign') ? 'Without it the cover inside the InDesign export is used, and that is often blank.' : 'Without it the e-book gets a plain placeholder cover.' })
  if (!has('bookDetails')) out.push({ role: 'bookDetails', label: 'Book sheet (.xlsx)', why: 'Without it, type the e-book ISBN and other book details in Step 2.' })
  return out
}
