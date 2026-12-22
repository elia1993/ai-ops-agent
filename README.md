# Stashly Production Observability & AI Incident Response

End-to-end **monitoring, alerting and automated incident triage** for
**[Stashly](https://stashly-web.pages.dev)**, a live product with real users: an Android app,
a React website, Firebase/Firestore, a scheduled push-notification job and Gemini-powered AI
features.

I instrumented every part of it, defined **SLO-style alerts and dashboards as code** in New
Relic, and built an **AI Ops Agent** that investigates each alert like an on-call engineer:
it pulls the relevant logs and recent commits, asks Gemini for a root cause, lets code (not the
model) decide what happens, and opens a Jira ticket with all the evidence, usually within a minute.

![CI](https://github.com/elia1993/ai-ops-agent/actions/workflows/ci.yml/badge.svg)

---

## At a glance

| | |
| --- | --- |
| **Alert rules** | 12, as code (`newrelic/conditions.json`): AI failures, slow AI, JS error spikes, **database errors**, **slow queries (p95 > 1 s)**, **outside services failing**, **high CPU**, push failures, job DB errors, **loss of signal** |
| **Dashboards** | New Relic, 2 pages / 27 panels, as code (`newrelic/dashboard.py`): product health and **infrastructure** (database, compute, network) |
| **Instrumented** | Website (every Firestore call, every outside API), the push-notification job (Firestore, FCM, CPU, memory), and the agent itself (Gemini, New Relic, GitHub, Jira latency) |
| **Incident response** | New Relic alert → webhook → AI Ops Agent → evidence (NRQL + GitHub) → Gemini root cause → policy → Jira, fully automatic |
| **Real result** | Monitoring found a repeated-read pattern; the fix cut spot-page database calls **45 %** and database time **50 %** (measured before/after) |
| **Delivery** | Every merge: CI (type check, tests, lint), then Cloudflare builds, re-tests and deploys automatically. 84 agent tests, a run in the real Workers runtime, a real Kubernetes cluster and Terraform tests on every PR |
| **Cost** | $0: Cloudflare Workers, New Relic, Gemini and Jira free tiers |

## What is real, and how it was tested

| Part | Evidence | Not done |
| --- | --- | --- |
| Monitoring, alerts, dashboards, triage → Jira | **In production** since version 3.0; real alerts handled (e.g. KAN-13) | |
| Reliability fixes, tracing (3.1) | **Deployed to production** on 22 Dec 2026. Unit tests, and the real Workers runtime with stub services | No real alert handled by 3.1 yet |
| Trace export | A real collector and Jaeger, in CI | Sending to New Relic |
| Kubernetes collector | A real kind cluster on every PR | No permanent cluster |
| Terraform | Validated and tested with mocked providers | Never applied to an account |
| Remediation | Real Workers runtime, stub GitHub API. **Off by default** | No real action executed |
| AI evaluation | 24 scenarios; rule-based baseline 25 % | **Gemini not measured yet** |

**Guides:** [Architecture](ARCHITECTURE.md) · [Infrastructure](INFRASTRUCTURE.md) · [Observability](OBSERVABILITY.md) ·
[AI evaluation](AI_EVALUATION.md) · [Security](SECURITY.md) · [Runbook](RUNBOOK.md) ·
[Interview guide](INTERVIEW_GUIDE.md) · [Learning guides](docs/learning/README.md)

### The Infrastructure dashboard (real production data)

![New Relic Infrastructure dashboard: Firestore latency and slow queries, database errors, push-job CPU and memory, outside-service latency and status codes](docs/img/dashboard-infrastructure.png)

*Firestore p95 over the 1 s threshold (red) with the slowest queries listed per collection; zero
database errors; the push job at 6.4 % CPU and 84 MB, running 49 s for only 3 s of CPU
(I/O-bound: it waits on Firestore and FCM); FCM push p95 167 ms; Gemini, New Relic, GitHub and
Jira latency and HTTP status from the agent.*

## Contents

1. [Real incidents and findings](#real-incidents-and-findings)
2. [Alert catalog](#alert-catalog)
3. [Dashboards](#dashboards)
4. [What is instrumented](#what-is-instrumented)
5. [Architecture](#architecture)
6. [How an investigation works](#how-an-investigation-works)
7. [Design decisions](#design-decisions)
8. [Repository layout](#repository-layout)
9. [Running locally](#running-locally) · [Deployment](#deployment) · [API](#api) · [Testing](#testing)
10. [Security and privacy](#security-and-privacy) · [Limitations and next steps](#limitations-and-next-steps)

---

## Real incidents and findings

### 1. Monitoring found a slow-query pattern, and the fix was measured

The **Infrastructure → Slowest queries** panel showed `locations.get` called 23 times in a short
session and a `locations` query at 1.1 s (Firestore p95 504 ms, amber). Cause: every spot page read
the same Firestore document twice (once for the name, once for the user's role), and the home
page ran its two lookups one after the other.

Fix (stashly-web PR #13): a 30-second document read cache (cleared by any write, failures never
cached, hits reported as `db_cache_hit`) and parallel home-page queries.

| Spot page, same scripted session, real Firestore | Before | After |
| --- | --- | --- |
| Firestore calls | 20 | **11 (−45 %)** |
| Total database time | 8.2 s | **4.1 s (−50 %)** |
| Reads served from cache | 0 | **15** |

### 2. An alert became an investigated Jira ticket with no human in the loop

A labelled drill sent 8 AI timeouts through the website's real telemetry endpoint. The
`[stashly-web] AI failures` condition opened a **critical** New Relic issue; the workflow called
the agent's webhook; the agent pulled the 8 error logs, the error breakdown (`ai_error, timeout = 8`)
and the last 5 commits, and Gemini concluded *"the Gemini integration for web chat is timing out"*
(confidence 90 %, severity 8/10). Policy escalated it and opened **Jira KAN-13** with the root
cause, suggested action, the incident link and every piece of evidence.

### 3. The agent's own failures were caught by its own telemetry

- The first live investigation hung for 2+ minutes: the main Gemini model was overloaded
  (503 after 11 s, or no answer). Fix: a 25 s limit per call, the fast model first, and
  fallback on 429/5xx/timeout.
- Evidence came back empty with a bare `Error`. I made collectors report the reason, which
  showed `HTTP 401` (a wrong key had been stored) and `Unknown function coalesce()` (not valid
  NRQL). Both fixed, with tests.

---

## Alert catalog

All defined in [`newrelic/conditions.json`](newrelic/conditions.json), created by Terraform or by
[`newrelic/alerts.py`](newrelic/alerts.py), and routed by one workflow to the agent's webhook. Names start with the service, so the agent
knows which logs and repository to investigate.

| Area | Condition | Fires when | Priority |
| --- | --- | --- | --- |
| AI | `[stashly-web] AI failures` | > 5 failed AI answers in 10 min | critical |
| AI | `[stashly-web] AI slow (backup model used a lot)` | > 50 % of answers needed the backup model in 30 min | warning |
| Frontend | `[stashly-web] JavaScript errors spike` | > 20 uncaught errors in 15 min | warning |
| Database | `[stashly-web] Database errors` | > 5 failed Firestore calls in 10 min | critical |
| Mobile app | `[stashly-android] Database errors` | a failed Firestore call in the Android app: location deletion, or any uncaught Firestore error (15 min) | critical |
| Mobile app | `[stashly-android] App errors spike` | > 5 unexpected app errors in 15 min | warning |
| Database | `[stashly-web] Slow database queries` | Firestore p95 > 1 s for 15 min | warning |
| Network | `[stashly-web] Outside services failing` | > 10 timeouts / 5xx / 429 from outside APIs in 15 min | warning |
| Compute | `[stashly-alert-job] High CPU or memory` | a run above 80 % CPU | warning |
| Database | `[stashly-alert-job] Database errors` | > 3 failed Firestore calls in a run | critical |
| Delivery | `[stashly-alert-job] Push send failures` | > 10 failed pushes in a run | critical |
| Availability | `[stashly-alert-job] No run for 26 hours` | no run summary at all (**loss of signal**) | critical |

## Dashboards

**New Relic: `Stashly – production overview`**, generated by
[`newrelic/dashboard.py`](newrelic/dashboard.py) (create or update in place):

- **Overview** (10 panels): AI answers vs failures, AI latency, backup-model rate, failure kinds,
  notifications per run, last job run, website errors, app vs browser use, agent decisions, time to triage.
- **Infrastructure** (17 panels), test traffic excluded:
  - *Health at a glance:* Firestore p95 latency, slow queries ≥ 1 s, database errors, outside-service error rate (colour thresholds).
  - *Database:* p95 latency by collection, slowest queries table (max/p95/calls/docs), errors by collection and Firestore code, the job's per-collection p95.
  - *Android app:* app errors over time, and a table of failing database steps by Firestore code and app version.
  - *Compute:* job CPU %, peak memory, run time vs CPU time.
  - *Network:* p95 latency per outside service (Gemini, New Relic, GitHub, Jira, Cloudinary, Open Food Facts), FCM push latency, calls by HTTP status, timeouts/5xx/429 over time.

**Grafana:** the Overview panels are also generated as a Grafana dashboard
(`grafana/build_dashboard.py`, Infinity data source → NerdGraph) from the same definitions.

## What is instrumented

No emails, names, item names, document ids or push tokens; only event names, timings, counts and error codes.

| Service | Events | Key fields |
| --- | --- | --- |
| `stashly-web` | `db_query`, `db_error`, `db_cache_hit` | collection, operation, `ms`, docs returned, `slow`, Firestore error `code` |
| `stashly-web` | `dependency`, `dependency_error` | target (Cloudinary, Open Food Facts), `ms`, HTTP `status` |
| `stashly-web` | `ai_reply`, `ai_error`, `js_error`, `page_view`, push events | model, `ms`, fallback, error kind |
| `stashly-alert-job` | `db_query_summary`, `db_slow_query`, `db_error` | per collection: calls, p50/p95/max ms, docs read, error class |
| `stashly-alert-job` | `dependency_summary` (FCM), `job_resources` | push latency; **CPU seconds, CPU %, peak memory MB**, run time |
| `stashly-alert-job` | `alert_run_summary`, `alert_job_error` | users, notifications sent, dead tokens, failures |
| `ai-ops-agent` | `triage`, `dependency`, `dependency_error` | decision, confidence, severity, evidence, triage seconds; Gemini/New Relic/GitHub/Jira latency and status |

The website sends through a Cloudflare Pages Function, so the New Relic key never reaches the browser.

## Architecture

```mermaid
flowchart LR
    subgraph Stashly["Stashly (monitored system)"]
        W["Website<br/>React on Cloudflare Pages<br/>Firestore + API timings"] -->|"/api/telemetry<br/>(Pages Function)"| NRL
        J["Expiry-alert job<br/>GitHub Actions cron<br/>Firestore, FCM, CPU, memory"] -->|Log API| NRL
    end

    NRL[("New Relic<br/>Logs (EU)")] --> NRA["12 alert conditions<br/>(alerts as code)"]
    NRL --> G["Dashboards as code<br/>New Relic + Grafana"]
    NRA -->|"webhook + X-Webhook-Token"| A
    J -->|"on failure: POST /webhook"| A

    subgraph A["AI Ops Agent (Cloudflare Worker)"]
        direction TB
        D["dedup (KV)"] --> E[collect evidence]
        E --> AI["Gemini analysis<br/>(JSON schema)"]
        AI --> P["policy guardrails<br/>(code decides)"]
    end

    E -->|NRQL via NerdGraph| NRL
    E -->|commits, failed CI step| GH[(GitHub API)]
    P -->|escalate| JI[(Jira)]
    P -->|optional| GI[(GitHub issue)]
    A -->|its own triage telemetry| NRL
```

More detail, with the remediation and tracing parts: [ARCHITECTURE.md](ARCHITECTURE.md).

## How an investigation works

```
alert ─► 1 dedup ─► 2 evidence ─► 3 AI analysis ─► 4 policy ─► 5 act ─► 6 report
```

1. **Dedup**: the same incident (New Relic `issueId`, or service + condition) within
   `DEDUP_MINUTES` returns `duplicate` and creates nothing (Cloudflare KV with a TTL).
2. **Evidence**: independent collectors run in parallel; one failing never stops the rest.
   - **New Relic** (`worker/src/evidence/newrelic.ts`): NRQL over the alert's service for the last
     30 minutes: error logs, error counts by kind, recent job run summaries, AI latency and
     fallback rate.
   - **GitHub** (`worker/src/evidence/github.ts`): the last 5 commits of the service's repo and, when
     the alert came from a workflow, which job and step failed.
3. **AI analysis** (`worker/src/analyzer.ts`): Gemini receives the alert and every evidence item and
   must answer in a fixed JSON schema: `summary`, `root_cause`, `confidence`, `severity_score`,
   `can_auto_resolve`, `suggested_action`, `evidence_used`. The answer is validated and numbers are
   clamped before anything acts on it.
4. **Policy** (`worker/src/policy.ts`): auto-resolve only if the model recommends it **and** the
   reported severity isn't high/critical **and** `severity_score ≤ 3` **and**
   `confidence ≥ 0.8` **and** neither the analysis nor the raw logs mention topics such as data loss,
   permission errors or an outage.
   Otherwise escalate, with the reason recorded.
   If no model answers, the incident is escalated with the raw evidence instead of being lost.
5. **Propose a fix** (`worker/src/remediation/`, off by default): code matches the alert against three
   allow-listed actions. A person approves; the agent then executes once, verifies, and rolls back if needed.
6. **Act**: escalations open a Jira issue (summary, root cause, confidence, the reason a human
   is needed, the alert, and every evidence item) and optionally a GitHub issue.
7. **Report**: the agent logs its own decision, severity, confidence, evidence count and
   time-to-triage to New Relic, so the agent is monitored on the same dashboards.

## Design decisions

| Decision | Why |
| --- | --- |
| **Evidence first, then AI** | An LLM given only an error string guesses. Given logs, counts and recent commits it can point at a cause and cite it. |
| **Structured output (JSON schema)** | The response drives code paths; free text can't be trusted to parse. |
| **Code decides, model recommends** | Guardrails are deterministic, testable and auditable; a hallucination can't close an incident. |
| **REST calls, no vendor SDKs** | Gemini, NerdGraph, GitHub and Jira are each one `fetch` call: easy to read, mock and test; OpenTelemetry is the one exception: a standard data model is worth its size (the bundle is 34 KB compressed). |
| **Cloudflare Workers, not a server** | Free with no card, always on, no cold starts, deployed next to the website. The agent answers the webhook at once (202) and finishes the investigation in `ctx.waitUntil`, so New Relic never times out waiting for Gemini. (v2 ran on Cloud Run; it needed billing enabled.) |
| **Everything as code** | Alert conditions (`newrelic/conditions.json`) and dashboards (`grafana/build_dashboard.py`) are reviewed in PRs and reproducible. |
| **Each service emits its own telemetry** | The website and the job report from their own repos; this repo is the central platform that watches them. |
| **Telemetry never breaks the product** | Every sender swallows its own failures; the website function drops events when no key is set. |
| **Free tier only, no card** | Cloudflare Workers + KV, New Relic (100 GB/month), Grafana Cloud and Gemini all fit in free tiers at this scale. |

## Repository layout

```
worker/                      the agent (TypeScript, Cloudflare Worker)
  src/index.ts               HTTP: /health, /webhook, /webhook/newrelic, auth, 202 + waitUntil
  src/pipeline.ts            the investigation flow (dedup → evidence → AI → policy → propose → act → report)
  src/tracing.ts             OpenTelemetry spans, sampling, attribute allow-list, export
  src/remediation/           allow-listed actions, state machine, Durable Object, API client
  src/analyzer.ts            Gemini REST call with a JSON response schema + validation
  src/policy.ts              guardrails deciding auto-resolve vs escalate
  src/dedup.ts               drops repeats of the same incident (KV with TTL)
  src/config.ts              settings from Worker vars/secrets; service → repo map
  src/types.ts               Alert, EvidenceItem, Analysis, TriageResult
  src/evidence/newrelic.ts   NRQL queries through NerdGraph
  src/evidence/github.ts     recent commits and the failing workflow step
  src/actions/jira.ts        Jira issue with analysis + evidence (Atlassian Document Format)
  src/actions/githubIssue.ts optional GitHub issue
  src/telemetry.ts           the agent's own logs to New Relic
  test/                      offline tests (every fetch is faked)
  integration/               the agent in the real Workers runtime, with stub services
  evals/                     labelled scenarios, scorer, baselines
  wrangler.toml              Worker config (vars, KV binding, observability)
terraform/                   alerting and the dedup store, for prod and dev
k8s/                         OpenTelemetry Collector (Kustomize: base, local, newrelic)
newrelic/conditions.json     the 12 alert rules, read by Terraform and alerts.py
newrelic/alerts.py           creates the same alerts without Terraform
newrelic/dashboard.py        the New Relic dashboard, as code (same panels as Grafana)
grafana/                     dashboard generator + generated JSON
tests/                       tests for the alert rules (Python)
scripts/demo_incident.sh     send a realistic test alert
scripts/k8s_smoke.sh         agent → collector → Jaeger in a throwaway kind cluster
docs/                        setup, deploy, learning guides
.github/workflows/           CI on every PR; the Gemini evaluation on demand
```

## Running locally

```bash
cd worker && npm install
cp .dev.vars.example .dev.vars   # fill in what you have; missing integrations are skipped
npm run dev                      # local Workers runtime on http://127.0.0.1:8787
curl 127.0.0.1:8787/health
../scripts/demo_incident.sh      # full investigation printed (?wait=1)
```

## Deployment

Cloudflare Workers (free plan), deployed by **Cloudflare Workers Builds**: every merge to `main`
runs the type check and tests and, if they pass, `wrangler deploy`. No deploy credentials live in
GitHub. Runtime secrets are stored in Cloudflare (`wrangler secret put`). One-time setup:
[`docs/deploy.md`](docs/deploy.md).

## API

| Method | Path | Body | Purpose |
| --- | --- | --- | --- |
| `GET` | `/health` | – | liveness + which integrations are configured |
| `POST` | `/webhook` | `{service, error_message, severity, source, incident_id?, condition_name?, incident_url?, started_at?, github_run_id?}` | generic alerts (e.g. a failed GitHub Actions job) |
| `POST` | `/webhook/newrelic` | New Relic workflow payload (`issueId`, `title`, `conditionName`, `priority`, `issuePageUrl`, `createdAt`) | New Relic alerts |
| `GET` | `/remediation`, `/remediation/{id}` | – | plans; one plan with its audit log |
| `POST` | `/remediation/{id}/approve`, `/reject` | `{actor}` | decide on a plan |

The webhooks require `X-Webhook-Token` (constant-time comparison); without a configured `WEBHOOK_TOKEN` they are
refused. The remediation API needs its own `X-Approval-Token`.
Webhooks answer `202 accepted` immediately and investigate in the background; add `?wait=1` to get the
full `TriageResult` (`status`, `analysis`, `evidence`, `decision_reason`, `jira_issue_key`,
`github_issue_url`, `trace_id`, `remediation`, `skipped`) in the response.

## Testing

```bash
cd worker
npm run typecheck && npx vitest run      # 84 offline tests
npm run test:integration                 # the agent in the real Workers runtime (about 40 s)
npm run eval                             # AI evaluation with the rule-based analyser
cd .. && pytest && ruff check newrelic grafana tests     # alert rules + dashboard tools
scripts/k8s_smoke.sh                     # needs Docker, kind, kubectl, jq
terraform -chdir=terraform/modules/alerting init -backend=false && terraform -chdir=terraform/modules/alerting test
```

Covered: guardrails, dedup, NRQL scoping and quoting (incl. an injection attempt), New Relic evidence
with a failing query, GitHub evidence, Gemini output validation and clamping, the end-to-end flow
(evidence → Gemini → policy → Jira → dedup), 202/`?wait=1` behaviour, webhook auth, bad payloads, New
Relic payload mapping, Jira ticket content, and the alert-rule definitions. CI also bundles the
Worker and checks the dashboard JSON is regenerated.

## Security and privacy

- Secrets only in Cloudflare (Worker secrets) and GitHub secrets; `.dev.vars` is git-ignored.
- Inbound webhooks require a shared secret header, compared in constant time.
- New Relic queries are read-only and scoped to one service and a short window.
- Telemetry is allow-listed and contains no personal data; the website strips anything email-like.
- The Worker has no filesystem or shell; it can only make the outbound calls in the code.

## Limitations and next steps

- KV is eventually consistent, so two alerts within a second at different edge locations could both
  pass dedup; a Durable Object would make it strictly once.
- Auto-resolve cannot trigger for New Relic alerts, whose issues are always HIGH or CRITICAL and so always go to a
  person. See [ARCHITECTURE.md](ARCHITECTURE.md#known-limits).
- Next: measure Gemini, apply Terraform to the dev environment, run remediation in dry-run mode for some weeks.
- Evidence could add Cloudflare deploy history and Firebase quota metrics.
- Investigations run in the background of the request. A queue would add retries at higher volume.
