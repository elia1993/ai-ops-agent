/** What the rest of the Worker uses to talk to the ledger. */
import type { Settings } from '../config'
import { traceparent } from '../tracing'
import type { Alert } from '../types'
import type { Plan } from './types'

const stub = (ns: DurableObjectNamespace) => ns.get(ns.idFromName('ledger'))

export async function propose(ns: DurableObjectNamespace | undefined, alert: Alert, s: Settings): Promise<Plan | null> {
  if (s.remediation.mode === 'off' || !ns) return null
  const r = await stub(ns).fetch('https://ledger/propose', { method: 'POST', body: JSON.stringify(alert), headers: { traceparent: traceparent(s) ?? '' } })
  if (!r.ok) throw new Error(`ledger HTTP ${r.status}`)
  return (await r.json()) as Plan | null
}

export const ledgerFetch = (ns: DurableObjectNamespace, path: string, body?: unknown): Promise<Response> =>
  stub(ns).fetch(`https://ledger${path}`, body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }) as unknown as Promise<Response>
