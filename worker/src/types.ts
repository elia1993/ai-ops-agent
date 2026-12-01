/** Data shapes: what comes in, what we collect, what the AI returns. */

export interface Env {
  // AI analysis (Gemini REST API, free tier)
  GEMINI_API_KEY?: string
  GEMINI_MODEL?: string
  GEMINI_FALLBACK_MODEL?: string
  // Evidence: New Relic (User key, read-only NRQL)
  NEW_RELIC_USER_KEY?: string
  NEW_RELIC_ACCOUNT_ID?: string
  NEW_RELIC_GRAPHQL_URL?: string
  // The agent's own telemetry (License key, ingest only)
  NEW_RELIC_LICENSE_KEY?: string
  NEW_RELIC_LOG_URL?: string
  // Evidence + optional issues: GitHub
  GITHUB_TOKEN?: string
  GITHUB_ISSUES?: string
  // Escalation: Jira Cloud
  JIRA_DOMAIN?: string
  JIRA_EMAIL?: string
  JIRA_API_TOKEN?: string
  JIRA_PROJECT_KEY?: string
  JIRA_ISSUE_TYPE?: string
  // Inbound webhook shared secret (header X-Webhook-Token); empty = open
  WEBHOOK_TOKEN?: string
  // Guardrails
  AUTO_RESOLVE_MAX_SEVERITY?: string
  AUTO_RESOLVE_MIN_CONFIDENCE?: string
  DEDUP_MINUTES?: string
  // Cloudflare KV namespace used to drop re-fired incidents
  DEDUP?: KVNamespace
}

export interface Alert {
  service: string
  error_message: string
  severity: string
  source: string
  incident_id?: string
  condition_name?: string
  incident_url?: string
  started_at?: string
  github_run_id?: string
}

export interface EvidenceItem {
  source: 'newrelic' | 'github'
  title: string
  detail: string
  link?: string
}

export interface Analysis {
  summary: string
  root_cause: string
  confidence: number
  severity_score: number
  can_auto_resolve: boolean
  suggested_action: string
  evidence_used: string[]
  /** Gemini model that produced this analysis (set by the analyzer). */
  model?: string
}

export interface TriageResult {
  status: 'auto_resolved' | 'escalated' | 'duplicate'
  analysis?: Analysis
  evidence: EvidenceItem[]
  decision_reason: string
  jira_issue_key?: string
  github_issue_url?: string
  skipped: string[]
}
