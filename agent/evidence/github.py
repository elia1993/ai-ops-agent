"""Evidence from GitHub: what changed recently, and the failing run.

Many incidents follow a change, so the agent lists the last commits of the
service's repo, and when the alert came from a GitHub Actions run it adds
which job and step failed.
"""

import httpx

from agent.config import SERVICE_REPOS, Settings
from agent.models import Alert, EvidenceItem

API = "https://api.github.com"


def _get(settings: Settings, path: str, params: dict | None = None) -> dict | list:
    headers = {"Accept": "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28"}
    if settings.github_token:
        headers["Authorization"] = f"Bearer {settings.github_token}"
    r = httpx.get(f"{API}{path}", params=params, headers=headers, timeout=15.0)
    r.raise_for_status()
    return r.json()


def repo_for(service: str) -> str | None:
    return SERVICE_REPOS.get(service)


def collect(alert: Alert, settings: Settings) -> list[EvidenceItem]:
    repo = repo_for(alert.service)
    if not repo or not settings.github_token:
        return []
    items: list[EvidenceItem] = []
    try:
        commits = _get(settings, f"/repos/{repo}/commits", {"per_page": 5})
        lines = [
            f"{c['sha'][:7]} {c['commit']['author']['date'][:16]} {c['commit']['message'].splitlines()[0][:100]}" for c in commits
        ]
        items.append(
            EvidenceItem(
                source="github",
                title=f"Recent commits in {repo}",
                detail="\n".join(lines),
                link=f"https://github.com/{repo}/commits",
            )
        )
    except Exception as exc:
        items.append(EvidenceItem(source="github", title=f"Recent commits (failed: {type(exc).__name__})", detail=""))

    if alert.github_run_id:
        try:
            jobs = _get(settings, f"/repos/{repo}/actions/runs/{alert.github_run_id}/jobs")["jobs"]
            failed = []
            for job in jobs:
                for step in job.get("steps", []):
                    if step.get("conclusion") == "failure":
                        failed.append(f"job '{job['name']}' failed at step '{step['name']}'")
            items.append(
                EvidenceItem(
                    source="github",
                    title="Failing workflow run",
                    detail="\n".join(failed) or "no failed step reported",
                    link=f"https://github.com/{repo}/actions/runs/{alert.github_run_id}",
                )
            )
        except Exception as exc:
            items.append(EvidenceItem(source="github", title=f"Workflow run (failed: {type(exc).__name__})", detail=""))
    return items
