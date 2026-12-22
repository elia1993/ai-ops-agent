/**
 * Settings come from Worker vars and secrets (never from the repo). Every
 * integration is optional: when its settings are missing, the agent skips it
 * and says so in the result.
 */
import { type Context, ROOT_CONTEXT } from '@opentelemetry/api'
import type { DependencyCall } from './net'
import { parseHeaders, Tracing } from './tracing'
import type { Env } from './types'

export const VERSION = '3.1.0'

export type RemediationMode = 'off' | 'dry_run' | 'live'

export interface Settings {
  /** Outbound calls made while handling this request (filled by timedFetch). */
  calls: DependencyCall[]
  /** This request's spans, and the context new spans are children of. */
  tracing: Tracing
  otel: Context
  /** Epoch ms after which no new outside call should still be running. */
  deadline: number
  otlp: { endpoint: string; headers: Record<string, string>; sampleRatio: number }
  geminiUrl: string
  githubUrl: string
  cloudflareUrl: string
  remediation: { mode: RemediationMode; autoLowRisk: boolean; approvalToken: string; githubToken: string; cloudflareToken: string; cloudflareAccountId: string }
  allowUnauthenticated: boolean
  geminiKey: string
  geminiModel: string
  geminiFallbackModel: string
  nrUserKey: string
  nrAccountId: string
  nrGraphqlUrl: string
  nrLicenseKey: string
  nrLogUrl: string
  githubToken: string
  githubIssues: boolean
  jira: { domain: string; email: string; token: string; project: string; issueType: string }
  webhookToken: string
  maxAutoSeverity: number
  minAutoConfidence: number
  dedupMinutes: number
}

/** Unknown values mean "off": a typo must never switch remediation on. */
const remediationMode = (v: string | undefined): RemediationMode => (v === 'live' || v === 'dry_run' ? v : 'off')

const ratio = (v: string | undefined): number => {
  const n = Number(v ?? 1)
  return v === '' || !Number.isFinite(n) ? 1 : Math.min(1, Math.max(0, n))
}

export function settingsFrom(env: Env, budgetMs = 60_000): Settings {
  return {
    calls: [],
    tracing: new Tracing(VERSION, env.ENVIRONMENT || 'production'),
    otel: ROOT_CONTEXT,
    deadline: Date.now() + budgetMs,
    otlp: {
      endpoint: env.OTEL_EXPORTER_OTLP_ENDPOINT ?? '',
      headers: parseHeaders(env.OTEL_EXPORTER_OTLP_HEADERS ?? ''),
      sampleRatio: ratio(env.OTEL_TRACES_SAMPLER_ARG),
    },
    geminiUrl: env.GEMINI_API_URL || 'https://generativelanguage.googleapis.com',
    githubUrl: env.GITHUB_API_URL || 'https://api.github.com',
    cloudflareUrl: env.CLOUDFLARE_API_URL || 'https://api.cloudflare.com/client/v4',
    remediation: {
      mode: remediationMode(env.REMEDIATION_MODE),
      autoLowRisk: env.REMEDIATION_AUTO_APPROVE_LOW_RISK === 'true',
      approvalToken: (env.APPROVAL_TOKEN ?? '').trim(),
      githubToken: (env.REMEDIATION_GITHUB_TOKEN ?? '').trim(),
      cloudflareToken: (env.REMEDIATION_CLOUDFLARE_TOKEN ?? '').trim(),
      cloudflareAccountId: (env.CLOUDFLARE_ACCOUNT_ID ?? '').trim(),
    },
    allowUnauthenticated: env.ALLOW_UNAUTHENTICATED_WEBHOOKS === 'true',
    geminiKey: (env.GEMINI_API_KEY ?? '').trim(),
    geminiModel: env.GEMINI_MODEL || 'gemini-flash-lite-latest',
    geminiFallbackModel: env.GEMINI_FALLBACK_MODEL || 'gemini-flash-latest',
    nrUserKey: (env.NEW_RELIC_USER_KEY ?? '').trim(),
    nrAccountId: env.NEW_RELIC_ACCOUNT_ID ?? '',
    nrGraphqlUrl: env.NEW_RELIC_GRAPHQL_URL || 'https://api.eu.newrelic.com/graphql',
    nrLicenseKey: (env.NEW_RELIC_LICENSE_KEY ?? '').trim(),
    nrLogUrl: env.NEW_RELIC_LOG_URL || 'https://log-api.eu.newrelic.com/log/v1',
    githubToken: (env.GITHUB_TOKEN ?? '').trim(),
    githubIssues: (env.GITHUB_ISSUES ?? '').toLowerCase() === 'true',
    jira: {
      domain: env.JIRA_DOMAIN ?? '',
      email: (env.JIRA_EMAIL ?? '').trim(),
      token: (env.JIRA_API_TOKEN ?? '').trim(),
      project: env.JIRA_PROJECT_KEY ?? '',
      issueType: env.JIRA_ISSUE_TYPE || 'Task',
    },
    webhookToken: (env.WEBHOOK_TOKEN ?? '').trim(),
    maxAutoSeverity: Number(env.AUTO_RESOLVE_MAX_SEVERITY ?? 3),
    minAutoConfidence: Number(env.AUTO_RESOLVE_MIN_CONFIDENCE ?? 0.8),
    dedupMinutes: Number(env.DEDUP_MINUTES ?? 60),
  }
}

/** Which GitHub repo holds the code for each monitored service. */
export const SERVICE_REPOS: Record<string, string> = {
  'stashly-alert-job': 'elia1993/stashly-android',
  'stashly-android-notifications': 'elia1993/stashly-android',
  'stashly-android': 'elia1993/stashly-android',
  'stashly-web': 'elia1993/stashly-web',
  'ai-ops-agent': 'elia1993/ai-ops-agent',
}

export function dedupKey(alert: { incident_id?: string; service: string; condition_name?: string; error_message: string }): string {
  return alert.incident_id || `${alert.service}|${alert.condition_name || alert.error_message.slice(0, 120)}`
}
