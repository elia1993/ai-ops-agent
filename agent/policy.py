"""The decision is code, not the model.

The AI only *recommends* auto-resolution. The agent auto-resolves only when
the recommendation passes hard guardrails; everything else goes to a human.
This keeps a hallucinating or over-confident model from closing a real
incident.
"""

from agent.config import Settings
from agent.models import Alert, Analysis

NEVER_AUTO = ("critical", "security", "data loss", "outage")


def decide(alert: Alert, analysis: Analysis, settings: Settings) -> tuple[str, str]:
    if not analysis.can_auto_resolve:
        return "escalated", "AI recommends human follow-up"
    if alert.severity.lower() in ("critical", "high"):
        return "escalated", f"reported severity '{alert.severity}' always needs a human"
    if analysis.severity_score > settings.auto_resolve_max_severity:
        return "escalated", f"severity {analysis.severity_score} > auto-resolve limit {settings.auto_resolve_max_severity}"
    if analysis.confidence < settings.auto_resolve_min_confidence:
        return "escalated", f"confidence {analysis.confidence:.2f} < required {settings.auto_resolve_min_confidence}"
    text = f"{analysis.summary} {analysis.root_cause}".lower()
    if any(word in text for word in NEVER_AUTO):
        return "escalated", "analysis mentions a never-auto-resolve topic"
    return "auto_resolved", "low severity, high confidence, transient"
