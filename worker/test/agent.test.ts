import { buildDescription } from '../src/actions/jira'
import { buildPrompt, toAnalysis } from '../src/analyzer'
import worker, { alertFromNewRelic, safeEqual } from '../src/index'
import type { Env } from '../src/types'
import { ENV, fakeKV, jsonResponse, mockFetch } from './helpers'

afterEach(() => vi.unstubAllGlobals())

const GEMINI_ANSWER = {
  summary: 'AI failures spiking', root_cause: 'Gemini flash timeouts after the model change', confidence: 1.4,
  severity_score: 14, can_auto_resolve: false, suggested_action: 'Use the lite model first', evidence_used: ['Error logs (last 30 min)'],
}

function stubEverything() {
  return mockFetch([
    ['api.eu.newrelic.com', () => jsonResponse({ data: { actor: { account: { nrql: { results: [{ kind: 'timeout', count: 9 }] } } } } })],
    ['api.github.com', () => jsonResponse([{ sha: 'abcdef1234', commit: { author: { date: '2026-11-30T10:00:00Z' }, message: 'Switch model' } }])],
    ['generativelanguage.googleapis.com', () => jsonResponse({ candidates: [{ content: { parts: [{ text: JSON.stringify(GEMINI_ANSWER) }] } }] })],
    ['atlassian.net/rest/api/3/issue', () => jsonResponse({ key: 'KAN-42' }, 201)],
  ])
}

const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext
const call = (path: string, body?: unknown, env: Env = ENV, headers: Record<string, string> = {}) =>
  worker.fetch(new Request(`https://agent.test${path}`, body ? { method: 'POST', body: JSON.stringify(body), headers } : {}), env, ctx)

describe('analyzer', () => {
  it('validates and clamps the model output', () => {
    const a = toAnalysis(GEMINI_ANSWER)
    expect(a.confidence).toBe(1)
    expect(a.severity_score).toBe(10)
  })
  it('rejects malformed answers', () => {
    expect(() => toAnalysis({ summary: 'x' })).toThrow()
  })
  it('tells the model when there is no evidence', () => {
    expect(buildPrompt({ service: 's', error_message: 'e', severity: 'low', source: 't' }, [])).toContain('EVIDENCE: none could be collected')
  })
})

describe('HTTP API', () => {
  it('reports health and integrations', async () => {
    const body = (await (await call('/health')).json()) as { status: string; runtime: string; integrations: Record<string, boolean> }
    expect(body.status).toBe('ok')
    expect(body.runtime).toBe('cloudflare-workers')
    expect(body.integrations.gemini).toBe(true)
  })

  it('investigates end to end: evidence -> Gemini -> policy -> Jira, then dedups', async () => {
    const calls = stubEverything()
    const env = { ...ENV, DEDUP: fakeKV() }
    const alert = { service: 'stashly-web', error_message: 'AI failures', severity: 'high', source: 'newrelic', incident_id: 'inc-1' }
    const res = await call('/webhook?wait=1', alert, env)
    const result = (await res.json()) as { status: string; jira_issue_key: string; evidence: unknown[] }
    expect(result.status).toBe('escalated')
    expect(result.jira_issue_key).toBe('KAN-42')
    expect(result.evidence.length).toBeGreaterThan(0)
    const gemini = calls.find((c) => c.url.includes('generativelanguage'))!
    expect(String(gemini.init.body)).toContain('kind=timeout')
    expect(String(gemini.init.body)).toContain('Switch model')
    const again = (await (await call('/webhook?wait=1', alert, env)).json()) as { status: string }
    expect(again.status).toBe('duplicate')
    expect(calls.filter((c) => c.url.includes('atlassian')).length).toBe(1)
  })

  it('answers 202 immediately without ?wait', async () => {
    stubEverything()
    const res = await call('/webhook', { service: 'stashly-web', error_message: 'x' })
    expect(res.status).toBe(202)
  })

  it('enforces the webhook token when configured', async () => {
    stubEverything()
    const env = { ...ENV, WEBHOOK_TOKEN: 's3cret' }
    const alert = { service: 'stashly-web', error_message: 'x' }
    expect((await call('/webhook', alert, env)).status).toBe(401)
    expect((await call('/webhook', alert, env, { 'X-Webhook-Token': 's3cret' })).status).toBe(202)
  })

  it('rejects bad payloads', async () => {
    expect((await call('/webhook', { nope: 1 })).status).toBe(400)
  })

  it('maps New Relic payloads to the service in the condition name', () => {
    const a = alertFromNewRelic({ issueId: 'abc', conditionName: '[stashly-alert-job] No run for 26 hours', title: 'No run', priority: 'CRITICAL', issuePageUrl: 'https://nr/x' })
    expect([a.service, a.severity, a.incident_id, a.source]).toEqual(['stashly-alert-job', 'critical', 'abc', 'newrelic'])
  })

  it('compares secrets in constant time', () => {
    expect(safeEqual('abc', 'abc')).toBe(true)
    expect(safeEqual('abc', 'abd')).toBe(false)
    expect(safeEqual('abc', 'abcd')).toBe(false)
  })
})

describe('Jira ticket', () => {
  it('contains root cause, reason and evidence', () => {
    const text = JSON.stringify(buildDescription(
      { service: 'stashly-web', error_message: 'boom', severity: 'high', source: 'newrelic', incident_url: 'https://nr/1' },
      toAnalysis({ ...GEMINI_ANSWER, confidence: 0.7 }),
      [{ source: 'github', title: 'Recent commits', detail: 'abc123 change', link: 'https://gh' }],
      'confidence too low',
    ))
    for (const needle of ['Gemini flash timeouts', '70%', 'confidence too low', 'https://nr/1', 'Recent commits', 'abc123 change']) expect(text).toContain(needle)
  })
})

describe('Gemini fallback', () => {
  it('uses the fallback model when the first is overloaded (503)', async () => {
    const { analyze } = await import('../src/analyzer')
    const { settings } = await import('./helpers')
    const calls = mockFetch([
      ['gemini-flash-lite-latest', () => new Response('{"error":{"message":"high demand"}}', { status: 503 })],
      ['gemini-flash-latest', () => jsonResponse({ candidates: [{ content: { parts: [{ text: JSON.stringify(GEMINI_ANSWER) }] } }] })],
    ])
    const a = await analyze({ service: 's', error_message: 'e', severity: 'low', source: 't' }, [], settings())
    expect(a.summary).toBe('AI failures spiking')
    expect(calls.map((c) => c.url.split('/models/')[1].split(':')[0])).toEqual(['gemini-flash-lite-latest', 'gemini-flash-latest'])
  })

  it('does not retry a non-retryable error (bad key)', async () => {
    const { analyze } = await import('../src/analyzer')
    const { settings } = await import('./helpers')
    const calls = mockFetch([['generativelanguage', () => new Response('{}', { status: 403 })]])
    await expect(analyze({ service: 's', error_message: 'e', severity: 'low', source: 't' }, [], settings())).rejects.toThrow('HTTP 403')
    expect(calls).toHaveLength(1)
  })

  it('treats hangs and overloads as retryable', async () => {
    const { retryable } = await import('../src/analyzer')
    expect(retryable(new Error('Gemini m HTTP 503'))).toBe(true)
    expect(retryable(new DOMException('The operation timed out.', 'TimeoutError'))).toBe(true)
    expect(retryable(new Error('Gemini m HTTP 400'))).toBe(false)
  })
})

describe('agent telemetry', () => {
  it('reports model, evidence and incident-to-ticket time, and reports failures', async () => {
    const { secondsSince } = await import('../src/pipeline')
    expect(secondsSince(String(Date.now() - 42_000))).toBeCloseTo(42, 0)
    expect(secondsSince(undefined)).toBeUndefined()
    expect(secondsSince('not-a-time')).toBeUndefined()

    const logs: Record<string, unknown>[] = []
    mockFetch([
      ['log-api.eu.newrelic.com', (_u, init) => { logs.push(...JSON.parse(String(init.body))[0].logs); return new Response(null, { status: 202 }) }],
      ['api.eu.newrelic.com', () => jsonResponse({ data: { actor: { account: { nrql: { results: [] } } } } })],
      ['api.github.com', () => jsonResponse([])],
      ['generativelanguage.googleapis.com', () => jsonResponse({ candidates: [{ content: { parts: [{ text: JSON.stringify(GEMINI_ANSWER) }] } }] })],
      ['atlassian.net/rest/api/3/issue', () => jsonResponse({ key: 'KAN-50' }, 201)],
    ])
    const env = { ...ENV, NEW_RELIC_LICENSE_KEY: 'lic' }
    await call('/webhook?wait=1', { service: 'stashly-web', error_message: 'x', severity: 'high', started_at: String(Date.now() - 5000) }, env)
    const triage = logs.find((l) => l.event === 'triage')!
    expect(triage.status).toBe('escalated')
    expect(triage.model).toBe('gemini-flash-lite-latest')
    expect(triage.incident_to_ticket_seconds).toBeGreaterThanOrEqual(5)

    logs.length = 0
    mockFetch([
      ['log-api.eu.newrelic.com', (_u, init) => { logs.push(...JSON.parse(String(init.body))[0].logs); return new Response(null, { status: 202 }) }],
      ['api.eu.newrelic.com', () => jsonResponse({ data: { actor: { account: { nrql: { results: [] } } } } })],
      ['api.github.com', () => jsonResponse([])],
      ['generativelanguage.googleapis.com', () => new Response('{}', { status: 403 })],
    ])
    const res = await call('/webhook?wait=1', { service: 'stashly-web', error_message: 'y' }, env)
    expect(res.status).toBe(502)
    expect(logs.find((l) => l.event === 'triage')?.status).toBe('failed')
  })
})
