# AI Ops Agent

A small FastAPI service that receives error webhooks, asks Gemini to triage
them, and either logs a simulated auto-remediation or opens a Jira issue for
human follow-up.

## Deployment

Deployed on Google Cloud Run:

```
https://ai-ops-agent-782832017622.us-central1.run.app
```

## Architecture

```mermaid
flowchart LR
    A[Alert source\ne.g. GitHub Actions, Datadog] -->|POST /webhook| B[FastAPI app\nCloud Run container]
    B --> C[Gemini API\ngemini-flash-latest]
    C -->|can_auto_resolve = true| D[Log simulated\nremediation]
    C -->|can_auto_resolve = false| E[Jira Cloud REST API v3]
    E --> F[(Jira project)]
    B -.->|GET /health| B
```

## Production integration

The `notifications.yml` GitHub Actions workflow in the
[`stashly-android`](https://github.com/elia1993/stashly-android) repo reports
its own failures to this agent: a step conditioned on `if: failure()` POSTs
`{service, error_message, severity, source}` to this service's `/webhook`
endpoint, with the workflow name, run ID, and job details in
`error_message`. This has been verified end-to-end against the live
deployment — including a deliberately triggered failure — with Gemini
escalating the alert and the agent opening real Jira issues (e.g. `KAN-3`,
`KAN-4`) in response.

## How it works

1. `POST /webhook` receives `{service, error_message, severity, source}`.
2. The alert is sent to the Gemini API (`gemini-flash-latest`, Google's
   free-tier flash model alias), which returns a structured analysis:
   - `can_auto_resolve` — whether the issue is safe to auto-resolve
   - `summary` — a concise description of the problem
   - `suggested_action` — the recommended remediation or escalation step
   - `severity_score` — 1 (trivial) to 10 (critical)
3. If `can_auto_resolve` is true, a simulated remediation action is logged
   (no real remediation is performed).
4. Otherwise, a Jira issue is created via the Jira Cloud REST API, with the
   error details and Gemini's analysis in the description.
5. `GET /health` returns a basic liveness check.

## Setup

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
# fill in .env with your credentials
```

### Required environment variables

| Variable | Description |
| --- | --- |
| `GEMINI_API_KEY` | Google Gemini API key ([create one here](https://aistudio.google.com/apikey), free tier) |
| `JIRA_API_TOKEN` | Jira API token ([create one here](https://id.atlassian.com/manage-profile/security/api-tokens)) |
| `JIRA_EMAIL` | Email address associated with the Jira API token |
| `JIRA_DOMAIN` | Your Jira Cloud domain, e.g. `your-domain.atlassian.net` |
| `JIRA_PROJECT_KEY` | Key of the Jira project issues should be created in |
| `JIRA_ISSUE_TYPE` | Optional. Issue type name to create (default `Task`) |

## Run

```bash
uvicorn main:app --reload
```

## Example request

```bash
curl -X POST http://localhost:8000/webhook \
  -H "Content-Type: application/json" \
  -d '{
    "service": "checkout-api",
    "error_message": "Connection pool exhausted: timeout waiting for connection from pool",
    "severity": "high",
    "source": "datadog"
  }'
```

Auto-resolved response:

```json
{
  "status": "auto_resolved",
  "analysis": {
    "can_auto_resolve": true,
    "summary": "...",
    "suggested_action": "...",
    "severity_score": 4
  }
}
```

Escalated response:

```json
{
  "status": "escalated",
  "analysis": { "...": "..." },
  "jira_issue_key": "KAN-123"
}
```

## Notes

- Auto-remediation is simulated only — the service logs the action it would
  take rather than performing any real remediation.
- Jira issue creation uses the Jira Cloud REST API v3 with basic auth
  (email + API token).
