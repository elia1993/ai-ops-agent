import os

import httpx

from models import AlertAnalysis, WebhookAlert


def create_jira_issue(alert: WebhookAlert, analysis: AlertAnalysis) -> dict:
    domain = os.environ["JIRA_DOMAIN"]
    email = os.environ["JIRA_EMAIL"]
    api_token = os.environ["JIRA_API_TOKEN"]
    project_key = os.environ["JIRA_PROJECT_KEY"]
    issue_type = os.environ.get("JIRA_ISSUE_TYPE", "Task")

    description_content = [
        {"type": "paragraph", "content": [{"type": "text", "text": f"Service: {alert.service}"}]},
        {"type": "paragraph", "content": [{"type": "text", "text": f"Source: {alert.source}"}]},
        {"type": "paragraph", "content": [{"type": "text", "text": f"Reported severity: {alert.severity}"}]},
        {"type": "paragraph", "content": [{"type": "text", "text": f"AI severity score: {analysis.severity_score}/10"}]},
        {"type": "paragraph", "content": [{"type": "text", "text": "Error message:"}]},
        {"type": "codeBlock", "content": [{"type": "text", "text": alert.error_message}]},
        {"type": "paragraph", "content": [{"type": "text", "text": "AI summary:"}]},
        {"type": "paragraph", "content": [{"type": "text", "text": analysis.summary}]},
        {"type": "paragraph", "content": [{"type": "text", "text": "Suggested action:"}]},
        {"type": "paragraph", "content": [{"type": "text", "text": analysis.suggested_action}]},
    ]

    payload = {
        "fields": {
            "project": {"key": project_key},
            "summary": f"[{alert.service}] {analysis.summary[:120]}",
            "description": {
                "type": "doc",
                "version": 1,
                "content": description_content,
            },
            "issuetype": {"name": issue_type},
        }
    }

    response = httpx.post(
        f"https://{domain}/rest/api/3/issue",
        json=payload,
        auth=(email, api_token),
        headers={"Accept": "application/json", "Content-Type": "application/json"},
        timeout=10.0,
    )
    response.raise_for_status()
    return response.json()
