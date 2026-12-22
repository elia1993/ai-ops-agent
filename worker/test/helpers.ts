import { settingsFrom } from '../src/config'
import type { Env } from '../src/types'

export const ENV: Env = {
  GEMINI_API_KEY: 'test-gemini',
  NEW_RELIC_USER_KEY: 'test-nr',
  NEW_RELIC_ACCOUNT_ID: '123',
  GITHUB_TOKEN: 'test-gh',
  JIRA_DOMAIN: 'x.atlassian.net',
  JIRA_EMAIL: 'ops@example.com',
  JIRA_API_TOKEN: 'test-jira',
  JIRA_PROJECT_KEY: 'KAN',
  ALLOW_UNAUTHENTICATED_WEBHOOKS: 'true',
}
export const settings = (over: Partial<Env> = {}) => settingsFrom({ ...ENV, ...over })

/** In-memory stand-in for a Cloudflare KV namespace. */
export function fakeKV(): KVNamespace {
  const store = new Map<string, string>()
  return {
    get: async (k: string) => store.get(k) ?? null,
    put: async (k: string, v: string) => void store.set(k, v),
    delete: async (k: string) => void store.delete(k),
  } as unknown as KVNamespace
}

type Handler = (url: string, init: RequestInit) => Response | Promise<Response>
/** Routes fetch() calls by URL substring; unmatched calls fail the test. */
export function mockFetch(routes: [string, Handler][]) {
  const calls: { url: string; init: RequestInit }[] = []
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input)
    calls.push({ url, init })
    const route = routes.find(([part]) => url.includes(part))
    if (!route) throw new Error(`unexpected fetch ${url}`)
    return route[1](url, init)
  })
  return calls
}
export const jsonResponse = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } })
