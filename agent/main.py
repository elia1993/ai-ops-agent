"""HTTP entry points (FastAPI on Cloud Run)."""

import hmac
import logging
import re

from fastapi import FastAPI, Header, HTTPException

from agent.config import Settings
from agent.dedup import Deduper
from agent.models import Alert, TriageResult
from agent.pipeline import investigate

logging.basicConfig(level=logging.INFO)
log = logging.getLogger("ai-ops-agent")

app = FastAPI(title="AI Ops Agent", version="2.0.0")
settings = Settings()
deduper = Deduper(settings.dedup_minutes)


def _check_token(token: str | None) -> None:
    """Shared-secret header. Off when WEBHOOK_TOKEN is unset (backwards compatible)."""
    if settings.webhook_token and not hmac.compare_digest(token or "", settings.webhook_token):
        raise HTTPException(status_code=401, detail="invalid webhook token")


def _run(alert: Alert) -> TriageResult:
    try:
        return investigate(alert, settings, deduper)
    except Exception as exc:
        log.exception("investigation failed for service=%s", alert.service)
        raise HTTPException(status_code=502, detail=f"investigation failed: {type(exc).__name__}: {exc}") from exc


@app.get("/health")
def health() -> dict:
    return {
        "status": "ok",
        "version": app.version,
        "integrations": {
            "gemini": bool(settings.gemini_api_key),
            "newrelic_evidence": bool(settings.newrelic_user_key and settings.newrelic_account_id),
            "github_evidence": bool(settings.github_token),
            "jira": bool(settings.jira_domain and settings.jira_api_token),
            "webhook_auth": bool(settings.webhook_token),
        },
    }


@app.post("/webhook", response_model=TriageResult)
def webhook(alert: Alert, x_webhook_token: str | None = Header(default=None)) -> TriageResult:
    """Generic alerts, e.g. a failed GitHub Actions job."""
    _check_token(x_webhook_token)
    return _run(alert)


SERVICE_IN_TITLE = re.compile(r"\[([a-z0-9-]+)\]")


def alert_from_newrelic(payload: dict) -> Alert:
    """New Relic workflow webhook -> Alert. Condition names start with the
    service in brackets, e.g. '[stashly-web] AI failures', so the agent knows
    which service and repo to investigate."""
    title = str(payload.get("conditionName") or payload.get("title") or "New Relic alert")
    match = SERVICE_IN_TITLE.search(title)
    return Alert(
        service=match.group(1) if match else "unknown",
        error_message=str(payload.get("title") or title),
        severity=str(payload.get("priority") or "unknown").lower(),
        source="newrelic",
        incident_id=str(payload.get("issueId") or "") or None,
        condition_name=title,
        incident_url=payload.get("issuePageUrl"),
        started_at=str(payload.get("createdAt") or "") or None,
    )


@app.post("/webhook/newrelic", response_model=TriageResult)
def webhook_newrelic(payload: dict, x_webhook_token: str | None = Header(default=None)) -> TriageResult:
    """New Relic alert workflow destination."""
    _check_token(x_webhook_token)
    return _run(alert_from_newrelic(payload))
