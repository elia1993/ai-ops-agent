/**
 * The investigation pipeline:
 *   alert -> dedup -> evidence (New Relic + GitHub) -> AI analysis
 *         -> policy decision -> act (Jira / GitHub issue / log) -> telemetry
 */
import * as githubIssue from './actions/githubIssue'
import * as jira from './actions/jira'
import { analyze } from './analyzer'
import { dedupKey, type Settings } from './config'
import { isDuplicate } from './dedup'
import * as github from './evidence/github'
import * as newrelic from './evidence/newrelic'
import { decide } from './policy'
import { report } from './telemetry'
import type { Alert, TriageResult } from './types'

export async function investigate(alert: Alert, s: Settings, kv?: KVNamespace): Promise<TriageResult> {
  const started = Date.now()
  if (await isDuplicate(kv, dedupKey(alert), s.dedupMinutes)) {
    await report(s, { status: 'duplicate', service: alert.service, source: alert.source })
    return { status: 'duplicate', evidence: [], decision_reason: 'same incident already handled in this window', skipped: [] }
  }

  const skipped: string[] = []
  if (!s.nrUserKey || !s.nrAccountId) skipped.push('newrelic evidence (no NEW_RELIC_USER_KEY/ACCOUNT_ID)')
  if (!s.githubToken) skipped.push('github evidence (no GITHUB_TOKEN)')
  const [nr, gh] = await Promise.all([newrelic.collect(alert, s), github.collect(alert, s)])
  const evidence = [...nr, ...gh]

  const analysis = await analyze(alert, evidence, s)
  const [status, reason] = decide(alert, analysis, s)
  const result: TriageResult = { status, analysis, evidence, decision_reason: reason, skipped }

  if (status === 'auto_resolved') {
    console.log(`[AUTO-RESOLVED] service=${alert.service} reason=${reason} action=${analysis.suggested_action}`)
  } else {
    if (jira.configured(s)) result.jira_issue_key = await jira.createIssue(alert, analysis, evidence, reason, s)
    else skipped.push('jira (not configured)')
    try {
      result.github_issue_url = await githubIssue.createIssue(alert, analysis, evidence, s)
    } catch (e) {
      skipped.push(`github issue (${(e as Error).message})`)
    }
    console.log(`[ESCALATED] service=${alert.service} jira=${result.jira_issue_key} reason=${reason}`)
  }

  await report(s, {
    status,
    service: alert.service,
    source: alert.source,
    severity_score: analysis.severity_score,
    confidence: analysis.confidence,
    evidence_items: evidence.length,
    triage_seconds: Math.round((Date.now() - started) / 100) / 10,
    jira_issue: result.jira_issue_key ?? '',
  })
  return result
}
