# Architecture

## System

```mermaid
flowchart LR
    subgraph Stashly["Stashly (monitored)"]
        W["Website<br/>Cloudflare Pages"]
        J["Expiry-alert job<br/>GitHub Actions"]
        M["Android app"]
    end
    W & J & M -->|logs| NR[("New Relic")]
    NR -->|"12 alert conditions<br/>webhook + token"| A
    J -->|on failure| A

    subgraph CF["Cloudflare"]
        A["AI Ops Agent<br/>(Worker)"]
        KV[("KV<br/>dedup")]
        DO[("Durable Object<br/>remediation plans + audit")]
        A --- KV
        A --- DO
    end

    A -->|evidence| NR
    A -->|evidence| GH[("GitHub")]
    A -->|analysis| G["Gemini"]
    A -->|ticket| JI["Jira"]
    DO -->|"approved action"| GH
    DO -->|"approved action"| CP["Cloudflare Pages"]
    H(["Person"]) -->|"approve / reject<br/>separate token"| A

    A -.->|OTLP traces| NR
    A -.->|"OTLP, optional"| K["OpenTelemetry Collector<br/>(Kubernetes)"]
    K -.-> T["Jaeger or New Relic"]
```

Dotted lines are optional and off until configured.

| Component | Runs on | Owned by |
| --- | --- | --- |
| Agent, Durable Object | Cloudflare Workers | Wrangler (`worker/wrangler.toml`), deployed on merge |
| Dedup store, alert policy, conditions, webhook | Cloudflare KV, New Relic | Terraform (`terraform/`) or, before adopting it, `newrelic/alerts.py` |
| Dashboards | New Relic, Grafana | Python generators |
| OpenTelemetry Collector | Kubernetes | Kustomize (`k8s/`) |

## One incident, end to end

```mermaid
sequenceDiagram
    participant NR as New Relic
    participant A as Agent
    participant G as Gemini
    participant L as Ledger (Durable Object)
    participant J as Jira
    participant P as Person

    NR->>A: webhook (X-Webhook-Token)
    A-->>NR: 202, work continues in the background
    A->>A: dedup (KV), start trace
    par evidence
        A->>NR: 6 NRQL queries
    and
        A->>A: GitHub commits, failed step
    end
    A->>G: alert + evidence, JSON schema
    alt answered
        G-->>A: root cause, confidence, severity
        A->>A: policy decides
    else every model failed
        A->>A: escalate with the raw evidence
    end
    A->>L: propose(alert), never the AI's answer
    L->>L: allow-list, limits, read-only precheck
    A->>J: ticket with trace id and plan id
    P->>A: approve plan (X-Approval-Token)
    A->>L: claim, check again, execute once
    L->>L: alarm: verify, roll back if unhealthy
```

## Decisions and trade-offs

| Decision | Why | Cost |
| --- | --- | --- |
| **The agent stays on Workers** | It is a short, I/O-bound webhook handler: free, always on, no cluster to run | 30 s limit on background work; no long-lived processes |
| **Kubernetes only for the collector** | A collector holds a queue in memory, retries for minutes and needs several replicas: exactly what Workers cannot do | Only useful once several senders or backends exist. Today the agent can export straight to New Relic |
| **Terraform does not manage the Worker** | Wrangler already deploys it, with its Durable Object migrations. Two owners would undo each other's changes | Two tools; the KV id is copied from a Terraform output into `wrangler.toml` |
| **Alert rules in one JSON file** | Terraform and `alerts.py` read the same file and cannot disagree | One more file |
| **Durable Object for remediation, KV for dedup** | "Has this already run?" needs strong consistency. A rare double ticket does not | A migration that blocks `wrangler rollback` past it |
| **The model never chooses an action** | Remediation matches alert fields in code, so injected text cannot select or trigger one | New actions need code and review |
| **At-most-once execution** | Running a fix twice can be worse than not running it. Unknown outcome → a person | Some fixes need a manual finish |
| **Official OpenTelemetry SDK** | Standard data model and OTLP encoding instead of a home-made one | Bundle grew from about 20 KB to 133 KB (34 KB compressed) |
| **Evaluation scored by code** | Same answers, same score; no second model to trust | Phrase matching can miss a correct answer in unusual words |

## Failure scenarios

| Failure | What happens |
| --- | --- |
| Gemini down or slow | Fallback model, then a ticket with the raw evidence, marked "AI analysis unavailable" |
| Gemini hangs | The time budget is split between models and 11 s stay reserved for the ticket |
| New Relic or GitHub down | That evidence item says "query failed"; the investigation continues |
| Jira down | GitHub issue if enabled. Otherwise the dedup key is released, so the next notification is investigated again |
| Same incident fires again | `duplicate`, nothing created |
| Two people approve at once | One wins, the other gets 409 |
| Crash while executing an action | The plan becomes `needs_human`; it is never re-run |
| Fix makes things worse | Three bad checks in a row → rollback, or `failed` when the action cannot be undone |
| Trace backend down | Traces are lost, triage is unaffected |
| `WEBHOOK_TOKEN` missing | Webhooks are refused (503) instead of accepted from anyone |

### Bugs found in the audit and fixed in 3.1

1. **Lost incidents.** The dedup key was written before the investigation and never removed. If
   Gemini or Jira failed there was no ticket, and repeats were dropped for an hour.
2. **Cancelled investigations.** Cloudflare stops background work
   [30 s after the response](https://developers.cloudflare.com/workers/runtime-apis/context/), but two
   Gemini attempts alone could take 50 s.
3. **Silent failures.** A failed investigation only reached the console, not New Relic.
4. **A guardrail that trusted the model.** The "never auto-resolve" words were checked in the model's
   answer only. A log line that talked it into "harmless" could close a data-loss incident. The raw logs
   are checked now. Regression test: `worker/test/evals.test.ts`.
5. **Repeated webhook set-up.** Every run of `alerts.py` with `AGENT_URL` created another webhook.

## Known limits

- **Auto-resolve cannot trigger for New Relic alerts.** New Relic conditions only produce HIGH or
  CRITICAL issues ([New Relic FAQ, in Japanese](https://newrelic.com/jp/blog/how-to-relic/faq-workflow-1)),
  and policy always escalates those. That is safe, but the feature only applies to other alert sources.
- KV dedup is eventually consistent: two alerts within seconds in different regions can both pass.
- Evidence covers the last 30 minutes, so for the alert job (scheduled 4 times a day, started about 1.4 times a day by GitHub) it often shows only run summaries and resource use.
- GitHub delays and drops scheduled runs: up to 54 h between runs in Nov–Dec 2026. See [OBSERVABILITY.md](OBSERVABILITY.md#found-not-fixed-github-does-not-keep-the-jobs-schedule).
- If a background investigation is cancelled by the platform, no code runs to release its dedup key.
  The time budget makes that unlikely; a queue would rule it out.
