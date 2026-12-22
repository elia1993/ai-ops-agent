# Deploying to Cloudflare Workers

Free plan, no card. One-time setup, then every merge to `main` deploys automatically.

## 1. Log in and create the dedup store

```bash
cd worker && npm install
npx wrangler login                       # opens the browser; approve once
npx wrangler kv namespace create DEDUP   # copy the printed id into wrangler.toml ([[kv_namespaces]])
```

## 2. Runtime secrets (stored in Cloudflare, never in git)

```bash
npx wrangler secret put GEMINI_API_KEY
npx wrangler secret put NEW_RELIC_USER_KEY
npx wrangler secret put NEW_RELIC_LICENSE_KEY
npx wrangler secret put GITHUB_TOKEN
npx wrangler secret put JIRA_DOMAIN
npx wrangler secret put JIRA_EMAIL
npx wrangler secret put JIRA_API_TOKEN
npx wrangler secret put JIRA_PROJECT_KEY
npx wrangler secret put WEBHOOK_TOKEN      # required: without it webhooks are refused
```

Non-secret settings (`NEW_RELIC_ACCOUNT_ID`, model, guardrail thresholds) are `[vars]` in `wrangler.toml`.

## 3. First deploy

```bash
npx wrangler deploy        # prints https://ai-ops-agent.<subdomain>.workers.dev
curl https://ai-ops-agent.<subdomain>.workers.dev/health
```

## 4. Automatic deploys (Cloudflare Workers Builds)

The Worker is connected to this repository in Cloudflare: Workers & Pages → ai-ops-agent →
Settings → Builds.

| Setting | Value |
| --- | --- |
| Repository / branch | `elia1993/ai-ops-agent` / `main` |
| Path | `/worker` |
| Build command | `npm ci && npm run typecheck && npx vitest run` (a failing test stops the deploy) |
| Deploy command | `npx wrangler deploy` |
| Token | a dedicated build token, managed by Cloudflare (never stored in GitHub) |

Every merge to `main` builds, tests and deploys. GitHub Actions CI still runs on every PR.

Optional features (tracing, remediation) have their own secrets: see [OBSERVABILITY.md](../OBSERVABILITY.md)
and [RUNBOOK.md](../RUNBOOK.md).

## Rollback

**3.1 adds a Durable Object: you cannot roll back from it to 3.0.** See [INFRASTRUCTURE.md](../INFRASTRUCTURE.md#rollback).


`npx wrangler rollback` (or Workers & Pages → ai-ops-agent → Deployments → Rollback).
