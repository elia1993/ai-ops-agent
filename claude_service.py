import anthropic

from models import AlertAnalysis, WebhookAlert

SYSTEM_PROMPT = (
    "You are an AI ops engineer triaging production error alerts. Given the "
    "details of an error, decide whether it can be safely auto-resolved "
    "(e.g. transient blips, known-benign warnings, self-healing conditions "
    "like a pod restart) or whether it needs human escalation (e.g. data "
    "loss risk, security implications, customer-facing outages, or an "
    "ambiguous root cause). Be conservative: if you are not confident it is "
    "safe to auto-resolve, escalate it."
)

client = anthropic.Anthropic()


def analyze_alert(alert: WebhookAlert) -> AlertAnalysis:
    user_content = (
        f"Service: {alert.service}\n"
        f"Source: {alert.source}\n"
        f"Reported severity: {alert.severity}\n"
        f"Error message:\n{alert.error_message}"
    )
    response = client.messages.parse(
        model="claude-opus-4-8",
        max_tokens=1024,
        system=SYSTEM_PROMPT,
        messages=[{"role": "user", "content": user_content}],
        output_format=AlertAnalysis,
    )
    return response.parsed_output
