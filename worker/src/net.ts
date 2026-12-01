/**
 * fetch() for outside services, timed. Every call is recorded on the
 * request's Settings (s.calls) and reported to New Relic as dependency
 * latency / errors at the end of the investigation (telemetry.ts), so the
 * dashboard shows how Gemini, New Relic, GitHub and Jira are behaving.
 */
import type { Settings } from './config'

export interface DependencyCall {
  target: string
  ms: number
  status: number
  error?: string
}

export async function timedFetch(s: Settings, target: string, input: string, init?: RequestInit): Promise<Response> {
  const t0 = Date.now()
  try {
    const res = await fetch(input, init)
    s.calls.push({ target, ms: Date.now() - t0, status: res.status })
    return res
  } catch (e) {
    s.calls.push({ target, ms: Date.now() - t0, status: 0, error: (e as Error).name })
    throw e
  }
}
