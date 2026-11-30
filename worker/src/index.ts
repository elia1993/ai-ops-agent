/**
 * HTTP entry points (Cloudflare Worker).
 *
 *   GET  /health            liveness + which integrations are configured
 *   POST /webhook           generic alerts (e.g. a failed GitHub Actions job)
 *   POST /webhook/newrelic  New Relic workflow destination
 *
 * Webhooks are answered right away (202) and the investigation continues in
 * ctx.waitUntil, so New Relic never times out waiting for Gemini. Add
 * ?wait=1 to get the full result in the response (demos and debugging).
 */
import { settingsFrom, type Settings } from './config'
import { investigate } from './pipeline'
import type { Alert, Env } from './types'

const VERSION = '3.0.0'
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data, null, 2), { status, headers: { 'Content-Type': 'application/json' } })

/** Constant-time comparison for the shared secret. */
export function safeEqual(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a)
  const y = new TextEncoder().encode(b)
  let diff = x.length ^ y.length
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0)
  return diff === 0
}

const SERVICE_IN_TITLE = /\[([a-z0-9-]+)\]/

/** New Relic payload -> Alert. Condition names start with "[service]". */
export function alertFromNewRelic(p: Record<string, unknown>): Alert {
  const title = String(p.conditionName ?? p.title ?? 'New Relic alert')
  return {
    service: SERVICE_IN_TITLE.exec(title)?.[1] ?? 'unknown',
    error_message: String(p.title ?? title),
    severity: String(p.priority ?? 'unknown').toLowerCase(),
    source: 'newrelic',
    incident_id: p.issueId ? String(p.issueId) : undefined,
    condition_name: title,
    incident_url: typeof p.issuePageUrl === 'string' ? p.issuePageUrl : undefined,
    started_at: p.createdAt ? String(p.createdAt) : undefined,
  }
}

export function validateAlert(body: unknown): Alert {
  const b = body as Record<string, unknown>
  if (!b || typeof b.service !== 'string' || typeof b.error_message !== 'string') throw new Error('service and error_message are required')
  return {
    service: b.service,
    error_message: b.error_message,
    severity: typeof b.severity === 'string' ? b.severity : 'unknown',
    source: typeof b.source === 'string' ? b.source : 'unknown',
    incident_id: typeof b.incident_id === 'string' ? b.incident_id : undefined,
    condition_name: typeof b.condition_name === 'string' ? b.condition_name : undefined,
    incident_url: typeof b.incident_url === 'string' ? b.incident_url : undefined,
    started_at: typeof b.started_at === 'string' ? b.started_at : undefined,
    github_run_id: b.github_run_id != null ? String(b.github_run_id) : undefined,
  }
}

function health(s: Settings) {
  return {
    status: 'ok',
    version: VERSION,
    runtime: 'cloudflare-workers',
    integrations: {
      gemini: Boolean(s.geminiKey),
      newrelic_evidence: Boolean(s.nrUserKey && s.nrAccountId),
      github_evidence: Boolean(s.githubToken),
      jira: Boolean(s.jira.domain && s.jira.token),
      webhook_auth: Boolean(s.webhookToken),
    },
  }
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const s = settingsFrom(env)
    const url = new URL(request.url)
    if (request.method === 'GET' && url.pathname === '/health') return json(health(s))
    if (request.method !== 'POST' || !url.pathname.startsWith('/webhook')) return json({ error: 'not found' }, 404)

    if (s.webhookToken && !safeEqual(request.headers.get('X-Webhook-Token') ?? '', s.webhookToken)) return json({ error: 'invalid webhook token' }, 401)

    let alert: Alert
    try {
      const body = await request.json()
      alert = url.pathname === '/webhook/newrelic' ? alertFromNewRelic(body as Record<string, unknown>) : validateAlert(body)
    } catch (e) {
      return json({ error: `bad request: ${(e as Error).message}` }, 400)
    }

    const run = investigate(alert, s, env.DEDUP).catch((e: Error) => {
      console.error(`investigation failed for service=${alert.service}: ${e.message}`)
      throw e
    })
    if (url.searchParams.get('wait') === '1') {
      try {
        return json(await run)
      } catch (e) {
        return json({ detail: `investigation failed: ${(e as Error).message}` }, 502)
      }
    }
    ctx.waitUntil(run.catch(() => {}))
    return json({ status: 'accepted', service: alert.service }, 202)
  },
} satisfies ExportedHandler<Env>
