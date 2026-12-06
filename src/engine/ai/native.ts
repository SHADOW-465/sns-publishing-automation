// Bridge from the UI to the desktop localhost detector and local model endpoints using relative paths only.
import { PAGE_MODEL_SYSTEM, pageAnswerSchema, parsePageAnswer, type PageAnswer } from '../pdf/page-model.ts'
import type { PageEvidence } from '../pdf/evidence.ts'
import type { DetBox } from './protocol.ts'

export type NativeTier = 'egret' | 'ppv3'

export interface NativeDetectorStatus {
  available: boolean
  models: NativeTier[]
  providers: string[]
  loaded: string | null
}

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

function toBase64(bytes: Uint8Array | Uint8ClampedArray): string {
  const chunk = 0x8000
  const parts: string[] = []
  for (let i = 0; i < bytes.length; i += chunk) {
    parts.push(String.fromCharCode(...bytes.subarray(i, Math.min(i + chunk, bytes.length))))
  }
  return btoa(parts.join(''))
}

/** Probe whether the local desktop ONNX page detector is available. */
export async function probeNativeDetector(fetchFn: FetchLike = fetch): Promise<NativeDetectorStatus | null> {
  try {
    const res = await fetchFn('/api/detect')
    if (res.status !== 200) return null
    const data = (await res.json()) as Partial<NativeDetectorStatus> | null
    if (!data || typeof data.available !== 'boolean' || !Array.isArray(data.models)) return null
    return {
      available: data.available,
      models: data.models.filter((m): m is NativeTier => m === 'egret' || m === 'ppv3'),
      providers: Array.isArray(data.providers) ? data.providers.filter((p): p is string => typeof p === 'string') : [],
      loaded: typeof data.loaded === 'string' ? data.loaded : null,
    }
  } catch {
    return null
  }
}

/** Run native page detection on one rasterized RGBA page via POST /api/detect. */
export async function detectNativePage(
  o: { rgba: Uint8ClampedArray; width: number; height: number; ptPerPx: number; tier: NativeTier; ep?: 'cpu' | 'dml' },
  fetchFn: FetchLike = fetch,
): Promise<{ boxes: DetBox[]; tier: NativeTier; ms: number }> {
  const res = await fetchFn('/api/detect', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      rgbaBase64: toBase64(o.rgba),
      width: o.width,
      height: o.height,
      ptPerPx: o.ptPerPx,
      tier: o.tier,
      ...(o.ep ? { ep: o.ep } : {}),
    }),
  })
  if (!res.ok) throw new Error(`Native detector failed (${res.status})`)
  return (await res.json()) as { boxes: DetBox[]; tier: NativeTier; ms: number }
}

/** Release the loaded native detector session so memory stays bounded on 8 GB machines. */
export async function unloadNativeDetector(fetchFn: FetchLike = fetch): Promise<void> {
  try {
    await fetchFn('/api/detect/unload', { method: 'POST' })
  } catch {
    // Ignore unload errors during cleanup or shutdown.
  }
}

/** Probe whether the local desktop vision-language service is available. */
export async function probeNativeVlm(
  fetchFn: FetchLike = fetch,
): Promise<{ available: boolean; running: boolean; port: number | null } | null> {
  try {
    const res = await fetchFn('/api/vlm')
    if (res.status !== 200) return null
    const data = (await res.json()) as { available?: unknown; running?: unknown; port?: unknown } | null
    if (!data || typeof data.available !== 'boolean') return null
    return {
      available: data.available,
      running: Boolean(data.running),
      port: typeof data.port === 'number' ? data.port : null,
    }
  } catch {
    return null
  }
}

/** Ask the local desktop vision-language server for a PageAnswer on one page (never throws). */
export async function askNativeVlmPage(
  o: { ev: PageEvidence; pngBase64: string; rules?: string[]; hints?: string[]; model?: string },
  fetchFn: FetchLike = fetch,
): Promise<{ ok: true; answer: PageAnswer } | { ok: false; why: string }> {
  const text = [
    `Page ${o.ev.page}. Layout JSON:`,
    JSON.stringify(o.ev),
    o.rules?.length ? `Rules for this page:\n${o.rules.join('\n')}` : '',
    o.hints?.length ? `Hints:\n${o.hints.join('\n')}` : '',
    `Answer as a PageAnswer for page ${o.ev.page}.`,
  ].filter(Boolean).join('\n')
  const body = {
    ...(o.model ? { model: o.model } : {}),
    temperature: 0,
    seed: 7,
    max_tokens: 4096,
    response_format: { type: 'json_schema', json_schema: { name: 'page_answer', strict: true, schema: pageAnswerSchema() } },
    messages: [
      { role: 'system', content: PAGE_MODEL_SYSTEM },
      {
        role: 'user',
        content: [
          { type: 'text', text },
          { type: 'image_url', image_url: { url: `data:image/png;base64,${o.pngBase64}` } },
        ],
      },
    ],
  }
  try {
    const res = await fetchFn('/api/vlm/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (!res.ok) return { ok: false, why: 'Local page model is unavailable.' }
    const reply = (await res.json()) as { choices?: { message?: { content?: string } }[] }
    const raw = reply.choices?.[0]?.message?.content ?? ''
    const parsed = parsePageAnswer(raw, o.ev.page)
    return 'answer' in parsed ? { ok: true, answer: parsed.answer } : { ok: false, why: parsed.why }
  } catch {
    return { ok: false, why: 'Local page model is unavailable.' }
  }
}

/** Release the loaded native VLM process so memory stays bounded on 8 GB machines. */
export async function unloadNativeVlm(fetchFn: FetchLike = fetch): Promise<void> {
  try {
    await fetchFn('/api/vlm/unload', { method: 'POST' })
  } catch {
    // Ignore unload errors during cleanup or shutdown.
  }
}
