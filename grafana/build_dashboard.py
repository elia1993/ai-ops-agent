"""Generates grafana/stashly-overview.json (dashboard as code).

Grafana reads New Relic through the free Infinity data source: each panel
POSTs an NRQL query to NerdGraph (GraphQL) and plots the result. Edit the
PANELS list, run this script, and import/commit the JSON.
"""

import json
import pathlib

ACCOUNT = "${newrelic_account}"  # dashboard variable, set once after import
NERDGRAPH = "https://api.eu.newrelic.com/graphql"

PANELS = [
    # title, NRQL, panel type, unit
    (
        "AI answers vs failures",
        "SELECT filter(count(*), WHERE event = 'ai_reply') AS answers, filter(count(*), WHERE event = 'ai_error') AS failures FROM Log WHERE `service.name` = 'stashly-web' TIMESERIES 1 hour SINCE 7 days ago",
        "timeseries",
        "short",
    ),
    (
        "AI answer time (avg ms)",
        "SELECT average(ms) AS avg_ms FROM Log WHERE `service.name` = 'stashly-web' AND event = 'ai_reply' FACET feature TIMESERIES 1 hour SINCE 7 days ago",
        "timeseries",
        "ms",
    ),
    (
        "Backup model used (%)",
        "SELECT percentage(count(*), WHERE fallback IS TRUE) AS fallback_pct FROM Log WHERE `service.name` = 'stashly-web' AND event = 'ai_reply' SINCE 7 days ago",
        "stat",
        "percent",
    ),
    (
        "AI failure kinds",
        "SELECT count(*) FROM Log WHERE `service.name` = 'stashly-web' AND event = 'ai_error' FACET kind SINCE 7 days ago",
        "piechart",
        "short",
    ),
    (
        "Notifications sent per run",
        "SELECT latest(notifications_sent) AS sent, latest(dead_tokens) AS dead_tokens, latest(send_failures) AS failures FROM Log WHERE `service.name` = 'stashly-alert-job' AND event = 'alert_run_summary' TIMESERIES 6 hours SINCE 7 days ago",
        "timeseries",
        "short",
    ),
    (
        "Last alert-job run",
        "SELECT latest(timestamp) AS last_run FROM Log WHERE `service.name` = 'stashly-alert-job' AND event = 'alert_run_summary' SINCE 3 days ago",
        "stat",
        "dateTimeFromNow",
    ),
    (
        "Website errors",
        "SELECT count(*) AS js_errors FROM Log WHERE `service.name` = 'stashly-web' AND event = 'js_error' TIMESERIES 1 hour SINCE 7 days ago",
        "timeseries",
        "short",
    ),
    (
        "Page views (home-screen app vs browser)",
        "SELECT count(*) FROM Log WHERE `service.name` = 'stashly-web' AND event = 'page_view' FACET standalone SINCE 7 days ago",
        "piechart",
        "short",
    ),
    (
        "Agent decisions",
        "SELECT count(*) FROM Log WHERE `service.name` = 'ai-ops-agent' AND event = 'triage' FACET status SINCE 30 days ago",
        "piechart",
        "short",
    ),
    (
        "Agent time to triage (avg s)",
        "SELECT average(triage_seconds) AS seconds FROM Log WHERE `service.name` = 'ai-ops-agent' AND event = 'triage' SINCE 30 days ago",
        "stat",
        "s",
    ),
]


def target(nrql: str) -> dict:
    gql = "{ actor { account(id: " + ACCOUNT + ") { nrql(query: " + json.dumps(nrql) + ") { results } } } }"
    return {
        "refId": "A",
        "datasource": {"type": "yesoreyeram-infinity-datasource", "uid": "${DS_NEWRELIC}"},
        "type": "graphql",
        "source": "url",
        "parser": "backend",
        "format": "table",
        "url": NERDGRAPH,
        "url_options": {"method": "POST", "data": gql, "body_type": "graphql", "body_graphql_query": gql},
        "root_selector": "data.actor.account.nrql.results",
    }


def panel(i: int, title: str, nrql: str, kind: str, unit: str) -> dict:
    width = 12 if kind == "timeseries" else 6
    return {
        "id": i + 1,
        "title": title,
        "type": kind,
        "gridPos": {"h": 8, "w": width, "x": (i * 6) % 24 if width == 6 else 0 if i % 2 == 0 else 12, "y": (i // 2) * 8},
        "fieldConfig": {"defaults": {"unit": unit}, "overrides": []},
        "targets": [target(nrql)],
        "description": f"NRQL: {nrql}",
    }


def build() -> dict:
    return {
        "__inputs": [
            {
                "name": "DS_NEWRELIC",
                "label": "New Relic (Infinity)",
                "type": "datasource",
                "pluginId": "yesoreyeram-infinity-datasource",
            }
        ],
        "title": "Stashly – production overview",
        "uid": "stashly-overview",
        "tags": ["stashly", "ai-ops"],
        "timezone": "browser",
        "refresh": "5m",
        "time": {"from": "now-7d", "to": "now"},
        "schemaVersion": 39,
        "templating": {"list": [{"name": "newrelic_account", "type": "constant", "query": "8797184", "hide": 2}]},
        "panels": [panel(i, *p) for i, p in enumerate(PANELS)],
    }


if __name__ == "__main__":
    out = pathlib.Path(__file__).with_name("stashly-overview.json")
    out.write_text(json.dumps(build(), indent=2) + "\n")
    print(f"wrote {out} ({len(PANELS)} panels)")
