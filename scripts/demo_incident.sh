#!/usr/bin/env bash
# Sends a realistic test alert to the agent and prints its decision.
# Usage: scripts/demo_incident.sh [AGENT_URL]   (WEBHOOK_TOKEN from env if set)
set -euo pipefail
URL="${1:-http://localhost:8000}"
curl -sS -X POST "$URL/webhook/newrelic" \
  -H "Content-Type: application/json" \
  ${WEBHOOK_TOKEN:+-H "X-Webhook-Token: $WEBHOOK_TOKEN"} \
  -d "{
    \"issueId\": \"demo-$(date +%s)\",
    \"title\": \"AI failures above 5 in 10 minutes\",
    \"conditionName\": \"[stashly-web] AI failures\",
    \"priority\": \"CRITICAL\",
    \"issuePageUrl\": \"https://one.eu.newrelic.com/alerts\",
    \"createdAt\": $(date +%s)000
  }" | python3 -m json.tool
