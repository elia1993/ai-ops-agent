/**
 * The remediation allow-list. If an action is not in ACTIONS it cannot run;
 * there is no generic "call this URL" or "run this command" action. Every
 * target is a constant here, never a value from the alert (except the GitHub
 * run id, which must be numeric and is checked against the workflow below).
 */
import type { Settings } from '../config'
import { timedFetch } from '../net'
import type { Action } from './types'

const ALERT_JOB = { repo: 'elia1993/stashly-android', workflow: 'notifications.yml', branch: 'main' }
const WEB = { project: 'stashly-web', url: 'https://stashly-web.pages.dev' }
/** Only a deploy this recent is plausibly the cause of an error spike. */
export const RECENT_DEPLOY_MS = 24 * 3600_000

async function api<T>(s: Settings, target: 'github' | 'cloudflare', path: string, method = 'GET'): Promise<T> {
  const gh = target === 'github'
  const token = gh ? s.remediation.githubToken : s.remediation.cloudflareToken
  if (!token) throw new Error(`${gh ? 'REMEDIATION_GITHUB_TOKEN' : 'REMEDIATION_CLOUDFLARE_TOKEN'} is not set`)
  const r = await timedFetch(s, target, `${gh ? s.githubUrl : s.cloudflareUrl}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'User-Agent': 'ai-ops-agent', Accept: gh ? 'application/vnd.github+json' : 'application/json' },
  }, 5_000)
  if (!r.ok) throw new Error(`${target} HTTP ${r.status}`)
  const text = await r.text()
  return (text ? JSON.parse(text) : {}) as T
}

interface Run { status: string; conclusion: string | null; run_attempt: number; path: string; head_branch: string }
const runPath = (p: { run_id: string }) => `/repos/${ALERT_JOB.repo}/actions/runs/${p.run_id}`
const workflowPath = `/repos/${ALERT_JOB.repo}/actions/workflows/${ALERT_JOB.workflow}`

const enableWorkflow: Action = {
  id: 'enable_scheduled_workflow',
  title: 'Re-enable the expiry-alert workflow',
  risk: 'low',
  impact: 'Turns the schedule back on. Sends nothing by itself; the next scheduled run does the work.',
  matches: (a) => (a.service === 'stashly-alert-job' && /no run for/i.test(a.condition_name ?? '') ? {} : null),
  target: () => `${ALERT_JOB.repo}/${ALERT_JOB.workflow}`,
  async precheck(_p, s) {
    const { state } = await api<{ state: string }>(s, 'github', workflowPath)
    // GitHub switches schedules off after 60 days without commits. A person switching it off is a decision: leave it.
    return state === 'disabled_inactivity'
      ? { ok: true, detail: 'GitHub disabled the workflow for inactivity', snapshot: { state } }
      : { ok: false, detail: `workflow state is '${state}', not 'disabled_inactivity'` }
  },
  async execute(_p, _snap, s) { await api(s, 'github', `${workflowPath}/enable`, 'PUT') },
  async verify(_p, _snap, s) {
    return (await api<{ state: string }>(s, 'github', workflowPath)).state === 'active' ? 'healthy' : 'pending'
  },
  async rollback(_p, _snap, s) { await api(s, 'github', `${workflowPath}/disable`, 'PUT') },
}

const rerunFailedJob: Action = {
  id: 'rerun_failed_alert_job',
  title: 'Re-run the failed expiry-alert job once',
  risk: 'medium',
  impact: 'May send push notifications to users. The job records each reminder stage it has sent, so it should not repeat one. Sent notifications cannot be recalled.',
  matches: (a) => (a.service === 'stashly-alert-job' && a.source === 'github-actions' && /^\d{1,20}$/.test(a.github_run_id ?? '') ? { run_id: a.github_run_id as string } : null),
  target: () => `${ALERT_JOB.repo}/${ALERT_JOB.workflow}`,
  async precheck(p, s) {
    const run = await api<Run>(s, 'github', runPath(p as { run_id: string }))
    if (run.path.split('@')[0] !== `.github/workflows/${ALERT_JOB.workflow}` || run.head_branch !== ALERT_JOB.branch) return { ok: false, detail: 'the run is not the allow-listed workflow on main' }
    if (run.run_attempt > 1) return { ok: false, detail: 'the run was already retried; a second failure needs a person' }
    // The job reports its failure from inside the run, so it is normally still finishing when it is proposed.
    if (run.status === 'completed' && run.conclusion !== 'failure') return { ok: false, detail: `the run ended as '${run.conclusion}'` }
    const ready = run.status === 'completed'
    return { ok: true, ready, detail: ready ? 'the run failed and was never retried' : 'the run is still finishing; approve once it has ended', snapshot: { attempt: run.run_attempt } }
  },
  async execute(p, _snap, s) { await api(s, 'github', `${runPath(p as { run_id: string })}/rerun-failed-jobs`, 'POST') },
  async verify(p, snap, s) {
    const run = await api<Run>(s, 'github', runPath(p as { run_id: string }))
    if (run.run_attempt <= Number(snap.attempt) || run.status !== 'completed') return 'pending'
    return run.conclusion === 'success' ? 'healthy' : 'unhealthy'
  },
  // no rollback: a sent notification cannot be unsent
}

interface Deployment { id: string; created_on: string; latest_stage?: { name: string; status: string } }
const projectPath = (s: Settings) => `/accounts/${encodeURIComponent(s.remediation.cloudflareAccountId)}/pages/projects/${WEB.project}`
const liveId = async (s: Settings) => (await api<{ result: { canonical_deployment?: Deployment } }>(s, 'cloudflare', projectPath(s))).result.canonical_deployment

const rollbackWebsite: Action = {
  id: 'rollback_website_deploy',
  title: 'Roll the website back to the previous deployment',
  risk: 'high',
  impact: 'Every website visitor gets the previous version. Undo = put the current deployment back.',
  matches: (a) => (a.service === 'stashly-web' && /javascript errors spike/i.test(a.condition_name ?? '') ? {} : null),
  target: () => WEB.project,
  async precheck(_p, s) {
    if (!s.remediation.cloudflareAccountId) throw new Error('CLOUDFLARE_ACCOUNT_ID is not set')
    const live = await liveId(s)
    if (!live) return { ok: false, detail: 'no live deployment found' }
    if (Date.now() - Date.parse(live.created_on) > RECENT_DEPLOY_MS) return { ok: false, detail: 'the last deploy is over 24 h old, so a bad deploy is unlikely' }
    const { result } = await api<{ result: Deployment[] }>(s, 'cloudflare', `${projectPath(s)}/deployments?env=production&per_page=10`)
    const previous = result
      .filter((d) => d.latest_stage?.name === 'deploy' && d.latest_stage.status === 'success' && Date.parse(d.created_on) < Date.parse(live.created_on))
      .sort((a, b) => Date.parse(b.created_on) - Date.parse(a.created_on))[0]
    if (!previous) return { ok: false, detail: 'no earlier successful deployment to go back to' }
    return { ok: true, detail: `${live.id.slice(0, 8)} -> ${previous.id.slice(0, 8)}`, snapshot: { from: live.id, to: previous.id } }
  },
  async execute(_p, snap, s) { await api(s, 'cloudflare', `${projectPath(s)}/deployments/${snap.to}/rollback`, 'POST') },
  async verify(_p, snap, s) {
    if ((await liveId(s))?.id !== snap.to) return 'pending'
    const site = await timedFetch(s, 'stashly-web', WEB.url, {}, 5_000)
    return site.ok ? 'healthy' : 'unhealthy'
  },
  async rollback(_p, snap, s) { await api(s, 'cloudflare', `${projectPath(s)}/deployments/${snap.from}/rollback`, 'POST') },
}

export const ACTIONS: readonly Action[] = [enableWorkflow, rerunFailedJob, rollbackWebsite]
