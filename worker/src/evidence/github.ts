/**
 * Evidence from GitHub: what changed recently, and the failing run.
 * Many incidents follow a change.
 */
import { SERVICE_REPOS, type Settings } from '../config'
import type { Alert, EvidenceItem } from '../types'
import { timedFetch } from '../net'

export const API = 'https://api.github.com'

export function ghHeaders(s: Settings): Record<string, string> {
  return {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'ai-ops-agent',
    ...(s.githubToken ? { Authorization: `Bearer ${s.githubToken}` } : {}),
  }
}

export const repoFor = (service: string): string | undefined => SERVICE_REPOS[service]

async function get<T>(s: Settings, path: string): Promise<T> {
  const r = await timedFetch(s, 'github', `${API}${path}`, { headers: ghHeaders(s) })
  if (!r.ok) throw new Error(`GitHub HTTP ${r.status}`)
  return (await r.json()) as T
}

interface Commit {
  sha: string
  commit: { author: { date: string }; message: string }
}
interface Jobs {
  jobs: { name: string; steps?: { name: string; conclusion: string | null }[] }[]
}

export async function collect(alert: Alert, s: Settings): Promise<EvidenceItem[]> {
  const repo = repoFor(alert.service)
  if (!repo || !s.githubToken) return []
  const items: EvidenceItem[] = []
  try {
    const commits = await get<Commit[]>(s, `/repos/${repo}/commits?per_page=5`)
    items.push({
      source: 'github',
      title: `Recent commits in ${repo}`,
      detail: commits.map((c) => `${c.sha.slice(0, 7)} ${c.commit.author.date.slice(0, 16)} ${c.commit.message.split('\n')[0].slice(0, 100)}`).join('\n'),
      link: `https://github.com/${repo}/commits`,
    })
  } catch (e) {
    items.push({ source: 'github', title: 'Recent commits (failed)', detail: String((e as Error).message ?? e).slice(0, 200) })
  }
  if (alert.github_run_id) {
    try {
      const { jobs } = await get<Jobs>(s, `/repos/${repo}/actions/runs/${alert.github_run_id}/jobs`)
      const failed = jobs.flatMap((j) => (j.steps ?? []).filter((st) => st.conclusion === 'failure').map((st) => `job '${j.name}' failed at step '${st.name}'`))
      items.push({
        source: 'github',
        title: 'Failing workflow run',
        detail: failed.join('\n') || 'no failed step reported',
        link: `https://github.com/${repo}/actions/runs/${alert.github_run_id}`,
      })
    } catch (e) {
      items.push({ source: 'github', title: 'Workflow run (failed)', detail: String((e as Error).message ?? e).slice(0, 200) })
    }
  }
  return items
}
