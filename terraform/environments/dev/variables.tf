variable "cloudflare_account_id" {
  description = "Cloudflare account id."
  type        = string
}

variable "newrelic_account_id" {
  description = "New Relic account id."
  type        = number
}

variable "newrelic_region" {
  description = "New Relic data centre."
  type        = string
  default     = "EU"

  validation {
    condition     = contains(["EU", "US"], var.newrelic_region)
    error_message = "newrelic_region must be EU or US."
  }
}

variable "agent_url" {
  description = "Base URL of this environment's agent, e.g. https://ai-ops-agent.<subdomain>.workers.dev. Null = no webhook."
  type        = string
  default     = null
}

variable "webhook_token" {
  description = "Same value as the Worker secret WEBHOOK_TOKEN. Pass it as TF_VAR_webhook_token."
  type        = string
  default     = null
  sensitive   = true
}
