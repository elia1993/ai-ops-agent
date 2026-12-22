import { SpanStatusCode, ROOT_CONTEXT, SpanKind, trace } from '@opentelemetry/api'
import { investigate } from '../src/pipeline'
import { parseHeaders, parseTraceparent, safeAttributes, Tracing, withSpan } from '../src/tracing'
import type { Alert, Env } from '../src/types'
import { jsonResponse, mockFetch, settings } from './helpers'
import { queriesFor } from '../src/evidence/newrelic'
// one NerdGraph call per evidence query
const QUERIES = Object.keys(queriesFor({ service: 's', error_message: '', severity: '', source: '' })).length

afterEach(() => vi.unstubAllGlobals())

const SECRET = 'user@example.com said password=hunter2'
const ALERT: Alert = { service: 'stashly-web', error_message: SECRET, severity: 'high', source: 'newrelic' }
const OTLP: Partial<Env> = { OTEL_EXPORTER_OTLP_ENDPOINT: 'https://otlp.test/', OTEL_EXPORTER_OTLP_HEADERS: 'api-key=abc%3D' }
interface OtlpSpan { name: string; traceId: string; spanId: string; parentSpanId?: string; status: { code?: number }; attributes: { key: string; value: Record<string, unknown> }[] }

async function traced(over: Partial<Env> = {}, geminiStatus = 200) {
  const exports: { headers: Record<string, string>; body: string }[] = []
  const answer = { summary: SECRET, root_cause: SECRET, confidence: 0.9, severity_score: 8, can_auto_resolve: false, suggested_action: SECRET, evidence_used: [] }
  mockFetch([
    ['otlp.test/v1/traces', (_u, i) => { exports.push({ headers: i.headers as Record<string, string>, body: new TextDecoder().decode(i.body as unknown as Uint8Array) }); return jsonResponse({}) }],
    ['api.eu.newrelic.com', () => jsonResponse({ data: { actor: { account: { nrql: { results: [{ message: SECRET }] } } } } })],
    ['api.github.com', () => jsonResponse([{ sha: 'abcdef1', commit: { author: { date: '2026-01-01' }, message: SECRET } }])],
    ['generativelanguage', () => (geminiStatus === 200 ? jsonResponse({ candidates: [{ content: { parts: [{ text: JSON.stringify(answer) }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 } }) : new Response('{}', { status: geminiStatus }))],
    ['atlassian', () => jsonResponse({ key: 'KAN-9' }, 201)],
  ])
  const result = await investigate(ALERT, settings({ ...OTLP, ...over }), {})
  const spans: OtlpSpan[] = exports.flatMap((e) => JSON.parse(e.body).resourceSpans[0].scopeSpans[0].spans)
  return { result, exports, spans }
}

describe('incident trace', () => {
  it('covers the whole lifecycle in one tree', async () => {
    const { result, exports, spans } = await traced()
    expect(exports).toHaveLength(1)
    expect(exports[0].headers['api-key']).toBe('abc=')
    expect(new Set(spans.map((s) => s.traceId))).toEqual(new Set([result.trace_id]))
    const by = (n: string) => spans.find((s) => s.name === n)!
    const root = by('incident.investigate')
    expect(root.parentSpanId).toBeFalsy()
    for (const n of ['evidence.newrelic', 'evidence.github', 'analysis', 'ticket.create']) expect(by(n).parentSpanId, n).toBe(root.spanId)
    expect(by('generate_content gemini-flash-lite-latest').parentSpanId).toBe(by('analysis').spanId)
    expect(by('POST jira').parentSpanId).toBe(by('ticket.create').spanId)
    // parallel collectors keep their own children
    expect(spans.filter((s) => s.name === 'POST newrelic' && s.parentSpanId === by('evidence.newrelic').spanId)).toHaveLength(QUERIES)
  })

  it('never exports alert text, evidence, prompts, answers or keys', async () => {
    const { exports } = await traced()
    for (const secret of ['hunter2', 'user@example.com', 'test-gemini', 'test-jira', 'test-nr']) expect(exports[0].body).not.toContain(secret)
  })

  it('drops attributes that are not allow-listed', () => {
    expect(safeAttributes({ 'ticket.key': 'K-1', prompt: 'x', 'incident.service': 'a\nb<script>' })).toEqual({ 'ticket.key': 'K-1', 'incident.service': 'a_b_script_' })
  })

  it('exports nothing without an endpoint but still returns a trace id', async () => {
    const { result, exports } = await traced({ OTEL_EXPORTER_OTLP_ENDPOINT: '' })
    expect(exports).toHaveLength(0)
    expect(result.trace_id).toMatch(/^[0-9a-f]{32}$/)
  })

  it('does not fail triage when the backend is down', async () => {
    const { result } = await traced({ OTEL_EXPORTER_OTLP_ENDPOINT: 'https://nowhere.test' }) // unmatched route: fetch throws
    expect(result.jira_issue_key).toBe('KAN-9')
  })
})

describe('sampling', () => {
  it('drops healthy traces at ratio 0 but keeps failed ones', async () => {
    expect((await traced({ OTEL_TRACES_SAMPLER_ARG: '0' })).exports).toHaveLength(0)
    const failed = await traced({ OTEL_TRACES_SAMPLER_ARG: '0' }, 503)
    expect(failed.exports).toHaveLength(1)
    const err = failed.spans.find((s) => s.name === 'analysis')!
    expect(err.status.code).toBe(SpanStatusCode.ERROR)
    expect(err.attributes).toContainEqual({ key: 'error.type', value: { stringValue: '503' } })
  })
  it('keeps roughly the configured share', () => {
    let kept = 0
    for (let i = 0; i < 2000; i++) {
      const t = new Tracing('1', 'test')
      t.start('x', {}, SpanKind.INTERNAL, ROOT_CONTEXT).end()
      if (t.shouldExport(0.25)) kept++
    }
    expect(kept / 2000).toBeGreaterThan(0.19)
    expect(kept / 2000).toBeLessThan(0.31)
  })
})

describe('context propagation', () => {
  it('continues a valid traceparent and ignores a malformed one', async () => {
    const s = settings()
    s.otel = parseTraceparent('00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01')
    await withSpan(s, 'child', {}, async () => {})
    expect(s.tracing.finished[0].spanContext().traceId).toBe('0af7651916cd43dd8448eb211c80319c')
    for (const bad of [null, '', 'x', '00-' + '0'.repeat(32) + '-b7ad6b7169203331-01']) expect(trace.getSpanContext(parseTraceparent(bad))).toBeUndefined()
  })
  it('parses OTLP header lists', () => {
    expect(parseHeaders('api-key=a%20b, x=1,junk')).toEqual({ 'api-key': 'a b', x: '1' })
  })
})
