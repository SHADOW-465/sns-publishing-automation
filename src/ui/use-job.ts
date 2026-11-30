import { useCallback, useRef, useState } from 'react'

export const CANCEL_MESSAGE = 'Stopped. Nothing was lost — try again or go back to Add book.'

export interface JobState {
  active: boolean
  step?: number
  totalSteps?: number
  title: string
  detail?: string
  done?: number
  total?: number
  canCancel: boolean
}

export type JobPatch = Partial<Omit<JobState, 'active'>>

const IDLE_JOB: JobState = {
  active: false,
  title: '',
  canCancel: false,
}

/** Pure helper: clamped integer 0..100 when total > 0, else undefined. */
export function percentOf(done?: number, total?: number): number | undefined {
  if (
    typeof done !== 'number' ||
    typeof total !== 'number' ||
    !Number.isFinite(done) ||
    !Number.isFinite(total) ||
    total <= 0
  ) {
    return undefined
  }
  return Math.max(0, Math.min(100, Math.round((done / total) * 100)))
}

/** Tracks an active long-running UI job with monotonic run-id cancellation and AbortController. */
export function useJob() {
  const [job, setJob] = useState<JobState>(IDLE_JOB)
  const runIdRef = useRef(0)
  const abortRef = useRef<AbortController | null>(null)

  const start = useCallback((title: string, opts?: Omit<JobPatch, 'title'>) => {
    abortRef.current?.abort()
    const runId = ++runIdRef.current
    const controller = new AbortController()
    abortRef.current = controller
    setJob({
      active: true,
      title,
      step: opts?.step,
      totalSteps: opts?.totalSteps,
      detail: opts?.detail,
      done: opts?.done,
      total: opts?.total,
      canCancel: opts?.canCancel ?? true,
    })
    return { runId, signal: controller.signal }
  }, [])

  const update = useCallback((runId: number, patch: JobPatch) => {
    if (runId !== runIdRef.current) return
    setJob((prev) => (prev.active ? { ...prev, ...patch } : prev))
  }, [])

  const finish = useCallback((runId: number) => {
    if (runId !== runIdRef.current) return
    abortRef.current = null
    setJob(IDLE_JOB)
  }, [])

  const cancel = useCallback(() => {
    runIdRef.current += 1
    abortRef.current?.abort()
    abortRef.current = null
    setJob(IDLE_JOB)
  }, [])

  const isCurrent = useCallback((runId: number) => {
    return runId === runIdRef.current && !(abortRef.current?.signal.aborted ?? false)
  }, [])

  return { job, start, update, finish, cancel, isCurrent }
}
