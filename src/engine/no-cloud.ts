// Book text, page images, pictures, metadata and front matter never go to a cloud model.
// The only inference address allowed is a later desktop sidecar on this computer.

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '::1'])

/** True only for http(s) on 127.0.0.1, localhost, or ::1. */
export function isLocalInferenceUrl(url: string): boolean {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return false
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false
  return LOCAL_HOSTS.has(u.hostname)
}

/** Throws when a model call would leave this computer. */
export function assertLocalInference(url: string): void {
  if (!isLocalInferenceUrl(url)) {
    throw new Error('Cloud inference is off. Only http://127.0.0.1 or http://localhost is allowed.')
  }
}
