import importlib.util
import pathlib

spec = importlib.util.spec_from_file_location("alerts", pathlib.Path(__file__).parents[1] / "newrelic" / "alerts.py")
alerts = importlib.util.module_from_spec(spec)
spec.loader.exec_module(alerts)


def test_every_condition_names_its_service_for_the_agent():
    import re

    for c in alerts.CONDITIONS:
        assert re.match(r"^\[(stashly-web|stashly-android|stashly-alert-job)\] ", c["name"]), c["name"]
        assert c["operator"] in ("ABOVE", "BELOW") and c["why"]


def test_condition_input_shape_and_loss_of_signal():
    no_run = next(c for c in alerts.CONDITIONS if "No run" in c["name"])
    cond = alerts.condition_input(no_run)
    assert cond["expiration"]["openViolationOnExpiration"] is True
    assert cond["terms"][0]["operator"] == "BELOW"
    assert cond["signal"]["aggregationWindow"] <= 3600


def test_payload_template_matches_agent_fields():
    for field in ("issueId", "title", "conditionName", "priority", "issuePageUrl", "createdAt"):
        assert f'"{field}"' in alerts.PAYLOAD_TEMPLATE


def test_keys_are_unique_and_complete():
    # Keys become Terraform resource addresses: renaming one destroys and re-creates the condition.
    keys = [c["key"] for c in alerts.CONDITIONS]
    assert len(set(keys)) == len(keys) == 12
    for c in alerts.CONDITIONS:
        assert {"key", "name", "nrql", "operator", "threshold", "window", "priority", "why"} <= set(c)
        assert c["priority"] in ("CRITICAL", "WARNING")


class FakeNerdGraph:
    account, dry_run = 1, False

    def __init__(self, workflows=()):
        self.workflows, self.mutations = list(workflows), []

    def __call__(self, query, variables=None, mutate=False):
        if not mutate:
            if "aiWorkflows" in query:
                return {"actor": {"account": {"aiWorkflows": {"workflows": {"entities": self.workflows}}}}}
            if "policiesSearch" in query:
                return {"actor": {"account": {"alerts": {"policiesSearch": {"policies": [{"id": "7", "name": alerts.POLICY}]}}}}}
            found = [{"id": "11", "name": alerts.CONDITIONS[0]["name"]}, {"id": "12", "name": alerts.CONDITIONS[1]["name"]}]
            return {"actor": {"account": {"alerts": {"nrqlConditionsSearch": {"nrqlConditions": found}}}}}
        self.mutations.append((query, variables))
        if "CreateDestination" in query:
            return {"aiNotificationsCreateDestination": {"destination": {"id": "d"}}}
        if "CreateChannel" in query:
            return {"aiNotificationsCreateChannel": {"channel": {"id": "c"}}}
        return {}


def test_webhook_is_created_once():
    ng = FakeNerdGraph()
    alerts.ensure_webhook_workflow(ng, "7", "https://agent.test", "t")
    assert len(ng.mutations) == 3
    config = ng.mutations[-1][1]["w"]["destinationConfigurations"]
    assert config == [{"channelId": "c", "notificationTriggers": ["ACTIVATED"]}]

    again = FakeNerdGraph([{"id": "w", "name": alerts.WORKFLOW}])
    alerts.ensure_webhook_workflow(again, "7", "https://agent.test", "t")
    assert again.mutations == []


def test_prints_import_ids_as_hcl(capsys):
    alerts.print_tfvars(FakeNerdGraph())
    out = capsys.readouterr().out
    assert 'existing_policy_id = "7"' in out
    assert f'"{alerts.CONDITIONS[0]["key"]}" = "11"\n' in out
