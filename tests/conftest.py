import pytest

from agent.config import Settings


@pytest.fixture
def settings(monkeypatch):
    for k, v in {
        "GEMINI_API_KEY": "test-gemini",
        "NEW_RELIC_USER_KEY": "test-nr",
        "NEW_RELIC_ACCOUNT_ID": "123",
        "GITHUB_TOKEN": "test-gh",
        "JIRA_DOMAIN": "x.atlassian.net",
        "JIRA_EMAIL": "ops@example.com",
        "JIRA_API_TOKEN": "test-jira",
        "JIRA_PROJECT_KEY": "KAN",
    }.items():
        monkeypatch.setenv(k, v)
    monkeypatch.delenv("WEBHOOK_TOKEN", raising=False)
    monkeypatch.delenv("NEW_RELIC_LICENSE_KEY", raising=False)
    return Settings()
