// Suggest a publisher profile from what the book says about its publisher or imprint. Pure: it never applies anything.
// A suggestion is strong only when one client's name, match text or imprint is the start of a line (or all of it) and no other
// client is hit as well. Anything weaker or ambiguous gives nothing, and the person picks.
import { CLIENT_FILES } from '../../clients/index.ts'
import type { ClientFile } from './clients.ts'

export interface PublisherSuggestion {
  name: string
  reason: string
  confidence: 'strong'
}

const squash = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
/** "Published by Inner Traditions" reads as "Inner Traditions" */
const bare = (s: string) => s.replace(/^\s*(?:published|distributed|printed)\s+by\s+/i, '')
/** a key shorter than this (a few letters) would match too many names */
const MIN_KEY = 4

interface Candidate { name: string; keys: { key: string; label: string }[] }

export function detectPublisher(texts: string[], files: ClientFile[] = CLIENT_FILES, saved: (string | { name: string; match?: string })[] = []): PublisherSuggestion | undefined {
  const cands: Candidate[] = files.map((f) => ({
    name: f.name,
    keys: [{ key: f.match, label: f.name }, { key: squash(f.name), label: f.name }, ...(f.imprints ?? []).map((i) => ({ key: squash(i), label: i }))],
  }))
  for (const s of saved) {
    const name = typeof s === 'string' ? s : s.name
    const key = squash(name)
    if (!key) continue
    const extra = typeof s === 'string' || !s.match ? [] : [{ key: squash(s.match), label: s.match }]
    // a saved layer for a shipped client (same match) is that client, not a second one
    const same = cands.find((c) => key.startsWith(c.keys[0].key))
    if (same) (same.name = name), same.keys.push({ key, label: name }, ...extra)
    else cands.push({ name, keys: [{ key, label: name }, ...extra] })
  }
  const hits = new Map<string, string>()
  for (const raw of texts) {
    const t = squash(bare(raw))
    if (!t) continue
    for (const c of cands) {
      const k = c.keys.find((k) => k.key.length >= MIN_KEY && t.startsWith(k.key))
      if (k && !hits.has(c.name)) hits.set(c.name, `The book says “${raw.trim()}”, which is ${k.label}.`)
    }
  }
  if (hits.size !== 1) return undefined
  const [name, reason] = [...hits][0]
  return { name, reason, confidence: 'strong' }
}
