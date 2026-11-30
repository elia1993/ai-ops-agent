"""Escalation: a Jira issue with the AI analysis and the evidence."""

import httpx

from agent.config import Settings
from agent.models import Alert, Analysis, EvidenceItem


def _p(text: str) -> dict:
    return {"type": "paragraph", "content": [{"type": "text", "text": text or "-"}]}


def _h(text: str) -> dict:
    return {"type": "heading", "attrs": {"level": 3}, "content": [{"type": "text", "text": text}]}


def _code(text: str) -> dict:
    return {"type": "codeBlock", "content": [{"type": "text", "text": text[:3000] or "-"}]}


def build_description(alert: Alert, analysis: Analysis, evidence: list[EvidenceItem], reason: str) -> dict:
    content = [
        _h("Summary"),
        _p(analysis.summary),
        _h("Root cause (AI)"),
        _p(f"{analysis.root_cause}  (confidence {analysis.confidence:.0%}, severity {analysis.severity_score}/10)"),
        _h("Suggested action"),
        _p(analysis.suggested_action),
        _h("Why a human"),
        _p(reason),
        _h("Alert"),
        _p(f"service: {alert.service} | source: {alert.source} | severity: {alert.severity}"),
    ]
    if alert.incident_url:
        content.append(_p(f"Incident: {alert.incident_url}"))
    content.append(_code(alert.error_message))
    content.append(_h("Evidence"))
    for e in evidence:
        content.append(_p(f"[{e.source}] {e.title}" + (f" - {e.link}" if e.link else "")))
        content.append(_code(e.detail))
    return {"type": "doc", "version": 1, "content": content}


def create_issue(alert: Alert, analysis: Analysis, evidence: list[EvidenceItem], reason: str, settings: Settings) -> str:
    payload = {
        "fields": {
            "project": {"key": settings.jira_project_key},
            "summary": f"[{alert.service}] {analysis.summary[:120]}",
            "description": build_description(alert, analysis, evidence, reason),
            "issuetype": {"name": settings.jira_issue_type},
            "labels": ["ai-ops-agent", alert.service.replace(" ", "-")],
        }
    }
    r = httpx.post(
        f"https://{settings.jira_domain}/rest/api/3/issue",
        json=payload,
        auth=(settings.jira_email, settings.jira_api_token),
        headers={"Accept": "application/json"},
        timeout=15.0,
    )
    r.raise_for_status()
    return r.json()["key"]


def configured(settings: Settings) -> bool:
    return all([settings.jira_domain, settings.jira_email, settings.jira_api_token, settings.jira_project_key])
