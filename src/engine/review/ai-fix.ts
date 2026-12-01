// "Fix with AI" no longer calls a model. Book text stays on this computer. Callers keep their own guesses.
import type { DecisionNote } from './decisions.ts'

export const AI_LABEL = 'AI (not used)'

export async function callAiFix<T>(_body?: unknown, _opts?: { timeoutMs?: number; fetchImpl?: typeof fetch; url?: string }): Promise<T | undefined> {
  return undefined
}

type Meta = { title: string; authors: string; publisher: string; eisbn: string }

/** Book details stay as read from the file. Nothing is sent out. */
export async function aiDetails<M extends Meta>(meta: M, _frontText: string, _opts?: Parameters<typeof callAiFix>[1]): Promise<{ meta: M; notes: DecisionNote[] }> {
  return { meta, notes: [] }
}

/** Front-matter text kept for the review notes. It is not sent to a model. */
export function frontMatterText(lines: string[], max = 12_000): string {
  const clean = lines.map((l) => String(l ?? '').replace(/\s+/g, ' ').trim()).filter(Boolean)
  const imprint = clean.filter((l) => /©|copyright|isbn|publish|verlag|editor|edici|editore|edition|first published/i.test(l))
  return [...clean.slice(0, 250), '---', ...imprint.slice(0, 60)].join('\n').slice(0, max)
}
