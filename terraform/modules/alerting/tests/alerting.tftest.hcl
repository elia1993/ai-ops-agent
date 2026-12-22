# Runs without credentials: the provider is mocked, so this checks our logic
# (what would be created), not New Relic's behaviour.

mock_provider "newrelic" {
  mock_resource "newrelic_alert_policy" {
    defaults = { id = "123456" }
  }
  mock_resource "newrelic_notification_destination" {
    defaults = { id = "00000000-0000-0000-0000-000000000001" }
  }
  mock_resource "newrelic_notification_channel" {
    defaults = { id = "00000000-0000-0000-0000-000000000002" }
  }
}

variables {
  policy_name     = "Test"
  conditions_file = "../../../newrelic/conditions.json"
}

run "creates_every_condition" {
  assert {
    condition     = length(newrelic_nrql_alert_condition.this) == length(jsondecode(file(var.conditions_file)))
    error_message = "every rule in conditions.json must become a condition"
  }
  assert {
    condition     = alltrue([for c in newrelic_nrql_alert_condition.this : can(regex("^\\[stashly-[a-z-]+\\] ", c.name))])
    error_message = "the agent reads the service from the [service] prefix"
  }
  assert {
    condition     = alltrue([for c in newrelic_nrql_alert_condition.this : length(c.critical) + length(c.warning) == 1])
    error_message = "each condition has exactly one threshold"
  }
  assert {
    condition     = length(newrelic_workflow.agent) == 0
    error_message = "no webhook without agent_url"
  }
}

run "only_the_missing_run_rule_uses_loss_of_signal" {
  assert {
    condition     = [for k, c in newrelic_nrql_alert_condition.this : k if c.open_violation_on_expiration] == ["alert-job-no-run-for-26-hours"]
    error_message = "loss of signal must be set on exactly the 'No run' rule"
  }
  assert {
    condition     = newrelic_nrql_alert_condition.this["alert-job-no-run-for-26-hours"].expiration_duration == 93600
    error_message = "26 hours"
  }
}

run "webhook" {
  variables {
    agent_url     = "https://agent.example.com"
    webhook_token = "0123456789abcdef01234567"
  }
  assert {
    condition     = one(newrelic_notification_destination.agent[0].property).value == "https://agent.example.com/webhook/newrelic"
    error_message = "the destination must call /webhook/newrelic"
  }
  assert {
    condition     = one(newrelic_workflow.agent[0].destination).notification_triggers == tolist(["ACTIVATED"])
    error_message = "notify on activation only"
  }
}

run "rejects_a_webhook_without_a_token" {
  command = plan
  variables {
    agent_url = "https://agent.example.com"
  }
  expect_failures = [newrelic_notification_destination.agent]
}

run "rejects_plain_http" {
  command = plan
  variables {
    agent_url     = "http://agent.example.com"
    webhook_token = "0123456789abcdef01234567"
  }
  expect_failures = [var.agent_url]
}
