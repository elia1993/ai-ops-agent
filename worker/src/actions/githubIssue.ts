/** Optional: also open a GitHub issue in the service's repo. */
import type { Settings } from '../config'
import { ghHeaders, repoFor } from '../evidence/github'
import type { Alert, Analysis, EvidenceItem } from '../types'
import { timedFetch } from '../net'

export async function createIssue(alert: Alert, a: Analysis, evidence: EvidenceItem[], s: Settings): Promise<string | undefined> {
  const repo = repoFor(alert.service)
  if (!repo || !s.githubToken || !s.githubIssues) return undefined
  const ev = evidence.map((e) => `- **[${e.source}] ${e.title}**${e.link ? ` ([link](${e.link}))` : ''}\n  \`\`\`\n  ${e.detail.slice(0, 800)}\n  \`\`\``).join('\n')
  const body =
    `**Root cause (AI, ${Math.round(a.confidence * 100)}% confident):** ${a.root_cause}\n\n` +
    `**Suggested action:** ${a.suggested_action}\n\n**Alert:** \`${alert.service}\` from ${alert.source}, severity ${alert.severity}\n\n` +
    `\`\`\`\n${alert.error_message.slice(0, 1500)}\n\`\`\`\n\n### Evidence\n${ev || '_none_'}\n\n_Opened by the AI Ops Agent._`
  const r = await timedFetch(s, 'github', `${s.githubUrl}/repos/${repo}/issues`, {
    method: 'POST',
    headers: { ...ghHeaders(s), 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: `[ai-ops] ${a.summary.slice(0, 100)}`, body, labels: ['ai-ops-agent'] }),
  })
  if (!r.ok) throw new Error(`GitHub HTTP ${r.status}`)
  return ((await r.json()) as { html_url: string }).html_url
}
