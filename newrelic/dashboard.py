"""Stashly observability dashboard in New Relic, as code (NerdGraph).

Three pages, read top to bottom like an on-call review:

1. Reliability & SLOs: AI availability against a 99 % SLO, error budget and burn
   rate, latency percentiles, incidents opened, MTTR and incident -> ticket time.
2. AI Ops Agent: how the agent itself performs (investigations, success
   rate, triage time, decisions, confidence, model used, recent tickets).
3. Product health: the same 10 panels as the Grafana dashboard
   (grafana/build_dashboard.py) plus push delivery success.

Drill traffic (events with drill = true) is excluded from SLO maths.
Creates the dashboard, or updates it in place if one with the same name exists.

Usage (needs a User key; nothing is changed with --dry-run):
    NEW_RELIC_USER_KEY=... NEW_RELIC_ACCOUNT_ID=... python newrelic/dashboard.py [--dry-run]
"""

import importlib.util
import os
import pathlib
import sys

_root = pathlib.Path(__file__).resolve().parents[1]


def _load(name: str, path: pathlib.Path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


alerts = _load("alerts", _root / "newrelic" / "alerts.py")
grafana = _load("build_dashboard", _root / "grafana" / "build_dashboard.py")

NAME = "Stashly – production overview"
SLO_TARGET = 99.0  # % of AI requests that must succeed

WEB = "FROM Log WHERE `service.name` = 'stashly-web'"
AI = f"{WEB} AND event IN ('ai_reply', 'ai_error') AND drill IS NULL"
AGENT = "FROM Log WHERE `service.name` = 'ai-ops-agent' AND event = 'triage'"
JOB = "FROM Log WHERE `service.name` = 'stashly-alert-job' AND event = 'alert_run_summary'"
GRAFANA_VIZ = {"timeseries": "viz.line", "stat": "viz.billboard", "piechart": "viz.pie"}

INTRO = f"""## Stashly – reliability, incidents and the AI Ops Agent
**SLO:** {SLO_TARGET:g} % of AI requests succeed (30-day window), so the error budget is {100 - SLO_TARGET:g} % of requests.
**Burn rate** 1.0 means failing exactly at budget; above 1 the budget runs out before the window ends.

**Pipeline:** website & alert job → New Relic Logs → alert conditions → webhook →
**AI Ops Agent** (Cloudflare Worker: NRQL + GitHub evidence → Gemini → policy) → Jira.
Everything here is code: `newrelic/dashboard.py`, `newrelic/alerts.py`. Drill traffic is excluded from SLOs."""

# (title, NRQL or markdown, visualization id, width, height, thresholds)
# thresholds: list of (severity, value), highlighted when the value is at or above it
PAGES = [
    (
        "Reliability & SLOs",
        [
            ("About this dashboard", INTRO, "viz.markdown", 12, 2, None),
            (
                "AI availability (7 d)",
                f"SELECT percentage(count(*), WHERE event = 'ai_reply') AS 'AI availability %' {AI} SINCE 7 days ago",
                "viz.billboard",
                3,
                3,
                None,
            ),
            (
                f"Error budget left ({SLO_TARGET:g} % SLO, 30 d)",
                f"SELECT 100 - percentage(count(*), WHERE event = 'ai_error') / {100 - SLO_TARGET:g} * 100 "
                f"AS 'Error budget left %' {AI} SINCE 30 days ago",
                "viz.billboard",
                3,
                3,
                None,
            ),
            (
                "AI p95 latency (24 h)",
                f"SELECT percentile(ms, 95) AS 'p95 ms' {WEB} AND event = 'ai_reply' SINCE 1 day ago",
                "viz.billboard",
                3,
                3,
                [("WARNING", 8000), ("CRITICAL", 15000)],
            ),
            (
                "Incident → investigated Jira ticket",
                f"SELECT average(incident_to_ticket_seconds) AS 'avg seconds', "
                f"max(incident_to_ticket_seconds) AS 'worst seconds' {AGENT} SINCE 30 days ago",
                "viz.billboard",
                3,
                3,
                None,
            ),
            (
                "Error-budget burn rate (1.0 = on budget)",
                f"SELECT percentage(count(*), WHERE event = 'ai_error') / {100 - SLO_TARGET:g} AS 'burn rate' "
                f"{AI} TIMESERIES 1 hour SINCE 7 days ago",
                "viz.line",
                6,
                3,
                None,
            ),
            (
                "AI latency percentiles (ms)",
                f"SELECT percentile(ms, 50, 95, 99) {WEB} AND event = 'ai_reply' TIMESERIES 1 hour SINCE 7 days ago",
                "viz.line",
                6,
                3,
                None,
            ),
            (
                "Incidents opened, by alert condition",
                "SELECT uniqueCount(incidentId) AS 'incidents' FROM NrAiIncident WHERE event = 'open' "
                "FACET conditionName SINCE 30 days ago",
                "viz.bar",
                6,
                3,
                None,
            ),
            (
                "MTTR (minutes)",
                "SELECT average(durationSeconds) / 60 AS 'MTTR min' FROM NrAiIncident WHERE event = 'close' SINCE 30 days ago",
                "viz.billboard",
                3,
                3,
                [("WARNING", 30), ("CRITICAL", 120)],
            ),
            (
                "Incidents opened (7 d)",
                "SELECT uniqueCount(incidentId) AS 'incidents' FROM NrAiIncident WHERE event = 'open' "
                "FACET priority SINCE 7 days ago",
                "viz.billboard",
                3,
                3,
                None,
            ),
        ],
    ),
    (
        "AI Ops Agent",
        [
            (
                "Investigations vs duplicates suppressed (30 d)",
                f"SELECT filter(count(*), WHERE status != 'duplicate') AS 'Investigations', "
                f"filter(count(*), WHERE status = 'duplicate') AS 'Duplicates suppressed' {AGENT} SINCE 30 days ago",
                "viz.billboard",
                4,
                3,
                None,
            ),
            (
                "Agent success rate",
                f"SELECT percentage(count(*), WHERE status != 'failed') AS 'Investigations completed %' "
                f"{AGENT} AND status != 'duplicate' SINCE 30 days ago",
                "viz.billboard",
                4,
                3,
                None,
            ),
            (
                "Time to triage (s)",
                f"SELECT percentile(triage_seconds, 50, 95) {AGENT} AND status != 'duplicate' SINCE 30 days ago",
                "viz.billboard",
                4,
                3,
                [("WARNING", 30), ("CRITICAL", 60)],
            ),
            (
                "Decisions over time",
                f"SELECT count(*) {AGENT} FACET status TIMESERIES 1 day SINCE 30 days ago",
                "viz.stacked_bar",
                6,
                3,
                None,
            ),
            (
                "AI confidence distribution",
                f"SELECT histogram(confidence, 1, 10) {AGENT} AND status != 'duplicate' SINCE 30 days ago",
                "viz.histogram",
                6,
                3,
                None,
            ),
            (
                "Gemini model that answered",
                f"SELECT count(*) {AGENT} AND model IS NOT NULL AND model != '' FACET model SINCE 30 days ago",
                "viz.pie",
                4,
                3,
                None,
            ),
            (
                "Evidence per investigation",
                f"SELECT average(evidence_items) AS 'evidence items', average(evidence_failed) AS 'failed sources' "
                f"{AGENT} AND status != 'duplicate' SINCE 30 days ago",
                "viz.billboard",
                4,
                3,
                None,
            ),
            (
                "Escalations by service",
                f"SELECT count(*) {AGENT} AND status = 'escalated' FACET service SINCE 30 days ago",
                "viz.bar",
                4,
                3,
                None,
            ),
            (
                "Recent investigations",
                f"SELECT latest(status) AS 'decision', latest(confidence) AS 'confidence', "
                f"latest(severity_score) AS 'severity', latest(evidence_items) AS 'evidence', "
                f"latest(triage_seconds) AS 'triage s', latest(model) AS 'model' "
                f"{AGENT} AND status != 'duplicate' FACET jira_issue, service SINCE 30 days ago LIMIT 20",
                "viz.table",
                12,
                4,
                None,
            ),
        ],
    ),
    (
        "Product health",
        [(t, q, GRAFANA_VIZ[k], 4, 3, None) for t, q, k, _unit in grafana.PANELS]
        + [
            (
                "Push delivery success (%)",
                f"SELECT sum(notifications_sent) / (sum(notifications_sent) + sum(send_failures)) * 100 "
                f"AS 'delivered %' {JOB} SINCE 7 days ago",
                "viz.billboard",
                4,
                3,
                None,
            ),
            (
                "Dead push tokens cleaned",
                f"SELECT sum(dead_tokens) AS 'dead tokens' {JOB} TIMESERIES 1 day SINCE 30 days ago",
                "viz.bar",
                4,
                3,
                None,
            ),
        ],
    ),
]


def widget(spec: tuple, account: int, column: int, row: int) -> dict:
    title, body, viz, width, height, thresholds = spec
    if viz == "viz.markdown":
        raw = {"text": body}
    else:
        raw = {"nrqlQueries": [{"accountIds": [account], "query": body}]}
        if thresholds:
            raw["thresholds"] = [{"alertSeverity": sev, "value": val} for sev, val in thresholds]
    return {
        "title": title,
        "layout": {"column": column, "row": row, "width": width, "height": height},
        "visualization": {"id": viz},
        "rawConfiguration": raw,
    }


def page_widgets(specs: list, account: int) -> list[dict]:
    """Packs widgets left to right into 12-column rows."""
    out, column, row, row_height = [], 1, 1, 0
    for spec in specs:
        width, height = spec[3], spec[4]
        if column + width - 1 > 12:
            column, row, row_height = 1, row + row_height, 0
        out.append(widget(spec, account, column, row))
        column += width
        row_height = max(row_height, height)
    return out


def dashboard_input(account: int) -> dict:
    return {
        "name": NAME,
        "description": "Reliability (SLOs), incidents, the AI Ops Agent and product health. Generated by newrelic/dashboard.py.",
        "permissions": "PUBLIC_READ_WRITE",
        "pages": [{"name": name, "widgets": page_widgets(specs, account)} for name, specs in PAGES],
    }


def find_existing(ng) -> str | None:
    q = "query($q: String!) { actor { entitySearch(query: $q) { results { entities { guid name } } } } }"
    data = ng(q, {"q": f"type = 'DASHBOARD' AND name = '{NAME}'"})
    for e in data["actor"]["entitySearch"]["results"]["entities"]:
        if e["name"] == NAME:
            return e["guid"]
    return None


def main() -> int:
    key, account = os.environ.get("NEW_RELIC_USER_KEY", ""), os.environ.get("NEW_RELIC_ACCOUNT_ID", "")
    if not (key and account):
        print("Set NEW_RELIC_USER_KEY and NEW_RELIC_ACCOUNT_ID")
        return 2
    ng = alerts.NerdGraph(key, int(account), "--dry-run" in sys.argv)
    body = dashboard_input(int(account))
    guid = find_existing(ng)
    if guid:
        m = (
            "mutation($g: EntityGuid!, $d: DashboardInput!) "
            "{ dashboardUpdate(guid: $g, dashboard: $d) { entityResult { guid } errors { description } } }"
        )
        res = ng(m, {"g": guid, "d": body}, mutate=True)
        print("updated:", NAME, res.get("dashboardUpdate", {}).get("errors") or "ok")
    else:
        m = (
            "mutation($a: Int!, $d: DashboardInput!) "
            "{ dashboardCreate(accountId: $a, dashboard: $d) { entityResult { guid } errors { description } } }"
        )
        res = ng(m, {"a": int(account), "d": body}, mutate=True)
        print("created:", NAME, res.get("dashboardCreate", {}).get("errors") or "ok")
    return 0


if __name__ == "__main__":
    sys.exit(main())
