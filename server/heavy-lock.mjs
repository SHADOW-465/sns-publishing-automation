// FIFO serialized queue (max concurrency = 1) for heavy local AI and validator jobs on 8 GB laptops.
// Plain ESM so Vite, Node tests, and the Electron shell all load it without importing src/.

/** @type {string | null} */
let active = null

/** @type {Array<{ label: string, fn: () => unknown, resolve: (v: unknown) => void, reject: (e: unknown) => void }>} */
const queue = []

function drain() {
  if (active !== null || queue.length === 0) return
  const next = queue.shift()
  if (!next) return
  active = next.label
  Promise.resolve()
    .then(() => next.fn())
    .then(
      (val) => {
        active = null
        drain()
        next.resolve(val)
      },
      (err) => {
        active = null
        drain()
        next.reject(err)
      },
    )
}

/**
 * Run `fn` exclusively under the heavy-job FIFO lock.
 * @template T
 * @param {string} label
 * @param {() => Promise<T> | T} fn
 * @returns {Promise<T>}
 */
export function withHeavyLock(label, fn) {
  return /** @type {Promise<T>} */ (
    new Promise((resolve, reject) => {
      queue.push({ label: String(label ?? 'job'), fn, resolve, reject })
      drain()
    })
  )
}

/** @returns {{ active: string | null, queued: number }} */
export function heavyLockState() {
  return { active, queued: queue.length }
}
