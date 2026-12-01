// The route stays so an old client still gets an answer. It never calls Groq or any other upstream.
import { requireUser } from './_auth.ts'

export const MODEL = 'llama-3.3-70b-versatile'
export const MODELS = [MODEL]
export const VISION_MODELS = ['qwen/qwen3.8-27b']

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } })

/** Never calls a model. */
export async function groq(): Promise<never> {
  throw new Error('cloud inference is off')
}

/** Every task answers fallback. The fetch argument is ignored and is not called. */
export async function handle(): Promise<{ fallback: true }> {
  return { fallback: true }
}

export async function handleRequest(_req: Request): Promise<Response> {
  return json(200, { fallback: true })
}

export async function POST(req: Request): Promise<Response> {
  const denied = await requireUser(req)
  if (denied) return denied
  return handleRequest(req)
}
