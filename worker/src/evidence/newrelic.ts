/**
 * Evidence from New Relic: what the service logged around the alert.
 * NerdGraph (GraphQL) NRQL queries with a User key, read-only, limited to
 * the alert's service and a short window.
 */
import type { Settings } from '../config'
import type { Alert, EvidenceItem } from '../types'
import { timedFetch } from '../net'

const WINDOW = 'SINCE 30 minutes ago'

/** NRQL has no bind parameters; the only dynamic value is quoted here (tested). */
export function quote(value: string): string {
  return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`
}

export function queriesFor(alert: Alert): Record<string, string> {
  const svc = quote(alert.service)
  return {
    'Error logs (last 30 min)': `SELECT timestamp, message, event, stage, \`error.class\`, \`error.message\`, kind, feature, target, op, code, type, origin, frame, status, app_version FROM Log WHERE \`service.name\` = ${svc} AND level = 'error' ${WINDOW} LIMIT 20`,
    'Error counts by kind (last 30 min)': `SELECT count(*) FROM Log WHERE \`service.name\` = ${svc} AND level = 'error' FACET event, kind ${WINDOW} LIMIT 10`,
    'Latest run summaries': `SELECT timestamp, users_processed, notifications_sent, dead_tokens, send_failures, save_failures, duration_s FROM Log WHERE \`service.name\` = ${svc} AND event = 'alert_run_summary' SINCE 2 days ago LIMIT 5`,
    'AI latency and fallbacks (last 30 min)': `SELECT count(*), average(ms), percentage(count(*), WHERE fallback IS TRUE) FROM Log WHERE \`service.name\` = ${svc} AND event = 'ai_reply' FACET feature ${WINDOW}`,
    // Slow-query and CPU alerts fire on info-level events, which "Error logs" never shows.
    'Database latency by collection (last 30 min)': `SELECT count(*), percentile(ms, 95), max(ms), max(p95_ms), max(max_ms) FROM Log WHERE \`service.name\` = ${svc} AND event IN ('db_query', 'db_slow_query', 'db_query_summary') FACET target, op ${WINDOW} LIMIT 10`,
    'Job CPU and memory (last runs)': `SELECT timestamp, cpu_pct, cpu_seconds, max_rss_mb, wall_seconds FROM Log WHERE \`service.name\` = ${svc} AND event = 'job_resources' SINCE 2 days ago LIMIT 5`,
  }
}

async function nrql(s: Settings, query: string): Promise<Record<string, unknown>[]> {
  const gql = 'query($account: Int!, $nrql: Nrql!) { actor { account(id: $account) { nrql(query: $nrql, timeout: 20) { results } } } }'
  const r = await timedFetch(s, 'newrelic', s.nrGraphqlUrl, {
    method: 'POST',
    headers: { 'API-Key': s.nrUserKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: gql, variables: { account: Number(s.nrAccountId), nrql: query } }),
  })
  if (!r.ok) throw new Error(`NerdGraph HTTP ${r.status}`)
  const body = (await r.json()) as { errors?: { message: string }[]; data?: { actor: { account: { nrql: { results: Record<string, unknown>[] } } } } }
  if (body.errors?.length) throw new Error(body.errors[0].message)
  return body.data?.actor.account.nrql.results ?? []
}

function short(rows: Record<string, unknown>[], limit = 1500): string {
  if (!rows.length) return 'no data'
  const text = rows
    .slice(0, 20)
    .map((row) => Object.entries(row).filter(([, v]) => v !== null && v !== '').map(([k, v]) => `${k}=${v}`).join(', '))
    .join('\n')
  return text.length <= limit ? text : `${text.slice(0, limit)} …`
}

export async function collect(alert: Alert, s: Settings): Promise<EvidenceItem[]> {
  if (!s.nrUserKey || !s.nrAccountId) return []
  const results = await Promise.all(
    Object.entries(queriesFor(alert)).map(async ([title, query]): Promise<EvidenceItem | null> => {
      try {
        const rows = await nrql(s, query)
        return rows.length ? { source: 'newrelic', title, detail: short(rows) } : null
      } catch (e) {
        // one failed query must not stop the investigation
        return { source: 'newrelic', title: `${title} (query failed)`, detail: String((e as Error).message ?? e).slice(0, 200) }
      }
    }),
  )
  return results.filter((x): x is EvidenceItem => x !== null)
}
