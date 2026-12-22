module "dedup_store" {
  source     = "../../modules/dedup-store"
  account_id = var.cloudflare_account_id
  title      = var.kv_namespace_title
}

module "alerting" {
  source          = "../../modules/alerting"
  policy_name     = "Stashly"
  conditions_file = "${path.module}/../../../newrelic/conditions.json"
  agent_url       = var.agent_url
  webhook_token   = var.webhook_token
}
