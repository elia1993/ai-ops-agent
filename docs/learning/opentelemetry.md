# OpenTelemetry

## 1. What it is

A vendor-neutral standard for producing telemetry: APIs, SDKs, a wire format (OTLP) and a collector. It
is **not** a database or a dashboard. You instrument once and choose, or change, the backend later.

## 2. Why we use it here

Logs said "triage took 14 s". They could not say whether New Relic, Gemini or Jira used the time. A trace
shows it at a glance, and joins the ticket, the logs and a fix approved an hour later under one id.

## 3. How it works internally

1. `withSpan()` in `worker/src/tracing.ts` starts a **span**: name, start time, attributes, parent.
2. The parent comes from a **context**. We pass it explicitly inside `Settings`. Most Node apps use
   `AsyncLocalStorage` instead, which does it invisibly.
3. When a span ends, the SDK gives it to a **span processor**. Ours only collects spans in an array.
4. At the end of the request, `flush()` decides whether to keep the trace, serialises it to OTLP JSON
   and sends one POST to `/v1/traces`.

Why not the standard batch processor? It flushes on a timer. A Worker may be frozen right after the
response, so the timer might never fire. Ending the request with an explicit flush is the reliable option.

## 4. Terms

| Term | Meaning |
| --- | --- |
| Trace | All spans that share a trace id (16 bytes) |
| Span | One timed operation, with an 8-byte id and a parent |
| Span kind | `CLIENT` for outgoing calls, `INTERNAL` for our own steps |
| Attribute | Key and value on a span. Standard names are "semantic conventions" |
| Resource | Who sent it: `service.name`, version, environment |
| Context propagation | Handing the trace on, via the `traceparent` header: `00-<trace>-<span>-<flags>` |
| Head sampling | Decide at the start. Cheap, but blind to errors |
| Tail sampling | Decide at the end, with the full trace |
| Collector | Receivers → processors → exporters |

## 5. Troubleshooting

| Symptom | Likely cause |
| --- | --- |
| No traces | Endpoint empty; wrong header (401/403 is logged as "trace export failed"); ratio 0 |
| Spans not nested | A call used the outer `s` instead of the `s` that `withSpan` passes in |
| Attribute missing | Not in `ALLOWED_ATTRIBUTES` |
| All durations are 0 in Workers | The clock only advances on I/O, by design, to block timing attacks. CPU-only work looks instant |

## 6. Interview questions

**Traces, metrics or logs?** Metrics tell you *that* something is wrong, traces *where*, logs *why*.

**How did you keep errors while sampling?** The agent holds one incident's spans in memory, so it can
decide at the end: keep if the trace id falls inside the ratio, or if any span failed. In a large
distributed system you need a collector with tail sampling, and all spans of a trace must reach the same
collector instance.

**Why no sampling in your collector?** It has two replicas behind a normal Service. Spans of one trace
can land on different pods, so neither could judge the whole trace.

**How do you keep secrets out of traces?** An allow-list, in two places. A block-list fails open: it
misses what nobody thought of.

**What does tracing cost?** Bundle size went from about 20 to 133 KB, and there is one extra request
per incident.

## 7. Exercises

1. Run `KEEP=1 scripts/k8s_smoke.sh`, open Jaeger, find the trace. Which step took longest?
2. Add an attribute `evidence.window_minutes` without touching the allow-list. Watch it vanish, then
   make it appear. Which test fails on the way?
3. In `pipeline.ts`, inside `collect`, rename the callback's `s` to `_s`, so the calls use the outer one. See how the
   tree breaks, and which test catches it.
4. Set the ratio to 0 and cause an error. Explain why the trace still arrives.

## 8. Failure scenarios

| Scenario | Effect | Handling |
| --- | --- | --- |
| Backend down | Trace lost | 5 s limit, a warning, triage unaffected |
| Someone adds the prompt as an attribute | Could leak user data | Dropped by the agent, and again by the collector |
| Attacker sends a chosen `traceparent` | Joins an existing trace | Only read after the token check; malformed values are ignored |
