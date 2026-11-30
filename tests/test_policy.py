from agent.dedup import Deduper
from agent.models import Alert, Analysis
from agent.policy import decide


def analysis(**kw):
    base = {
        "summary": "Single AI timeout",
        "root_cause": "transient timeout, next call succeeded",
        "confidence": 0.9,
        "severity_score": 2,
        "can_auto_resolve": True,
        "suggested_action": "none",
    }
    base.update(kw)
    return Analysis(**base)


ALERT = Alert(service="stashly-web", error_message="timeout", severity="low", source="newrelic")


def test_auto_resolves_only_low_confident_transient(settings):
    assert decide(ALERT, analysis(), settings)[0] == "auto_resolved"


def test_model_saying_no_escalates(settings):
    assert decide(ALERT, analysis(can_auto_resolve=False), settings)[0] == "escalated"


def test_high_reported_severity_always_escalates(settings):
    alert = ALERT.model_copy(update={"severity": "critical"})
    assert decide(alert, analysis(), settings)[0] == "escalated"


def test_guardrails_override_the_model(settings):
    assert decide(ALERT, analysis(severity_score=7), settings)[0] == "escalated"
    assert decide(ALERT, analysis(confidence=0.5), settings)[0] == "escalated"
    assert decide(ALERT, analysis(root_cause="possible data loss in alerts"), settings)[0] == "escalated"


def test_dedup_window():
    d = Deduper(minutes=60)
    assert d.is_duplicate("a", now=1000) is False
    assert d.is_duplicate("a", now=1000 + 59 * 60) is True
    assert d.is_duplicate("a", now=1000 + 2 * 3600) is False
