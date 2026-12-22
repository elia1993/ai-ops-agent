# Observability

| Signal | Answers | Where |
| --- | --- | --- |
| Logs (existing) | What happened, how often, alert conditions | New Relic, `worker/src/telemetry.ts` |
| Traces (new) | Where the time went in *this* incident, and what failed | Any OTLP backend, `worker/src/tracing.ts` |
| Dashboards (existing) | Trends | New Relic, Grafana |

## What one trace looks like

```mermaid
flowchart TD
    R["incident.investigate"] --> E1["evidence.newrelic"]
    R --> E2["evidence.github"]
    R --> AN["analysis"]
    R --> RP["remediation.propose"]
    R --> T["ticket.create"]
    E1 --> N1["POST newrelic ×6"]
    E2 --> H1["GET github"]
    AN --> M1["generate_content (model)"] --> C1["POST gemini"]
    RP --> PC["GET github (precheck)"]
    T --> JC["POST jira"]
    R --> RE["remediation.execute<br/>later, after approval"]
    R --> RV["remediation.verify<br/>later, from an alarm"]
```

Approval can come an hour later, in another process. The plan stores the W3C `traceparent`, so those
spans still join the same trace.

## Turn it on

Straight to New Relic:

```bash
cd worker
# wrangler.toml:  OTEL_EXPORTER_OTLP_ENDPOINT = "https://otlp.eu01.nr-data.net"
npx wrangler secret put OTEL_EXPORTER_OTLP_HEADERS     # api-key=<license key>
```

Through a collector: use its URL, and `Authorization=Bearer%20<INGEST_TOKEN>` as the header.

**Status:** export is tested against a real collector and Jaeger in CI. Sending to New Relic itself
has not been tried.

| Setting | Default | Meaning |
| --- | --- | --- |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | empty | Empty = nothing leaves the Worker |
| `OTEL_EXPORTER_OTLP_HEADERS` | – | `key=value,key2=value2`, secret |
| `OTEL_TRACES_SAMPLER_ARG` | `1` | Share of healthy traces to keep, 0 to 1 |

## Sampling

At a few incidents a day, keep everything. If volume grows, lower the ratio. **Traces with an error are
always kept.** That works because the agent buffers one incident's spans and decides at the end. The
ratio is computed from the trace id, so later remediation spans normally get the same decision. If only
one part failed at a low ratio, you can see a partial trace.

## Correlation

One trace id appears in the webhook result (`trace_id`), the Jira ticket, the console lines, New Relic
logs (`trace.id`, `span.id`) and every span. In New Relic:

```sql
SELECT * FROM Log WHERE `trace.id` = '<id from the ticket>'
SELECT count(*) FROM Log WHERE `service.name` = 'ai-ops-agent' AND event = 'triage' FACET status SINCE 7 days ago
SELECT percentage(count(*), WHERE degraded IS TRUE) FROM Log WHERE event = 'triage' SINCE 7 days ago
```

`status = 'failed'` and `degraded` are new in 3.1. Consider an alert condition on each.

## Privacy

Alert text, evidence, prompts, answers and tokens never go into spans:

1. An **allow-list** of attribute keys in the agent. A new attribute is dropped until someone adds it.
2. Errors are recorded as a type or HTTP code, never as a message.
3. The collector repeats the allow-list and masks e-mail addresses and bearer tokens. A test keeps the
   two lists equal.

`traceparent` is not sent to Gemini, GitHub or Jira: they would not continue our trace.

## The telemetry pipeline, audited end to end (22 Dec 2026)

Every link below was checked against the source code of all three repositories, not against the docs.

```mermaid
flowchart LR
    W["stashly-web<br/>src/lib/telemetry.ts"] -->|"POST /api/telemetry"| F
    A["stashly-android<br/>telemetry_service.dart"] -->|"POST /api/telemetry<br/>source: android"| F
    F["Pages Function<br/>functions/api/telemetry.ts<br/>allow-list, sets service.name"] -->|"Log API (EU)"| NR[("New Relic Logs")]
    J["stashly-alert-job<br/>send_notification.py<br/>GitHub Actions cron"] -->|"Log API (EU)"| NR
    NR --> C["12 conditions<br/>conditions.json"] --> WF["workflow<br/>ACTIVATED only"] -->|"X-Webhook-Token"| AG["AI Ops Agent<br/>/webhook/newrelic"]
    J -->|"on failure: /webhook"| AG
```

### Who sends what

| Service | Sent by | Events |
| --- | --- | --- |
| `stashly-web` | browser → Pages Function | `page_view`, `ai_reply`, `ai_error`, `js_error`, `db_query`, `db_error`, `db_cache_hit`, `dependency`, `dependency_error`, `push_enabled`, `push_error`, `routine_built`, `declutter_run` |
| `stashly-android` | app → the same Pages Function (`source: android`) | `db_error`, `app_error`, and since this audit `ai_reply`, `ai_error` |
| `stashly-alert-job` | Python, straight to the Log API | `alert_run_summary`, `alert_job_error`, `db_query_summary`, `db_slow_query`, `db_error`, `dependency_summary`, `dependency_error`, `job_resources` |
| `ai-ops-agent` | the Worker | `triage`, `remediation`, `dependency`, `dependency_error` (not Stashly telemetry) |

The alert job lives in the **stashly-android** repository (`send_notification.py`,
`observability/`, `.github/workflows/notifications.yml`).

### Every condition against its producer

| Condition | Event and attribute | Produced by | Can it fire? |
| --- | --- | --- | --- |
| `[stashly-web] AI failures` | `ai_error` | `src/lib/ai.ts`, `src/lib/skincare.ts` | Yes. Counts drills too (by design: the KAN-13 drill) |
| `[stashly-web] AI slow` | `ai_reply.fallback` | same | Yes. Few answers per 30 min, so one slow answer out of one is 100 % |
| `[stashly-web] JavaScript errors spike` | `js_error` | `installErrorTracking()` (error + unhandledrejection) | Yes |
| `[stashly-web] Database errors` | `db_error` | `src/lib/db.ts` wrappers | Yes |
| `[stashly-web] Slow database queries` | `db_query.ms` | `src/lib/db.ts` | Yes. p95 of a small sample is noisy |
| `[stashly-web] Outside services failing` | `dependency_error` | `timedFetch()`: Cloudinary, Open Food Facts | Yes |
| `[stashly-android] Database errors` | `db_error` | **before:** one screen (location deletion) only. **Now:** also every uncaught Firestore exception | Yes, wider coverage now |
| `[stashly-android] App errors spike` | `app_error` | `FlutterError.onError`, `PlatformDispatcher.onError` | Yes |
| `[stashly-alert-job] Push send failures` | `alert_run_summary.send_failures` | `send_notification.py` | Yes |
| `[stashly-alert-job] High CPU or memory` | `job_resources.cpu_pct` | `observability/perf.py` | Yes, **CPU only**: the name says "or memory", the query does not. Rename together with the Terraform adoption, so the live condition is not duplicated |
| `[stashly-alert-job] Database errors` | `db_error` | `perf.records()` | Yes. **Before:** a crash lost them. **Now:** sent by the crash handler |
| `[stashly-alert-job] No run for 26 hours` | no `alert_run_summary` | loss of signal (`expiration` 93 600 s) | Yes, and it should have: see below |

The threshold part of the last rule (`count < 1`) never evaluates on its own: New Relic does not
evaluate windows without data unless a fill option is set, and none is. Only loss of signal opens it,
which is the intent.

### Problems found and fixed

| Problem | Effect | Fix |
| --- | --- | --- |
| Pages Function ignored New Relic's HTTP answer | A 4xx/5xx/timeout lost a batch with no trace anywhere | One retry on 429/5xx/no answer, status logged to Cloudflare |
| Senders could set `service.name`, `event`, `level` as attributes | Anyone could label events as another service and fire its alerts | Those keys are set only by the function |
| Error messages could carry Firestore ids, uids, push tokens | Pseudonymous ids in New Relic | 20+ id characters with a digit → `<id>` (web function and alert job) |
| Android ignored the HTTP status, never retried, lost the queue on kill | Silent gaps exactly when the network is bad | Status checked, one retry per event, flush when backgrounded, queue capped at 200 |
| Android reported Firestore errors from one screen | The "Database errors" rule missed almost all of the app | Uncaught Firestore exceptions → `db_error` |
| Android reported nothing about Gemini | No AI signal from the app | `ai_reply` / `ai_error`, same names and kinds as the website |
| Alert job sent nothing when it crashed | No `db_error`, no reason, only "no run" a day later | Crash handler sends measurements + `alert_job_error` (stage `fatal`) |
| Agent evidence missed slow-query and CPU alerts | Those fire on info-level events, which "Error logs" never shows | Two more queries: database latency by collection, job CPU and memory |
| Agent accepted a New Relic payload without a condition | Gemini call and a ticket for service `unknown` | 400 unless `conditionName` or `title` is present |

### Found, not fixed: GitHub does not keep the job's schedule

The job is scheduled 4 times a day. Over 41.8 days (Nov–Dec 2026) GitHub started it
**1.4 times a day**, hours late, and **4 times left more than 26 hours between runs (up to 54 h)**,
so users went two days without expiry reminders. GitHub documents that scheduled workflows may be
delayed or dropped under load. The loss-of-signal rule is the right detector. The fix is a reliable
trigger: a Cloudflare Cron Trigger (free) calling `workflow_dispatch`. It changes production, so it
waits for a decision.

### What is verified, and how

| Claim | Level |
| --- | --- |
| Every event name and attribute a condition uses is produced | Read in source, all three repos |
| Function allow-list, reserved keys, id scrubbing, retry | Unit tested (stashly-web) |
| Android retry, queue cap, Firestore mapping, AI events | Unit tested (`flutter test`) |
| Alert job retry, scrubbing, crash report | Unit tested (Python) |
| Agent payload checks, evidence queries | Unit tested, Workers-runtime integration test |
| Job schedule gaps | Measured from GitHub's run history |
| Events arrive in New Relic; conditions are live and wired to the agent | **Not verified in this audit**: no New Relic key was available. Earlier evidence: the KAN-13 drill |
| NRQL accepted by New Relic | **Not verified**: needs a New Relic key (`terraform plan` does not run NRQL) |
