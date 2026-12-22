/**
 * HTTP entry points (Cloudflare Worker).
 *
 *   GET  /health            liveness + which integrations are configured
 *   POST /webhook           generic alerts (e.g. a failed GitHub Actions job)
 *   POST /webhook/newrelic  New Relic workflow destination
 *   GET  /remediation[/ID]  remediation plans, one plan with its audit log
 *   POST /remediation/ID/approve|reject   {"actor": "who"}  (X-Approval-Token)
 *
 * Webhooks are answered right away (202) and the investigation continues in
 * ctx.waitUntil, so New Relic never times out waiting for Gemini. Add
 * ?wait=1 to get the full result in the response (demos and debugging).
 */
import { settingsFrom, type Settings, VERSION } from './config'
import { investigate } from './pipeline'
import { ledgerFetch } from './remediation/client'
import { parseTraceparent } from './tracing'
import type { Alert, Env } from './types'

export { RemediationLedger } from './remediation/ledger'

/**
 * Cloudflare cancels waitUntil() work 30 s after the response, so background
 * investigations plan for less. With ?wait=1 the client keeps the request open.
 */
const BACKGROUND_BUDGET_MS = 27_000
const WAIT_BUDGET_MS = 60_000
/** Alerts are a few KB; anything bigger is a mistake or abuse. */
const MAX_BODY_BYTES = 64 * 1024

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
  // Without a condition name or title there is nothing to investigate: no service, no logs to query.
  if (!p || typeof p !== 'object' || Array.isArray(p)) throw new Error('expected a JSON object')
  if (typeof p.conditionName !== 'string' && typeof p.title !== 'string') throw new Error('conditionName or title is required')
  const title = String(p.conditionName ?? p.title)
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
      tracing: Boolean(s.otlp.endpoint),
    },
    remediation_mode: s.remediation.mode,
  }
}

/**
 * Remediation API. Its token is separate from the webhook token: whoever can
 * send an alert must not be able to approve the action it triggers.
 */
async function remediation(request: Request, env: Env, s: Settings, path: string): Promise<Response> {
  const token = s.remediation.approvalToken
  if (!env.REMEDIATION || !token || token === s.webhookToken) return json({ error: 'remediation API is not configured (needs its own APPROVAL_TOKEN)' }, 503)
  if (!safeEqual(request.headers.get('X-Approval-Token') ?? '', token)) return json({ error: 'invalid approval token' }, 401)
  const m = /^\/remediation(?:\/([0-9a-f-]{36})(?:\/(approve|reject))?)?$/.exec(path)
  if (!m) return json({ error: 'not found' }, 404)
  const [, id, op] = m
  if (!op) return request.method === 'GET' ? ledgerFetch(env.REMEDIATION, id ? `/plans/${id}` : '/plans') : json({ error: 'method not allowed' }, 405)
  if (request.method !== 'POST') return json({ error: 'method not allowed' }, 405)
  const body = (await request.json().catch(() => null)) as { actor?: unknown } | null
  const actor = typeof body?.actor === 'string' ? body.actor.trim().slice(0, 100) : ''
  if (!actor) return json({ error: 'actor is required: who is deciding?' }, 400)
  return ledgerFetch(env.REMEDIATION, `/${op}/${id}`, { actor: `human:${actor}` })
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url)
    const wait = url.searchParams.get('wait') === '1'
    const s = settingsFrom(env, wait ? WAIT_BUDGET_MS : BACKGROUND_BUDGET_MS)
    if (request.method === 'GET' && url.pathname === '/health') return json(health(s))
    if (/^\/remediation(\/|$)/.test(url.pathname)) return remediation(request, env, s, url.pathname)
    if (request.method !== 'POST' || !url.pathname.startsWith('/webhook')) return json({ error: 'not found' }, 404)

    if (!s.webhookToken && !s.allowUnauthenticated) return json({ error: 'WEBHOOK_TOKEN is not configured' }, 503)
    if (s.webhookToken && !safeEqual(request.headers.get('X-Webhook-Token') ?? '', s.webhookToken)) return json({ error: 'invalid webhook token' }, 401)

    let alert: Alert
    try {
      const text = await request.text()
      if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) return json({ error: 'payload too large' }, 413)
      const body = JSON.parse(text) as unknown
      alert = url.pathname === '/webhook/newrelic' ? alertFromNewRelic(body as Record<string, unknown>) : validateAlert(body)
    } catch (e) {
      return json({ error: `bad request: ${(e as Error).message}` }, 400)
    }

    s.otel = parseTraceparent(request.headers.get('traceparent'))
    const run = investigate(alert, s, env).catch((e: Error) => {
      console.error(`investigation failed for service=${alert.service}: ${e.message}`)
      throw e
    })
    if (wait) {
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
