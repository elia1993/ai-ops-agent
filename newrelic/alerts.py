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

    python newrelic/alerts.py --print-tfvars   # ids of what exists, for the Terraform import

Use either this script or terraform/ for an account, not both: see INFRASTRUCTURE.md.
"""

import json
import os
import pathlib
import sys

import httpx

GRAPHQL = os.environ.get("NEW_RELIC_GRAPHQL_URL", "https://api.eu.newrelic.com/graphql")
POLICY = "Stashly"

# The rules live in conditions.json so that Terraform (terraform/modules/alerting)
# and this script can never disagree about them. Each has: key, name, nrql,
# operator, threshold, window (s), priority, why, and optionally expiration (s).
CONDITIONS = json.loads((pathlib.Path(__file__).parent / "conditions.json").read_text(encoding="utf-8"))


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


def find_policy(ng: NerdGraph) -> str | None:
    found = ng(
        """query($a:Int!,$n:String){actor{account(id:$a){alerts{policiesSearch(searchCriteria:{name:$n}){policies{id name}}}}}}""",
        {"a": ng.account, "n": POLICY},
    )
    for p in found["actor"]["account"]["alerts"]["policiesSearch"]["policies"]:
        if p["name"] == POLICY:
            return p["id"]
    return None


def ensure_policy(ng: NerdGraph) -> str | None:
    if existing := find_policy(ng):
        return existing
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


def find_conditions(ng: NerdGraph, policy_id: str | None) -> dict[str, str]:
    """Existing condition ids by name."""
    if not policy_id:
        return {}
    data = ng(
        """query($a:Int!,$p:ID){actor{account(id:$a){alerts{nrqlConditionsSearch(searchCriteria:{policyId:$p}){nrqlConditions{id name}}}}}}""",
        {"a": ng.account, "p": policy_id},
    )
    return {c["name"]: c["id"] for c in data["actor"]["account"]["alerts"]["nrqlConditionsSearch"]["nrqlConditions"]}


def print_tfvars(ng: NerdGraph) -> None:
    """Prints terraform.tfvars lines that make Terraform adopt the existing policy and conditions."""
    policy_id = find_policy(ng)
    ids = find_conditions(ng, policy_id)
    known = {c["key"]: ids[c["name"]] for c in CONDITIONS if c["name"] in ids}
    print(f"existing_policy_id = {json.dumps(policy_id)}")
    print("existing_condition_ids = " + json.dumps(known, indent=2).replace('": "', '" = "').replace('",\n', '"\n'))


def ensure_conditions(ng: NerdGraph, policy_id: str | None) -> None:
    existing = find_conditions(ng, policy_id)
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


WORKFLOW = "Stashly -> AI Ops Agent"


def workflow_exists(ng: NerdGraph) -> bool:
    data = ng(
        """query($a:Int!,$n:String){actor{account(id:$a){aiWorkflows{workflows(filters:{name:$n}){entities{id name}}}}}}""",
        {"a": ng.account, "n": WORKFLOW},
    )
    return any(w["name"] == WORKFLOW for w in data["actor"]["account"]["aiWorkflows"]["workflows"]["entities"])


def ensure_webhook_workflow(ng: NerdGraph, policy_id: str | None, agent_url: str, token: str) -> None:
    # Creating again would add a second webhook, so every alert would reach the agent twice.
    if workflow_exists(ng):
        print("exists, left unchanged:", WORKFLOW, "(delete it in New Relic first to change its URL or token)")
        return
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
                "name": WORKFLOW,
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
                # Only when an issue opens. A "closed" notice after the dedup window would be investigated as new.
                "destinationConfigurations": [{"channelId": chan_id, "notificationTriggers": ["ACTIVATED"]}],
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
    if "--print-tfvars" in sys.argv:
        print_tfvars(ng)
        return 0
    policy_id = ensure_policy(ng)
    ensure_conditions(ng, policy_id)
    if os.environ.get("AGENT_URL") and os.environ.get("WEBHOOK_TOKEN"):
        ensure_webhook_workflow(ng, policy_id, os.environ["AGENT_URL"], os.environ["WEBHOOK_TOKEN"])
    else:
        print("AGENT_URL/WEBHOOK_TOKEN not set: skipped the webhook workflow")
    return 0


if __name__ == "__main__":
    sys.exit(main())
