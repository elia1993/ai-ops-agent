# A separate policy, webhook and KV namespace, so alert changes can be tried
# without touching production. The conditions read the same production logs
# (Stashly has no staging system), so they start switched off.

module "dedup_store" {
  source     = "../../modules/dedup-store"
  account_id = var.cloudflare_account_id
  title      = "ai-ops-agent-dev-dedup"
}

module "alerting" {
  source             = "../../modules/alerting"
  policy_name        = "Stashly (dev)"
  conditions_file    = "${path.module}/../../../newrelic/conditions.json"
  conditions_enabled = var.conditions_enabled
  agent_url          = var.agent_url
  webhook_token      = var.webhook_token
}

variable "conditions_enabled" {
  description = "Switch the dev conditions on for a test."
  type        = bool
  default     = false
}
