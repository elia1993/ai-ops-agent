# Setup

Every integration is optional; `/health` shows which are active. Agent secrets are set with
`npx wrangler secret put NAME` inside `worker/` (see [deploy.md](deploy.md)).

## 1. New Relic (EU)

- **License key** (ingest): API keys → `INGEST - LICENSE` (already exists).
  - GitHub, repo `stashly-android` → Settings → Secrets → Actions → `NEW_RELIC_LICENSE_KEY`
    (or `gh secret set NEW_RELIC_LICENSE_KEY --repo elia1993/stashly-android`).
  - Cloudflare → Workers & Pages → `stashly-web` → Settings → Variables and Secrets →
    add **secret** `NEW_RELIC_LICENSE_KEY` (Production), then redeploy.
  - Agent: `npx wrangler secret put NEW_RELIC_LICENSE_KEY` (its own triage telemetry).
- **User key** (query): API keys → Create a key → type **User** → name `ai-ops-agent`.
  - Agent: `npx wrangler secret put NEW_RELIC_USER_KEY` (`NEW_RELIC_ACCOUNT_ID` is already in `wrangler.toml`).
  - Alert rules: run `newrelic/alerts.py` locally with it (below).

## 2. Alert rules

With this script, or with Terraform ([INFRASTRUCTURE.md](../INFRASTRUCTURE.md)). Not both for the same account.

```bash
export NEW_RELIC_USER_KEY=...  NEW_RELIC_ACCOUNT_ID=8797184
python newrelic/alerts.py --dry-run          # shows what would be created
AGENT_URL=https://ai-ops-agent.<subdomain>.workers.dev WEBHOOK_TOKEN=<same as the agent> python newrelic/alerts.py
```

## 3. Grafana

1. Grafana Cloud → Connections → Add new connection → **Infinity** → Install.
2. Data sources → Add → Infinity → name it **New Relic (Infinity)**.
   - Authentication: *API Key Value pair*, key `API-Key`, value = the New Relic **User** key, in *Header*.
   - Allowed hosts: `https://api.eu.newrelic.com`.
3. Dashboards → New → Import → upload `grafana/stashly-overview.json` → choose the data source.
4. To change panels: edit `grafana/build_dashboard.py`, run it, re-import.

## 4. Gemini

Create a free key at https://aistudio.google.com/apikey → `npx wrangler secret put GEMINI_API_KEY`.

## 5. GitHub (evidence + optional issues)

Fine-grained token with read access to *contents* and *actions* for `stashly-android` and
`stashly-web` (add *issues: write* and set `GITHUB_ISSUES=true` for GitHub issues) → `GITHUB_TOKEN`.

## 6. Jira

API token from https://id.atlassian.com/manage-profile/security/api-tokens → `JIRA_*` variables.

## 7. Webhook token

Generate one (`python -c "import secrets;print(secrets.token_urlsafe(32))"`), set `WEBHOOK_TOKEN`
on the agent, use the same value in `newrelic/alerts.py` and as the `AI_OPS_WEBHOOK_TOKEN` secret in
`stashly-android` (the failure step sends it as `X-Webhook-Token`).
