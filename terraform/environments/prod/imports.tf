# Production already exists (created with Wrangler and newrelic/alerts.py).
# These blocks adopt it, so the first apply does not create a second copy.
# `python newrelic/alerts.py --print-tfvars` prints the New Relic values.
# With the variables unset, nothing is imported and everything is created.

variable "kv_namespace_title" {
  description = "Title of the KV namespace, as shown by `npx wrangler kv namespace list`."
  type        = string
  default     = "DEDUP"
}

variable "existing_kv_namespace_id" {
  description = "Id of the KV namespace to adopt (worker/wrangler.toml)."
  type        = string
  default     = null
}

variable "existing_policy_id" {
  description = "Id of the alert policy to adopt."
  type        = string
  default     = null
}

variable "existing_condition_ids" {
  description = "Ids of the alert conditions to adopt, by their key in conditions.json."
  type        = map(string)
  default     = {}
}

import {
  for_each = var.existing_kv_namespace_id == null ? toset([]) : toset([var.existing_kv_namespace_id])
  to       = module.dedup_store.cloudflare_workers_kv_namespace.this
  id       = "${var.cloudflare_account_id}/${each.value}"
}

import {
  for_each = var.existing_policy_id == null ? toset([]) : toset([var.existing_policy_id])
  to       = module.alerting.newrelic_alert_policy.this
  id       = "${each.value}:${var.newrelic_account_id}"
}

import {
  for_each = var.existing_condition_ids
  to       = module.alerting.newrelic_nrql_alert_condition.this[each.key]
  id       = "${var.existing_policy_id}:${each.value}:static"
}
