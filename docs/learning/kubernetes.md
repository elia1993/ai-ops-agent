# Kubernetes

## 1. What it is

A system that keeps a declared state true. You say "two copies of this container, reachable under this
name"; controllers keep comparing that with reality and fix the difference.

## 2. Why we use it here

For one component: the OpenTelemetry Collector. It runs all the time, holds a queue in memory, retries for
minutes and should survive losing a machine. The agent itself does not need any of that and stays on Workers.
**Being able to say why most of the system is *not* on Kubernetes is the stronger interview answer.**

## 3. How it works internally

`kubectl apply -k k8s/overlays/local`:

1. **Kustomize** merges base and overlay into plain YAML.
2. The **API server** checks it (including the namespace's `restricted` pod security) and stores it in **etcd**.
3. The **Deployment controller** creates a **ReplicaSet**, which creates two **Pods**.
4. The **scheduler** picks a node, using *requests*, not limits.
5. The **kubelet** starts the containers and runs the probes.
6. When readiness passes, the pod is added to the Service's **EndpointSlice** and gets traffic.

## 4. Terms, in `k8s/base/`

| Object | Here |
| --- | --- |
| Deployment | 2 replicas; `maxUnavailable: 0`, so an update adds a pod before removing one |
| Service | A stable name in front of changing pod addresses |
| ConfigMap | `collector.yaml`. Its name contains a content hash, so a change triggers a rollout |
| Secret | Base64, **not encryption**. Encryption at rest is a cluster setting |
| Readiness probe | Failing = no traffic |
| Liveness probe | Failing = restart |
| Requests / limits | Reserved for scheduling / hard ceiling. Over memory = killed. Over CPU = slowed |
| PodDisruptionBudget | A node drain may take only one pod at a time |
| NetworkPolicy | Firewall between pods. Needs a network plugin that enforces it |

## 5. Troubleshooting

Always in this order: `get pods` → `describe pod` (events at the bottom) → `logs`, with `--previous` after a crash.

| Status | Usually |
| --- | --- |
| `Pending` | No node has the requested CPU or memory |
| `ImagePullBackOff` | Wrong image or tag, or no access |
| `CreateContainerConfigError` | A ConfigMap or Secret is missing |
| `CrashLoopBackOff` | The process exits: read `logs --previous` |
| `OOMKilled` | Over the memory limit |
| Running, but no traffic | Readiness fails, or the Service selector does not match: `get endpointslices` |

## 6. Interview questions

**Liveness or readiness?** Readiness controls traffic, liveness controls restarts. Never check a dependency
in liveness: if the backend is down, restarting every collector makes it worse.

**Why set `GOMEMLIMIT`?** Go does not know the container's limit by itself. Told 200 MiB, it collects garbage
before reaching the 256 MiB at which the kernel kills it.

**Why does the pod need no API token?** It never calls the Kubernetes API. A mounted token would only help an attacker.

**What if a collector pod dies?** The other one takes over, but spans queued in the dead pod's memory are
lost. For traces that is acceptable. For billing data I would use a persistent queue.

**Have you run this in production?** No. *Say so.* "It is tested end to end in a kind cluster on every
pull request, and I can explain what I would add for production: TLS ingress, external secrets, monitoring
of the collector itself."

## 7. Exercises

1. Start it with `KEEP=1 scripts/k8s_smoke.sh`. Delete one pod and watch `get pods -w`.
2. Break the image tag. What does `rollout status` say, and why does the service keep working? Then `rollout undo`.
3. Set the memory limit to `40Mi`. Find the proof of `OOMKilled` in `describe`.
4. Change the Service selector to a typo. Everything is "Running", but no traces arrive. Diagnose it.
5. Remove `runAsNonRoot`. Where does the rejection appear? (Look at the ReplicaSet's events.)

## 8. Failure scenarios

| Scenario | Effect | Handling |
| --- | --- | --- |
| Backend down for 2 minutes | Spans queue, then send | Retries for up to 5 minutes, then dropped |
| Backend down for an hour | Queue fills, spans lost | `memory_limiter` refuses new data instead of crashing |
| Bad config | New pods crash | Old pods stay; CI validates the config first |
| Node drained | One pod moves | The disruption budget keeps the other running |
