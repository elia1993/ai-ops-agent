output "policy_id" {
  description = "Id of the alert policy."
  value       = newrelic_alert_policy.this.id
}

output "condition_ids" {
  description = "Condition ids by key."
  value       = { for k, c in newrelic_nrql_alert_condition.this : k => c.id }
}
