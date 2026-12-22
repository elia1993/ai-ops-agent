/** Escalation: a Jira issue with the AI analysis and the evidence. */
import type { Settings } from '../config'
import type { Alert, Analysis, EvidenceItem, TriageResult } from '../types'
import { timedFetch } from '../net'

const p = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text: text || '-' }] })
const h = (text: string) => ({ type: 'heading', attrs: { level: 3 }, content: [{ type: 'text', text }] })
const code = (text: string) => ({ type: 'codeBlock', content: [{ type: 'text', text: text.slice(0, 3000) || '-' }] })

export interface TicketExtra {
  traceId?: string
  remediation?: TriageResult['remediation']
}

export function buildDescription(alert: Alert, a: Analysis, evidence: EvidenceItem[], reason: string, extra: TicketExtra = {}) {
  const content: unknown[] = [
    h('Summary'), p(a.summary),
    h('Root cause (AI)'), p(`${a.root_cause}  (confidence ${Math.round(a.confidence * 100)}%, severity ${a.severity_score}/10)`),
    h('Suggested action'), p(a.suggested_action),
    h('Why a human'), p(reason),
    h('Alert'), p(`service: ${alert.service} | source: ${alert.source} | severity: ${alert.severity}`),
  ]
  if (alert.incident_url) content.push(p(`Incident: ${alert.incident_url}`))
  if (extra.traceId) content.push(p(`Trace: ${extra.traceId}`))
  if (extra.remediation) {
    const r = extra.remediation
    content.push(h('Proposed remediation'), p(`${r.action} (risk: ${r.risk}, status: ${r.status}, plan ${r.plan_id})`), p(r.detail))
  }
  content.push(code(alert.error_message), h('Evidence'))
  for (const e of evidence) content.push(p(`[${e.source}] ${e.title}${e.link ? ` - ${e.link}` : ''}`), code(e.detail))
  return { type: 'doc', version: 1, content }
}

export const configured = (s: Settings) => Boolean(s.jira.domain && s.jira.email && s.jira.token && s.jira.project)

export async function createIssue(alert: Alert, a: Analysis, evidence: EvidenceItem[], reason: string, s: Settings, extra: TicketExtra = {}): Promise<string> {
  const r = await timedFetch(s, 'jira', `https://${s.jira.domain}/rest/api/3/issue`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${btoa(`${s.jira.email}:${s.jira.token}`)}`,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      fields: {
        project: { key: s.jira.project },
        summary: `[${alert.service}] ${a.summary.slice(0, 120)}`,
        description: buildDescription(alert, a, evidence, reason, extra),
        issuetype: { name: s.jira.issueType },
        labels: ['ai-ops-agent', alert.service.replace(/\s+/g, '-')],
      },
    }),
  })
  if (!r.ok) throw new Error(`Jira HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`)
  return ((await r.json()) as { key: string }).key
}
