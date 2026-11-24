import { useCallback, useEffect, useRef, useState } from 'react'

export const MAX_UNDO = 10

export interface UndoEntry<T> {
  label: string
  state: T
  at: number
}

/** Append a snapshot and drop the oldest entries so the stack stays within `limit`. */
export function pushHistory<T>(stack: UndoEntry<T>[], label: string, state: T, limit = MAX_UNDO): UndoEntry<T>[] {
  const next = [...stack, { label, state, at: Date.now() }]
  return next.length > limit ? next.slice(next.length - limit) : next
}

/** Return the newest entry and the stack without it. An empty stack yields no entry. */
export function popHistory<T>(stack: UndoEntry<T>[]): { entry?: UndoEntry<T>; rest: UndoEntry<T>[] } {
  if (stack.length === 0) return { entry: undefined, rest: [] }
  return { entry: stack[stack.length - 1], rest: stack.slice(0, -1) }
}

export function useUndo<T>(limit = MAX_UNDO) {
  const [entries, setEntries] = useState<UndoEntry<T>[]>([])
  const ref = useRef(entries)
  const push = useCallback((label: string, snapshot: T) => {
    const next = pushHistory(ref.current, label, snapshot, limit)
    ref.current = next
    setEntries(next)
  }, [limit])
  const undo = useCallback((): UndoEntry<T> | undefined => {
    const popped = popHistory(ref.current)
    ref.current = popped.rest
    setEntries(popped.rest)
    return popped.entry
  }, [])
  const clear = useCallback(() => {
    ref.current = []
    setEntries([])
  }, [])
  return { count: entries.length, lastLabel: entries[entries.length - 1]?.label, push, undo, clear, entries }
}

/** Ctrl+Z / Cmd+Z. Typing undo inside a field is left to the browser. */
export function useUndoShortcut(onUndo: () => void, active: boolean) {
  useEffect(() => {
    if (!active) return
    const onKey = (e: KeyboardEvent) => {
      if (!((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z')) return
      const el = document.activeElement
      if (el instanceof HTMLElement) {
        const tag = el.tagName
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable) return
      }
      e.preventDefault()
      onUndo()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onUndo, active])
}
