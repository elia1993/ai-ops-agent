/** The agent reports its own work to New Relic, so it is monitored too. */
import type { Settings } from './config'

export async function report(s: Settings, attrs: Record<string, string | number | boolean | undefined>): Promise<void> {
  if (!s.nrLicenseKey) return
  try {
    await fetch(s.nrLogUrl, {
      method: 'POST',
      headers: { 'Api-Key': s.nrLicenseKey, 'Content-Type': 'application/json' },
      body: JSON.stringify([
        { common: { attributes: { 'service.name': 'ai-ops-agent' } }, logs: [{ timestamp: Date.now(), message: `triage ${attrs.status}`, event: 'triage', ...attrs }] },
      ]),
    })
  } catch {
    // telemetry must never break triage
  }
}
