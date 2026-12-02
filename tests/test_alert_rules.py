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
