"""Evidence from New Relic: what the service logged around the alert.

Uses NerdGraph (New Relic's GraphQL API) to run NRQL queries with a User
key. Queries are read-only and limited to the alert's service and a short
time window, so the AI sees the relevant facts and nothing else.
"""

import httpx

from agent.config import Settings
from agent.models import Alert, EvidenceItem

WINDOW_MINUTES = 30


def _nrql(settings: Settings, query: str) -> list[dict]:
    gql = """
    query($account: Int!, $nrql: Nrql!) {
      actor { account(id: $account) { nrql(query: $nrql, timeout: 20) { results } } }
    }"""
    r = httpx.post(
        settings.newrelic_graphql_url,
        json={"query": gql, "variables": {"account": int(settings.newrelic_account_id), "nrql": query}},
        headers={"API-Key": settings.newrelic_user_key, "Content-Type": "application/json"},
        timeout=25.0,
    )
    r.raise_for_status()
    body = r.json()
    if body.get("errors"):
        raise RuntimeError(body["errors"][0].get("message", "NerdGraph error"))
    return body["data"]["actor"]["account"]["nrql"]["results"] or []


def _quote(value: str) -> str:
    return "'" + value.replace("\\", "\\\\").replace("'", "\\'") + "'"


def queries_for(alert: Alert) -> dict[str, str]:
    """The NRQL the agent runs (kept separate so it can be tested/reviewed).

    NRQL has no bind parameters; the only dynamic value (the service name)
    goes through _quote(), and tests cover an injection attempt.
    """
    svc = _quote(alert.service)
    since = f"SINCE {WINDOW_MINUTES} minutes ago"
    return {
        "Error logs (last 30 min)": (
            f"SELECT timestamp, message, event, stage, `error.class`, `error.message`, kind, feature "
            f"FROM Log WHERE `service.name` = {svc} AND level = 'error' {since} LIMIT 20"
        ),
        "Error counts by kind (last 30 min)": (
            f"SELECT count(*) FROM Log WHERE `service.name` = {svc} AND level = 'error' "
            f"FACET coalesce(kind, stage, `error.class`, event) {since} LIMIT 10"
        ),
        "Latest run summaries": (
            f"SELECT timestamp, users_processed, notifications_sent, dead_tokens, send_failures, "
            f"save_failures, duration_s FROM Log WHERE `service.name` = {svc} "
            f"AND event = 'alert_run_summary' SINCE 2 days ago LIMIT 5"
        ),
        "AI latency and fallbacks (last 30 min)": (
            f"SELECT count(*), average(ms), percentage(count(*), WHERE fallback IS TRUE) "
            f"FROM Log WHERE `service.name` = {svc} AND event = 'ai_reply' FACET feature {since}"
        ),
    }


def _short(rows: list[dict], limit: int = 1500) -> str:
    if not rows:
        return "no data"
    lines = []
    for row in rows[:20]:
        lines.append(", ".join(f"{k}={v}" for k, v in row.items() if v not in (None, "")))
    text = "\n".join(lines)
    return text if len(text) <= limit else text[:limit] + " …"


def collect(alert: Alert, settings: Settings) -> list[EvidenceItem]:
    if not (settings.newrelic_user_key and settings.newrelic_account_id):
        return []
    items = []
    for title, query in queries_for(alert).items():
        try:
            rows = _nrql(settings, query)
        except Exception as exc:  # one failed query must not stop the investigation
            rows, title = [], f"{title} (query failed: {type(exc).__name__})"
        if rows or "failed" in title:
            items.append(EvidenceItem(source="newrelic", title=title, detail=_short(rows)))
    return items
