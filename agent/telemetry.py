"""The agent reports its own work to New Relic, so it is monitored too
(incidents handled, decisions, time to triage, failures)."""

import time

import httpx

from agent.config import Settings


def report(settings: Settings, **attrs) -> None:
    if not settings.newrelic_license_key:
        return
    record = {"timestamp": int(time.time() * 1000), "message": f"triage {attrs.get('status')}", "event": "triage", **attrs}
    try:
        httpx.post(
            settings.newrelic_log_url,
            json=[{"common": {"attributes": {"service.name": "ai-ops-agent"}}, "logs": [record]}],
            headers={"Api-Key": settings.newrelic_license_key},
            timeout=5.0,
        )
    except Exception:
        pass  # telemetry must never break triage
