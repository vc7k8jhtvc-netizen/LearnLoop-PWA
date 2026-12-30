import type { AiConfig } from '../../lib/aiConfig'
import { flushMicrotasks } from './miniDom'

export const ROOT = process.cwd()
export const VALID_CONFIG: AiConfig = {
  baseUrl: 'https://api.deepseek.com',
  model: 'deepseek-flash',
  apiKey: 'sk-test-secret-key',
  reasoningEffort: 'high',
  temperature: 0.3,
  showCitations: false,
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

export async function flushAllMicrotasks(rounds = 5): Promise<void> {
  for (let i = 0; i < rounds; i += 1) await flushMicrotasks()
}
