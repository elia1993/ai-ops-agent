# Architecture

## Components

| Component | Where it runs | Role |
| --- | --- | --- |
| Stashly website | Cloudflare Pages | Sends anonymous events (AI latency/failures, JS errors, push sign-ups) to `/api/telemetry`. |
| Telemetry function | Cloudflare Pages Function | Allow-lists and cleans events, adds the New Relic key server-side, forwards to the Log API. |
| Expiry-alert job | GitHub Actions (4x/day) | Sends push reminders; reports one `alert_run_summary` per run and its errors; on failure calls the agent directly. |
| New Relic | SaaS, EU region | Stores the logs; evaluates alert conditions; sends incidents to the agent's webhook. |
| Grafana Cloud | SaaS | Dashboards over the same New Relic data (Infinity data source → NerdGraph). |
| AI Ops Agent | Cloud Run (`max-instances=1`) | Investigates alerts and escalates to Jira / GitHub. |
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
    A->>A: dedup by issueId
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
| Gemini error/timeout | Webhook returns 502; New Relic retries the notification; nothing is half-written. |
| Jira not configured | Result lists it in `skipped`; the decision is still logged and reported. |
| Same incident re-fired | Dedup returns `duplicate`. |
| Agent itself down | The job's "No run for 26 hours" style monitoring applies to the agent too via its `triage` telemetry; `/health` is smoke-tested on every deploy. |
| Telemetry sender failing | Swallowed by design: monitoring must never break the product. |

## Trade-offs

- **In-memory dedup** keeps the service simple; correct only with one instance (enforced with
  `--max-instances 1`). Scaling out → move it to Firestore/Redis.
- **Synchronous webhook**: simple and debuggable; a slow investigation (≈5-20 s) is fine for alert
  volumes here. At higher volume → accept the webhook, queue (Pub/Sub / Cloud Tasks), process async.
- **Logs as the telemetry type**: one ingestion path (Log API) for everything; NRQL can aggregate
  logs like metrics. At higher volume → send counters as metrics/events to cut cost.
