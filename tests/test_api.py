import importlib

from fastapi.testclient import TestClient

from agent.models import Analysis


def make_client(monkeypatch, token=""):
    if token:
        monkeypatch.setenv("WEBHOOK_TOKEN", token)
    from agent import main

    importlib.reload(main)
    calls = {"jira": 0}
    monkeypatch.setattr("agent.pipeline.newrelic.collect", lambda a, s: [])
    monkeypatch.setattr("agent.pipeline.github.collect", lambda a, s: [])
    monkeypatch.setattr(
        "agent.pipeline.analyzer.analyze",
        lambda a, e, s: Analysis(
            summary="AI failures spiking",
            root_cause="Gemini flash timeouts",
            confidence=0.85,
            severity_score=6,
            can_auto_resolve=False,
            suggested_action="Use the lite model first",
        ),
    )

    def fake_jira(*args):
        calls["jira"] += 1
        return "KAN-42"

    monkeypatch.setattr("agent.pipeline.jira.create_issue", fake_jira)
    return TestClient(main.app), calls, main


def test_health_lists_integrations(settings, monkeypatch):
    client, _, _ = make_client(monkeypatch)
    body = client.get("/health").json()
    assert body["status"] == "ok" and body["integrations"]["gemini"] is True


def test_legacy_webhook_escalates_to_jira_once(settings, monkeypatch):
    client, calls, _ = make_client(monkeypatch)
    alert = {"service": "stashly-web", "error_message": "AI failures", "severity": "high", "source": "newrelic"}
    first = client.post("/webhook", json=alert).json()
    assert first["status"] == "escalated" and first["jira_issue_key"] == "KAN-42"
    assert client.post("/webhook", json=alert).json()["status"] == "duplicate"
    assert calls["jira"] == 1


def test_token_is_enforced_when_set(settings, monkeypatch):
    client, _, _ = make_client(monkeypatch, token="s3cret")
    alert = {"service": "stashly-web", "error_message": "x", "severity": "low", "source": "test"}
    assert client.post("/webhook", json=alert).status_code == 401
    assert client.post("/webhook", json=alert, headers={"X-Webhook-Token": "s3cret"}).status_code == 200


def test_newrelic_payload_mapping(settings, monkeypatch):
    _, _, main = make_client(monkeypatch)
    a = main.alert_from_newrelic(
        {
            "issueId": "abc",
            "conditionName": "[stashly-alert-job] No alerts sent in 24h",
            "title": "No alerts sent",
            "priority": "CRITICAL",
            "issuePageUrl": "https://nr/x",
        }
    )
    assert (a.service, a.severity, a.incident_id, a.source) == ("stashly-alert-job", "critical", "abc", "newrelic")
