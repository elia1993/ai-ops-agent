/** The agent reports its own work to New Relic, so it is monitored too. */
import type { Settings } from './config'

/** One log per outbound call of this investigation (dependency latency and errors). */
export function dependencyLogs(s: Settings) {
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
    }
  })
}

export async function report(s: Settings, attrs: Record<string, string | number | boolean | undefined>): Promise<void> {
  if (!s.nrLicenseKey) return
  try {
    await fetch(s.nrLogUrl, {
      method: 'POST',
      headers: { 'Api-Key': s.nrLicenseKey, 'Content-Type': 'application/json' },
      body: JSON.stringify([
        {
          common: { attributes: { 'service.name': 'ai-ops-agent' } },
          logs: [{ timestamp: Date.now(), message: `triage ${attrs.status}`, event: 'triage', ...attrs }, ...dependencyLogs(s)],
        },
      ]),
    })
  } catch {
    // telemetry must never break triage
  }
}
