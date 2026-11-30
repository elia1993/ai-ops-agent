"""All configuration comes from environment variables (12-factor).

Secrets are injected by Cloud Run (Secret Manager / env vars) or a local
.env file; none are ever committed. Every integration is optional: when its
settings are missing the agent skips it and says so in the result.
"""

import os
from dataclasses import dataclass, field

from dotenv import load_dotenv

load_dotenv()  # local runs read .env; on Cloud Run the env vars are set by the service


def _env(name: str, default: str = "") -> str:
    return os.environ.get(name, default).strip()


@dataclass(frozen=True)
class Settings:
    # AI analysis (Gemini REST API, free tier)
    gemini_api_key: str = field(default_factory=lambda: _env("GEMINI_API_KEY"))
    gemini_model: str = field(default_factory=lambda: _env("GEMINI_MODEL", "gemini-flash-latest"))

    # Evidence: New Relic (NerdGraph, EU region by default)
    newrelic_user_key: str = field(default_factory=lambda: _env("NEW_RELIC_USER_KEY"))
    newrelic_account_id: str = field(default_factory=lambda: _env("NEW_RELIC_ACCOUNT_ID"))
    newrelic_graphql_url: str = field(
        default_factory=lambda: _env("NEW_RELIC_GRAPHQL_URL", "https://api.eu.newrelic.com/graphql")
    )

    # The agent's own telemetry (New Relic Log API)
    newrelic_license_key: str = field(default_factory=lambda: _env("NEW_RELIC_LICENSE_KEY"))
    newrelic_log_url: str = field(default_factory=lambda: _env("NEW_RELIC_LOG_URL", "https://log-api.eu.newrelic.com/log/v1"))

    # Evidence + issues: GitHub (read-only token is enough for evidence)
    github_token: str = field(default_factory=lambda: _env("GITHUB_TOKEN"))
    github_issues: bool = field(default_factory=lambda: _env("GITHUB_ISSUES", "false").lower() == "true")

    # Escalation: Jira Cloud
    jira_domain: str = field(default_factory=lambda: _env("JIRA_DOMAIN"))
    jira_email: str = field(default_factory=lambda: _env("JIRA_EMAIL"))
    jira_api_token: str = field(default_factory=lambda: _env("JIRA_API_TOKEN"))
    jira_project_key: str = field(default_factory=lambda: _env("JIRA_PROJECT_KEY"))
    jira_issue_type: str = field(default_factory=lambda: _env("JIRA_ISSUE_TYPE", "Task"))

    # Inbound webhook protection (shared secret header). Empty = open.
    webhook_token: str = field(default_factory=lambda: _env("WEBHOOK_TOKEN"))

    # Guardrails for auto-resolution
    auto_resolve_max_severity: int = field(default_factory=lambda: int(_env("AUTO_RESOLVE_MAX_SEVERITY", "3")))
    auto_resolve_min_confidence: float = field(default_factory=lambda: float(_env("AUTO_RESOLVE_MIN_CONFIDENCE", "0.8")))
    dedup_minutes: int = field(default_factory=lambda: int(_env("DEDUP_MINUTES", "60")))


# Which GitHub repo holds the code for each monitored service.
SERVICE_REPOS = {
    "stashly-alert-job": "elia1993/stashly-android",
    "stashly-android-notifications": "elia1993/stashly-android",
    "stashly-android": "elia1993/stashly-android",
    "stashly-web": "elia1993/stashly-web",
    "ai-ops-agent": "elia1993/ai-ops-agent",
}
