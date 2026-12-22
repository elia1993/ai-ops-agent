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
    E1 --> N1["POST newrelic ×4"]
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
