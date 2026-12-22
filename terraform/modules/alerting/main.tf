# The New Relic side of incident response: policy, conditions, and the webhook
# that calls the agent. The same objects newrelic/alerts.py creates, from the
# same conditions.json, but with a plan, drift detection and a real destroy.

locals {
  conditions = { for c in jsondecode(file(var.conditions_file)) : c.key => c }
  webhook    = var.agent_url != null ? 1 : 0
}

resource "newrelic_alert_policy" "this" {
  name                = var.policy_name
  incident_preference = "PER_CONDITION"
}

resource "newrelic_nrql_alert_condition" "this" {
  for_each = local.conditions

  policy_id                    = newrelic_alert_policy.this.id
  type                         = "static"
  name                         = each.value.name
  description                  = each.value.why
  enabled                      = var.conditions_enabled
  violation_time_limit_seconds = 86400

  aggregation_window = min(each.value.window, 3600)
  aggregation_method = "event_timer"
  aggregation_timer  = 60

  # Loss of signal: the only way to alert on "nothing happened".
  expiration_duration            = try(each.value.expiration, null)
  open_violation_on_expiration   = can(each.value.expiration)
  close_violations_on_expiration = false

  nrql {
    query = each.value.nrql
  }

  dynamic "critical" {
    for_each = each.value.priority == "CRITICAL" ? [1] : []
    content {
      operator              = lower(each.value.operator)
      threshold             = each.value.threshold
      threshold_duration    = each.value.window
      threshold_occurrences = "at_least_once"
    }
  }

  dynamic "warning" {
    for_each = each.value.priority == "WARNING" ? [1] : []
    content {
      operator              = lower(each.value.operator)
      threshold             = each.value.threshold
      threshold_duration    = each.value.window
      threshold_occurrences = "at_least_once"
    }
  }
}

resource "newrelic_notification_destination" "agent" {
  count = local.webhook
  name  = "${var.policy_name}: AI Ops Agent"
  type  = "WEBHOOK"

  property {
    key   = "url"
    value = "${var.agent_url}/webhook/newrelic"
  }

  # Kept on the destination, where New Relic treats it as a credential, not in the channel's plain headers.
  auth_custom_header {
    key   = "X-Webhook-Token"
    value = var.webhook_token
  }

  lifecycle {
    precondition {
      condition     = var.webhook_token != null
      error_message = "webhook_token is required when agent_url is set: the agent refuses unauthenticated webhooks."
    }
  }
}

resource "newrelic_notification_channel" "agent" {
  count          = local.webhook
  name           = "${var.policy_name}: AI Ops Agent webhook"
  type           = "WEBHOOK"
  product        = "IINT"
  destination_id = newrelic_notification_destination.agent[0].id

  property {
    key   = "payload"
    label = "Payload Template"
    # Field names are read by alertFromNewRelic() in worker/src/index.ts
    value = <<-EOT
      {
        "issueId": {{json issueId}},
        "title": {{json annotations.title.[0]}},
        "conditionName": {{json accumulations.conditionName.[0]}},
        "priority": {{json priority}},
        "issuePageUrl": {{json issuePageUrl}},
        "createdAt": {{createdAt}}
      }
    EOT
  }
}

resource "newrelic_workflow" "agent" {
  count                 = local.webhook
  name                  = "${var.policy_name} -> AI Ops Agent"
  muting_rules_handling = "DONT_NOTIFY_FULLY_MUTED_ISSUES"

  issues_filter {
    name = "${var.policy_name} policy"
    type = "FILTER"

    predicate {
      attribute = "labels.policyIds"
      operator  = "EXACTLY_MATCHES"
      values    = [newrelic_alert_policy.this.id]
    }
  }

  destination {
    channel_id = newrelic_notification_channel.agent[0].id
    # Only when an issue opens. A "closed" notice after the dedup window would be investigated as new.
    notification_triggers = ["ACTIVATED"]
  }
}
