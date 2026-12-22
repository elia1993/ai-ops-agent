import * as github from '../src/evidence/github'
import * as newrelic from '../src/evidence/newrelic'
import type { Alert } from '../src/types'
import { jsonResponse, mockFetch, settings } from './helpers'
// one NerdGraph call per evidence query
const QUERIES = Object.keys(newrelic.queriesFor({ service: 's', error_message: '', severity: '', source: '' })).length

const ALERT: Alert = { service: 'stashly-web', error_message: 'AI failures', severity: 'critical', source: 'newrelic' }
afterEach(() => vi.unstubAllGlobals())

describe('New Relic evidence', () => {
  it('has evidence for alerts on info-level events: slow queries and job CPU', () => {
    const q = newrelic.queriesFor({ ...ALERT, service: 'stashly-alert-job' })
    expect(q['Database latency by collection (last 30 min)']).toMatch(/event IN \('db_query', 'db_slow_query', 'db_query_summary'\)/)
    expect(q['Job CPU and memory (last runs)']).toContain("event = 'job_resources'")
  })
  it('scopes every query to the service and quotes it (injection attempt)', () => {
    for (const q of Object.values(newrelic.queriesFor({ ...ALERT, service: "evil' OR 1=1" }))) {
      expect(q).toContain("`service.name` = 'evil\\' OR 1=1'")
      expect(q).toContain('SINCE')
    }
  })
  it('collects rows and keeps going when one query fails', async () => {
    let n = 0
    const calls = mockFetch([
      ['api.eu.newrelic.com', (_u, init) => {
        n++
        const nrql = JSON.parse(String(init.body)).variables.nrql as string
        if (nrql.includes('FACET event, kind')) return jsonResponse({ errors: [{ message: 'bad query' }] })
        return jsonResponse({ data: { actor: { account: { nrql: { results: nrql.includes("level = 'error'") ? [{ message: 'web ai_error', kind: 'timeout' }] : [] } } } } })
      }],
    ])
    const items = await newrelic.collect(ALERT, settings())
    expect(n).toBe(QUERIES)
    expect((calls[0].init.headers as Record<string, string>)['API-Key']).toBe('test-nr')
    expect(items.find((i) => i.title.startsWith('Error logs'))?.detail).toContain('kind=timeout')
    expect(items.some((i) => i.title.includes('query failed'))).toBe(true)
  })
  it('is skipped without keys', async () => {
    expect(await newrelic.collect(ALERT, settings({ NEW_RELIC_USER_KEY: '' }))).toEqual([])
  })
})

describe('GitHub evidence', () => {
  it('lists recent commits and the failed step', async () => {
    mockFetch([
      ['/commits', () => jsonResponse([{ sha: 'abcdef1234', commit: { author: { date: '2026-11-30T10:00:00Z' }, message: 'Fix AI hang\n\nbody' } }])],
      ['/jobs', () => jsonResponse({ jobs: [{ name: 'send', steps: [{ name: 'Run script', conclusion: 'failure' }] }] })],
    ])
    const items = await github.collect({ ...ALERT, github_run_id: '99' }, settings())
    expect(items[0].detail).toContain('abcdef1 ')
    expect(items[0].detail).toContain('Fix AI hang')
    expect(items[1].detail).toContain("step 'Run script'")
    expect(items[1].link).toMatch(/\/actions\/runs\/99$/)
  })
})
