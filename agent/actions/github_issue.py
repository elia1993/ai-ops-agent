"""Optional: also open a GitHub issue in the service's repo."""

import httpx

from agent.config import Settings
from agent.evidence.github import API, repo_for
from agent.models import Alert, Analysis, EvidenceItem


def create_issue(alert: Alert, analysis: Analysis, evidence: list[EvidenceItem], settings: Settings) -> str | None:
    repo = repo_for(alert.service)
    if not (repo and settings.github_token and settings.github_issues):
        return None
    ev = "\n".join(
        f"- **[{e.source}] {e.title}**" + (f" ([link]({e.link}))" if e.link else "") + f"\n  ```\n  {e.detail[:800]}\n  ```"
        for e in evidence
    )
    body = (
        f"**Root cause (AI, {analysis.confidence:.0%} confident):** {analysis.root_cause}\n\n"
        f"**Suggested action:** {analysis.suggested_action}\n\n"
        f"**Alert:** `{alert.service}` from {alert.source}, severity {alert.severity}\n\n"
        f"```\n{alert.error_message[:1500]}\n```\n\n### Evidence\n{ev or '_none_'}\n\n_Opened by the AI Ops Agent._"
    )
    r = httpx.post(
        f"{API}/repos/{repo}/issues",
        json={"title": f"[ai-ops] {analysis.summary[:100]}", "body": body, "labels": ["ai-ops-agent"]},
        headers={"Authorization": f"Bearer {settings.github_token}", "Accept": "application/vnd.github+json"},
        timeout=15.0,
    )
    r.raise_for_status()
    return r.json()["html_url"]
