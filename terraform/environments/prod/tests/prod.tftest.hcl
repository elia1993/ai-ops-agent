# The whole environment, with both providers mocked: no credentials, no changes.

mock_provider "cloudflare" {}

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
  cloudflare_account_id = "0123456789abcdef0123456789abcdef"
  newrelic_account_id   = 1
  agent_url             = "https://agent.example.com"
  webhook_token         = "0123456789abcdef01234567"
}

run "creates_everything_in_an_empty_account" {
  assert {
    condition     = output.alert_policy_id == "123456"
    error_message = "the policy id must be an output"
  }
}

run "adopts_what_already_exists" {
  command = plan
  variables {
    existing_kv_namespace_id = "a7a653545837483d82dda12be3943fb1"
    existing_policy_id       = "777"
    existing_condition_ids   = { "web-ai-failures" = "888" }
  }
}
