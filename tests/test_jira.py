from agent.actions.jira import build_description
from agent.models import Alert, Analysis, EvidenceItem


def test_ticket_contains_root_cause_reason_and_evidence():
    doc = build_description(
        Alert(service="stashly-web", error_message="boom", source="newrelic", incident_url="https://nr/1"),
        Analysis(summary="s", root_cause="rc", confidence=0.7, severity_score=5, can_auto_resolve=False, suggested_action="fix"),
        [EvidenceItem(source="github", title="Recent commits", detail="abc123 change", link="https://gh")],
        "confidence too low",
    )
    text = str(doc)
    for needle in ("rc", "70%", "confidence too low", "https://nr/1", "Recent commits", "abc123 change"):
        assert needle in text
