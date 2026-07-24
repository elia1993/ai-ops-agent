from pydantic import BaseModel, Field


class WebhookAlert(BaseModel):
    service: str
    error_message: str
    severity: str
    source: str


class AlertAnalysis(BaseModel):
    can_auto_resolve: bool = Field(
        description="Whether this error can be safely auto-resolved without human intervention"
    )
    summary: str = Field(description="A concise summary of the issue")
    suggested_action: str = Field(
        description="The recommended remediation step if auto-resolvable, or the recommended escalation action if not"
    )
    severity_score: int = Field(
        ge=1, le=10, description="Severity score from 1 (trivial) to 10 (critical)"
    )
