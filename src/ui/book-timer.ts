import { useCallback, useEffect, useRef, useState } from 'react'

/** Formats elapsed seconds as MM:SS (or H:MM:SS when >= 1 hour). */
export function formatDuration(seconds: number): string {
  const s = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0
  const hrs = Math.floor(s / 3600)
  const mins = Math.floor((s % 3600) / 60)
  const secs = s % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`
}

/** Plain-language summary of editing duration for Download metadata and reports. */
export function formatDurationWords(seconds: number): string {
  const s = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0
  if (s < 60) return s === 0 ? '0 sec' : `${s} sec`
  const hrs = Math.floor(s / 3600)
  const mins = Math.floor((s % 3600) / 60)
  const secs = s % 60
  if (hrs > 0) return mins > 0 ? `${hrs} hr ${mins} min` : `${hrs} hr`
  return secs > 0 ? `${mins} min ${secs} sec` : `${mins} min`
}

export interface BookTimerState {
  elapsedSec: number
  running: boolean
  pausedByUser: boolean
  togglePause: () => void
  reset: () => void
  setElapsedSec: (seconds: number) => void
}

/**
 * Tracks active editing time for one book session:
 * auto-starts when `active` is true (Step 2), auto-pauses when `active` becomes false or when the tab is hidden.
 */
export function useBookTimer({ active, bookKey, initialSeconds = 0 }: {
  active: boolean
  bookKey: number | string
  initialSeconds?: number
}): BookTimerState {
  const cleanInit = Number.isFinite(initialSeconds) && initialSeconds > 0 ? Math.floor(initialSeconds) : 0
  const [elapsedSec, setElapsedState] = useState(cleanInit)
  const [pausedByUser, setPausedByUser] = useState(false)
  const [hidden, setHidden] = useState(() => (typeof document !== 'undefined' ? document.visibilityState === 'hidden' : false))

  const accMsRef = useRef(cleanInit * 1000)
  const startedAtRef = useRef<number | null>(null)
  const seenKeyRef = useRef<number | string>(bookKey)

  useEffect(() => {
    if (seenKeyRef.current === bookKey) return
    seenKeyRef.current = bookKey
    const clean = Number.isFinite(initialSeconds) && initialSeconds > 0 ? Math.floor(initialSeconds) : 0
    accMsRef.current = clean * 1000
    startedAtRef.current = null
    setPausedByUser(false)
    setElapsedState(clean)
  }, [bookKey, initialSeconds])

  useEffect(() => {
    if (typeof document === 'undefined') return
    const onVis = () => setHidden(document.visibilityState === 'hidden')
    document.addEventListener('visibilitychange', onVis)
    return () => document.removeEventListener('visibilitychange', onVis)
  }, [])

  const running = active && !pausedByUser && !hidden

  useEffect(() => {
    const flush = () => {
      if (startedAtRef.current !== null) {
        accMsRef.current += Math.max(0, Date.now() - startedAtRef.current)
        startedAtRef.current = Date.now()
      }
      setElapsedState(Math.floor(accMsRef.current / 1000))
    }
    if (!running) {
      if (startedAtRef.current !== null) {
        accMsRef.current += Math.max(0, Date.now() - startedAtRef.current)
        startedAtRef.current = null
        setElapsedState(Math.floor(accMsRef.current / 1000))
      }
      return
    }
    startedAtRef.current = Date.now()
    const id = window.setInterval(flush, 1000)
    return () => {
      window.clearInterval(id)
      if (startedAtRef.current !== null) {
        accMsRef.current += Math.max(0, Date.now() - startedAtRef.current)
        startedAtRef.current = null
      }
    }
  }, [running])

  const setElapsedSec = useCallback((seconds: number) => {
    const clean = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0
    accMsRef.current = clean * 1000
    if (startedAtRef.current !== null) startedAtRef.current = Date.now()
    setElapsedState(clean)
  }, [])

  const togglePause = useCallback(() => {
    setPausedByUser((p) => !p)
  }, [])

  const reset = useCallback(() => {
    accMsRef.current = 0
    if (startedAtRef.current !== null) startedAtRef.current = Date.now()
    setElapsedState(0)
  }, [])

  return { elapsedSec, running, pausedByUser, togglePause, reset, setElapsedSec }
}
