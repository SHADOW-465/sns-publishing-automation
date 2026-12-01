// JSON.stringify turns a Uint8Array into {"0":12,"1":…}, which cannot be read back as bytes. Font files live in layers and settings,
// so every place that saves them uses these: bytes go out as base64 ({"$u8": "…"}) and come back as Uint8Array.
const CHUNK = 0x8000

export function toBase64(b: Uint8Array): string {
  let s = ''
  for (let i = 0; i < b.length; i += CHUNK) s += String.fromCharCode(...b.subarray(i, i + CHUNK))
  return btoa(s)
}
export function fromBase64(t: string): Uint8Array {
  const s = atob(t)
  const b = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i)
  return b
}

export const bytesReplacer = (_key: string, v: unknown) => (v instanceof Uint8Array ? { $u8: toBase64(v) } : v)
export const bytesReviver = (_key: string, v: unknown) =>
  v && typeof v === 'object' && typeof (v as { $u8?: unknown }).$u8 === 'string' && Object.keys(v).length === 1 ? fromBase64((v as { $u8: string }).$u8) : v

export const stringifyWithBytes = (v: unknown, space?: number) => JSON.stringify(v, bytesReplacer, space)
export const parseWithBytes = <T = unknown>(text: string) => JSON.parse(text, bytesReviver) as T
