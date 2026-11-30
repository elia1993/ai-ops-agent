# Architecture

## Components

| Component | Where it runs | Role |
| --- | --- | --- |
| Stashly website | Cloudflare Pages | Sends anonymous events (AI latency/failures, JS errors, push sign-ups) to `/api/telemetry`. |
| Telemetry function | Cloudflare Pages Function | Allow-lists and cleans events, adds the New Relic key server-side, forwards to the Log API. |
| Expiry-alert job | GitHub Actions (4x/day) | Sends push reminders; reports one `alert_run_summary` per run and its errors; on failure calls the agent directly. |
| New Relic | SaaS, EU region | Stores the logs; evaluates alert conditions; sends incidents to the agent's webhook. |
| Grafana Cloud | SaaS | Dashboards over the same New Relic data (Infinity data source → NerdGraph). |
| AI Ops Agent | Cloudflare Worker (free plan) + KV | Investigates alerts and escalates to Jira / GitHub. Answers webhooks with 202 and investigates in `ctx.waitUntil`. |
| Gemini | Google AI (free tier) | Produces the structured analysis. |
| Jira | Atlassian Cloud | Where humans pick up escalations. |

## Sequence: an AI failure spike on the website

```mermaid
sequenceDiagram
    participant U as User's browser
    participant F as /api/telemetry
    participant NR as New Relic
    participant A as AI Ops Agent
    participant G as Gemini
    participant GH as GitHub
    participant J as Jira

    U->>F: ai_error {feature: chat, kind: timeout}
    F->>NR: Log API (license key)
    NR->>NR: "[stashly-web] AI failures" > 5 in 10 min
    NR->>A: POST /webhook/newrelic (X-Webhook-Token)
    A-->>NR: 202 accepted (work continues in waitUntil)
    A->>A: dedup by issueId (KV)
    A->>NR: NRQL: error logs, counts by kind, AI latency
    A->>GH: last commits of stashly-web
    A->>G: alert + evidence, JSON schema
    G-->>A: root cause, confidence, severity, can_auto_resolve
    A->>A: policy guardrails
    A->>J: issue with root cause + evidence
    A->>NR: triage {status, confidence, triage_seconds}
```

## Failure modes and how they are handled

| Failure | Handling |
| --- | --- |
| New Relic or GitHub unreachable | That evidence item is marked "query failed"; the investigation continues with what's left. |
| Gemini error/timeout | The background investigation logs the failure (Workers observability); with `?wait=1` the caller gets a 502. Nothing is half-written. |
| Jira not configured | Result lists it in `skipped`; the decision is still logged and reported. |
| Same incident re-fired | Dedup returns `duplicate`. |
| Agent itself down | Its `triage` telemetry stops (visible on the dashboard); `/health` is smoke-tested on every deploy; `wrangler rollback` restores the previous version. |
| Telemetry sender failing | Swallowed by design: monitoring must never break the product. |

## Trade-offs

- **Cloudflare Workers instead of a server**: free with no card, no cold starts, and close to the
  website. Costs: the code is TypeScript (the agent was Python on Cloud Run in v2) and each request
  has CPU-time limits; the agent mostly waits on network calls, which don't count.
- **202 + waitUntil**: New Relic gets an answer in milliseconds and never times out waiting for
  Gemini; the result is in the agent's logs, telemetry and the Jira ticket. `?wait=1` returns it
  inline for demos.
- **KV dedup** survives restarts and works across the edge; it's eventually consistent, so a
  Durable Object would be needed for strict once-only.
- **Logs as the telemetry type**: one ingestion path (Log API) for everything; NRQL can aggregate
  logs like metrics. At higher volume → send counters as metrics/events to cut cost.
