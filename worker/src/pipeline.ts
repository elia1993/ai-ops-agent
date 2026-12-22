/**
 * The investigation pipeline:
 *   alert -> dedup -> evidence (New Relic + GitHub) -> AI analysis
 *         -> policy decision -> remediation proposal -> act (Jira / GitHub issue / log) -> telemetry
 *
 * Rule: an accepted alert ends in a ticket or in a released dedup key, never
 * in silence. If the AI fails, a person gets the raw evidence; if no ticket
 * could be opened, the next notification is investigated again.
 */
import * as githubIssue from './actions/githubIssue'
import * as jira from './actions/jira'
import { analyze, unavailableAnalysis } from './analyzer'
import { dedupKey, type Settings } from './config'
import { isDuplicate, release } from './dedup'
import * as github from './evidence/github'
import * as newrelic from './evidence/newrelic'
import { decide } from './policy'
import { propose } from './remediation/client'
import { report } from './telemetry'
import { errorType, markError, setAttributes, spanIds, withSpan } from './tracing'
import type { Alert, Env, EvidenceItem, TriageResult } from './types'

type Bindings = Pick<Env, 'DEDUP' | 'REMEDIATION'>

/** Collectors report a failed query as an item, so the model and the reader know what is missing. */
const failedItems = (items: EvidenceItem[]) => items.filter((e) => /\((query )?failed\)$/.test(e.title)).length

export async function investigate(alert: Alert, s: Settings, bindings: Bindings = {}): Promise<TriageResult> {
  const attrs = { 'incident.service': alert.service, 'incident.source': alert.source, 'incident.reported_severity': alert.severity }
  try {
    return await withSpan(s, 'incident.investigate', attrs, async (s, span) => {
      try {
        const result = await run(alert, s, bindings)
        setAttributes(span, { 'triage.decision': result.status, 'incident.duplicate': result.status === 'duplicate', 'analysis.degraded': result.degraded })
        return result
      } catch (e) {
        await release(bindings.DEDUP, dedupKey(alert)).catch(() => {})
        await report(s, { status: 'failed', service: alert.service, source: alert.source, error_type: errorType(e) })
        throw e
      }
    })
  } finally {
    await s.tracing.flush(s)
  }
}

async function run(alert: Alert, s: Settings, bindings: Bindings): Promise<TriageResult> {
  const started = Date.now()
  const trace_id = spanIds(s)?.traceId
  if (await isDuplicate(bindings.DEDUP, dedupKey(alert), s.dedupMinutes)) {
    await report(s, { status: 'duplicate', service: alert.service, source: alert.source })
    return { status: 'duplicate', evidence: [], decision_reason: 'same incident already handled in this window', trace_id, skipped: [] }
  }

  const skipped: string[] = []
  if (!s.nrUserKey || !s.nrAccountId) skipped.push('newrelic evidence (no NEW_RELIC_USER_KEY/ACCOUNT_ID)')
  if (!s.githubToken) skipped.push('github evidence (no GITHUB_TOKEN)')
  const collect = (source: 'newrelic' | 'github', fn: typeof newrelic.collect) =>
    withSpan(s, `evidence.${source}`, { 'evidence.source': source }, async (s, span) => {
      const items = await fn(alert, s)
      setAttributes(span, { 'evidence.count': items.length, 'evidence.failed_count': failedItems(items) })
      return items
    })
  const [nr, gh] = await Promise.all([collect('newrelic', newrelic.collect), collect('github', github.collect)])
  const evidence = [...nr, ...gh]

  let degraded = false
  const analysis = await withSpan(s, 'analysis', {}, async (s, span) => {
    try {
      const a = await analyze(alert, evidence, s)
      setAttributes(span, { 'analysis.confidence': a.confidence, 'analysis.severity_score': a.severity_score })
      return a
    } catch (e) {
      degraded = true
      markError(span, e)
      console.error(`AI analysis failed for service=${alert.service}: ${(e as Error).message}`)
      skipped.push(`AI analysis (${errorType(e)})`)
      return unavailableAnalysis(alert, errorType(e))
    }
  })
  const [status, reason] = degraded ? (['escalated', 'the AI analysis failed, so a person has to look'] as const) : decide(alert, analysis, s, evidence)
  const result: TriageResult = { status, analysis, evidence, decision_reason: reason, trace_id, skipped, ...(degraded ? { degraded } : {}) }

  // Chosen from the alert by an allow-list; `analysis` is deliberately not passed in.
  try {
    const plan = await propose(bindings.REMEDIATION, alert, s)
    if (plan) result.remediation = { plan_id: plan.id, action: plan.title, risk: plan.risk, status: plan.status, detail: plan.detail }
  } catch (e) {
    skipped.push(`remediation (${errorType(e)})`)
  }

  if (status === 'auto_resolved') {
    console.log(`[AUTO-RESOLVED] trace=${trace_id} service=${alert.service} reason=${reason} action=${analysis.suggested_action}`)
  } else {
    await escalate(alert, result, s)
    // No AI answer and no ticket (none configured): let the next notification try again.
    if (degraded && !result.jira_issue_key && !result.github_issue_url) await release(bindings.DEDUP, dedupKey(alert))
    console.log(`[ESCALATED] trace=${trace_id} service=${alert.service} jira=${result.jira_issue_key} reason=${reason}`)
  }

  await report(s, {
    status,
    service: alert.service,
    source: alert.source,
    severity_score: analysis.severity_score,
    confidence: analysis.confidence,
    evidence_items: evidence.length,
    evidence_failed: failedItems(evidence),
    degraded,
    triage_seconds: Math.round((Date.now() - started) / 100) / 10,
    jira_issue: result.jira_issue_key ?? '',
  })
  return result
}

/** Opens the tickets. Throws only when a configured ticket system failed and nothing else recorded the incident. */
async function escalate(alert: Alert, result: TriageResult, s: Settings): Promise<void> {
  const { evidence, decision_reason, skipped } = result
  const analysis = result.analysis!
  let jiraError: unknown
  if (jira.configured(s)) {
    try {
      result.jira_issue_key = await withSpan(s, 'ticket.create', { 'ticket.system': 'jira' }, async (s, span) => {
        const key = await jira.createIssue(alert, analysis, evidence, decision_reason, s, { traceId: result.trace_id, remediation: result.remediation })
        setAttributes(span, { 'ticket.key': key })
        return key
      })
    } catch (e) {
      jiraError = e
      skipped.push(`jira (${(e as Error).message})`)
    }
  } else skipped.push('jira (not configured)')
  try {
    if (s.githubIssues) {
      result.github_issue_url = await withSpan(s, 'ticket.create', { 'ticket.system': 'github' }, (s) => githubIssue.createIssue(alert, analysis, evidence, s))
    }
  } catch (e) {
    skipped.push(`github issue (${(e as Error).message})`)
  }
  if (jiraError && !result.github_issue_url) throw jiraError
}
