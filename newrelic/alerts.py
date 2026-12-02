"""Stashly alert rules as code (New Relic NerdGraph).

Creates or updates, idempotently by name:
  * policy "Stashly"
  * NRQL alert conditions (below), each named "[<service>] ..." so the agent
    knows which service and repo to investigate
  * a webhook destination + channel pointing at the agent's
    /webhook/newrelic endpoint (with the X-Webhook-Token header)
  * a workflow that sends every Stashly issue to that channel

Usage (needs a User key; nothing is created with --dry-run):
    NEW_RELIC_USER_KEY=... NEW_RELIC_ACCOUNT_ID=... AGENT_URL=https://... \
    WEBHOOK_TOKEN=... python newrelic/alerts.py [--dry-run]
"""

import json
import os
import sys

import httpx

GRAPHQL = os.environ.get("NEW_RELIC_GRAPHQL_URL", "https://api.eu.newrelic.com/graphql")
POLICY = "Stashly"

# name, NRQL, operator, threshold, window (s), extra
CONDITIONS = [
    {
        "name": "[stashly-web] AI failures",
        "nrql": "SELECT count(*) FROM Log WHERE `service.name` = 'stashly-web' AND event = 'ai_error'",
        "operator": "ABOVE",
        "threshold": 5,
        "window": 600,
        "priority": "CRITICAL",
        "why": "More than 5 AI answers failed in 10 minutes (chat, routine or declutter).",
    },
    {
        "name": "[stashly-web] AI slow (backup model used a lot)",
        "nrql": "SELECT percentage(count(*), WHERE fallback IS TRUE) FROM Log WHERE `service.name` = 'stashly-web' AND event = 'ai_reply'",
        "operator": "ABOVE",
        "threshold": 50,
        "window": 1800,
        "priority": "WARNING",
        "why": "Over half of AI answers needed the backup model in 30 minutes: the main model is hanging.",
    },
    {
        "name": "[stashly-web] JavaScript errors spike",
        "nrql": "SELECT count(*) FROM Log WHERE `service.name` = 'stashly-web' AND event = 'js_error'",
        "operator": "ABOVE",
        "threshold": 20,
        "window": 900,
        "priority": "WARNING",
        "why": "More than 20 uncaught website errors in 15 minutes.",
    },
    {
        "name": "[stashly-alert-job] Push send failures",
        "nrql": "SELECT sum(send_failures) FROM Log WHERE `service.name` = 'stashly-alert-job' AND event = 'alert_run_summary'",
        "operator": "ABOVE",
        "threshold": 10,
        "window": 3600,
        "priority": "CRITICAL",
        "why": "A run failed to send more than 10 notifications.",
    },
    {
        "name": "[stashly-web] Database errors",
        "nrql": "SELECT count(*) FROM Log WHERE `service.name` = 'stashly-web' AND event = 'db_error'",
        "operator": "ABOVE",
        "threshold": 5,
        "window": 600,
        "priority": "CRITICAL",
        "why": "More than 5 Firestore calls failed in 10 minutes (permission, quota or availability errors).",
    },
    {
        "name": "[stashly-android] Database errors",
        "nrql": "SELECT count(*) FROM Log WHERE `service.name` = 'stashly-android' AND event = 'db_error' AND drill IS NULL",
        "operator": "ABOVE",
        "threshold": 0,
        "window": 900,
        "priority": "CRITICAL",
        "why": "A Firestore call in the Android app failed (for example permission-denied after a rules change): a user action did not complete.",
    },
    {
        "name": "[stashly-android] App errors spike",
        "nrql": "SELECT count(*) FROM Log WHERE `service.name` = 'stashly-android' AND event = 'app_error' AND drill IS NULL",
        "operator": "ABOVE",
        "threshold": 5,
        "window": 900,
        "priority": "WARNING",
        "why": "More than 5 unexpected app errors in 15 minutes, likely a crash or broken screen in a release.",
    },
    {
        "name": "[stashly-web] Slow database queries",
        "nrql": "SELECT percentile(ms, 95) FROM Log WHERE `service.name` = 'stashly-web' AND event = 'db_query'",
        "operator": "ABOVE",
        "threshold": 1000,
        "window": 900,
        "priority": "WARNING",
        "why": "Firestore p95 latency above 1 second for 15 minutes: pages feel slow.",
    },
    {
        "name": "[stashly-web] Outside services failing",
        "nrql": "SELECT count(*) FROM Log WHERE `service.name` = 'stashly-web' AND event = 'dependency_error'",
        "operator": "ABOVE",
        "threshold": 10,
        "window": 900,
        "priority": "WARNING",
        "why": "More than 10 failed calls (timeouts, 5xx, 429) to Cloudinary or Open Food Facts in 15 minutes.",
    },
    {
        "name": "[stashly-alert-job] High CPU or memory",
        "nrql": "SELECT max(cpu_pct) FROM Log WHERE `service.name` = 'stashly-alert-job' AND event = 'job_resources'",
        "operator": "ABOVE",
        "threshold": 80,
        "window": 3600,
        "priority": "WARNING",
        "why": "A run used more than 80 % CPU: the job is CPU-bound and will slow down as users grow.",
    },
    {
        "name": "[stashly-alert-job] Database errors",
        "nrql": "SELECT count(*) FROM Log WHERE `service.name` = 'stashly-alert-job' AND event = 'db_error'",
        "operator": "ABOVE",
        "threshold": 3,
        "window": 3600,
        "priority": "CRITICAL",
        "why": "Firestore calls failed during a run, so some users may not get their expiry reminders.",
    },
    {
        "name": "[stashly-alert-job] No run for 26 hours",
        "nrql": "SELECT count(*) FROM Log WHERE `service.name` = 'stashly-alert-job' AND event = 'alert_run_summary'",
        "operator": "BELOW",
        "threshold": 1,
        "window": 3600,
        "priority": "CRITICAL",
        "expiration": 93600,  # loss of signal: no summary at all for 26 h opens an incident
        "why": "The scheduled expiry-alert job stopped running (GitHub skipped it, or it fails before reporting).",
    },
]


class NerdGraph:
    def __init__(self, key: str, account: int, dry_run: bool):
        self.key, self.account, self.dry_run = key, account, dry_run

    def __call__(self, query: str, variables: dict | None = None, mutate: bool = False) -> dict:
        if mutate and self.dry_run:
            print("DRY-RUN would run:", query.split("(")[0].strip(), json.dumps(variables or {})[:300])
            return {}
        r = httpx.post(GRAPHQL, json={"query": query, "variables": variables or {}}, headers={"API-Key": self.key}, timeout=30)
        r.raise_for_status()
        body = r.json()
        if body.get("errors"):
            raise RuntimeError(json.dumps(body["errors"])[:500])
        return body["data"]


def ensure_policy(ng: NerdGraph) -> str | None:
    found = ng(
        """query($a:Int!,$n:String){actor{account(id:$a){alerts{policiesSearch(searchCriteria:{name:$n}){policies{id name}}}}}}""",
        {"a": ng.account, "n": POLICY},
    )
    for p in found["actor"]["account"]["alerts"]["policiesSearch"]["policies"]:
        if p["name"] == POLICY:
            return p["id"]
    made = ng(
        """mutation($a:Int!,$p:AlertsPolicyInput!){alertsPolicyCreate(accountId:$a,policy:$p){id}}""",
        {"a": ng.account, "p": {"name": POLICY, "incidentPreference": "PER_CONDITION"}},
        mutate=True,
    )
    return made.get("alertsPolicyCreate", {}).get("id")


def condition_input(c: dict) -> dict:
    term = {
        "threshold": c["threshold"],
        "thresholdDuration": c["window"],
        "thresholdOccurrences": "AT_LEAST_ONCE",
        "operator": c["operator"],
        "priority": c["priority"],
    }
    cond = {
        "name": c["name"],
        "enabled": True,
        "description": c["why"],
        "nrql": {"query": c["nrql"]},
        "signal": {"aggregationWindow": min(c["window"], 3600), "aggregationMethod": "EVENT_TIMER", "aggregationTimer": 60},
        "terms": [term],
        "violationTimeLimitSeconds": 86400,
    }
    if c.get("expiration"):
        cond["expiration"] = {
            "expirationDuration": c["expiration"],
            "openViolationOnExpiration": True,
            "closeViolationsOnExpiration": False,
        }
    return cond


def ensure_conditions(ng: NerdGraph, policy_id: str | None) -> None:
    existing = {}
    if policy_id:
        data = ng(
            """query($a:Int!,$p:ID){actor{account(id:$a){alerts{nrqlConditionsSearch(searchCriteria:{policyId:$p}){nrqlConditions{id name}}}}}}""",
            {"a": ng.account, "p": policy_id},
        )
        existing = {c["name"]: c["id"] for c in data["actor"]["account"]["alerts"]["nrqlConditionsSearch"]["nrqlConditions"]}
    for c in CONDITIONS:
        cond = condition_input(c)
        if c["name"] in existing:
            ng(
                """mutation($a:Int!,$id:ID!,$c:AlertsNrqlConditionUpdateStaticInput!){alertsNrqlConditionStaticUpdate(accountId:$a,id:$id,condition:$c){id}}""",
                {"a": ng.account, "id": existing[c["name"]], "c": cond},
                mutate=True,
            )
            print("updated:", c["name"])
        else:
            ng(
                """mutation($a:Int!,$p:ID!,$c:AlertsNrqlConditionStaticInput!){alertsNrqlConditionStaticCreate(accountId:$a,policyId:$p,condition:$c){id}}""",
                {"a": ng.account, "p": policy_id or "DRY", "c": cond},
                mutate=True,
            )
            print("created:", c["name"])


PAYLOAD_TEMPLATE = """{
  "issueId": {{json issueId}},
  "title": {{json annotations.title.[0]}},
  "conditionName": {{json accumulations.conditionName.[0]}},
  "priority": {{json priority}},
  "issuePageUrl": {{json issuePageUrl}},
  "createdAt": {{createdAt}}
}"""


def ensure_webhook_workflow(ng: NerdGraph, policy_id: str | None, agent_url: str, token: str) -> None:
    dest = ng(
        """mutation($a:Int!,$d:AiNotificationsDestinationInput!){aiNotificationsCreateDestination(accountId:$a,destination:$d){destination{id}}}""",
        {
            "a": ng.account,
            "d": {
                "name": "AI Ops Agent",
                "type": "WEBHOOK",
                "properties": [{"key": "url", "value": f"{agent_url.rstrip('/')}/webhook/newrelic"}],
                "secureUrl": None,
            },
        },
        mutate=True,
    )
    dest_id = dest.get("aiNotificationsCreateDestination", {}).get("destination", {}).get("id", "DRY")
    chan = ng(
        """mutation($a:Int!,$c:AiNotificationsChannelInput!){aiNotificationsCreateChannel(accountId:$a,channel:$c){channel{id}}}""",
        {
            "a": ng.account,
            "c": {
                "name": "AI Ops Agent webhook",
                "type": "WEBHOOK",
                "product": "IINT",
                "destinationId": dest_id,
                "properties": [
                    {"key": "payload", "value": PAYLOAD_TEMPLATE},
                    {"key": "headers", "value": json.dumps({"X-Webhook-Token": token})},
                ],
            },
        },
        mutate=True,
    )
    chan_id = chan.get("aiNotificationsCreateChannel", {}).get("channel", {}).get("id", "DRY")
    ng(
        """mutation($a:Int!,$w:AiWorkflowsCreateWorkflowInput!){aiWorkflowsCreateWorkflow(accountId:$a,createWorkflowData:$w){workflow{id}}}""",
        {
            "a": ng.account,
            "w": {
                "name": "Stashly -> AI Ops Agent",
                "workflowEnabled": True,
                "destinationsEnabled": True,
                "mutingRulesHandling": "DONT_NOTIFY_FULLY_MUTED_ISSUES",
                "issuesFilter": {
                    "name": "Stashly policy",
                    "type": "FILTER",
                    "predicates": [
                        {"attribute": "labels.policyIds", "operator": "EXACTLY_MATCHES", "values": [str(policy_id or "DRY")]}
                    ],
                },
                "destinationConfigurations": [{"channelId": chan_id}],
            },
        },
        mutate=True,
    )
    print("webhook workflow ready ->", agent_url)


def main() -> int:
    dry = "--dry-run" in sys.argv
    key, account = os.environ.get("NEW_RELIC_USER_KEY", ""), os.environ.get("NEW_RELIC_ACCOUNT_ID", "")
    if not (key and account):
        print("Set NEW_RELIC_USER_KEY and NEW_RELIC_ACCOUNT_ID")
        return 2
    ng = NerdGraph(key, int(account), dry)
    policy_id = ensure_policy(ng)
    ensure_conditions(ng, policy_id)
    if os.environ.get("AGENT_URL") and os.environ.get("WEBHOOK_TOKEN"):
        ensure_webhook_workflow(ng, policy_id, os.environ["AGENT_URL"], os.environ["WEBHOOK_TOKEN"])
    else:
        print("AGENT_URL/WEBHOOK_TOKEN not set: skipped the webhook workflow")
    return 0


if __name__ == "__main__":
    sys.exit(main())
