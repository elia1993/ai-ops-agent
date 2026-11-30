"""AI analysis with Gemini (REST API, no SDK).

The model gets the alert plus every evidence item and must answer in a
fixed JSON schema (responseSchema), so the output is always machine-readable
and validated by Pydantic before the agent acts on it.
"""

import json

import httpx

from agent.config import Settings
from agent.models import Alert, Analysis, EvidenceItem

SYSTEM = (
    "You are an SRE investigating a production alert for Stashly, a household "
    "inventory app (Flutter Android app, React website, Firebase, a scheduled "
    "GitHub Actions job that sends expiry push notifications, Gemini AI features). "
    "Use ONLY the evidence provided; if it is insufficient, say so and lower your "
    "confidence. Name the evidence you relied on. Be conservative: set "
    "can_auto_resolve=true only for clearly transient, self-healing issues with "
    "no user impact (a single timeout that later succeeded, an expected "
    "dead push token). Anything involving data loss, security, repeated "
    "failures or user-facing outages must not be auto-resolved."
)

SCHEMA = {
    "type": "OBJECT",
    "properties": {
        "summary": {"type": "STRING"},
        "root_cause": {"type": "STRING"},
        "confidence": {"type": "NUMBER"},
        "severity_score": {"type": "INTEGER"},
        "can_auto_resolve": {"type": "BOOLEAN"},
        "suggested_action": {"type": "STRING"},
        "evidence_used": {"type": "ARRAY", "items": {"type": "STRING"}},
    },
    "required": ["summary", "root_cause", "confidence", "severity_score", "can_auto_resolve", "suggested_action"],
}


def build_prompt(alert: Alert, evidence: list[EvidenceItem]) -> str:
    parts = [
        "ALERT",
        f"service: {alert.service}",
        f"source: {alert.source}",
        f"reported severity: {alert.severity}",
        f"condition: {alert.condition_name or '-'}",
        f"started: {alert.started_at or '-'}",
        f"message:\n{alert.error_message[:3000]}",
        "",
        "EVIDENCE" if evidence else "EVIDENCE: none could be collected",
    ]
    for e in evidence:
        parts.append(f"--- [{e.source}] {e.title}\n{e.detail}")
    return "\n".join(parts)


def analyze(alert: Alert, evidence: list[EvidenceItem], settings: Settings) -> Analysis:
    if not settings.gemini_api_key:
        raise RuntimeError("GEMINI_API_KEY is not set")
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{settings.gemini_model}:generateContent"
    body = {
        "systemInstruction": {"parts": [{"text": SYSTEM}]},
        "contents": [{"role": "user", "parts": [{"text": build_prompt(alert, evidence)}]}],
        "generationConfig": {"responseMimeType": "application/json", "responseSchema": SCHEMA, "temperature": 0.2},
    }
    r = httpx.post(url, json=body, headers={"x-goog-api-key": settings.gemini_api_key}, timeout=60.0)
    r.raise_for_status()
    text = r.json()["candidates"][0]["content"]["parts"][0]["text"]
    data = json.loads(text)
    data["confidence"] = min(max(float(data.get("confidence", 0)), 0.0), 1.0)
    data["severity_score"] = min(max(int(data.get("severity_score", 5)), 1), 10)
    return Analysis.model_validate(data)
