variable "policy_name" {
  description = "Name of the alert policy. Must be unique per environment."
  type        = string
}

variable "conditions_file" {
  description = "Path to newrelic/conditions.json, the single definition of the alert rules."
  type        = string
}

variable "conditions_enabled" {
  description = "Create the conditions switched on or off."
  type        = bool
  default     = true
}

variable "agent_url" {
  description = "Base URL of the AI Ops Agent. Null = no webhook, only the conditions."
  type        = string
  default     = null

  validation {
    condition     = var.agent_url == null || can(regex("^https://[^/]+$", var.agent_url))
    error_message = "agent_url must be https:// plus a host name, without a path or trailing slash."
  }
}

variable "webhook_token" {
  description = "Value of the X-Webhook-Token header; the same as the Worker secret WEBHOOK_TOKEN. Is stored in the state."
  type        = string
  default     = null
  sensitive   = true

  validation {
    condition     = var.webhook_token == null || length(coalesce(var.webhook_token, "x")) >= 24
    error_message = "webhook_token must be at least 24 characters."
  }
}
