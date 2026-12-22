/**
 * Distributed tracing with the official OpenTelemetry SDK.
 *
 * One Tracing object lives for one request (or one Durable Object alarm):
 * a Worker isolate has no reliable "shutdown" hook, so nothing may be left in
 * a global batch. Spans are buffered and exported once, at the end.
 *
 * Parent/child links are explicit: withSpan() hands the callback a copy of
 * Settings whose `otel` context points at the new span. That works with
 * parallel evidence collectors and needs no AsyncLocalStorage/nodejs_compat.
 *
 * Trace ids are always created (they correlate logs, Jira and remediation);
 * spans only leave the Worker when OTEL_EXPORTER_OTLP_ENDPOINT is set.
 */
import { type Attributes, type Context, ROOT_CONTEXT, type Span, SpanKind, SpanStatusCode, TraceFlags, trace } from '@opentelemetry/api'
import { JsonTraceSerializer } from '@opentelemetry/otlp-transformer'
import { resourceFromAttributes } from '@opentelemetry/resources'
import { AlwaysOnSampler, type ReadableSpan, type SpanProcessor, TraceIdRatioBasedSampler, TracerProvider } from '@opentelemetry/sdk-trace'
import type { Settings } from './config'

/**
 * The only attribute keys that may be exported. An allow-list, not a
 * block-list: a new attribute stays inside the Worker until someone decides
 * it is safe. Never add free text (alert messages, evidence, prompts).
 */
export const ALLOWED_ATTRIBUTES = new Set([
  'http.request.method', 'http.response.status_code', 'server.address', 'peer.service', 'error.type',
  'gen_ai.operation.name', 'gen_ai.provider.name', 'gen_ai.request.model', 'gen_ai.usage.input_tokens', 'gen_ai.usage.output_tokens',
  'incident.service', 'incident.source', 'incident.reported_severity', 'incident.duplicate',
  'evidence.source', 'evidence.count', 'evidence.failed_count',
  'analysis.confidence', 'analysis.severity_score', 'analysis.degraded', 'triage.decision',
  'ticket.system', 'ticket.key',
  'remediation.action', 'remediation.risk', 'remediation.mode', 'remediation.plan_id', 'remediation.status',
])
/** Values that come from the caller are cut to an identifier-like shape. */
const clean = (v: string) => v.replace(/[^\w.:/@ -]/g, '_').slice(0, 100)

export function safeAttributes(a: Attributes): Attributes {
  return Object.fromEntries(
    Object.entries(a).filter(([k, v]) => ALLOWED_ATTRIBUTES.has(k) && v !== undefined).map(([k, v]) => [k, typeof v === 'string' ? clean(v) : v]),
  )
}

/** Class of an error, never its message: messages can quote payloads or URLs. */
export const errorType = (e: unknown): string => /HTTP (\d{3})/.exec(String(e))?.[1] ?? (e as Error)?.name ?? 'Error'

class Buffer implements SpanProcessor {
  readonly spans: ReadableSpan[] = []
  onStart(): void {}
  onEnd(span: ReadableSpan): void { this.spans.push(span) }
  async forceFlush(): Promise<void> {}
  async shutdown(): Promise<void> {}
}

/** W3C traceparent -> remote parent context; anything malformed starts a new trace. */
export function parseTraceparent(header: string | null | undefined): Context {
  const m = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/.exec(header ?? '')
  if (!m || /^0+$/.test(m[1]) || /^0+$/.test(m[2])) return ROOT_CONTEXT
  return trace.setSpanContext(ROOT_CONTEXT, { traceId: m[1], spanId: m[2], traceFlags: parseInt(m[3], 16) & 1, isRemote: true })
}

export class Tracing {
  private readonly buffer = new Buffer()
  private readonly tracer
  constructor(serviceVersion: string, environment: string) {
    this.tracer = new TracerProvider({
      // Record everything; what is exported is decided in flush(), when we know if the trace has an error.
      sampler: new AlwaysOnSampler(),
      resource: resourceFromAttributes({ 'service.name': 'ai-ops-agent', 'service.version': serviceVersion, 'deployment.environment.name': environment }),
      spanProcessors: [this.buffer],
      spanLimits: { attributeCountLimit: 32, eventCountLimit: 8 },
    }).getTracer('ai-ops-agent', serviceVersion)
  }

  start(name: string, attributes: Attributes, kind: SpanKind, parent: Context): Span {
    // Explicit Dates: inside Workers performance.now() only advances on I/O and has its own origin.
    return this.tracer.startSpan(name, { kind, attributes: safeAttributes(attributes), startTime: new Date() }, parent)
  }

  /** Head sampling by trace id, except that traces with an error are always kept. */
  shouldExport(ratio: number): boolean {
    const first = this.buffer.spans[0]
    if (!first) return false
    if (this.buffer.spans.some((s) => s.status.code === SpanStatusCode.ERROR)) return true
    return new TraceIdRatioBasedSampler(ratio).shouldSample(ROOT_CONTEXT, first.spanContext().traceId).decision !== 0
  }

  get finished(): readonly ReadableSpan[] { return this.buffer.spans }

  /** One OTLP/HTTP JSON request. A telemetry failure must never break triage. */
  async flush(s: Settings): Promise<void> {
    const keep = Boolean(s.otlp.endpoint) && this.shouldExport(s.otlp.sampleRatio)
    const spans = this.buffer.spans.splice(0)
    if (!keep) return
    try {
      const res = await fetch(`${s.otlp.endpoint.replace(/\/+$/, '')}/v1/traces`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...s.otlp.headers },
        body: JsonTraceSerializer.serializeRequest(spans),
        signal: AbortSignal.timeout(5_000),
      })
      if (!res.ok) console.warn(`trace export failed: HTTP ${res.status}`)
    } catch (e) {
      console.warn(`trace export failed: ${(e as Error).name}`)
    }
  }
}

/** Runs fn inside a child span. fn gets Settings scoped to that span, and the span. */
export async function withSpan<T>(
  s: Settings, name: string, attributes: Attributes, fn: (s: Settings, span: Span) => Promise<T>, kind: SpanKind = SpanKind.INTERNAL,
): Promise<T> {
  const span = s.tracing.start(name, attributes, kind, s.otel)
  try {
    return await fn({ ...s, otel: trace.setSpan(s.otel, span) }, span)
  } catch (e) {
    markError(span, e)
    throw e
  } finally {
    span.end(new Date())
  }
}

export function markError(span: Span, e: unknown): void {
  span.setAttributes(safeAttributes({ 'error.type': errorType(e) }))
  span.setStatus({ code: SpanStatusCode.ERROR })
}

export function setAttributes(span: Span, a: Attributes): void { span.setAttributes(safeAttributes(a)) }

export const spanIds = (s: Settings): { traceId: string; spanId: string } | undefined => trace.getSpanContext(s.otel)

export function traceparent(s: Settings): string | undefined {
  const c = trace.getSpanContext(s.otel)
  return c && `00-${c.traceId}-${c.spanId}-${(c.traceFlags & TraceFlags.SAMPLED).toString(16).padStart(2, '0')}`
}

/** "k=v,k2=v2" as in the OTEL_EXPORTER_OTLP_HEADERS spec (values may be percent-encoded). */
export function parseHeaders(raw: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const pair of raw.split(',')) {
    const i = pair.indexOf('=')
    if (i < 1) continue
    const value = pair.slice(i + 1).trim()
    try { out[pair.slice(0, i).trim()] = decodeURIComponent(value) } catch { out[pair.slice(0, i).trim()] = value }
  }
  return out
}
