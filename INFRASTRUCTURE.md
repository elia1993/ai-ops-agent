# Infrastructure

Who manages what. Nothing is managed twice.

| Resource | Tool |
| --- | --- |
| Worker code, its variables, Durable Object | Wrangler, on merge to `main` ([docs/deploy.md](docs/deploy.md)) |
| Worker secrets | `wrangler secret put` |
| KV namespace, New Relic policy, 12 conditions, webhook, workflow | Terraform |
| Dashboards | `newrelic/dashboard.py`, `grafana/build_dashboard.py` |
| Trace collector | Kustomize |
| Jira project, Gemini key, New Relic account | By hand: one-off set-up |

## Terraform

```
terraform/
  modules/alerting/       New Relic policy, conditions, webhook, workflow (+ tests)
  modules/dedup-store/    Cloudflare KV namespace
  environments/prod/      real names, plus import blocks for what already exists
  environments/dev/       separate policy and store, conditions switched off
newrelic/conditions.json  the alert rules, read by Terraform and by alerts.py
```

**Status:** formatted, validated and tested in CI with mocked providers. **Never applied to a real
account.** The first real `plan` is yours to run and read.

### Deploy

```bash
export CLOUDFLARE_API_TOKEN=...   # permission: Workers KV Storage, Edit
export NEW_RELIC_API_KEY=...      # User key
export TF_VAR_webhook_token=...   # the Worker's WEBHOOK_TOKEN

cd terraform/environments/dev     # start here, not in prod
cp terraform.tfvars.example terraform.tfvars   # fill in
terraform init
terraform plan -out plan.bin      # read it
terraform apply plan.bin
terraform output kv_namespace_id
```

### Adopting production

Production was created by hand and by `alerts.py`. Applying without imports would create a second copy.

1. In `terraform.tfvars`, set `existing_kv_namespace_id` and set `kv_namespace_title` to the title from
   `npx wrangler kv namespace list`. A different title would be renamed.
2. `python newrelic/alerts.py --print-tfvars` prints the policy and condition ids. Paste them in.
3. `terraform plan` must say **14 to import, 3 to add, 0 to destroy**. The 3 are the webhook
   destination, channel and workflow. "Change" lines on conditions are expected the first time; read them.
   If anything is destroyed, stop.
4. After applying, delete the old workflow and destination in New Relic. Until then alerts arrive
   twice, and dedup drops the second.
5. From now on, do not run `alerts.py` against this account.

### Secrets

- Provider credentials come from the environment, never from files.
- `webhook_token` is marked sensitive, but **Terraform stores it in the state in plain text**. State
  files are git-ignored. A shared backend must be private and encrypted.

Shared state on Cloudflare R2 (S3-compatible, needs a paid-capable account). Put this in `versions.tf`:

```hcl
backend "s3" {
  bucket                      = "terraform-state"
  key                         = "ai-ops-agent/prod.tfstate"
  region                      = "auto"
  endpoints                   = { s3 = "https://<account_id>.r2.cloudflarestorage.com" }
  use_lockfile                = true
  skip_credentials_validation = true
  skip_region_validation      = true
  skip_requesting_account_id  = true
  skip_metadata_api_check     = true
  skip_s3_checksum            = true
}
```

This backend block is an example and has not been tested here.

### Teardown

`terraform destroy` in the environment's folder. For **dev** that is safe. For **prod** it stops all
alerting and deletes the KV namespace the Worker is bound to, so the next `wrangler deploy` fails.
To stop managing something without deleting it, use `terraform state rm`.

## Kubernetes

**What runs there:** only the [OpenTelemetry Collector](k8s/base/collector.yaml). It receives traces,
checks a token, drops attributes that are not allow-listed, queues, retries and forwards.

**Why not the agent:** it handles a few webhooks a day and waits on APIs. Workers does that for free
with nothing to operate. A collector is the opposite: long-lived, stateful in memory, replicated.

**Do you need it today?** No. With one sender, export straight to New Relic. It earns its place with
several services, several backends, or a rule that data must be cleaned before it leaves your network.

```
k8s/base/               Deployment (2 replicas), Service, ConfigMap, PDB, NetworkPolicy, namespace
k8s/overlays/local/     + Jaeger and throwaway secrets, for kind or minikube
k8s/overlays/newrelic/  forwards to New Relic EU; you create the secret
```

**Status:** CI creates a real kind cluster on every PR and sends a real incident trace through it.
**Not running in any permanent cluster.** The New Relic overlay is schema-checked only.

### Run it locally

```bash
# Docker, kind, kubectl, jq and Node 22
cd worker && npm ci && cd ..
scripts/k8s_smoke.sh             # creates the cluster, tests everything, deletes it
KEEP=1 scripts/k8s_smoke.sh      # keeps it, to look around
kubectl --context kind-ai-ops-agent -n observability port-forward svc/jaeger 16686
open http://localhost:16686
kind delete cluster --name ai-ops-agent
```

minikube: `minikube start && kubectl apply -k k8s/overlays/local`.

### Production notes

- The Service is internal. A Worker reaches it only through an Ingress or tunnel **with TLS**, because
  the token travels in a header. None is included: it depends on your cluster.
- **Helm** is not used. There is one component and two variants; Kustomize covers that without
  templates. Helm would pay off if other teams installed it.
- No autoscaler: it needs a metrics server and a load worth scaling for.

## CI/CD

| Job | Proves |
| --- | --- |
| Agent | Types, 82 unit tests, bundle, the agent in the real Workers runtime, evaluation gate |
| Terraform | Format, both environments valid, 8 test runs with mocked providers |
| Kubernetes | Schemas, collector config, agent → collector → Jaeger in kind |
| Python tools | Lint, 12 tests, dashboards up to date |
| AI evaluation (manual) | Gemini on the labelled scenarios; needs the `GEMINI_API_KEY` repository secret |

## Rollback

**Read this before merging 3.1.** It adds a Durable Object, and Cloudflare
[does not allow rolling back](https://developers.cloudflare.com/workers/configuration/versions-and-deployments/rollbacks)
across that change. `wrangler rollback` will not reach 3.0.

- To switch new behaviour off, set `REMEDIATION_MODE = "off"` and clear `OTEL_EXPORTER_OTLP_ENDPOINT`.
- To go back to older code, revert the source and deploy forward, but keep the `[[migrations]]` block,
  the `REMEDIATION` binding and the `RemediationLedger` export.
- Lower risk: merge the Durable Object class and migration alone first, then the rest.
