/**
 * Settings come from Worker vars and secrets (never from the repo). Every
 * integration is optional: when its settings are missing, the agent skips it
 * and says so in the result.
 */
import type { Env } from './types'

import type { DependencyCall } from './net'

export interface Settings {
  /** Outbound calls made while handling this request (filled by timedFetch). */
  calls: DependencyCall[]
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

export function settingsFrom(env: Env): Settings {
  return {
    calls: [],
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
