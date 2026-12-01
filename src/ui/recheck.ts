// After a layout edit the book on screen is a new file: every check that runs before a download runs again on it
// (the quality check, EPUBCheck, accessibility, page rules), so a download never rests on the result for the old file.
import { checkEpub, type CheckReport, type CheckSource } from '../engine/check/epub.ts'
import { collectGate, uiStages, type ExportGate } from '../engine/check/exportgate.ts'
import type { ValidatorResult } from '../engine/check/gate.ts'
import type { ReviewItem } from '../engine/epub/package.ts'
import { settings } from '../engine/settings.ts'
import type { Files } from '../engine/zip.ts'

export type A11yOutcome = (ValidatorResult & { by: string }) | null

export interface Rechecked {
  report: CheckReport
  ec: ValidatorResult | null
  a11y: A11yOutcome
  gate: ExportGate
}

export interface RecheckInput {
  files: Files
  epub: Uint8Array
  source: CheckSource
  review: ReviewItem[]
}

/** `progress` reports each stage (for the progress card); `check` throws when the job was cancelled or superseded by a newer edit. */
export async function recheckBook(
  inp: RecheckInput,
  validators: { epubcheck: (epub: Uint8Array) => Promise<ValidatorResult | null>; accessibility: (epub: Uint8Array) => Promise<A11yOutcome> },
  progress: (title: string, done: number, total: number) => void = () => {},
  check: () => void = () => {},
): Promise<Rechecked> {
  progress('Checking the e-book', 1, 3)
  const report = checkEpub(inp.files, inp.source)
  check()
  progress('Running EPUBCheck', 2, 3)
  const ec = await validators.epubcheck(inp.epub)
  check()
  progress('Checking accessibility', 3, 3)
  const a11y = await validators.accessibility(inp.epub)
  check()
  return { report, ec, a11y, gate: collectGate({ report, review: inp.review, stages: uiStages(inp.files, settings(), ec, a11y) }) }
}
