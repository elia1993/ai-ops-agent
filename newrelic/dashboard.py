"""Stashly dashboard in New Relic, as code (NerdGraph).

Page 1 "Overview": the same 10 panels as the Grafana dashboard
(grafana/build_dashboard.py), so both views stay in sync.
Page 2 "Infrastructure": database (Firestore latency, slow queries, errors by
code), compute (alert-job CPU and memory), and network (latency, status codes
and failures of every outside service: Gemini, New Relic, GitHub, Jira, FCM,
Cloudinary, Open Food Facts).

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
# Grafana panel type -> New Relic visualization id
VIZ = {"timeseries": "viz.line", "stat": "viz.billboard", "piechart": "viz.pie"}
COLUMNS, WIDTH, HEIGHT = 3, 4, 3

# Drills and test probes (drill = true) are excluded from every infrastructure panel
LOG = "FROM Log WHERE drill IS NULL AND"
WEB = f"{LOG} `service.name` = 'stashly-web'"
JOB = f"{LOG} `service.name` = 'stashly-alert-job'"
APP = f"{LOG} `service.name` = 'stashly-android'"
# Request/response services (website + agent). FCM has its own panel: the push
# job's expected dead-token answers (UnregisteredError) are cleanup, not outages.
DEPS = f"{LOG} event IN ('dependency', 'dependency_error') AND `service.name` != 'stashly-alert-job'"

# title, NRQL, visualization, width, height, thresholds [(severity, value)] (highlighted at or above)
INFRA = [
    # ---- health at a glance
    (
        "Firestore p95 latency (ms, 24 h)",
        f"SELECT percentile(ms, 95) AS 'p95 ms' {WEB} AND event = 'db_query' SINCE 1 day ago",
        "viz.billboard",
        3,
        3,
        [("WARNING", 500), ("CRITICAL", 1000)],
    ),
    (
        "Slow queries ≥ 1 s (24 h)",
        f"SELECT count(*) AS 'slow queries' {LOG} ((event = 'db_query' AND slow IS TRUE) "
        "OR event = 'db_slow_query') SINCE 1 day ago",
        "viz.billboard",
        3,
        3,
        [("WARNING", 5), ("CRITICAL", 20)],
    ),
    (
        "Database errors (24 h)",
        f"SELECT count(*) AS 'db errors' {LOG} event = 'db_error' SINCE 1 day ago",
        "viz.billboard",
        3,
        3,
        [("WARNING", 1), ("CRITICAL", 10)],
    ),
    (
        "Outside-service error rate (%, 24 h)",
        f"SELECT percentage(count(*), WHERE event = 'dependency_error') AS 'error %' {DEPS} SINCE 1 day ago",
        "viz.billboard",
        3,
        3,
        [("WARNING", 2), ("CRITICAL", 5)],
    ),
    # ---- database
    (
        "Firestore p95 latency by collection (ms)",
        f"SELECT percentile(ms, 95) {WEB} AND event = 'db_query' FACET target TIMESERIES 1 hour SINCE 7 days ago",
        "viz.line",
        6,
        3,
        None,
    ),
    (
        "Slowest queries (website)",
        f"SELECT max(ms) AS 'max ms', percentile(ms, 95) AS 'p95 ms', count(*) AS 'calls', average(docs) AS 'avg docs' "
        f"{WEB} AND event = 'db_query' FACET target, op SINCE 7 days ago LIMIT 15",
        "viz.table",
        6,
        3,
        None,
    ),
    (
        "Database errors over time (website, Android app, alert job)",
        f"SELECT count(*) {LOG} event = 'db_error' FACET `service.name` TIMESERIES 1 hour SINCE 7 days ago",
        "viz.line",
        6,
        3,
        None,
    ),
    (
        "Alert job: Firestore p95 per collection (ms, worst run)",
        f"SELECT max(p95_ms) AS 'p95 ms' {JOB} AND event = 'db_query_summary' FACET target SINCE 7 days ago",
        "viz.bar",
        6,
        3,
        None,
    ),
    # ---- Android app (errors reported by the app itself)
    (
        "Android app: errors over time",
        f"SELECT count(*) {APP} AND event IN ('db_error', 'app_error') FACET event TIMESERIES 1 hour SINCE 7 days ago",
        "viz.line",
        6,
        3,
        None,
    ),
    (
        "Android app: failing steps (database step / error code / app version)",
        f"SELECT count(*) AS 'errors', latest(message) AS 'last message' {APP} AND event IN ('db_error', 'app_error') "
        "FACET event, target, op, code, type, app_version SINCE 7 days ago LIMIT 20",
        "viz.table",
        6,
        3,
        None,
    ),
    # ---- compute and resources (last run of the push job)
    (
        "Alert job CPU (%, last run)",
        f"SELECT latest(cpu_pct) AS 'CPU %' {JOB} AND event = 'job_resources' SINCE 7 days ago",
        "viz.billboard",
        4,
        3,
        [("WARNING", 60), ("CRITICAL", 80)],
    ),
    (
        "Alert job peak memory (MB, last run)",
        f"SELECT latest(max_rss_mb) AS 'peak MB' {JOB} AND event = 'job_resources' SINCE 7 days ago",
        "viz.billboard",
        4,
        3,
        [("WARNING", 300), ("CRITICAL", 500)],
    ),
    (
        "Alert job run time vs CPU time (s, last run)",
        f"SELECT latest(wall_seconds) AS 'run s', latest(cpu_seconds) AS 'CPU s' {JOB} AND event = 'job_resources' "
        "SINCE 7 days ago",
        "viz.billboard",
        4,
        3,
        None,
    ),
    # ---- network
    (
        "Outside services: p95 latency (ms)",
        f"SELECT percentile(ms, 95) {DEPS} FACET target TIMESERIES 1 hour SINCE 7 days ago",
        "viz.line",
        6,
        3,
        None,
    ),
    (
        "Push delivery (FCM): latency and volume, last run",
        f"SELECT latest(p95_ms) AS 'p95 ms', latest(max_ms) AS 'max ms', latest(calls) AS 'pushes' {JOB} "
        "AND event = 'dependency_summary' AND target = 'fcm' SINCE 7 days ago",
        "viz.billboard",
        6,
        3,
        None,
    ),
    (
        "Calls by service and HTTP status",
        f"SELECT count(*) {DEPS} FACET target, status, code SINCE 7 days ago",
        "viz.bar",
        6,
        3,
        None,
    ),
    (
        "Network failures (timeouts, 5xx, 429)",
        f"SELECT count(*) {LOG} event = 'dependency_error' AND (`error.class` IS NULL OR `error.class` != 'UnregisteredError') "
        "FACET `service.name`, target TIMESERIES 1 hour SINCE 7 days ago",
        "viz.area",
        6,
        3,
        None,
    ),
]


def widgets(account: int) -> list[dict]:
    """Page 1: the Grafana panels on a 3-column grid."""
    out = []
    for i, (title, nrql, kind, _unit) in enumerate(grafana.PANELS):
        out.append(
            {
                "title": title,
                "layout": {
                    "column": 1 + (i % COLUMNS) * WIDTH,
                    "row": 1 + (i // COLUMNS) * HEIGHT,
                    "width": WIDTH,
                    "height": HEIGHT,
                },
                "visualization": {"id": VIZ[kind]},
                "rawConfiguration": {"nrqlQueries": [{"accountIds": [account], "query": nrql}]},
            }
        )
    return out


def infra_widgets(account: int) -> list[dict]:
    """Page 2: packs INFRA left to right into 12-column rows."""
    out, column, row, row_height = [], 1, 1, 0
    for title, nrql, viz, width, height, thresholds in INFRA:
        if column + width - 1 > 12:
            column, row, row_height = 1, row + row_height, 0
        raw = {"nrqlQueries": [{"accountIds": [account], "query": nrql}]}
        if thresholds:
            raw["thresholds"] = [{"alertSeverity": sev, "value": val} for sev, val in thresholds]
        out.append(
            {
                "title": title,
                "layout": {"column": column, "row": row, "width": width, "height": height},
                "visualization": {"id": viz},
                "rawConfiguration": raw,
            }
        )
        column += width
        row_height = max(row_height, height)
    return out


def dashboard_input(account: int) -> dict:
    return {
        "name": NAME,
        "description": "Product health and infrastructure (database, compute, network). Generated by newrelic/dashboard.py.",
        "permissions": "PUBLIC_READ_WRITE",
        "pages": [
            {"name": "Overview", "widgets": widgets(account)},
            {"name": "Infrastructure", "widgets": infra_widgets(account)},
        ],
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
