#!/usr/bin/env bash
# Sends a realistic New Relic-style alert to the agent and prints the full
# investigation (?wait=1). Usage: scripts/demo_incident.sh [AGENT_URL]
# Reads WEBHOOK_TOKEN from the environment if the agent requires it.
set -euo pipefail
URL="${1:-http://127.0.0.1:8787}"
curl -sS -X POST "$URL/webhook/newrelic?wait=1" \
  -H "Content-Type: application/json" \
  ${WEBHOOK_TOKEN:+-H "X-Webhook-Token: $WEBHOOK_TOKEN"} \
  -d "{
    \"issueId\": \"demo-$(date +%s)\",
    \"title\": \"AI failures above 5 in 10 minutes\",
    \"conditionName\": \"[stashly-web] AI failures\",
    \"priority\": \"CRITICAL\",
    \"issuePageUrl\": \"https://one.eu.newrelic.com/alerts\",
    \"createdAt\": $(date +%s)000
  }"
echo
