# Interview guide

How to present this project, the questions to expect, and answers you can defend.
Read the code alongside this; every answer points at a file.

---

## 1. The pitch

**30 seconds**

> "I run a real product, Stashly: an Android app and website for tracking what's at home before it
> expires. I built the observability and incident side around it. The website and a scheduled
> GitHub Actions job send structured telemetry to New Relic; alert conditions are defined as code;
> Grafana shows the dashboards. When an alert fires, an AI agent I built on Cloudflare Workers investigates
> it like an on-call engineer: it pulls the relevant logs with NRQL and the recent commits from
> GitHub, asks Gemini for a root cause in a strict JSON schema, and then **code**, not the model,
> decides whether it can auto-resolve. Everything else becomes a Jira ticket with the evidence."

**2 minutes**: add the *why*:

1. **The problem was real.** The expiry-alert job checked 554 items for 168 users and sent one alert:
   it alerted each item once ever, GitHub was skipping its on-the-hour schedule, and a field-name bug
   hid items family members added. Nobody noticed because nothing was measured. On the website,
   Gemini calls hung for 60+ seconds and the fallback never ran. Users just saw a spinner.
2. **So I instrumented it**: run summaries from the job, AI latency/fallback/error-kind from the
   website, via a Cloudflare function so the key never reaches the browser, with no personal data.
3. **Alerts as code** catch those exact failures: AI failure spikes, the backup model carrying the
   load, push send failures, and loss of signal when the job stops running.
4. **The agent turns an alert into an investigated ticket** in seconds, and its own decisions are
   monitored on the same dashboards.

---

## 1b. The demo story (tell this, it really happened)

> "To prove the whole chain, I ran a drill on production: I sent 8 AI-timeout events through the
> website's real telemetry endpoint. New Relic's 'AI failures' condition opened a critical issue,
> the workflow called my agent on Cloudflare, and within a minute it had pulled the 8 error logs,
> the error breakdown and the last 5 commits, and Gemini said: the chat feature's Gemini calls are
> timing out, confidence 90 %. Policy escalated it because it was critical, and Jira KAN-13 was
> opened with all the evidence. Nothing in that chain was manual."

Follow-up you may get: *"How did you know it worked and not just that a ticket appeared?"* The
ticket lists the evidence it used (`evidence_used`), the New Relic issue link, and the agent logs
its own `triage` event, which the dashboard shows.

Things that broke while wiring it, and how they were found (good "debugging" answers):
- The first live call hung for 2+ minutes: the main Gemini model was overloaded (503 after 11 s or
  no answer). Fix: a 25 s limit per call, the fast model first, and fallback on 429/5xx/timeout.
- Evidence came back empty with a bare `Error`: I changed collectors to report the reason, which
  showed `HTTP 401` (a wrong key was stored) and `Unknown function coalesce()` (NRQL has no
  coalesce); fixed the facet and trimmed secrets.
- To create alert rules without ever copying the New Relic key out of Cloudflare, I added a
  temporary token-protected proxy endpoint, ran the scripts through it, and removed it.

## 2. Walk through the architecture (draw this)

```
Website ──/api/telemetry──┐
Alert job (GH Actions) ───┼──► New Relic Logs ──► alert conditions ──webhook──► AI Ops Agent
                          │                  └──► Grafana                       │
                          └────────── on failure: POST /webhook ────────────────┤
                                                                                ▼
                          dedup → evidence (NRQL + GitHub) → Gemini (JSON) → policy → Jira
                                                                                │
                                                          own telemetry ◄───────┘
```

Point at files as you go: `worker/src/pipeline.ts` is the whole flow in ~60 lines.

---

## 3. Questions you will get

### Design

**Why not just send the error to the LLM?**
That was version 1 of this agent. With one error string the model guesses. With evidence (error
counts by kind, recent run summaries, the last commits) it can say "timeouts started after commit
X, 80 % of answers used the fallback" and cite what it used (`evidence_used`). See
`worker/src/evidence/`.

**How do you stop the AI from doing something dangerous?**
The model only *recommends* (`can_auto_resolve`). `worker/src/policy.ts` decides: auto-resolve requires
low reported severity, `severity_score ≤ 3`, `confidence ≥ 0.8`, and no mention of
security/data loss/outage. Those thresholds are configuration and covered by tests
(`worker/test/policy.test.ts`). And "auto-resolve" today only records a decision. It never runs
remediation.

**Why structured output?**
The result drives code paths. A JSON schema in the request (`responseSchema`) plus validation
(`toAnalysis`) means the agent never parses prose; out-of-range numbers are clamped
(`worker/src/analyzer.ts`).

**Why REST calls instead of SDKs?**
Each integration is one `fetch` call: easy to read, easy to fake in tests, and the whole agent
bundles to ~20 KB. I hit a concrete case: the Google SDK pulled a dependency with no build for my
machine; the REST call had none of that.

**How do you avoid duplicate tickets?**
`worker/src/dedup.ts`: same New Relic `issueId` (or service + condition) within a window →
`duplicate`, stored in Cloudflare KV with a TTL. KV is eventually consistent, so for strict
once-only I'd use a Durable Object.

**What happens if New Relic or GitHub is down during an investigation?**
Each collector catches its own failure and records "query failed", and the investigation
continues. Missing integrations are reported in `skipped`. If Gemini itself fails, the failure is
logged and visible in the agent's telemetry; nothing half-written.

### Observability

**Logs, metrics or traces? Why logs?**
One ingestion path (the Log API) for everything, and NRQL aggregates logs like metrics
(`sum(send_failures)`, `average(ms)`, `percentage(...)`). At higher volume I'd send counters as
metrics to cut cost.

**How do you detect a job that silently stops?**
Loss of signal: `[stashly-alert-job] No run for 26 hours` opens an incident when *no*
`alert_run_summary` arrives (`expiration` in `newrelic/alerts.py`). A threshold alert can't
catch "nothing happened".

**Why did you build a Cloudflare function for website telemetry?**
The New Relic license key must not be in the browser. The function allow-lists event names, keeps
only flat attributes, strips anything email-like, caps batch size, and drops events if no key is
configured. Tested in `functions/api/telemetry.test.ts` (Stashly repo).

**What about privacy?**
No emails, names, item names or tokens anywhere: only event names, counts, timings and error
kinds. The privacy rule is enforced in code, not by convention.

**Why Cloudflare Workers?**
v2 ran on Cloud Run, which requires billing to be enabled on the project. Workers are free with no
card, always on with no cold start, and sit next to the website. Investigations take seconds
(Gemini), so the Worker answers New Relic with 202 at once and finishes in `ctx.waitUntil`. The
move meant rewriting Python → TypeScript; the design and tests carried over one-to-one.

### Delivery

**How is it tested?**
Offline tests: every `fetch` (Gemini, NerdGraph, GitHub, Jira) is faked, including an NRQL
injection attempt, a failing query, the full end-to-end flow with dedup, webhook auth and the
alert-rule definitions. CI runs type checks, tests, a Worker bundle and the Python tools on every PR
(`.github/workflows/ci.yml`).

**How is it deployed?**
GitHub Actions runs CI on every PR. Cloudflare Workers Builds is connected to the repo: each merge
to `main` runs the type check and tests again and only then `wrangler deploy`. No deploy credential
lives in GitHub; runtime secrets live in Cloudflare; rollback is one command (`wrangler rollback`).

**Why are alerts and dashboards in code?**
Reviewed in PRs, reproducible in a new account, and the names follow a convention
(`[service] ...`) that the agent relies on to pick the repo and logs to investigate.

### Judgement

**What would you change at 100× the traffic?**
Move investigations onto Cloudflare Queues (retries, backpressure); a Durable Object for dedup;
metrics instead of logs for counters; sample website events; an evaluation set of past incidents
to measure prompt/model changes before shipping them.

**What was the hardest bug?**
The AI fallback that never fell back. The Firebase `ChatSession` queues every call behind the
pending one, so after the main model hung, the "fallback" waited for the hung request too. Fix:
keep the conversation history in our code and start a fresh session per attempt, plus put the
faster model first because the main one kept hanging. Measured live: before, 60+ s with no answer;
after, an answer from the lighter model.

**What's the weakest part today?**
Auto-resolve only records a decision; there is no safe remediation yet. And the GitHub evidence is
"recent commits", not a real diff analysis. Both are listed as next steps.

---

## 4. Numbers to remember

| Fact | Value |
| --- | --- |
| Alert job before the fix | 168 users, 554 items checked, **1** alert sent |
| Alert job schedule | 4 runs/day at :17 (GitHub skipped the :00 runs) |
| AI fallback before / after | hung 60+ s, never fell back / lighter model answers, main model is backup after 25 s |
| Alert conditions | 5 (2 critical web, 1 warning web, 2 job incl. loss of signal) |
| Dashboard panels | 10 (same definitions in New Relic and Grafana) |
| Live drill | 8 timeouts → critical issue → Jira KAN-13 with evidence, no manual step |
| Cost | $0, no card: Cloudflare Workers + KV, New Relic, Grafana Cloud, Gemini free tiers |

---

## 5. How to talk about how it was built

Be accurate and confident: *"I designed and run this system, and I built it with an AI coding
agent (Claude Code): I defined the architecture, made the decisions in the table above, reviewed
and tested the changes, and debugged the production issues."* Using an AI agent effectively is a
skill interviewers ask about now; owning the design and being able to explain every file is what
makes the claim credible. Know `worker/src/pipeline.ts`, `worker/src/policy.ts` and `newrelic/alerts.py`
well enough to change them live.
