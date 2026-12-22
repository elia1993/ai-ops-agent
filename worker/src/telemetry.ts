/** The agent reports its own work to New Relic, so it is monitored too. */
import type { Settings } from './config'
import type { AuditEntry } from './remediation/types'
import { spanIds } from './tracing'

/** One log per outbound call of this investigation (dependency latency and errors). */
export function dependencyLogs(s: Settings) {
  const traceId = spanIds(s)?.traceId
  return s.calls.map((c) => {
    const failed = c.status === 0 || c.status >= 500 || c.status === 429
    return {
      timestamp: Date.now(),
      message: `dependency ${c.target} ${c.status}`,
      level: failed ? 'error' : 'info',
      event: failed ? 'dependency_error' : 'dependency',
      target: c.target,
      ms: c.ms,
      status: c.status,
      ...(c.error ? { code: c.error } : {}),
      ...(traceId ? { 'trace.id': traceId, 'span.id': c.spanId } : {}),
    }
  })
}

export async function report(s: Settings, attrs: Record<string, string | number | boolean | undefined>): Promise<void> {
  await send(s, [{ message: `triage ${attrs.status}`, event: 'triage', ...attrs }])
}

/** A copy of the audit log outside the Worker, so it survives loss of the Durable Object. */
export async function reportRemediation(s: Settings, entries: readonly AuditEntry[]): Promise<void> {
  if (!entries.length) return
  await send(s, entries.map((e) => ({ ...e, timestamp: Date.parse(e.at), message: `remediation ${e.status}`, event: 'remediation' })))
}

async function send(s: Settings, logs: Record<string, unknown>[]): Promise<void> {
  if (!s.nrLicenseKey) return
  const ids = spanIds(s)
  // trace.id / span.id are the names New Relic uses to show logs next to a trace
  const trace = ids ? { 'trace.id': ids.traceId, 'span.id': ids.spanId } : {}
  try {
    await fetch(s.nrLogUrl, {
      signal: AbortSignal.timeout(5_000),
      method: 'POST',
      headers: { 'Api-Key': s.nrLicenseKey, 'Content-Type': 'application/json' },
      body: JSON.stringify([
        {
          common: { attributes: { 'service.name': 'ai-ops-agent' } },
          logs: [...logs.map((l) => ({ timestamp: Date.now(), ...trace, ...l })), ...dependencyLogs(s)],
        },
      ]),
    })
  } catch {
    // telemetry must never break triage
  }
}
