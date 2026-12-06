import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Plugin } from 'vite'

export const IDLE_MS: number

export function llamaDirs(): string[]
export function findLlamaBin(): string | null
export function findVlmModels(): { model: string; mmproj: string } | null
export function llamaStatus(): { available: boolean; running: boolean; port: number | null }
export function shutdownLlama(): Promise<void>
export function llamaHandler(req: IncomingMessage, res: ServerResponse): void
export function llamaPlugin(): Plugin
