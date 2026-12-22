/**
 * Durable Object around RemediationEngine. One instance ("ledger") holds all
 * plans, so there is a single, strongly consistent place where "has this
 * already run?" is answered. KV could not do that: it is eventually
 * consistent. Its alarm drives verification after the request has ended.
 */
import { settingsFrom, type Settings } from '../config'
import { reportRemediation } from '../telemetry'
import { parseTraceparent } from '../tracing'
import type { Alert, Env } from '../types'
import { RemediationEngine, type Store } from './engine'

const json = (data: unknown, status = 200) => Response.json(data, { status })

export class RemediationLedger {
  private store: Store
  /** Shared by all requests to this object, so their critical sections queue. */
  private chain: Promise<unknown> = Promise.resolve()

  constructor(private state: DurableObjectState, private env: Env) {
    const kv = state.storage
    this.store = {
      get: (k) => kv.get(k),
      put: (k, v) => kv.put(k, v),
      list: async <T>(prefix: string) => [...(await kv.list<T>({ prefix })).values()],
      wakeAt: async (ms) => {
        const current = await kv.getAlarm()
        if (current === null || current > ms) await kv.setAlarm(ms)
      },
    }
  }

  /** One engine per call, with its own trace; calls run one after another. */
  private run<T>(parent: string | null | undefined, fn: (e: RemediationEngine, s: Settings) => Promise<T>): Promise<T> {
    const job = async () => {
      const s = settingsFrom(this.env, 25_000)
      s.otel = parseTraceparent(parent)
      const engine = new RemediationEngine(this.store, s)
      try {
        return await fn(engine, s)
      } finally {
        this.state.waitUntil(Promise.all([s.tracing.flush(s), reportRemediation(s, engine.audited)]))
      }
    }
    const next = this.chain.then(job, job)
    this.chain = next.catch(() => {})
    return next
  }

  async fetch(request: Request): Promise<Response> {
    const [, op, id = ''] = new URL(request.url).pathname.split('/')
    if (op === 'propose') {
      const alert = (await request.json()) as Alert
      return json((await this.run(request.headers.get('traceparent'), (e) => e.propose(alert))) ?? null)
    }
    if (op === 'approve' || op === 'reject') {
      const { actor } = (await request.json()) as { actor: string }
      const plan = await this.store.get<{ traceparent?: string }>(`plan:${id}`)
      // Continue the incident's trace, so approval and fix show up in the same timeline.
      const r = await this.run(plan?.traceparent, (e) => (op === 'approve' ? e.approve(id, actor) : e.reject(id, actor)))
      return r.ok ? json(r.plan) : json({ error: r.error, plan: r.plan }, r.code)
    }
    if (op === 'plans' && id) {
      return this.run(null, async (e) => {
        const plan = await e.get(id)
        return plan ? json({ ...plan, audit: await e.audit(id) }) : json({ error: 'no such plan' }, 404)
      })
    }
    return json({ plans: await this.run(null, (e) => e.list()) })
  }

  async alarm(): Promise<void> {
    const plans = (await this.store.list<{ status: string; traceparent?: string }>('plan:')).filter((p) => p.status === 'verifying')
    // With a single plan in flight (the normal case) verification joins its trace.
    await this.run(plans.length === 1 ? plans[0].traceparent : null, (e) => e.tick())
  }
}
