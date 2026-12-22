terraform {
  required_version = ">= 1.9"
  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "~> 5.30"
    }
    newrelic = {
      source  = "newrelic/newrelic"
      version = "~> 3.104"
    }
  }

  # State is local (and git-ignored) until a backend is chosen. It contains the
  # webhook token, so a shared backend must be private and encrypted: see
  # INFRASTRUCTURE.md for a Cloudflare R2 example.
}

# Credentials come from the environment, never from files:
#   CLOUDFLARE_API_TOKEN   (Workers KV Storage: Edit)
#   NEW_RELIC_API_KEY      (User key)
provider "cloudflare" {}

provider "newrelic" {
  account_id = var.newrelic_account_id
  region     = var.newrelic_region
}
