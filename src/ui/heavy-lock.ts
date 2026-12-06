// Foreground FIFO mutex for memory-heavy UI jobs (ONNX page detection, EPUB builds) on 8 GB machines.

let tail: Promise<void> = Promise.resolve()
let pendingCount = 0
let activeLabel: string | null = null

/** Serialize heavy foreground UI jobs in FIFO order so at most one runs at a time. */
export function withHeavyUiJob<T>(label: string, fn: () => Promise<T>): Promise<T> {
  pendingCount++
  const run = tail.then(async () => {
    activeLabel = label
    try {
      return await fn()
    } finally {
      activeLabel = null
      pendingCount--
    }
  })
  // Swallow rejection on the queue tail so subsequent FIFO jobs still run after an error.
  tail = run.then(
    () => undefined,
    () => undefined,
  )
  return run
}

/** True while a foreground heavy UI job is running or queued. */
export function isHeavyUiBusy(): boolean {
  return pendingCount > 0
}

/** Label of the currently running heavy UI job, or null when idle. */
export function currentHeavyUiJob(): string | null {
  return activeLabel
}
