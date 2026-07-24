# AI Ops Agent

A small FastAPI service that receives error webhooks, asks Claude to triage
them, and either logs a simulated auto-remediation or opens a Jira issue for
human follow-up.

## How it works

1. `POST /webhook` receives `{service, error_message, severity, source}`.
2. The alert is sent to the Claude API, which returns a structured analysis:
   - `can_auto_resolve` — whether the issue is safe to auto-resolve
   - `summary` — a concise description of the problem
   - `suggested_action` — the recommended remediation or escalation step
   - `severity_score` — 1 (trivial) to 10 (critical)
3. If `can_auto_resolve` is true, a simulated remediation action is logged
   (no real remediation is performed).
4. Otherwise, a Jira issue is created via the Jira Cloud REST API, with the
   error details and Claude's analysis in the description.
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
| `ANTHROPIC_API_KEY` | Claude API key |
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
  "jira_issue_key": "OPS-123"
}
```

## Notes

- Auto-remediation is simulated only — the service logs the action it would
  take rather than performing any real remediation.
- Jira issue creation uses the Jira Cloud REST API v3 with basic auth
  (email + API token).
