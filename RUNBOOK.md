# Runbook

## Alerts

What the agent checks, and what a human does when it escalates.

| Condition | Usual causes | Human action |
| --- | --- | --- |
| `[stashly-web] AI failures` | Gemini model hanging/overloaded (`kind=timeout/overloaded`), App Check rejecting tokens (`app_check`), quota (`quota`). | Check `kind` breakdown in the ticket. Timeouts → confirm the lite-first fallback order; App Check → reCAPTCHA key/domain; quota → Firebase AI Logic usage. |
| `[stashly-web] AI slow` | Main model degraded; fallback carrying the load. | Usually self-heals; if it lasts > 1 day, swap model order. |
| `[stashly-web] JavaScript errors spike` | A bad deploy. | Look at the commits listed in the ticket; roll back via Cloudflare Pages deployments. |
| `[stashly-alert-job] Push send failures` | Expired Firebase credentials, FCM outage. | Check the failing run; rotate the service-account secret if auth errors. |
| `[stashly-alert-job] No run for 26 hours` | GitHub skipped the schedule, workflow disabled (60 days without commits), credentials step failing before reporting. | Actions tab → re-run; re-enable the workflow; check the secrets. |

## A ticket says "AI analysis unavailable"

Every Gemini model failed. The evidence in the ticket is real; the cause is not determined.

1. In New Relic: `SELECT count(*) FROM Log WHERE event = 'dependency_error' AND target = 'gemini' FACET status SINCE 1 hour ago`
2. 429 = quota. 503 = Google overloaded, wait. 400 or 403 = key or model name. 0 = timeout.
3. The agent recovers by itself. For 403, set the secret again.

## No tickets arrive

1. `curl https://<agent>/health`: is `webhook_auth` true, and `jira`?
2. New Relic → Workflows → the agent's workflow → history. **401** = the tokens differ. **503** = `WEBHOOK_TOKEN` is not set on the Worker.
3. `SELECT * FROM Log WHERE event = 'triage' SINCE 1 day ago`. `failed` shows `error_type`. `duplicate` means dedup worked.
4. `cd worker && npx wrangler tail` while you send a test with `scripts/demo_incident.sh`.

## Remediation

### The actions

| Action | Risk | Runs when | Undo |
| --- | --- | --- | --- |
| Re-enable the expiry-alert workflow | low | "No run for 26 hours", and GitHub paused it for inactivity | Disable it again |
| Re-run the failed expiry-alert job, once | medium | The job reported a failure and this run was never retried | None: notifications cannot be unsent |
| Roll the website back | high | "JavaScript errors spike", and the last deploy is under 24 h old | Put the current deployment back |

### Approve or reject

The ticket shows the plan id. Plans expire after 60 minutes.

```bash
AGENT=https://<agent>; ID=<plan id>
curl -s "$AGENT/remediation/$ID" -H "X-Approval-Token: $APPROVAL_TOKEN"            # plan + audit log
curl -s "$AGENT/remediation/$ID/approve" -H "X-Approval-Token: $APPROVAL_TOKEN" -d '{"actor":"elia"}'
curl -s "$AGENT/remediation/$ID/reject"  -H "X-Approval-Token: $APPROVAL_TOKEN" -d '{"actor":"elia"}'
```

Before approving, ask: does the evidence support this cause? What if it is wrong? Can it be undone?

| Status | Meaning and next step |
| --- | --- |
| `awaiting_approval` | Your decision |
| `not_applicable` | A check or limit said no; `detail` says which |
| `verifying` | Done; checked every 30 s for up to 10 minutes |
| `succeeded` | Verified. Still find out why it happened |
| `rolled_back`, `failed` | It did not help. That action is blocked for 24 h: investigate |
| `needs_human` | **The outcome is unknown. Check the target yourself** before doing anything else |

"The run is still finishing" on approval is normal: the job reports from inside its own run. Try again in a minute.

### Switching it on

One step at a time. Each is a change in `worker/wrangler.toml` or a secret.

1. **Dry run.** Set `APPROVAL_TOKEN` and the two `REMEDIATION_*` tokens plus `CLOUDFLARE_ACCOUNT_ID`, then
   `REMEDIATION_MODE = "dry_run"`. Plans are recorded and nothing changes.
2. Read the plans for a few weeks. Would you have approved each one?
3. **Live.** `REMEDIATION_MODE = "live"`. Everything still waits for approval.
4. Optional: `REMEDIATION_AUTO_APPROVE_LOW_RISK = "true"`. Medium and high can never skip approval.

**Emergency stop:** set `REMEDIATION_MODE = "off"` and deploy. Nothing new is proposed or approved.
Actions already executed are still verified, and rolled back if they are unhealthy.

**Status:** tested in the real Workers runtime against stub APIs. No action has run against the real
GitHub or Cloudflare APIs. Start with the dry run.

## The collector

| Symptom | Check |
| --- | --- |
| Pods not starting | `kubectl -n observability describe pod`. `CreateContainerConfigError` = the secret is missing |
| `OOMKilled` | Raise the memory limit and `GOMEMLIMIT` together |
| 401 for senders | Token differs, or the header is not `Authorization: Bearer ...` |
| Traces arrive but not in the backend | `kubectl -n observability logs deploy/otel-collector`: look for export errors, then the network policy |
| An attribute is missing | It is not on the allow-list, in the agent or in `collector.yaml` |
