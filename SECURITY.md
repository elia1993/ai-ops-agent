# Security

## Threats and controls

| Threat | Control |
| --- | --- |
| Fake alerts | Shared token compared in constant time. No token configured = refused. 64 KB limit |
| **Prompt injection** through logs or commits | The model only advises. Policy reads the raw logs too. Actions are matched from alert fields, never from the answer |
| NRQL injection through the service name | Quoted, with a test |
| Someone who can send alerts approves their own fix | Separate `APPROVAL_TOKEN`; the API refuses to work if it equals the webhook token |
| Action aimed at the wrong target | Targets are constants. The run id must be numeric and belong to the allow-listed workflow on `main` |
| Repeated or runaway actions | One open plan per target, 60 min cooldown, 2 per day, stop after a failure |
| Data leaking into traces | Allow-list in the agent and again in the collector |
| Compromised container | Non-root, read-only, no capabilities, no API token, restricted namespace, network policy |

## Credentials

| Secret | Smallest scope that works |
| --- | --- |
| `GITHUB_TOKEN` | Fine-grained: contents and actions **read**, on the Stashly repositories |
| `REMEDIATION_GITHUB_TOKEN` | Fine-grained: actions **write**, on `stashly-android` only |
| `REMEDIATION_CLOUDFLARE_TOKEN` | Cloudflare Pages: Edit |
| `NEW_RELIC_USER_KEY` | Has its user's rights. Use a user with read-only access |
| `NEW_RELIC_LICENSE_KEY` | Ingest only |
| `JIRA_API_TOKEN` | An account that can only create issues in the project |
| `WEBHOOK_TOKEN`, `APPROVAL_TOKEN` | 32 random bytes each, different from each other |

Reading and writing use different tokens, so the investigation path cannot change anything.
Leave the remediation tokens unset until you use the feature.

## Review of 3.1

Checked: runtime dependencies (`npm audit`: 0 findings; 3 high ones in dev tools fixed), a pattern scan
of the Git history for common key formats (none found), every outside call has a timeout, error messages
do not enter traces, container and network settings. This was a self-review, **not a penetration test**.

## Known gaps

- **The approver's name is self-reported.** The token proves someone may approve, not who they are. For
  real identities put Cloudflare Access in front of `/remediation`.
- No rate limit on the webhook. A leaked token could use up the Gemini quota. Cloudflare rate-limiting
  rules can cover it.
- Logs sent to Gemini are not scrubbed by the agent. It relies on Stashly not logging personal data.
  Check Google's data terms for the tier you use.
- `/health` is public and shows which integrations are configured, but no values.
- Terraform state contains the webhook token.
- GitHub Actions are pinned to major versions, not commit hashes.
