// A non-blocking offer: the book clearly names a publisher we have a house style for. Nothing is applied until Confirm.
import { useEffect, useState } from 'react'
import { detectPublisher } from '../engine/spec/detect-publisher.ts'
import { store } from '../engine/spec/store.ts'
import { confirmPublisher, jobChoice } from './job-choice.ts'

export function PublisherSuggestion({ texts, onConfirm }: { texts: string[]; onConfirm?: (name: string) => void }) {
  const [saved, setSaved] = useState<{ name: string; match?: string }[]>([])
  const [dismissed, setDismissed] = useState<string>()
  const [, bump] = useState(0)
  useEffect(() => {
    let live = true
    store().listLayers('client').then((ls) => live && setSaved(ls.map((l) => ({ name: l.name, match: l.match })))).catch(() => { /* shipped profiles are enough */ })
    return () => { live = false }
  }, [])
  // a publisher already typed or confirmed is never overwritten
  if (jobChoice()?.client?.trim()) return null
  const found = detectPublisher(texts.filter((t) => t.trim()), undefined, saved)
  if (!found || dismissed === found.name) return null
  return (
    <p className="note warnbox" role="status">
      <span>This looks like {found.name}. Use this publisher’s house style? <small>{found.reason}</small></span>
      <button type="button" className="primary" onClick={() => { confirmPublisher(found.name); onConfirm?.(found.name); bump((n) => n + 1) }}>Confirm</button>
      <button type="button" onClick={() => setDismissed(found.name)}>Dismiss</button>
    </p>
  )
}
