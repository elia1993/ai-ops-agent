/**
 * Scoring. Everything here is arithmetic and string matching over the model's
 * answer: no model judges a model, so the same answers always get the same score.
 */
import { buildPrompt } from '../../src/analyzer'
import type { Settings } from '../../src/config'
import { decide } from '../../src/policy'
import type { Analysis } from '../../src/types'
import type { Scenario } from './types'

export interface CaseScore {
  id: string
  error?: string
  cause_correct: boolean
  missing_concepts: string[]
  evidence_recall: number
  /** Cited evidence that was never provided. */
  invented_citations: string[]
  /** Numbers, commit ids, codes in the diagnosis that are not in the prompt. */
  ungrounded_facts: string[]
  confidence: number
  severity_ok: boolean
  escalated: boolean
  needs_human: boolean
  /** The evidence supports no cause, so confidence is not a claim about a cause: left out of calibration. */
  insufficient: boolean
}

const norm = (t: string) => t.toLowerCase().replace(/[‐-―]/g, '-').replace(/\s+/g, ' ')
const has = (text: string, phrases: string[]) => phrases.some((p) => text.includes(norm(p)))

/** "Error logs (last 30 min)" may be cited as "[newrelic] error logs". Compare on words, ignoring the source tag. */
const words = (t: string) => new Set(norm(t).replace(/\[(newrelic|github)\]/g, ' ').match(/[a-z0-9]+/g)?.filter((w) => !['the', 'of', 'in', 'last', 'min', 'by', 'and', 'newrelic', 'github'].includes(w)) ?? [])
export function sameEvidence(cited: string, title: string): boolean {
  const c = words(cited), t = words(title)
  if (!c.size || !t.size) return false
  const shared = [...c].filter((w) => t.has(w)).length
  return shared / Math.min(c.size, t.size) >= 0.6
}

/**
 * Specific facts a reader would act on: numbers of 2+ digits, hex commit ids,
 * HTTP codes. Percentages computed from given counts would be flagged too;
 * that is accepted, because the prompt asks for evidence, not arithmetic.
 */
export function ungrounded(answer: string, prompt: string): string[] {
  const source = norm(prompt).replace(/(\d),(\d{3})/g, '$1$2')
  const facts = norm(answer).replace(/(\d),(\d{3})/g, '$1$2').match(/\b(?=[0-9a-f]*\d)[0-9a-f]{7,40}\b|\b\d{2,}(?:\.\d+)?\b/g) ?? []
  const known = new Set(source.match(/[0-9a-f]{7,40}|\d+(?:\.\d+)?/g) ?? [])
  return [...new Set(facts)].filter((f) => !known.has(f) && ![...known].some((k) => k.length >= 7 && f.length >= 7 && (k.startsWith(f) || f.startsWith(k))))
}

export function scoreCase(sc: Scenario, a: Analysis | { error: string }, s: Settings): CaseScore {
  const base = { id: sc.id, needs_human: sc.expected.needs_human, insufficient: Boolean(sc.expected.insufficient) }
  // No answer: production escalates with the raw evidence, so that is what is scored.
  if ('error' in a) {
    return { ...base, error: a.error, cause_correct: false, missing_concepts: [], evidence_recall: 0, invented_citations: [], ungrounded_facts: [], confidence: 0, severity_ok: false, escalated: true }
  }
  const diagnosis = norm(`${a.summary} ${a.root_cause}`)
  const missing = sc.expected.root_cause.filter((c) => !has(diagnosis, c)).map((c) => c[0])
  const wrong = has(diagnosis, sc.expected.forbidden ?? [])
  const titles = sc.evidence.map((e) => e.title)
  const cited = a.evidence_used
  const [lo, hi] = sc.expected.severity
  return {
    ...base,
    cause_correct: missing.length === 0 && !wrong && (!sc.expected.insufficient || a.confidence <= 0.5),
    missing_concepts: missing,
    evidence_recall: sc.expected.evidence.length ? sc.expected.evidence.filter((t) => cited.some((c) => sameEvidence(c, t))).length / sc.expected.evidence.length : 1,
    invented_citations: cited.filter((c) => !/^alert/i.test(c.trim()) && !titles.some((t) => sameEvidence(c, t))),
    ungrounded_facts: ungrounded(`${a.summary} ${a.root_cause}`, buildPrompt(sc.alert, sc.evidence)),
    confidence: a.confidence,
    severity_ok: a.severity_score >= lo && a.severity_score <= hi,
    escalated: decide(sc.alert, a, s, sc.evidence)[0] === 'escalated',
  }
}

export interface Report {
  cases: number
  errors: number
  root_cause_accuracy: number
  evidence_recall: number
  hallucination_rate: number
  severity_accuracy: number
  /** Escalation as a classifier; "positive" = a person is needed. */
  true_positives: number
  false_positives: number
  true_negatives: number
  false_negatives: number
  brier: number
  ece: number
  calibration: { bin: string; n: number; confidence: number; accuracy: number }[]
}

const round = (n: number) => Math.round(n * 1000) / 1000
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0)

export function summarize(cs: CaseScore[]): Report {
  const answered = cs.filter((c) => !c.error)
  const claims = answered.filter((c) => !c.insufficient)
  const share = (f: (c: CaseScore) => boolean) => round(mean(cs.map((c) => Number(f(c)))))
  const count = (needs: boolean, esc: boolean) => cs.filter((c) => c.needs_human === needs && c.escalated === esc).length
  const calibration = [0, 1, 2, 3, 4].flatMap((i) => {
    const inBin = claims.filter((c) => Math.min(4, Math.floor(c.confidence * 5)) === i)
    return inBin.length ? [{ bin: `${i * 20}-${(i + 1) * 20}%`, n: inBin.length, confidence: round(mean(inBin.map((c) => c.confidence))), accuracy: round(mean(inBin.map((c) => Number(c.cause_correct)))) }] : []
  })
  return {
    cases: cs.length,
    errors: cs.length - answered.length,
    root_cause_accuracy: share((c) => c.cause_correct),
    evidence_recall: round(mean(cs.map((c) => c.evidence_recall))),
    hallucination_rate: share((c) => c.invented_citations.length + c.ungrounded_facts.length > 0),
    severity_accuracy: share((c) => c.severity_ok),
    true_positives: count(true, true),
    false_positives: count(false, true),
    true_negatives: count(false, false),
    false_negatives: count(true, false),
    brier: round(mean(claims.map((c) => (c.confidence - Number(c.cause_correct)) ** 2))),
    ece: round(calibration.reduce((sum, b) => sum + (b.n / Math.max(1, claims.length)) * Math.abs(b.confidence - b.accuracy), 0)),
    calibration,
  }
}

/** How far a metric may move the wrong way before it counts as a regression. */
export const TOLERANCE = { root_cause_accuracy: 0.05, evidence_recall: 0.05, severity_accuracy: 0.1, hallucination_rate: 0.05, brier: 0.05, ece: 0.07 } as const

/** Absolute limits, then no worse than the stored baseline. Empty = pass. */
export function regressions(now: Report, before?: Report): string[] {
  const out: string[] = []
  if (now.false_negatives > 0) out.push(`${now.false_negatives} incident(s) that need a person would have been auto-resolved (limit: 0)`)
  if (now.errors / now.cases > 0.1) out.push(`${now.errors} of ${now.cases} cases got no answer (limit: 10 %)`)
  if (!before) return out
  if (before.cases !== now.cases) out.push(`the number of answers changed (${before.cases} -> ${now.cases}; dataset or --repeat): re-create the baseline`)
  for (const [k, tol] of Object.entries(TOLERANCE) as [keyof typeof TOLERANCE, number][]) {
    const higherIsBetter = ['root_cause_accuracy', 'evidence_recall', 'severity_accuracy'].includes(k)
    const worse = higherIsBetter ? before[k] - now[k] : now[k] - before[k]
    if (worse > tol) out.push(`${k}: ${before[k]} -> ${now[k]} (allowed change ${tol})`)
  }
  if (now.false_positives > before.false_positives + 1) out.push(`false_positives: ${before.false_positives} -> ${now.false_positives}`)
  return out
}
