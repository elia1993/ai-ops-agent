/**
 * A rule-based analyser: what you get without an LLM. It is the bar Gemini has
 * to clear, and it lets CI run the whole evaluation offline with real,
 * reproducible numbers. It reads only what the model reads.
 */
import type { Alert, Analysis, EvidenceItem } from '../../src/types'

const RULES: [RegExp, string, number][] = [
  [/permission-denied|permission_denied/, 'Firestore permission denied', 8],
  [/quota|resource-exhausted|\b429\b/, 'quota or rate limit exceeded', 7],
  [/app_check/, 'App Check rejecting tokens', 8],
  [/unauthorized|\b401\b|invalid_grant|credential/, 'invalid or expired credentials', 8],
  [/kind=timeout|timed out|timeout/, 'timeouts calling the service', 7],
  [/kind=overloaded|\b503\b|unavailable/, 'service overloaded or unavailable', 6],
  [/typeerror|referenceerror/, 'a JavaScript error in the website code', 7],
]

export function rulesAnalyze(alert: Alert, evidence: EvidenceItem[]): Analysis {
  const usable = evidence.filter((e) => !/failed\)$/.test(e.title))
  for (const [re, cause, severity] of RULES) {
    const hits = usable.filter((e) => re.test(e.detail.toLowerCase()))
    if (hits.length || re.test(alert.error_message.toLowerCase())) {
      return { summary: `${alert.service}: ${cause}`, root_cause: cause, confidence: hits.length ? 0.7 : 0.4, severity_score: severity, can_auto_resolve: false, suggested_action: 'See the runbook.', evidence_used: hits.map((e) => e.title) }
    }
  }
  return { summary: `${alert.service}: cause unknown`, root_cause: 'insufficient evidence', confidence: 0.1, severity_score: 5, can_auto_resolve: false, suggested_action: 'Investigate manually.', evidence_used: [] }
}
