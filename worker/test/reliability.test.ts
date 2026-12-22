/** Regression tests for the ways an incident used to get lost (see ARCHITECTURE.md). */
import { alertFromNewRelic } from '../src/index'
import { settingsFrom } from '../src/config'
import { analyze } from '../src/analyzer'
import { investigate } from '../src/pipeline'
import worker from '../src/index'
import type { Alert } from '../src/types'
import { ENV, fakeKV, jsonResponse, mockFetch, settings } from './helpers'

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

const ALERT: Alert = { service: 'stashly-web', error_message: 'AI failures', severity: 'high', source: 'newrelic', incident_id: 'i-1' }
const ANSWER = { summary: 's', root_cause: 'r', confidence: 0.9, severity_score: 8, can_auto_resolve: false, suggested_action: 'a', evidence_used: [] }
const gemini = (): [string, () => Response] => ['generativelanguage', () => jsonResponse({ candidates: [{ content: { parts: [{ text: JSON.stringify(ANSWER) }] } }] })]
const evidenceRoutes: [string, () => Response][] = [
  ['api.eu.newrelic.com', () => jsonResponse({ data: { actor: { account: { nrql: { results: [{ kind: 'timeout' }] } } } } })],
  ['api.github.com', () => jsonResponse([])],
]
const ctx = { waitUntil: () => {}, passThroughOnException: () => {} } as unknown as ExecutionContext

describe('an incident is never lost', () => {
  it('opens a ticket with the evidence when every model fails', async () => {
    let ticket = ''
    mockFetch([...evidenceRoutes, ['generativelanguage', () => new Response('{}', { status: 503 })], ['atlassian', (_u, i) => { ticket = String(i.body); return jsonResponse({ key: 'KAN-1' }, 201) }]])
    const r = await investigate(ALERT, settings(), { DEDUP: fakeKV() })
    expect(r).toMatchObject({ status: 'escalated', degraded: true, jira_issue_key: 'KAN-1' })
    expect(r.analysis?.confidence).toBe(0)
    expect(ticket).toContain('AI analysis unavailable')
    expect(ticket).toContain('kind=timeout')
  })

  it('investigates again when the ticket could not be created', async () => {
    let jiraUp = false
    mockFetch([...evidenceRoutes, gemini(), ['atlassian', () => (jiraUp ? jsonResponse({ key: 'KAN-2' }, 201) : new Response('down', { status: 500 }))]])
    const DEDUP = fakeKV()
    await expect(investigate(ALERT, settings(), { DEDUP })).rejects.toThrow('Jira HTTP 500')
    jiraUp = true
    expect((await investigate(ALERT, settings(), { DEDUP })).jira_issue_key).toBe('KAN-2')
    expect((await investigate(ALERT, settings(), { DEDUP })).status).toBe('duplicate')
  })

  it('reports failed investigations to telemetry', async () => {
    const logs: Record<string, unknown>[] = []
    mockFetch([['log-api', (_u, i) => { logs.push(...JSON.parse(String(i.body))[0].logs); return new Response(null, { status: 202 }) }], ...evidenceRoutes, gemini(), ['atlassian', () => new Response('x', { status: 500 })]])
    await expect(investigate(ALERT, settings({ NEW_RELIC_LICENSE_KEY: 'k' }), {})).rejects.toThrow()
    expect(logs.find((l) => l.event === 'triage')).toMatchObject({ status: 'failed', error_type: '500' })
  })
})

describe('time budget', () => {
  it('gives the fallback model its share when the first one hangs', async () => {
    const s = settingsFrom(ENV, 11_400) // 11 s are reserved for the ticket, 0.4 s are left for two models
    const seen: string[] = []
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
      seen.push(url)
      if (url.includes('lite')) return new Promise((_r, reject) => init.signal!.addEventListener('abort', () => reject(init.signal!.reason)))
      return Promise.resolve(jsonResponse({ candidates: [{ content: { parts: [{ text: JSON.stringify(ANSWER) }] } }] }))
    })
    expect((await analyze(ALERT, [], s)).summary).toBe('s')
    expect(seen).toHaveLength(2)
  })

  it('opens the ticket without waiting for a slow remediation proposal', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    mockFetch([...evidenceRoutes, gemini(), ['atlassian', () => jsonResponse({ key: 'KAN-3' }, 201)]])
    const REMEDIATION = { idFromName: () => 'id', get: () => ({ fetch: () => new Promise(() => {}) }) } as unknown as DurableObjectNamespace
    const run = investigate(ALERT, settings({ REMEDIATION_MODE: 'live' }), { REMEDIATION })
    await vi.advanceTimersByTimeAsync(5_000)
    const r = await run
    expect(r.jira_issue_key).toBe('KAN-3')
    expect(r.skipped).toContain('remediation (TimeoutError)')
  })

  it('puts a timeout on every outside call', async () => {
    const calls = mockFetch([...evidenceRoutes, gemini(), ['atlassian', () => jsonResponse({ key: 'K' }, 201)]])
    await investigate(ALERT, settings(), {})
    expect(calls.length).toBeGreaterThan(5)
    for (const c of calls) expect(c.init.signal, c.url).toBeInstanceOf(AbortSignal)
  })
})

describe('webhook hardening', () => {
  const post = (body: string, env = ENV) => worker.fetch(new Request('https://a.test/webhook', { method: 'POST', body }), env, ctx)
  it('refuses webhooks when no token is configured', async () => {
    expect((await post('{}', { ...ENV, ALLOW_UNAUTHENTICATED_WEBHOOKS: undefined })).status).toBe(503)
  })
  it('refuses oversized payloads', async () => {
    expect((await post(JSON.stringify({ service: 's', error_message: 'x'.repeat(70_000) }))).status).toBe(413)
  })
  it('still maps New Relic payloads', () => {
    expect(alertFromNewRelic({ conditionName: '[stashly-web] AI failures' }).service).toBe('stashly-web')
  })
  it('refuses New Relic payloads with nothing to investigate', async () => {
    expect(() => alertFromNewRelic({ issueId: 'x' })).toThrow('conditionName or title')
    expect(() => alertFromNewRelic([] as unknown as Record<string, unknown>)).toThrow('JSON object')
    const nr = await worker.fetch(new Request('https://a.test/webhook/newrelic', { method: 'POST', body: '{}' }), ENV, ctx)
    expect(nr.status).toBe(400)
    expect(alertFromNewRelic({ title: '[stashly-android] Database errors' }).service).toBe('stashly-android')
  })
})
