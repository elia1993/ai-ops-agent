/** What the rest of the Worker uses to talk to the ledger. */
import type { Settings } from '../config'
import { traceparent } from '../tracing'
import type { Alert } from '../types'
import type { Plan } from './types'

/** Fits inside TICKET_RESERVE_MS (analyzer.ts) and leaves time for Jira. */
export const PROPOSE_TIMEOUT_MS = 4_000

const stub = (ns: DurableObjectNamespace) => ns.get(ns.idFromName('ledger'))

export async function propose(ns: DurableObjectNamespace | undefined, alert: Alert, s: Settings): Promise<Plan | null> {
  if (s.remediation.mode === 'off' || !ns) return null
  const request = stub(ns).fetch('https://ledger/propose', { method: 'POST', body: JSON.stringify(alert), headers: { traceparent: traceparent(s) ?? '' } })
  let timer: ReturnType<typeof setTimeout> | undefined
  // The ticket matters more than the proposal. A slow plan still gets stored; it is just not in the ticket.
  const limit = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new DOMException('proposal took too long', 'TimeoutError')), PROPOSE_TIMEOUT_MS) })
  const r = await Promise.race([request, limit]).finally(() => clearTimeout(timer))
  if (!r.ok) throw new Error(`ledger HTTP ${r.status}`)
  return (await r.json()) as Plan | null
}

export const ledgerFetch = (ns: DurableObjectNamespace, path: string, body?: unknown): Promise<Response> =>
  stub(ns).fetch(`https://ledger${path}`, body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }) as unknown as Promise<Response>
