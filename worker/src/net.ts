/**
 * fetch() for outside services: timed, traced, and never without a timeout.
 * Every call is recorded on the request's Settings (s.calls) and reported to
 * New Relic as dependency latency / errors at the end of the investigation
 * (telemetry.ts), so the dashboard shows how Gemini, New Relic, GitHub and
 * Jira are behaving. Each call is also a client span.
 *
 * traceparent is deliberately not sent: these are third parties that would
 * not continue our trace.
 */
import { SpanKind } from '@opentelemetry/api'
import type { Settings } from './config'
import { markError, setAttributes, spanIds, withSpan } from './tracing'

export interface DependencyCall {
  target: string
  ms: number
  status: number
  error?: string
  spanId?: string
}

export const DEFAULT_TIMEOUT_MS = 8_000

/** Time left before the investigation's deadline (at least 1 ms, so an expired budget fails fast). */
export const remaining = (s: Settings): number => Math.max(1, s.deadline - Date.now())

export async function timedFetch(s: Settings, target: string, input: string, init: RequestInit = {}, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<Response> {
  const method = init.method ?? 'GET'
  return withSpan(s, `${method} ${target}`, { 'http.request.method': method, 'server.address': new URL(input).hostname, 'peer.service': target }, async (cs, span) => {
    const t0 = Date.now()
    const spanId = spanIds(cs)?.spanId
    try {
      const res = await fetch(input, { ...init, signal: AbortSignal.timeout(Math.ceil(Math.min(timeoutMs, remaining(s)))) })
      s.calls.push({ target, ms: Date.now() - t0, status: res.status, spanId })
      setAttributes(span, { 'http.response.status_code': res.status })
      if (res.status >= 400) markError(span, new Error(`HTTP ${res.status}`))
      return res
    } catch (e) {
      s.calls.push({ target, ms: Date.now() - t0, status: 0, error: (e as Error).name, spanId })
      throw e
    }
  }, SpanKind.CLIENT)
}
