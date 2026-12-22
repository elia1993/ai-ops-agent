#!/usr/bin/env bash
# End-to-end test in a throwaway kind cluster:
#   real agent (workerd) -> collector in Kubernetes -> Jaeger
# Needs docker, kind, kubectl, node, jq and `npm ci` in worker/.
# KEEP=1 leaves the cluster running so you can look around.
set -euo pipefail
cd "$(dirname "$0")/.."
CLUSTER="${CLUSTER:-ai-ops-agent}"
K="kubectl --context kind-$CLUSTER -n observability"
pids=()
cleanup() {
  status=$?
  if [ $status -ne 0 ]; then
    $K get pods -o wide || true
    $K describe pods | tail -60 || true
    $K logs deploy/otel-collector --tail=40 || true
    $K logs deploy/jaeger --tail=20 || true
  fi
  [ ${#pids[@]} -eq 0 ] || kill "${pids[@]}" 2>/dev/null || true
  [ -n "${KEEP:-}" ] || kind delete cluster --name "$CLUSTER" >/dev/null 2>&1 || true
  exit $status
}
trap cleanup EXIT

kind get clusters 2>/dev/null | grep -qx "$CLUSTER" || kind create cluster --name "$CLUSTER" --wait 120s
kubectl --context "kind-$CLUSTER" apply -k k8s/overlays/local
$K rollout status deploy/jaeger --timeout=180s
$K rollout status deploy/otel-collector --timeout=180s
echo "ok - collector and Jaeger are ready"

$K port-forward svc/otel-collector 14318:4318 >/dev/null & pids+=($!)
$K port-forward svc/jaeger 16686:16686 >/dev/null & pids+=($!)
for _ in $(seq 30); do curl -s -o /dev/null http://127.0.0.1:16686/ && curl -s -o /dev/null http://127.0.0.1:14318/ && break; sleep 1; done

code=$(curl -s -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' -d '{}' http://127.0.0.1:14318/v1/traces)
[ "$code" = 401 ] || { echo "expected 401 without a token, got $code"; exit 1; }
echo "ok - refuses traces without the token"

out=$(cd worker && OTLP_ENDPOINT=http://127.0.0.1:14318 OTLP_HEADERS='Authorization=Bearer%20local-only-token' npm run -s test:integration)
echo "$out"
trace=$(sed -n 's/^TRACE_ID=//p' <<<"$out")

jaeger() { curl -s "http://127.0.0.1:16686/api/traces/$1"; }
for _ in $(seq 30); do
  names=$(jaeger "$trace" | jq -r '.data[0].spans[]?.operationName' 2>/dev/null | sort -u || true)
  grep -qx remediation.verify <<<"$names" && break
  sleep 1
done
for want in incident.investigate evidence.newrelic evidence.github analysis ticket.create remediation.execute remediation.verify; do
  grep -qx "$want" <<<"$names" || { echo "span $want did not reach Jaeger. Got: $names"; exit 1; }
done
echo "ok - the incident's trace reached Jaeger through the collector"

# What if a sender forgets to clean its data? The collector must do it.
id=$(openssl rand -hex 16)
now=$(date +%s)000000000
curl -sf -o /dev/null -X POST -H 'Content-Type: application/json' -H 'Authorization: Bearer local-only-token' http://127.0.0.1:14318/v1/traces -d '{"resourceSpans":[{"resource":{"attributes":[{"key":"service.name","value":{"stringValue":"leaky"}}]},"scopeSpans":[{"spans":[{"traceId":"'"$id"'","spanId":"'"${id:0:16}"'","name":"leaky","kind":1,"startTimeUnixNano":"'"$now"'","endTimeUnixNano":"'"$now"'","attributes":[{"key":"prompt","value":{"stringValue":"secret-prompt"}},{"key":"peer.service","value":{"stringValue":"mail ann@example.com"}}]}]}]}]}'
for _ in $(seq 30); do body=$(jaeger "$id"); grep -q '"leaky"' <<<"$body" && break; sleep 1; done
grep -q '"leaky"' <<<"$body" || { echo "test span did not arrive: $body"; exit 1; }
if grep -qE 'secret-prompt|ann@example.com' <<<"$body"; then echo "sensitive data passed the collector"; exit 1; fi
echo "ok - the collector removes attributes that are not allow-listed and masks e-mail addresses"

$K delete pod -l app.kubernetes.io/name=otel-collector --wait=false >/dev/null
$K rollout status deploy/otel-collector --timeout=120s >/dev/null
echo "ok - recovers after losing its pods"
