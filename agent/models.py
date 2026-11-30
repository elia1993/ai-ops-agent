"""Data shapes: what comes in, what we collect, what the AI returns."""

from typing import Literal

from pydantic import BaseModel, Field


class Alert(BaseModel):
    """One alert, from any source. The original webhook format
    (service, error_message, severity, source) still works unchanged."""

    service: str
    error_message: str
    severity: str = "unknown"
    source: str = "unknown"
    # Optional context that makes the investigation better
    incident_id: str | None = None
    condition_name: str | None = None
    incident_url: str | None = None
    started_at: str | None = None  # ISO-8601
    github_run_id: str | None = None

    @property
    def dedup_key(self) -> str:
        return self.incident_id or f"{self.service}|{self.condition_name or self.error_message[:120]}"


class EvidenceItem(BaseModel):
    """One piece of evidence the agent looked at (shown in the ticket)."""

    source: Literal["newrelic", "github"]
    title: str
    detail: str
    link: str | None = None


class Analysis(BaseModel):
    """Structured answer the AI must return (enforced by a JSON schema)."""

    summary: str = Field(description="One-line description of what happened")
    root_cause: str = Field(description="Most likely root cause, citing the evidence")
    confidence: float = Field(ge=0, le=1, description="How sure the root cause is (0-1)")
    severity_score: int = Field(ge=1, le=10, description="1 trivial .. 10 critical")
    can_auto_resolve: bool = Field(description="Safe to close without a human")
    suggested_action: str = Field(description="Concrete next step or fix")
    evidence_used: list[str] = Field(default_factory=list, description="Titles of the evidence items relied on")


class TriageResult(BaseModel):
    status: Literal["auto_resolved", "escalated", "duplicate"]
    analysis: Analysis | None = None
    evidence: list[EvidenceItem] = Field(default_factory=list)
    decision_reason: str = ""
    jira_issue_key: str | None = None
    github_issue_url: str | None = None
    skipped: list[str] = Field(default_factory=list)
