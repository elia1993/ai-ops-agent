import json

import httpx
import pytest

from agent import analyzer
from agent.models import Alert, EvidenceItem

ALERT = Alert(service="stashly-alert-job", error_message="0 notifications sent for 24h", source="newrelic")
EVIDENCE = [EvidenceItem(source="newrelic", title="Latest run summaries", detail="notifications_sent=0, send_failures=150")]


def gemini_reply(payload: dict):
    def fake_post(url, json=None, headers=None, timeout=None):
        assert "gemini-flash-latest:generateContent" in url
        assert headers["x-goog-api-key"] == "test-gemini"
        assert json["generationConfig"]["responseMimeType"] == "application/json"
        assert "Latest run summaries" in json["contents"][0]["parts"][0]["text"]
        return httpx.Response(
            200, json={"candidates": [{"content": {"parts": [{"text": payload_text}]}}]}, request=httpx.Request("POST", url)
        )

    payload_text = json.dumps(payload)
    return fake_post


def test_parses_and_clamps(settings, monkeypatch):
    monkeypatch.setattr(
        httpx,
        "post",
        gemini_reply(
            {
                "summary": "All pushes failing",
                "root_cause": "FCM credentials expired",
                "confidence": 1.7,
                "severity_score": 14,
                "can_auto_resolve": False,
                "suggested_action": "Rotate the service account key",
                "evidence_used": ["Latest run summaries"],
            }
        ),
    )
    a = analyzer.analyze(ALERT, EVIDENCE, settings)
    assert a.confidence == 1.0 and a.severity_score == 10
    assert a.evidence_used == ["Latest run summaries"]


def test_requires_key(settings, monkeypatch):
    monkeypatch.delenv("GEMINI_API_KEY")
    from agent.config import Settings

    with pytest.raises(RuntimeError):
        analyzer.analyze(ALERT, EVIDENCE, Settings())


def test_prompt_mentions_missing_evidence():
    assert "EVIDENCE: none could be collected" in analyzer.build_prompt(ALERT, [])
