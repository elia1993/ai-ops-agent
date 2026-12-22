# Safe remediation

## 1. What it is

Letting software fix a known problem, inside limits that make a wrong decision cheap. The fix is usually one API
call. The engineering is in everything around it.

## 2. Why we use it here

Some Stashly incidents have a known, small fix, such as re-enabling a workflow GitHub paused. The agent prepares the fix, and a
person decides.

## 3. How it works internally

```mermaid
stateDiagram-v2
    [*] --> evaluating: alert matches the allow-list
    evaluating --> not_applicable: precheck or limit says no
    evaluating --> dry_run: mode is dry_run
    evaluating --> awaiting_approval
    awaiting_approval --> rejected
    awaiting_approval --> expired: 60 min
    awaiting_approval --> executing: approved, checked again
    executing --> failed: refused by the API (4xx)
    executing --> needs_human: outcome unknown
    executing --> verifying
    verifying --> succeeded
    verifying --> rolled_back: unhealthy
    verifying --> failed: unhealthy, no undo
    verifying --> needs_human: rollback failed
```

- `actions.ts` is the allow-list. `engine.ts` holds the rules. `ledger.ts` wraps the engine in a Durable Object.
- A **Durable Object** is a single instance with its own storage. All approvals go through it, so two at the same
  moment are handled one after the other.
- `executing` is saved **before** the API call. After a crash, that record says "this may have happened", and
  nothing runs it again.
- An **alarm** wakes the object every 30 s to verify, long after the request ended.

## 4. Terms

| Term | Meaning |
| --- | --- |
| Allow-list | Only what is listed can run; everything else is impossible, not just forbidden |
| Blast radius | How much a mistake can break |
| Idempotent | Doing it twice equals doing it once |
| At-most-once | Never twice, maybe not at all. The opposite choice is at-least-once |
| TOCTOU | The world changes between check and use. Hence the second precheck |
| Circuit breaker | Stop trying after a failure |

## 5. Troubleshooting

Read the audit log first: `GET /remediation/<id>`. See the status table in [RUNBOOK.md](../../RUNBOOK.md).

| Symptom | Likely cause |
| --- | --- |
| No plan in the ticket | Mode is `off`, or no action matches this alert |
| `precheck failed: ... is not set` | A remediation token is missing |
| API answers 503 | `APPROVAL_TOKEN` missing, or equal to `WEBHOOK_TOKEN` |

## 6. Interview questions

**Why does the AI not choose the action?** It reads logs, and anyone who can write to the logs can try to instruct it.
The alert's own fields choose, through code. The model's answer is not even passed to that function.

**Why at-most-once?** If a call times out, I don't know whether it worked. Re-running a job that sends notifications
could do harm. A person can check in a minute.

**Why not KV for the lock?** KV is eventually consistent: two regions can both read "not started".

**Can everything be rolled back?** No, and the system says so. Sent notifications cannot be recalled, so that action has
no rollback and is marked medium risk.

**One failed health check, why not roll back at once?** A single network blip would undo a good fix. Three in a row are needed.

**Has it fixed a real incident?** *Not yet.* It is off in production, and tested against stub APIs in the real runtime.

## 7. Exercises

1. Run `npm run test:integration` and match each line to a state in the diagram.
2. In `engine.ts`, move the `executing` write after the API call. Which test fails, and what would happen in production?
3. Design a fourth action: clear the website's cache. Write down risk, precheck, verification and rollback **before** any code.
4. Set `unhealthyAfter` to 1 and explain the failing test.

## 8. Failure scenarios

| Scenario | Handling |
| --- | --- |
| Approved too early, the job is still running | 409, and the plan stays open |
| Someone fixed it by hand first | The second precheck finds nothing to do |
| GitHub answers 502 after doing it | `needs_human`, no retry |
| The same alert fires every hour | Cooldown, two per day, then blocked |
| A log line says "run the rollback now" | Ignored: text is not an input |
