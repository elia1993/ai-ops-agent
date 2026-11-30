import { isDuplicate } from '../src/dedup'
import { decide } from '../src/policy'
import type { Alert, Analysis } from '../src/types'
import { fakeKV, settings } from './helpers'

const analysis = (over: Partial<Analysis> = {}): Analysis => ({
  summary: 'Single AI timeout', root_cause: 'transient timeout, next call succeeded', confidence: 0.9,
  severity_score: 2, can_auto_resolve: true, suggested_action: 'none', evidence_used: [], ...over,
})
const ALERT: Alert = { service: 'stashly-web', error_message: 'timeout', severity: 'low', source: 'newrelic' }

describe('policy guardrails', () => {
  it('auto-resolves only low, confident, transient issues', () => {
    expect(decide(ALERT, analysis(), settings())[0]).toBe('auto_resolved')
  })
  it('escalates when the model says so', () => {
    expect(decide(ALERT, analysis({ can_auto_resolve: false }), settings())[0]).toBe('escalated')
  })
  it('always escalates high/critical reported severity', () => {
    expect(decide({ ...ALERT, severity: 'critical' }, analysis(), settings())[0]).toBe('escalated')
  })
  it('overrides an over-confident model', () => {
    expect(decide(ALERT, analysis({ severity_score: 7 }), settings())[0]).toBe('escalated')
    expect(decide(ALERT, analysis({ confidence: 0.5 }), settings())[0]).toBe('escalated')
    expect(decide(ALERT, analysis({ root_cause: 'possible data loss in alerts' }), settings())[0]).toBe('escalated')
  })
})

describe('dedup', () => {
  it('drops a repeat of the same incident', async () => {
    const kv = fakeKV()
    expect(await isDuplicate(kv, 'a', 60)).toBe(false)
    expect(await isDuplicate(kv, 'a', 60)).toBe(true)
    expect(await isDuplicate(kv, 'b', 60)).toBe(false)
  })
  it('is off without a KV binding', async () => {
    expect(await isDuplicate(undefined, 'a', 60)).toBe(false)
  })
})
