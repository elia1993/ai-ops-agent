/** Shapes shared by the remediation catalogue, the engine and the API. */
import type { Settings } from '../config'
import type { Alert } from '../types'

export type Risk = 'low' | 'medium' | 'high'
export type Params = Record<string, string>
/** State read by precheck: what verify() compares against and rollback() restores. */
export type Snapshot = Record<string, string | number>

export type PlanStatus =
  | 'evaluating' // precheck running
  | 'not_applicable' // precheck says this action does not fit
  | 'dry_run' // would have been offered; mode is dry_run
  | 'awaiting_approval'
  | 'rejected'
  | 'expired'
  | 'executing' // written BEFORE the side effect, so a crash can never cause a second one
  | 'verifying'
  | 'succeeded'
  | 'failed'
  | 'rolled_back'
  | 'needs_human' // outcome unknown, or the rollback failed

export interface Plan {
  id: string
  /** `<action>:<target>`: repeat protection is keyed on this. */
  fingerprint: string
  action: string
  title: string
  risk: Risk
  reversible: boolean
  params: Params
  snapshot?: Snapshot
  status: PlanStatus
  detail: string
  service: string
  created_at: number
  updated_at: number
  expires_at: number
  executed_at?: number
  approved_by?: string
  verify_attempts: number
  /** Consecutive bad checks, so one flaky response does not undo a good fix. */
  unhealthy: number
  /** W3C trace context of the investigation that proposed it. */
  traceparent?: string
}

export interface AuditEntry {
  at: string
  plan_id: string
  status: PlanStatus
  actor: string
  detail: string
}

/** ready=false: the action fits, but not yet (approve again shortly). */
export type Precheck = { ok: true; ready?: boolean; detail: string; snapshot: Snapshot } | { ok: false; detail: string }
export type Health = 'healthy' | 'unhealthy' | 'pending'

/**
 * One allow-listed action. matches() is plain code over alert fields: the
 * model's answer is not an input, so prompt injection cannot choose,
 * parameterise or trigger an action.
 */
export interface Action {
  id: string
  title: string
  risk: Risk
  /** What the action changes, for the person approving it. */
  impact: string
  matches(alert: Alert): Params | null
  target(p: Params): string
  /** Read-only. Runs when proposing and again right before executing. */
  precheck(p: Params, s: Settings): Promise<Precheck>
  execute(p: Params, snap: Snapshot, s: Settings): Promise<void>
  /** Read-only. */
  verify(p: Params, snap: Snapshot, s: Settings): Promise<Health>
  /** Absent when the effect cannot be undone. */
  rollback?(p: Params, snap: Snapshot, s: Settings): Promise<void>
}
