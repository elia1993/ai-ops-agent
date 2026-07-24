from dotenv import load_dotenv

load_dotenv()

import logging
from datetime import datetime, timezone

from fastapi import FastAPI, HTTPException

from claude_service import analyze_alert
from jira_service import create_jira_issue
from models import WebhookAlert

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("ai-ops-agent")

app = FastAPI(title="AI Ops Agent")


@app.get("/health")
def health() -> dict:
    return {"status": "ok"}


@app.post("/webhook")
def webhook(alert: WebhookAlert) -> dict:
    try:
        analysis = analyze_alert(alert)
    except Exception as exc:
        logger.exception("Claude analysis failed for service=%s", alert.service)
        raise HTTPException(status_code=502, detail=f"Claude analysis failed: {exc}") from exc

    if analysis.can_auto_resolve:
        logger.info(
            "[SIMULATED REMEDIATION] time=%s service=%s source=%s severity_score=%s action=%s",
            datetime.now(timezone.utc).isoformat(),
            alert.service,
            alert.source,
            analysis.severity_score,
            analysis.suggested_action,
        )
        return {"status": "auto_resolved", "analysis": analysis.model_dump()}

    try:
        issue = create_jira_issue(alert, analysis)
    except Exception as exc:
        logger.exception("Jira issue creation failed for service=%s", alert.service)
        raise HTTPException(status_code=502, detail=f"Jira issue creation failed: {exc}") from exc

    logger.info(
        "[ESCALATED] service=%s severity_score=%s jira_issue=%s",
        alert.service,
        analysis.severity_score,
        issue.get("key"),
    )
    return {
        "status": "escalated",
        "analysis": analysis.model_dump(),
        "jira_issue_key": issue.get("key"),
    }
