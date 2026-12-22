# Interview guide

How to present this project, the questions to expect, and answers you can defend.
Read the code alongside this; every answer points at a file.

**Three rules**

1. Never claim more than the [evidence table](README.md#what-is-real-and-how-it-was-tested) says. "Tested in kind on every
   PR, not in production" sounds experienced. A false claim ends the interview.
2. If you cannot explain a file without notes, do its [learning guide](docs/learning/README.md) first, or don't bring it up.
3. Lead with your own incident stories. Four years of production support is what most candidates lack.

---

## 1. The pitch

**30 seconds**

> "I run a real product, Stashly: an Android app and a website with real users. I built its
> whole production-monitoring side. Every database call, outside API call and background job
> reports latency, errors and resource use to New Relic. I wrote twelve alert rules as code (database
> errors, slow queries, CPU, failing outside services, loss of signal) and dashboards for product
> health and infrastructure. When an alert fires, an AI agent I built investigates it automatically
> and opens a Jira ticket with the root cause and evidence. And the monitoring paid off: it found a
> slow-query pattern, and my fix cut database calls on that page by 45 %."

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

## 1c. The upgrade story (version 3.1)

> "I audited my own agent and found that it could lose incidents. It marked an alert as handled before investigating it, so
> if Gemini failed there was no ticket, and repeats were dropped for an hour. I fixed that first. Then I added tracing, so I
> can see where each investigation spends its time, an evaluation set to measure the AI, and a remediation framework where
> code picks the action and a person approves it."

Tell it this way only after you have worked through the code (see section 5). Strong follow-ups, all true:
- **Cloudflare stops background work after 30 seconds**, and two Gemini attempts could take 50. Now the time is budgeted, and
  11 s stay reserved for the ticket.
- **My evaluation found a security hole.** A log line that talked the model into "harmless" could have closed a data-loss
  incident, because the guardrail read only the model's words.
- **The first version of the fix had a bug.** The time budget produced a fractional timeout, and the runtime rejected it. An existing
  end-to-end test caught it.

By role: **SRE** → lost incidents, tracing, runbook. **DevOps** → Terraform adoption, CI with a real cluster. **AI roles** →
evaluation, injection, why the model does not choose actions.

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

Point at files as you go: `worker/src/pipeline.ts` is the whole flow in one file.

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
(`worker/test/policy.test.ts`). The raw logs are checked too, not only the model's words.
"Auto-resolve" only records a decision. Fixes are separate: chosen by code from an allow-list, approved by a
person, off by default (`worker/src/remediation/`).

**Why structured output?**
The result drives code paths. A JSON schema in the request (`responseSchema`) plus validation
(`toAnalysis`) means the agent never parses prose; out-of-range numbers are clamped
(`worker/src/analyzer.ts`).

**Why REST calls instead of SDKs?**
Each integration is one `fetch` call: easy to read and easy to fake in tests. OpenTelemetry is the
exception, because its data model and wire format are the standard I wanted. I hit a concrete case: the Google SDK pulled a dependency with no build for my
machine; the REST call had none of that.

**How do you avoid duplicate tickets?**
`worker/src/dedup.ts`: same New Relic `issueId` (or service + condition) within a window →
`duplicate`, stored in Cloudflare KV with a TTL. KV is eventually consistent, so for strict
once-only I'd use a Durable Object.

**What happens if New Relic or GitHub is down during an investigation?**
Each collector catches its own failure and records "query failed", and the investigation
continues. Missing integrations are reported in `skipped`. If every Gemini model fails, a person gets a
ticket with the raw evidence, marked `degraded`. If the ticket fails too, the dedup key is released so the
next notification is investigated again.

### Monitoring and alerting (expect most questions here)

**How did you choose the alert thresholds?**
From the user's point of view and the data: AI answers normally take 1–3 s, so "> 5 failures in
10 min" means a real outage, not one unlucky request. Firestore p95 is ~0.5 s, so "p95 > 1 s for
15 min" means real slowness. Warnings for "degraded", critical for "users are affected now".

**Why p95 and not the average?**
Averages hide the users who wait. One 10 s request in a hundred barely moves the average; p95
shows it. The dashboard shows p50/p95 so you see both the typical and the bad experience.

**How do you avoid alert fatigue?**
Few rules, each tied to user impact; windows (10–30 min) instead of single events; warning vs
critical; and the agent deduplicates repeats of the same incident, so one problem = one ticket.

**How do you catch something that silently stops?**
A threshold can't fire on "nothing happened". `No run for 26 hours` uses **loss of signal**: if
the job's run summary doesn't arrive, New Relic opens an incident.

**There are no servers. What does "CPU" or "database" mean here?**
I measure what exists: the push job's CPU seconds, CPU % and peak memory per run (Python
`resource`), Firestore latency and errors per collection, and the latency/status of every outside
API. On VMs or Kubernetes the same dashboard design applies with host metrics (CPU, memory, disk,
connections) from the infrastructure agent; the alert logic is the same.

**Tell me about a time monitoring found a real problem.**
The "Slowest queries" panel showed one Firestore document read twice per page and a query at
1.1 s. Cause: two functions each fetched the same document. I added a 30-second read cache
(cleared on writes) and parallel queries, and measured with the same scripted session: 20 → 11
calls (−45 %), 8.2 s → 4.1 s database time (−50 %). The cache-hit rate is now a metric too.

**How are alerts and dashboards managed?**
As code in Git: `newrelic/alerts.py` and `newrelic/dashboard.py` create or update them
idempotently through NerdGraph, are reviewed in PRs and tested in CI. A new account is one command.

### Observability

**Logs, metrics or traces? Why logs?**
Logs came first: one ingestion path (the Log API) for everything, and NRQL aggregates logs like metrics
(`sum(send_failures)`, `average(ms)`, `percentage(...)`). At higher volume I'd send counters as
metrics to cut cost. Version 3.1 adds traces, to see where the time goes inside one investigation.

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
82 offline tests, plus the agent in the real Workers runtime and a real Kubernetes cluster in CI. In the offline
tests every `fetch` (Gemini, NerdGraph, GitHub, Jira) is faked, including an NRQL
injection attempt, a failing query, the full end-to-end flow with dedup, webhook auth and the
alert-rule definitions. CI runs type checks, tests, a Worker bundle and the Python tools on every PR
(`.github/workflows/ci.yml`).

**How is it deployed?**
GitHub Actions runs CI on every PR. Cloudflare Workers Builds is connected to the repo: each merge
to `main` runs the type check and tests again and only then `wrangler deploy`. No deploy credential
lives in GitHub; runtime secrets live in Cloudflare. Rollback is `wrangler rollback`, except across a Durable Object
change such as 3.1, where Cloudflare does not allow it and I fix forward.

**Why are alerts and dashboards in code?**
Reviewed in PRs, reproducible in a new account, and the names follow a convention
(`[service] ...`) that the agent relies on to pick the repo and logs to investigate.

### Terraform, Kubernetes, OpenTelemetry, evaluation, remediation

Each [learning guide](docs/learning/README.md) has its own questions, answers and exercises. The ones to be ready for:

| Question | Short answer |
| --- | --- |
| Why isn't the agent on Kubernetes? | A few webhooks a day, all waiting on APIs. Workers is free and needs no operating. The collector is long-lived and holds a queue, so it fits |
| Why isn't the Worker in Terraform? | Wrangler owns it. Two owners undo each other |
| How accurate is the AI? | "The harness is done, and the rule-based baseline is 25 %." Then your measured Gemini number, once you have it |
| Why doesn't the AI choose the fix? | It reads logs that others can write to. Code chooses, a person approves |
| What if the fix call times out? | Unknown outcome goes to a person. Never retried |

### Judgement

**What would you change at 100× the traffic?**
Move investigations onto Cloudflare Queues (retries, backpressure); a Durable Object for dedup;
metrics instead of logs for counters; sample website events; tail sampling in the collector.

**What was the hardest bug?**
The AI fallback that never fell back. The Firebase `ChatSession` queues every call behind the
pending one, so after the main model hung, the "fallback" waited for the hung request too. Fix:
keep the conversation history in our code and start a fresh session per attempt, plus put the
faster model first because the main one kept hanging. Measured live: before, 60+ s with no answer;
after, an answer from the lighter model.

**What's the weakest part today?**
The evaluation set is small and mostly constructed, and I have to measure Gemini on it. Remediation has not run on
a real incident. And the GitHub evidence is "recent commits", not a diff analysis. *(Update this once you have done the first two.)*

---

## 4. Numbers to remember

| Fact | Value |
| --- | --- |
| Alert rules | 12, for 3 services, one of them loss of signal |
| Tests | 82 agent, 12 Python, 8 Terraform runs, plus the runtime and cluster tests |
| Evaluation | 24 scenarios; rules without AI: 25 % root cause |
| Trace of one incident with a fix | about 20 spans |
| Dashboard | 2 pages, 27 panels (Overview + Infrastructure: database, compute, network) |
| Slow-query fix | spot page 20 → 11 Firestore calls (−45 %), 8.2 s → 4.1 s DB time (−50 %) |
| Firestore p95 found | ~504 ms; worst query 1.1 s (`locations`) |
| Alert → Jira ticket | about a minute, no human step (drill → KAN-13) |
| AI fallback | 25 s limit per call; fast model first, backup on 429/5xx/timeout |
| Push job before the fix | 168 users, 554 items checked, 1 alert sent |
| Cost | $0 (Cloudflare, New Relic, Gemini, Jira free tiers) |

## 5. How to talk about how it was built

**Version 3.1 (the audit, tracing, Terraform, Kubernetes, evaluation and remediation code) was written by an AI agent from
your brief.** Say "I reviewed and tested it" only once you have: read the pull request, run the exercises, and made at
least one change of your own in each part. Then it is true, and you can answer the follow-ups.

Be accurate and confident: *"I designed and run this system, and I built it with an AI coding
agent (Claude Code): I defined the architecture, made the decisions in the table above, reviewed
and tested the changes, and debugged the production issues."* Using an AI agent effectively is a
skill interviewers ask about now; owning the design and being able to explain every file is what
makes the claim credible. Know `worker/src/pipeline.ts`, `worker/src/policy.ts` and `newrelic/alerts.py`
well enough to change them live. For 3.1, add `worker/src/remediation/engine.ts` and `worker/src/tracing.ts`.

A fair test: ask someone to pick a random file and question you for five minutes.
