# Terraform

## 1. What it is

A tool that compares three things (your **configuration**, its **state** file and the **real world**) and
makes the API calls that bring reality in line with the configuration.

## 2. Why we use it here

`newrelic/alerts.py` could already create alerts. It could not show changes first, notice edits made in the UI,
or remove what is no longer wanted. Terraform adds plan, drift detection and destroy. Both read
`newrelic/conditions.json`, so the rules exist once.

## 3. How it works internally

1. `init` downloads **providers** (the plugins that know an API) and pins them in `.terraform.lock.hcl`.
2. `plan` refreshes the state from the APIs, builds a **dependency graph** and prints the difference.
3. `apply` walks the graph, up to 10 operations in parallel, and saves each result in the state.

In `modules/alerting/main.tf`, conditions refer to `newrelic_alert_policy.this.id`. That reference is the
dependency: the policy is created first without anyone saying so.

`for_each` runs over a map keyed by `key` from the JSON. With `count`, deleting the first rule would shift
every index and re-create the rest. With `for_each`, only that one goes.

## 4. Terms

| Term | Meaning |
| --- | --- |
| Provider / resource / data source | Plugin / something managed / something only read |
| Module | A folder with inputs and outputs |
| State | Links `newrelic_alert_policy.this` to the real id. Can contain secrets |
| Backend | Where the state lives; a shared one needs locking |
| Drift | Reality was changed outside Terraform |
| Import | Take over something that already exists |

## 5. Troubleshooting

| Symptom | Do |
| --- | --- |
| Plan wants to create what exists | It is not in the state: import it |
| Plan wants to destroy something | **Stop.** Renamed key? Use a `moved` block |
| "Provider produced inconsistent result" | Provider bug: check its version and issues |
| State locked | Make sure nobody is running it, then `force-unlock` |
| Unclear API error | `TF_LOG=DEBUG terraform plan` |

## 6. Interview questions

**Why is the Worker not in Terraform?** Wrangler deploys it, with its Durable Object migrations. If two tools own
one resource, each undoes the other's work.

**Is `sensitive = true` safe?** It only hides the value in output. The state still holds it in plain text, so the
state is what needs protecting.

**How do you bring existing production under Terraform?** Import blocks, then plan until it says zero to destroy. See
`environments/prod/imports.tf`. The first real plan is a review, not a formality.

**How do you test it without an account?** `terraform test` with a mocked provider. That checks my logic (12
conditions, one with loss of signal, webhook only with a token), **not** whether New Relic accepts it.

**Folders or workspaces for environments?** Folders: separate state, visible differences, and it is harder to
apply to the wrong one.

## 7. Exercises

1. `cd terraform/modules/alerting && terraform init -backend=false && terraform test`
2. Add a rule to `conditions.json` without the `[service]` prefix. Which test fails, in Terraform and in Python?
3. In `terraform console`, evaluate `{ for c in jsondecode(file("../../../newrelic/conditions.json")) : c.key => c.threshold }`.
4. Set `agent_url` without `webhook_token` and read the message. Find the line that produces it.
5. With a real account: apply `dev`, change a threshold in the New Relic UI, run `plan`. That is drift. Then `destroy`.

## 8. Failure scenarios

| Scenario | Effect | Handling |
| --- | --- | --- |
| Apply fails halfway | Part of it exists and is in the state | Fix the cause and apply again |
| State file lost | Terraform wants to create everything again | Import again. This is why shared, versioned state matters |
| Applied to prod without imports | Second policy, every alert twice | `plan` shows 14 creates instead of 14 imports. Read the plan |
| Rule renamed | Name changes in place; a changed **key** re-creates it | Keep keys stable |
