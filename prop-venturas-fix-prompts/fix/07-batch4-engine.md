ultrathink

# Phase 07 — Batch 4: Engine Resilience & Rule Correctness

Read `prompts/fix/00-COMMON-RULES.md` first and follow it.

**Preconditions:** Phase 05 is marked complete in `FIX_PROGRESS.md` (metrics and alerts exist). Phase 06 may still be open if it's blocked only on legal or vendor items.
**Needs `DECISIONS.md`:** #1 (daily DD basis), #2 (reset timezone), #3 (trailing DD), #4 (tie rule), #12 (Engine availability target), #14 (HA option).
**Skills to use if installed:** `engineering:system-design`, `engineering:architecture`, `systematic-debugging`, `postgres-patterns`; project refs `prop-venturas-trading-engine`, `propfirm-engine-safety`.
**Graphify:** required before touching any Engine, risk or evaluation code. This is the highest-risk code in the product.

## Step 1 — R-01 design (⛔ checkpoint before building)

Write `docs/02-architecture/engine-ha.md` comparing:
- **(a) Active/standby.** PostgreSQL lease row + advisory lock with a **fencing token** checked on every Engine write. The standby hydrates continuously and takes over in < N s (N from #12). Split-brain prevention, and what happens to in-flight orders and open WS clients.
- **(b) SINGLE + fast restart.** Supervisor restart, measured restart-to-ready time, client reconnect UX, maintenance-window procedure. An accepted risk, with (a) on the backlog.

For each option give: effort, risks, test plan, and what #12 implies. ⛔ **Stop and ask me which one** (unless #14 already answers it). Then build the chosen option.

## Step 2 — Build

| ID | Done when |
|---|---|
| R-01 (a) | Lease + fencing implemented. A **kill test** under harness load (`docker kill` the active Engine) measures takeover time and proves: no missed breach, no double ownership (fencing rejects the old owner's writes), no duplicated liquidation, clients reconnect. Run 5 times; report the worst case. |
| R-01 (b) | Supervisor/restart policy. A kill test measures restart-to-ready; no missed breach after restart (fail-closed recovery verified); client reconnect works. RUNBOOK updated. FIX_PROGRESS marked ⚠️ Accepted risk in my words. |
| FI-01 | Scheduled daily-reference capture at the reset time from #2: exactly once across instances (lock + unique constraint on account + trading day), uses the #1 basis, covers silent accounts, and recovers after downtime by computing the correct reference from the journal, or fail-closes with a clear support state when that's impossible. Tests: a normal boundary, a boundary during a simulated Engine outage, catch-up after a 2-hour outage, DST if #2 uses broker time, and a 2nd instance running at the same time. |
| FI-02 | Deterministic tie rule from #4, implemented in one place, with table-driven tests: breach and target in the same tick, the same settlement, and the same batch. |
| FI-03 | Tick → breach → disable latency recorded as a metric (histogram) and alerted on (threshold from the Phase 02 baseline × 2). Harness benchmark p95/p99 reported. |
| PF-03 | Profile UTC-boundary recovery (clinic/0x or `--cpu-prof`). Parallelise or batch, and tune pool lanes. Report the fence/recover time at 2k / 10k / 20k accounts (20k target < 60 s, or explain the limit). |

Also add table-driven boundary tests for every rule (daily DD, trailing DD per #3, profit target, consistency, min days), at exactly the limit, 1 minor unit over and 1 under, if they don't already exist.

## Done when
- [ ] HA option chosen and kill tests passed.
- [ ] FI-01/02/03 green.
- [ ] Boundary tests green.
- [ ] PF-03 numbers reported.

End-of-phase protocol. Next: `08-batch5-p2-hardening.md`.
