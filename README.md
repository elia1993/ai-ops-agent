# AI Ops Agent

An AI agent that **investigates production alerts the way an on-call engineer would**: it
collects evidence from New Relic and GitHub, asks Gemini for a root cause in a strict JSON
format, lets **code (not the model) decide** whether anything may be auto-resolved, and
escalates everything else to Jira with the evidence attached.

It monitors **[Stashly](https://stashly-web.pages.dev)**, a real household-inventory product
(Flutter Android app, React website on Cloudflare, Firebase, a scheduled GitHub Actions job
that sends expiry push notifications, and Gemini-powered AI features).

![CI](https://github.com/elia1993/ai-ops-agent/actions/workflows/ci.yml/badge.svg)

---

## Contents

1. [What it does](#what-it-does)
1. [Live demo: a real incident end to end](#live-demo-a-real-incident-end-to-end)
2. [Architecture](#architecture)
3. [How an investigation works](#how-an-investigation-works)
4. [Design decisions](#design-decisions)
5. [Repository layout](#repository-layout)
6. [Observability: what Stashly sends](#observability-what-stashly-sends)
7. [Alert rules](#alert-rules)
8. [Dashboards](#dashboards)
9. [Running locally](#running-locally)
10. [Deployment](#deployment)
11. [API](#api)
12. [Testing](#testing)
13. [Security and privacy](#security-and-privacy)
14. [Limitations and next steps](#limitations-and-next-steps)

---

## What it does

| Without the agent | With the agent |
| --- | --- |
| An alert fires; someone opens New Relic, searches logs, checks what was deployed, then writes a ticket. | Within seconds the agent has pulled the relevant logs, error breakdown, recent commits and the failing CI step, written a root cause with a confidence score, and opened a Jira ticket containing all of it. |
| Noisy alerts re-fire and create duplicate tickets. | Repeats of the same incident inside a window are dropped. |
| An over-confident bot could close a real incident. | The model only *recommends*; hard guardrails in code decide. |

## Live demo: a real incident end to end

Run on the production setup on 2026-12-01 (a labelled drill, so no users were affected):

1. 8 `ai_error` events (`feature=chat`, `kind=timeout`) were posted to the website's real telemetry
   endpoint, `stashly-web.pages.dev/api/telemetry`, which forwards them to New Relic Logs.
2. New Relic's condition **`[stashly-web] AI failures`** (> 5 in 10 min) opened a **Critical** issue.
3. The **Stashly** workflow sent the issue to the agent's `/webhook/newrelic`, with the shared token.
4. The agent answered 202, then in the background:
   - collected the 8 error logs and the error-count-by-kind facet (`ai_error, timeout = 8`) via NRQL,
     plus the last 5 commits of `elia1993/stashly-web`;
   - asked Gemini for a structured analysis: *"The Gemini AI integration for the chat feature on
     stashly-web is timing out"* (confidence 90 %, severity 8/10);
   - the policy escalated (the alert was critical);
   - opened Jira **KAN-13** with the root cause, suggested action, the New Relic issue link and every
     piece of evidence.
5. The New Relic dashboard **Stashly – production overview** showed the spike, and the agent's own
   `triage` event.

No step was manual. Repeat it with `scripts/demo_incident.sh` (direct to the agent) or by posting
events to the telemetry endpoint (the whole chain).

## Architecture

```mermaid
flowchart LR
    subgraph Stashly["Stashly (monitored system)"]
        W["Website<br/>React on Cloudflare Pages"] -->|"/api/telemetry<br/>(Pages Function)"| NRL
        J["Expiry-alert job<br/>GitHub Actions, 4x/day"] -->|Log API| NRL
    end

    NRL[("New Relic<br/>Logs (EU)")] --> NRA["New Relic alert conditions<br/>(alerts as code)"]
    NRL --> G["Grafana Cloud<br/>dashboards (as code)"]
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

More detail: [`docs/architecture.md`](docs/architecture.md).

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
   `confidence ≥ 0.8` **and** the analysis doesn't mention security, data loss or an outage.
   Otherwise escalate, with the reason recorded.
5. **Act**: escalations open a Jira issue (summary, root cause, confidence, the reason a human
   is needed, the alert, and every evidence item) and optionally a GitHub issue.
6. **Report**: the agent logs its own decision, severity, confidence, evidence count and
   time-to-triage to New Relic, so the agent is monitored on the same dashboards.

## Design decisions

| Decision | Why |
| --- | --- |
| **Evidence first, then AI** | An LLM given only an error string guesses. Given logs, counts and recent commits it can point at a cause and cite it. |
| **Structured output (JSON schema)** | The response drives code paths; free text can't be trusted to parse. |
| **Code decides, model recommends** | Guardrails are deterministic, testable and auditable; a hallucination can't close an incident. |
| **REST calls, no vendor SDKs** | Gemini, NerdGraph, GitHub and Jira are each one `fetch` call: easy to read, mock and test; the whole agent bundles to ~20 KB. |
| **Cloudflare Workers, not a server** | Free with no card, always on, no cold starts, deployed next to the website. The agent answers the webhook at once (202) and finishes the investigation in `ctx.waitUntil`, so New Relic never times out waiting for Gemini. (v2 ran on Cloud Run; it needed billing enabled.) |
| **Everything as code** | Alert conditions (`newrelic/alerts.py`) and dashboards (`grafana/build_dashboard.py`) are reviewed in PRs and reproducible. |
| **Each service emits its own telemetry** | The website and the job report from their own repos; this repo is the central platform that watches them. |
| **Telemetry never breaks the product** | Every sender swallows its own failures; the website function drops events when no key is set. |
| **Free tier only, no card** | Cloudflare Workers + KV, New Relic (100 GB/month), Grafana Cloud and Gemini all fit in free tiers at this scale. |

## Repository layout

```
worker/                      the agent (TypeScript, Cloudflare Worker)
  src/index.ts               HTTP: /health, /webhook, /webhook/newrelic, auth, 202 + waitUntil
  src/pipeline.ts            the investigation flow (dedup → evidence → AI → policy → act → report)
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
  wrangler.toml              Worker config (vars, KV binding, observability)
newrelic/alerts.py           alert policy, conditions, webhook and workflow, as code
newrelic/dashboard.py        the New Relic dashboard, as code (same panels as Grafana)
grafana/                     dashboard generator + generated JSON
tests/                       tests for the alert rules (Python)
scripts/demo_incident.sh     send a realistic test alert
docs/                        architecture, setup, deploy, runbook, interview guide
.github/workflows/           CI on every PR (types, tests, bundle; Python tools)
```

## Observability: what Stashly sends

No emails, names, item names or push tokens; only event names, counts, timings and error kinds.

| Service | Event | Fields |
| --- | --- | --- |
| `stashly-web` | `ai_reply` | `feature` (chat/routine/declutter), `model`, `ms`, `fallback` |
| `stashly-web` | `ai_error` | `feature`, `kind` (timeout/app_check/quota/overloaded/network/other), `ms` |
| `stashly-web` | `js_error`, `page_view`, `push_enabled`, `push_error`, `routine_built`, `declutter_run` | small, allow-listed attributes |
| `stashly-alert-job` | `alert_run_summary` | `users_processed`, `notifications_sent`, `items_checked`, `dead_tokens`, `send_failures`, `save_failures`, `duration_s` |
| `stashly-alert-job` | `alert_job_error` | `stage`, `error.class`, `error.message` (300 chars) |
| `ai-ops-agent` | `triage` | `status`, `service`, `severity_score`, `confidence`, `evidence_items`, `triage_seconds`, `jira_issue` |

The website sends through a Cloudflare Pages Function so the New Relic key never reaches the browser.

## Alert rules

Defined in [`newrelic/alerts.py`](newrelic/alerts.py). Each name starts with the service, so the agent knows what to investigate.

| Condition | Fires when | Priority |
| --- | --- | --- |
| `[stashly-web] AI failures` | > 5 failed AI answers in 10 min | critical |
| `[stashly-web] AI slow (backup model used a lot)` | > 50 % of answers needed the backup model in 30 min | warning |
| `[stashly-web] JavaScript errors spike` | > 20 uncaught errors in 15 min | warning |
| `[stashly-alert-job] Push send failures` | > 10 failed sends in a run | critical |
| `[stashly-alert-job] No run for 26 hours` | no run summary at all (loss of signal) | critical |

## Dashboards

**New Relic:** `Stashly – production overview`, created and updated by
[`newrelic/dashboard.py`](newrelic/dashboard.py) (NerdGraph `dashboardCreate` / `dashboardUpdate`,
idempotent by name).

**Grafana:** `grafana/stashly-overview.json` (generated by `grafana/build_dashboard.py`): AI answers vs failures,
answer time, backup-model rate, failure kinds, notifications per run, last job run, website errors,
home-screen app vs browser usage, agent decisions and time to triage. Grafana reads New Relic
through the Infinity data source (NerdGraph). Both use the same 10 panel definitions, so they never
drift. Setup: [`docs/setup.md`](docs/setup.md#grafana).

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

Both POSTs require `X-Webhook-Token` when `WEBHOOK_TOKEN` is set (constant-time comparison).
They answer `202 accepted` immediately and investigate in the background; add `?wait=1` to get the
full `TriageResult` (`status`, `analysis`, `evidence`, `decision_reason`, `jira_issue_key`,
`github_issue_url`, `skipped`) in the response.

## Testing

```bash
cd worker && npx tsc --noEmit && npx vitest run     # agent: 21 offline tests
pytest && ruff check newrelic grafana tests          # alert rules + dashboard tools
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
- Auto-resolution records a decision; it doesn't run remediation. Safe, reversible runbooks
  (e.g. re-run a failed workflow) are the natural next step.
- Evidence could add Cloudflare deploy history and Firebase quota metrics.
- An evaluation set of past incidents would let model or prompt changes be measured before release.
