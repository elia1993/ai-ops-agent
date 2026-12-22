/**
 * Integration test: the real Worker in the real Workers runtime (workerd, via
 * `wrangler dev`), including KV, the Durable Object and its alarm. Only the
 * outside services are stubs, served from this process.
 *
 *   npm run test:integration
 *   OTLP_ENDPOINT=http://127.0.0.1:4318 npm run test:integration   # send the traces to a real collector
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const PORT = 8799
const base = `http://127.0.0.1:${PORT}`
const exportsSeen = []
const github = { workflow: 'disabled_inactivity', enables: 0 }
let geminiUp = true

const stub = createServer((req, res) => {
  let body = ''
  req.on('data', (c) => (body += c))
  req.on('end', () => {
    const send = (data, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(data === null ? undefined : JSON.stringify(data)) }
    const url = req.url
    if (url === '/v1/traces') { exportsSeen.push({ key: req.headers['api-key'], data: JSON.parse(body) }); return send({}) }
    if (url.includes(':generateContent')) {
      if (!geminiUp) return send({}, 503)
      return send({ candidates: [{ content: { parts: [{ text: JSON.stringify({ summary: 'stub', root_cause: 'stub', confidence: 0.9, severity_score: 8, can_auto_resolve: false, suggested_action: 'stub', evidence_used: [] }) }] } }] })
    }
    if (url === '/graphql') return send({ data: { actor: { account: { nrql: { results: [{ kind: 'timeout', count: 8 }] } } } } })
    if (url.endsWith('/workflows/notifications.yml')) return send({ state: github.workflow })
    if (url.endsWith('/enable') && req.method === 'PUT') { github.enables++; github.workflow = 'active'; return send(null, 204) }
    if (url.includes('/commits')) return send([{ sha: 'abcdef1234', commit: { author: { date: '2026-12-01T00:00:00Z' }, message: 'change' } }])
    if (url.endsWith('/issues')) return send({ html_url: 'https://example.test/issues/1' }, 201)
    send({ error: `unexpected ${req.method} ${url}` }, 404)
  })
})
await new Promise((r) => stub.listen(0, '127.0.0.1', r))
const up = `http://127.0.0.1:${stub.address().port}`

const vars = {
  GEMINI_API_KEY: 'k', GEMINI_API_URL: up, NEW_RELIC_USER_KEY: 'k', NEW_RELIC_GRAPHQL_URL: `${up}/graphql`, GITHUB_TOKEN: 'read', GITHUB_API_URL: up, GITHUB_ISSUES: 'true',
  WEBHOOK_TOKEN: 'hook', APPROVAL_TOKEN: 'approve', REMEDIATION_MODE: 'live', REMEDIATION_GITHUB_TOKEN: 'write', ENVIRONMENT: 'integration',
  OTEL_EXPORTER_OTLP_ENDPOINT: process.env.OTLP_ENDPOINT || up, OTEL_EXPORTER_OTLP_HEADERS: process.env.OTLP_HEADERS || 'api-key=test',
}
const state = mkdtempSync(join(tmpdir(), 'wrangler-'))
const dev = spawn('npx', ['wrangler', 'dev', '--port', String(PORT), '--persist-to', state, '--show-interactive-dev-session=false', ...Object.entries(vars).flatMap(([k, v]) => ['--var', `${k}:${v}`])],
  { detached: true, env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' } })
let output = ''
for (const s of [dev.stdout, dev.stderr]) s.on('data', (d) => (output += d))

const call = async (path, { body, headers = {} } = {}) => {
  const r = await fetch(base + path, body === undefined ? { headers } : { method: 'POST', body: JSON.stringify(body), headers })
  return { status: r.status, data: await r.json() }
}
const until = async (what, fn, ms) => {
  const end = Date.now() + ms
  for (;;) {
    const v = await fn().catch(() => null)
    if (v) return v
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`)
    await new Promise((r) => setTimeout(r, 500))
  }
}
const hook = { 'X-Webhook-Token': 'hook' }
const approver = { 'X-Approval-Token': 'approve' }
const ok = (m) => console.log(`ok - ${m}`)

let code = 0
try {
  await until('the Worker', async () => (await call('/health')).data.status === 'ok', 60_000)
  assert.equal((await call('/health')).data.remediation_mode, 'live')
  ok('runs in workerd')

  assert.equal((await call('/webhook', { body: {} })).status, 401)
  assert.equal((await call('/remediation', { headers: { 'X-Approval-Token': 'hook' } })).status, 401)
  ok('webhook and approval tokens are separate')

  const alert = { issueId: 'it-1', conditionName: '[stashly-alert-job] No run for 26 hours', title: 'No run', priority: 'CRITICAL' }
  const r = (await call('/webhook/newrelic?wait=1', { body: alert, headers: hook })).data
  assert.equal(r.status, 'escalated')
  assert.equal(r.remediation.status, 'awaiting_approval')
  assert.equal(github.enables, 0)
  ok('investigates, opens a ticket and proposes a fix without running it')

  assert.equal((await call('/webhook/newrelic?wait=1', { body: alert, headers: hook })).data.status, 'duplicate')
  ok('KV dedup')

  const id = r.remediation.plan_id
  assert.equal((await call(`/remediation/${id}/approve`, { body: {}, headers: approver })).status, 400)
  const both = await Promise.all(['ann', 'bob'].map((actor) => call(`/remediation/${id}/approve`, { body: { actor }, headers: approver })))
  assert.deepEqual(both.map((x) => x.status).sort(), [200, 409])
  assert.equal(github.enables, 1)
  ok('two simultaneous approvals execute once')

  const plan = await until('the alarm to verify the fix', async () => { const p = (await call(`/remediation/${id}`, { headers: approver })).data; return p.status === 'succeeded' && p }, 50_000)
  assert.ok(plan.audit.some((a) => a.actor.startsWith('human:')))
  ok('Durable Object alarm verified it and the audit log names the approver')

  geminiUp = false
  const d = (await call('/webhook?wait=1', { body: { service: 'stashly-web', error_message: 'x', severity: 'high' }, headers: hook })).data
  assert.equal(d.degraded, true)
  assert.ok(d.github_issue_url)
  ok('AI outage still produces a ticket')

  if (!process.env.OTLP_ENDPOINT) {
    const spans = exportsSeen.flatMap((e) => e.data.resourceSpans.flatMap((x) => x.scopeSpans.flatMap((y) => y.spans)))
    const mine = spans.filter((x) => x.traceId === r.trace_id)
    for (const n of ['incident.investigate', 'analysis', 'ticket.create', 'remediation.propose', 'remediation.execute', 'remediation.verify']) assert.ok(mine.some((x) => x.name === n), `span ${n}`)
    const ids = new Set(mine.map((x) => x.spanId))
    assert.equal(mine.filter((x) => !x.parentSpanId || !ids.has(x.parentSpanId)).length, 1, 'one root')
    for (const x of mine) assert.ok(Math.abs(Number(BigInt(x.startTimeUnixNano) / 1_000_000n) - Date.now()) < 120_000, 'sane timestamps')
    assert.equal(exportsSeen[0].key, 'test')
    ok(`one trace from webhook to verified fix (${mine.length} spans)`)
  }
  console.log(`TRACE_ID=${r.trace_id}`)
} catch (e) {
  code = 1
  console.error(e, '\n--- wrangler output ---\n', output.slice(-4000))
} finally {
  try { process.kill(-dev.pid, 'SIGTERM') } catch {}
  stub.close()
  await new Promise((r) => setTimeout(r, 500))
  rmSync(state, { recursive: true, force: true })
  process.exit(code)
}
