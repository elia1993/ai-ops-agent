# Runbook

What the agent checks, and what a human does when it escalates.

| Condition | Usual causes | Human action |
| --- | --- | --- |
| `[stashly-web] AI failures` | Gemini model hanging/overloaded (`kind=timeout/overloaded`), App Check rejecting tokens (`app_check`), quota (`quota`). | Check `kind` breakdown in the ticket. Timeouts → confirm the lite-first fallback order; App Check → reCAPTCHA key/domain; quota → Firebase AI Logic usage. |
| `[stashly-web] AI slow` | Main model degraded; fallback carrying the load. | Usually self-heals; if it lasts > 1 day, swap model order. |
| `[stashly-web] JavaScript errors spike` | A bad deploy. | Look at the commits listed in the ticket; roll back via Cloudflare Pages deployments. |
| `[stashly-alert-job] Push send failures` | Expired Firebase credentials, FCM outage. | Check the failing run; rotate the service-account secret if auth errors. |
| `[stashly-alert-job] No run for 26 hours` | GitHub skipped the schedule, workflow disabled (60 days without commits), credentials step failing before reporting. | Actions tab → re-run; re-enable the workflow; check the secrets. |
