output "kv_namespace_id" {
  description = "Goes into worker/wrangler.toml."
  value       = module.dedup_store.namespace_id
}

output "alert_policy_id" {
  description = "New Relic alert policy."
  value       = module.alerting.policy_id
}
