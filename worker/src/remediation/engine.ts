/**
 * The remediation state machine. It owns every safety rule, and knows nothing
 * about Cloudflare: storage is a small interface, so the same code runs in a
 * Durable Object (ledger.ts) and in plain unit tests.
 *
 *   evaluating -> awaiting_approval -> executing -> verifying -> succeeded
 *        |              |                  |            |
 *        |              |                  |            +-> rolled_back | failed | needs_human
 *        |              +-> rejected | expired
 *        +-> not_applicable | dry_run      +-> failed | needs_human
 *
 * Delivery is at-most-once: 'executing' is stored before the side effect and
 * nothing ever moves a plan back to it. An unknown outcome goes to a person.
 */
import type { Settings } from '../config'
import { errorType, traceparent, withSpan } from '../tracing'
import type { Alert } from '../types'
import { ACTIONS } from './actions'
import type { Action, AuditEntry, Plan, PlanStatus } from './types'

export interface Store {
  get<T>(key: string): Promise<T | undefined>
  put(key: string, value: unknown): Promise<void>
  list<T>(prefix: string): Promise<T[]>
  /** Ask for tick() to run at this time (epoch ms). */
  wakeAt(ms: number): Promise<void>
}

export const LIMITS = {
  approvalTtlMs: 60 * 60_000,
  /** After any execution, the same action on the same target waits this long. */
  cooldownMs: 60 * 60_000,
  /** At most this many executions per target per day; after a failure, none. */
  maxPerDay: 2,
  dayMs: 24 * 3600_000,
  verifyEveryMs: 30_000,
  maxVerifyAttempts: 20,
  /** Consecutive failed checks before an action counts as bad. */
  unhealthyAfter: 3,
  /** An 'evaluating' plan older than this was interrupted before doing anything. */
  evaluatingTtlMs: 2 * 60_000,
}

const FAILED: PlanStatus[] = ['failed', 'rolled_back', 'needs_human']

export type Outcome = { ok: true; plan: Plan } | { ok: false; code: 404 | 409 | 503; error: string; plan?: Plan }

export class RemediationEngine {
  private lock: Promise<unknown> = Promise.resolve()
  constructor(private store: Store, private s: Settings, private actions: readonly Action[] = ACTIONS, private now: () => number = Date.now, readonly audited: AuditEntry[] = []) {}

  /** Runs read-check-write sections one at a time. Never held across a call to an outside service. */
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.lock.then(fn, fn)
    this.lock = next.catch(() => {})
    return next
  }

  private action(id: string): Action | undefined { return this.actions.find((a) => a.id === id) }
  get(id: string): Promise<Plan | undefined> { return this.store.get<Plan>(`plan:${id}`) }
  async list(): Promise<Plan[]> { return (await this.store.list<Plan>('plan:')).sort((a, b) => b.created_at - a.created_at).slice(0, 50) }
  audit(id: string): Promise<AuditEntry[]> { return this.store.list<AuditEntry>(`audit:${id}:`) }

  /** The only way a plan changes: state and its audit entry are written together. */
  private async move(plan: Plan, status: PlanStatus, actor: string, detail: string): Promise<Plan> {
    const at = this.now()
    Object.assign(plan, { status, detail, updated_at: at })
    const entry: AuditEntry = { at: new Date(at).toISOString(), plan_id: plan.id, status, actor, detail }
    const n = (await this.audit(plan.id)).length
    await Promise.all([this.store.put(`plan:${plan.id}`, plan), this.store.put(`audit:${plan.id}:${String(n).padStart(4, '0')}`, entry)])
    this.audited.push(entry)
    return plan
  }

  /** Still in progress, so a second plan for the same target must not be created. */
  private isOpen(p: Plan): boolean {
    if (p.status === 'awaiting_approval') return p.expires_at > this.now()
    if (p.status === 'evaluating') return this.now() - p.updated_at < LIMITS.evaluatingTtlMs
    return p.status === 'executing' || p.status === 'verifying'
  }

  /** Why this target may not be touched now, or undefined. */
  private blocked(fingerprint: string, plans: Plan[]): string | undefined {
    const recent = plans.filter((p) => p.fingerprint === fingerprint && p.executed_at && this.now() - p.executed_at < LIMITS.dayMs)
    if (recent.some((p) => FAILED.includes(p.status))) return 'the last attempt in 24 h did not work; a person has to look'
    if (recent.length >= LIMITS.maxPerDay) return `limit of ${LIMITS.maxPerDay} executions in 24 h reached`
    if (recent.some((p) => this.now() - (p.executed_at as number) < LIMITS.cooldownMs)) return 'cooldown: this ran less than 60 minutes ago'
  }

  /** Called by the pipeline for every investigated alert. */
  async propose(alert: Alert): Promise<Plan | undefined> {
    const { mode, autoLowRisk } = this.s.remediation
    if (mode === 'off') return undefined
    const action = this.actions.find((a) => a.matches(alert))
    if (!action) return undefined
    const params = action.matches(alert) ?? {}
    const fingerprint = `${action.id}:${action.target(params)}`

    const claimed = await this.exclusive(async () => {
      const plans = await this.list()
      const open = plans.find((p) => p.fingerprint === fingerprint && this.isOpen(p))
      if (open) return { plan: open, fresh: false }
      const now = this.now()
      const plan: Plan = {
        id: crypto.randomUUID(), fingerprint, action: action.id, title: action.title, risk: action.risk, reversible: Boolean(action.rollback),
        params, status: 'evaluating', detail: '', service: alert.service, created_at: now, updated_at: now, expires_at: now + LIMITS.approvalTtlMs, verify_attempts: 0, unhealthy: 0,
        traceparent: traceparent(this.s),
      }
      const why = this.blocked(fingerprint, plans)
      await this.move(plan, why ? 'not_applicable' : 'evaluating', 'agent', why ?? 'matched an allow-listed action')
      return { plan, fresh: !why }
    })
    const { plan } = claimed
    if (!claimed.fresh) return plan

    return withSpan(this.s, 'remediation.propose', { 'remediation.action': action.id, 'remediation.risk': action.risk, 'remediation.mode': mode }, async (s) => {
      let check
      try {
        check = await action.precheck(params, s)
      } catch (e) {
        return this.move(plan, 'not_applicable', 'agent', `precheck failed: ${(e as Error).message}`)
      }
      if (!check.ok) return this.move(plan, 'not_applicable', 'agent', check.detail)
      plan.snapshot = check.snapshot
      if (mode === 'dry_run') return this.move(plan, 'dry_run', 'agent', `dry run, nothing changed. Would offer: ${action.title} (${check.detail})`)
      await this.move(plan, 'awaiting_approval', 'agent', `${check.detail}. ${action.impact}`)
      await this.store.wakeAt(plan.expires_at)
      if (action.risk === 'low' && autoLowRisk) {
        const r = await this.approve(plan.id, 'policy:auto-low-risk')
        return r.plan ?? plan
      }
      return plan
    })
  }

  async approve(id: string, actor: string): Promise<Outcome> {
    const claim = await this.exclusive(async (): Promise<Outcome> => {
      const plan = await this.get(id)
      if (!plan) return { ok: false, code: 404, error: 'no such plan' }
      if (this.s.remediation.mode !== 'live') return { ok: false, code: 409, error: `remediation mode is '${this.s.remediation.mode}'`, plan }
      if (plan.status !== 'awaiting_approval') return { ok: false, code: 409, error: `plan is '${plan.status}'`, plan }
      if (plan.expires_at <= this.now()) return { ok: false, code: 409, error: 'approval window has passed', plan: await this.move(plan, 'expired', 'agent', 'not approved in time') }
      const action = this.action(plan.action)
      if (!action) return { ok: false, code: 409, error: 'action is no longer allow-listed', plan }
      const why = this.blocked(plan.fingerprint, (await this.list()).filter((p) => p.id !== id))
      if (why) return { ok: false, code: 409, error: why, plan: await this.move(plan, 'not_applicable', actor, why) }
      // Claimed: a second approval now sees 'evaluating' and is refused.
      plan.approved_by = actor
      return { ok: true, plan: await this.move(plan, 'evaluating', actor, 'approved; checking again before acting') }
    })
    if (!claim.ok) return claim
    const { plan } = claim
    const action = this.action(plan.action) as Action

    return withSpan(this.s, 'remediation.execute', { 'remediation.action': action.id, 'remediation.risk': action.risk, 'remediation.plan_id': id }, async (s): Promise<Outcome> => {
      // The world may have changed since the proposal.
      let check
      try { check = await action.precheck(plan.params, s) } catch (e) { check = { ok: false as const, detail: `precheck failed: ${(e as Error).message}` } }
      if (!check.ok) return { ok: false, code: 409, error: check.detail, plan: await this.move(plan, 'not_applicable', 'agent', check.detail) }
      if (check.ready === false) return { ok: false, code: 409, error: check.detail, plan: await this.move(plan, 'awaiting_approval', 'agent', check.detail) }
      plan.snapshot = check.snapshot
      plan.executed_at = this.now()
      await this.move(plan, 'executing', actor, action.title)
      await this.store.wakeAt(this.now() + LIMITS.verifyEveryMs)
      try {
        await action.execute(plan.params, check.snapshot, s)
      } catch (e) {
        const message = (e as Error).message
        // A 4xx or a missing token means nothing happened. Anything else (timeout, 5xx) may have gone through.
        const definite = /HTTP 4\d\d|is not set$/.test(message)
        await this.move(plan, definite ? 'failed' : 'needs_human', 'agent', definite ? `not executed: ${message}` : `outcome unknown, not retried: ${errorType(e)}`)
        return { ok: false, code: 409, error: plan.detail, plan }
      }
      await this.move(plan, 'verifying', 'agent', 'executed; checking the result')
      return { ok: true, plan }
    })
  }

  reject(id: string, actor: string): Promise<Outcome> {
    return this.exclusive(async (): Promise<Outcome> => {
      const plan = await this.get(id)
      if (!plan) return { ok: false, code: 404, error: 'no such plan' }
      if (plan.status !== 'awaiting_approval') return { ok: false, code: 409, error: `plan is '${plan.status}'`, plan }
      return { ok: true, plan: await this.move(plan, 'rejected', actor, 'rejected') }
    })
  }

  /** Timer: verifies executed plans, rolls back bad ones, picks up crashed ones, expires old proposals. */
  async tick(): Promise<void> {
    for (const plan of await this.list()) {
      if (plan.status === 'executing' && this.now() - (plan.executed_at ?? 0) >= LIMITS.verifyEveryMs) {
        await this.move(plan, 'needs_human', 'agent', 'interrupted while executing; outcome unknown, not retried')
      } else if (plan.status === 'verifying') await this.verify(plan)
      else if (plan.status === 'awaiting_approval' && plan.expires_at <= this.now()) await this.move(plan, 'expired', 'agent', 'not approved in time')
    }
    const left = await this.list()
    if (left.some((p) => p.status === 'verifying' || p.status === 'executing')) await this.store.wakeAt(this.now() + LIMITS.verifyEveryMs)
    const expiries = left.filter((p) => p.status === 'awaiting_approval').map((p) => p.expires_at)
    if (expiries.length) await this.store.wakeAt(Math.min(...expiries))
  }

  private async verify(plan: Plan): Promise<void> {
    const action = this.action(plan.action)
    if (!action || !plan.snapshot) return void (await this.move(plan, 'needs_human', 'agent', 'cannot verify'))
    const snap = plan.snapshot
    await withSpan(this.s, 'remediation.verify', { 'remediation.action': action.id, 'remediation.plan_id': plan.id }, async (s) => {
      plan.verify_attempts++
      let health: Awaited<ReturnType<Action['verify']>>
      try { health = await action.verify(plan.params, snap, s) } catch { health = 'pending' }
      if (health === 'healthy') return this.move(plan, 'succeeded', 'agent', 'verified healthy')
      plan.unhealthy = health === 'unhealthy' ? plan.unhealthy + 1 : 0
      if (plan.unhealthy < LIMITS.unhealthyAfter && plan.verify_attempts < LIMITS.maxVerifyAttempts) return this.store.put(`plan:${plan.id}`, plan)
      const why = plan.unhealthy >= LIMITS.unhealthyAfter ? 'verification failed' : 'not healthy within the time limit'
      if (!action.rollback) return this.move(plan, 'failed', 'agent', `${why}; this action cannot be rolled back`)
      try {
        await action.rollback(plan.params, snap, s)
        return await this.move(plan, 'rolled_back', 'agent', `${why}; rolled back`)
      } catch (e) {
        return this.move(plan, 'needs_human', 'agent', `${why}; rollback failed: ${errorType(e)}`)
      }
    })
  }
}
