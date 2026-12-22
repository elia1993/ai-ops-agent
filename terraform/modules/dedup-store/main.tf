# The KV namespace the agent uses to drop re-fired incidents. The Worker itself
# and its Durable Object are deployed by Wrangler; see INFRASTRUCTURE.md.

terraform {
  required_version = ">= 1.9"
  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "~> 5.30"
    }
  }
}

variable "account_id" {
  description = "Cloudflare account id."
  type        = string

  validation {
    condition     = can(regex("^[0-9a-f]{32}$", var.account_id))
    error_message = "account_id is 32 hexadecimal characters."
  }
}

variable "title" {
  description = "Name of the KV namespace."
  type        = string
}

resource "cloudflare_workers_kv_namespace" "this" {
  account_id = var.account_id
  title      = var.title
}

output "namespace_id" {
  description = "Goes into worker/wrangler.toml ([[kv_namespaces]] id)."
  value       = cloudflare_workers_kv_namespace.this.id
}
