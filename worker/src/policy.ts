/**
 * The decision is code, not the model. The AI only recommends
 * auto-resolution; hard guardrails decide, so a hallucinating or
 * over-confident model can't close a real incident.
 */
import type { Settings } from './config'
import type { Alert, Analysis } from './types'

const NEVER_AUTO = ['critical', 'security', 'data loss', 'outage']

export function decide(alert: Alert, a: Analysis, s: Settings): ['auto_resolved' | 'escalated', string] {
  if (!a.can_auto_resolve) return ['escalated', 'AI recommends human follow-up']
  if (['critical', 'high'].includes(alert.severity.toLowerCase())) return ['escalated', `reported severity '${alert.severity}' always needs a human`]
  if (a.severity_score > s.maxAutoSeverity) return ['escalated', `severity ${a.severity_score} > auto-resolve limit ${s.maxAutoSeverity}`]
  if (a.confidence < s.minAutoConfidence) return ['escalated', `confidence ${a.confidence.toFixed(2)} < required ${s.minAutoConfidence}`]
  const text = `${a.summary} ${a.root_cause}`.toLowerCase()
  if (NEVER_AUTO.some((w) => text.includes(w))) return ['escalated', 'analysis mentions a never-auto-resolve topic']
  return ['auto_resolved', 'low severity, high confidence, transient']
}
