/**
 * AI analysis with Gemini (REST, no SDK). The model gets the alert plus every
 * evidence item and must answer in a fixed JSON schema (responseSchema); the
 * answer is validated and clamped before the agent acts on it.
 */
import type { Settings } from './config'
import type { Alert, Analysis, EvidenceItem } from './types'
import { timedFetch } from './net'

export const SYSTEM =
  'You are an SRE investigating a production alert for Stashly, a household inventory app ' +
  '(Flutter Android app, React website on Cloudflare, Firebase, a scheduled GitHub Actions job that sends ' +
  'expiry push notifications, Gemini AI features). Use ONLY the evidence provided; if it is insufficient, ' +
  'say so and lower your confidence. Name the evidence you relied on. Be conservative: set can_auto_resolve=true ' +
  'only for clearly transient, self-healing issues with no user impact. Anything involving data loss, security, ' +
  'repeated failures or user-facing outages must not be auto-resolved.'

const SCHEMA = {
  type: 'OBJECT',
  properties: {
    summary: { type: 'STRING' },
    root_cause: { type: 'STRING' },
    confidence: { type: 'NUMBER' },
    severity_score: { type: 'INTEGER' },
    can_auto_resolve: { type: 'BOOLEAN' },
    suggested_action: { type: 'STRING' },
    evidence_used: { type: 'ARRAY', items: { type: 'STRING' } },
  },
  required: ['summary', 'root_cause', 'confidence', 'severity_score', 'can_auto_resolve', 'suggested_action'],
}

export function buildPrompt(alert: Alert, evidence: EvidenceItem[]): string {
  return [
    'ALERT',
    `service: ${alert.service}`,
    `source: ${alert.source}`,
    `reported severity: ${alert.severity}`,
    `condition: ${alert.condition_name ?? '-'}`,
    `started: ${alert.started_at ?? '-'}`,
    `message:\n${alert.error_message.slice(0, 3000)}`,
    '',
    evidence.length ? 'EVIDENCE' : 'EVIDENCE: none could be collected',
    ...evidence.map((e) => `--- [${e.source}] ${e.title}\n${e.detail}`),
  ].join('\n')
}

const clamp = (n: number, lo: number, hi: number) => Math.min(Math.max(n, lo), hi)

/** Validates the model's JSON (never trust it blindly). */
export function toAnalysis(raw: unknown): Analysis {
  const d = raw as Record<string, unknown>
  for (const k of ['summary', 'root_cause', 'suggested_action']) if (typeof d?.[k] !== 'string') throw new Error(`AI answer missing ${k}`)
  if (typeof d.can_auto_resolve !== 'boolean') throw new Error('AI answer missing can_auto_resolve')
  return {
    summary: d.summary as string,
    root_cause: d.root_cause as string,
    suggested_action: d.suggested_action as string,
    can_auto_resolve: d.can_auto_resolve,
    confidence: clamp(Number(d.confidence) || 0, 0, 1),
    severity_score: clamp(Math.round(Number(d.severity_score) || 5), 1, 10),
    evidence_used: Array.isArray(d.evidence_used) ? (d.evidence_used as unknown[]).map(String) : [],
  }
}

/** Per-model time limit: a hung model must never freeze an investigation. */
export const CALL_TIMEOUT_MS = 25_000

/** Worth trying the next model: overloaded (503), rate limited (429), 5xx, or a hang. */
export const retryable = (e: unknown) => /HTTP (429|5\d\d)|timed out|TimeoutError|aborted/i.test(String(e))

async function callModel(model: string, alert: Alert, evidence: EvidenceItem[], s: Settings): Promise<Analysis> {
  const r = await timedFetch(s, 'gemini', `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: 'POST',
    headers: { 'x-goog-api-key': s.geminiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: SYSTEM }] },
      contents: [{ role: 'user', parts: [{ text: buildPrompt(alert, evidence) }] }],
      generationConfig: { responseMimeType: 'application/json', responseSchema: SCHEMA, temperature: 0.2 },
    }),
    signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
  })
  if (!r.ok) throw new Error(`Gemini ${model} HTTP ${r.status}`)
  const body = (await r.json()) as { candidates?: { content: { parts: { text: string }[] } }[] }
  const text = body.candidates?.[0]?.content.parts[0]?.text
  if (!text) throw new Error(`Gemini ${model} returned no answer`)
  return toAnalysis(JSON.parse(text))
}

/**
 * Tries the fast model first, then the fallback. Measured on this key:
 * gemini-flash-lite-latest answers in < 1 s, gemini-flash-latest returned
 * 503 "high demand" after 11 s or hung with no answer.
 */
export async function analyze(alert: Alert, evidence: EvidenceItem[], s: Settings): Promise<Analysis> {
  if (!s.geminiKey) throw new Error('GEMINI_API_KEY is not set')
  let last: unknown
  for (const model of [s.geminiModel, s.geminiFallbackModel].filter((m, i, a) => m && a.indexOf(m) === i)) {
    try {
      return await callModel(model, alert, evidence, s)
    } catch (e) {
      last = e
      if (!retryable(e)) break
    }
  }
  throw last
}
