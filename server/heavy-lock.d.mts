export function withHeavyLock<T>(label: string, fn: () => Promise<T> | T): Promise<T>
export function heavyLockState(): { active: string | null; queued: number }
