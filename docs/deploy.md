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
npx wrangler secret put WEBHOOK_TOKEN
```

Non-secret settings (`NEW_RELIC_ACCOUNT_ID`, model, guardrail thresholds) are `[vars]` in `wrangler.toml`.

## 3. First deploy

```bash
npx wrangler deploy        # prints https://ai-ops-agent.<subdomain>.workers.dev
curl https://ai-ops-agent.<subdomain>.workers.dev/health
```

## 4. Automatic deploys from GitHub

Repository → Settings → Secrets and variables → Actions:

| Kind | Name | Value |
| --- | --- | --- |
| Secret | `CLOUDFLARE_API_TOKEN` | Cloudflare → My Profile → API Tokens → *Edit Cloudflare Workers* template |
| Variable | `CLOUDFLARE_ACCOUNT_ID` | Cloudflare dashboard → Workers & Pages → Account ID |
| Variable | `AGENT_URL` | the `workers.dev` URL from step 3 |

`deploy.yml` then runs after CI passes on `main` and smoke-tests `/health`.

## Rollback

`npx wrangler rollback` (or Workers & Pages → ai-ops-agent → Deployments → Rollback).
