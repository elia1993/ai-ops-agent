/**
 * The decision is code, not the model. The AI only recommends
 * auto-resolution; hard guardrails decide, so a hallucinating or
 * over-confident model can't close a real incident.
 */
import type { Settings } from './config'
import type { Alert, Analysis, EvidenceItem } from './types'

const NEVER_AUTO = ['critical', 'security', 'data loss', 'outage']

/**
 * Checked against the raw alert and logs, not the model's words: a log line
 * that talks the model into "harmless" cannot also hide the error code.
 * Commit messages are left out; "fix security headers" is not an incident.
 */
const NEVER_AUTO_RAW = /data[-_ ]loss|corrupt|permission[-_ ]denied|unauthenticated|invalid_grant|breach|outage/i

export function decide(alert: Alert, a: Analysis, s: Settings, evidence: EvidenceItem[] = []): ['auto_resolved' | 'escalated', string] {
  if (!a.can_auto_resolve) return ['escalated', 'AI recommends human follow-up']
  if (['critical', 'high'].includes(alert.severity.toLowerCase())) return ['escalated', `reported severity '${alert.severity}' always needs a human`]
  if (a.severity_score > s.maxAutoSeverity) return ['escalated', `severity ${a.severity_score} > auto-resolve limit ${s.maxAutoSeverity}`]
  if (a.confidence < s.minAutoConfidence) return ['escalated', `confidence ${a.confidence.toFixed(2)} < required ${s.minAutoConfidence}`]
  const text = `${a.summary} ${a.root_cause}`.toLowerCase()
  if (NEVER_AUTO.some((w) => text.includes(w))) return ['escalated', 'analysis mentions a never-auto-resolve topic']
  const raw = [alert.error_message, ...evidence.filter((e) => e.source === 'newrelic').map((e) => e.detail)].join('\n')
  const hit = NEVER_AUTO_RAW.exec(raw)
  if (hit) return ['escalated', `the logs mention '${hit[0].toLowerCase()}', which always needs a human`]
  return ['auto_resolved', 'low severity, high confidence, transient']
}
