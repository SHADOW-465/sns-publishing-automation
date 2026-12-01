// The choices from the start screen, kept for this sitting so the workflow that opens next
// uses them. Not a setting: the book file can still disagree, and the operator sees that.
import type { DroppedItem, SmartOutput } from './smart-drop.ts'

export type JobOutput = 'standard-epub' | 'accessible-epub' | 'accessible-pdf'

export interface JobChoice {
  client: string
  /** `check` means "just check an e-book"; the three book outputs are unchanged. */
  output: SmartOutput
  clientWritesAlt?: boolean
  items?: DroppedItem[]
}

let current: JobChoice | undefined
const listeners = new Set<(choice: JobChoice | undefined) => void>()

const emit = () => {
  for (const fn of listeners) fn(current)
}

export const jobChoice = () => current
export const setJobChoice = (c: JobChoice) => {
  current = c
  emit()
}

/** Replace the files on the choice already made, for the screen that opens next. */
export const setJobItems = (items: DroppedItem[]) => {
  if (!current) return
  current = { ...current, items }
  emit()
}

export const subscribeJobChoice = (fn: (choice: JobChoice | undefined) => void) => {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/** Standard and accessible EPUB set the book profile. Accessible PDF and a plain check do not. */
export function profileFor(output: JobOutput | SmartOutput | undefined): 'standard' | 'accessible' | undefined {
  if (output === 'standard-epub') return 'standard'
  if (output === 'accessible-epub') return 'accessible'
  return undefined
}

/** The person confirmed a suggested publisher: the only way a suggestion ever becomes the choice. */
export function confirmPublisher(name: string) {
  setJobChoice({ output: 'accessible-epub', ...current, client: name })
}

/**
 * The publisher whose house style applies: what the person typed on Step 1 or confirmed from a suggestion, and nothing else.
 * Never read from the book (meta.publisher): a house style is not applied until someone says so.
 */
export const chosenClient = () => current?.client?.trim() ?? ''
