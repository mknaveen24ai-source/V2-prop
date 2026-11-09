# P2-006 daily rollover source preservation

> 2026-11-08: Historical implementation evidence: business policy and runtime claims below describe the recorded earlier revision. PV-ROLLING-MODEL-002 supersedes current-policy use of calendar billing, 3× fees, 30-day trading inactivity, old payout gates/splits, flatness-before-qualification and evaluation-to-Funded subscription transfer. Historical financial, purchased-rule, migration and test evidence remains unchanged. Current policy: [rolling model policy](../../../01-product/rolling-model-policy.md). Specification: [implementation spec](../../../engineering/PV-ROLLING-MODEL-002-IMPLEMENTATION-SPEC.md). This archive remains PRESERVED BUT BLOCKED and non-executable; the notice changes no blocker or evidence below.

**Status: PRESERVED BUT BLOCKED.** The `.txt` files below contain the original uncommitted Worker source bytes. They are outside application compilation and are not imported, started or tested as executable rollover functionality. Current Worker startup remains the approved main implementation.

- [Original Worker implementation](apps/worker/src/daily-risk-rollover-worker.ts.txt)
- [Original startup wiring](apps/worker/src/main.ts.txt)

The safe Engine `DailyRiskRolledOver` event consumer and its lifecycle/real PostgreSQL rehydration tests are integrated separately. The consumer rereads durable authority and preserves positions and pending orders. It does not authorize or produce new daily risk states.

## Evidence and blockers

1. The source Worker uses the balance/equity read at scan time while writing midnight as `captured_at`. After downtime or a delayed scan, this is not evidence of the exact boundary balance. The current [challenge rollover use case](../../../../apps/engine/src/modules/risk/application/challenge-risk-use-cases.ts) requires an exact UTC boundary snapshot. Existing [LiveRiskService](../../../../apps/engine/src/modules/risk/application/live-risk-service.ts) also constructs a boundary timestamp from hot-state values; this existing behavior does not prove restart-safe boundary reconstruction and is not expanded here.
2. The source Worker applies a generic captured percentage and challenge-rule fallback to both CHALLENGE and FUNDED. Approved [funded persistence](../../../../apps/engine/src/modules/risk/infrastructure/drizzle-funded-static-risk-persistence.ts) explicitly checks active FUNDED purpose, rule snapshot version and the captured 2% rule. Historical funded and evaluation rules must remain distinct.
3. Current source evaluation uses closed balance, not floating equity, through `dailyReference(eodBalance)`. The `EOD_MAX` storage label alone does not authorize max(balance,equity) or another business formula. The previous semantic-conflict warning is not resolved by inventing a rule; absent reliable boundary evidence, Worker activation remains blocked.
4. The Worker uses an account row lock, a transaction and the unique account/day constraint. Those are useful protections, but `MAX(sequence)+1` has not been proven safe against every account-event writer. Duplicate-worker, independent Engine/settlement, lost-commit-response and restart recovery tests are absent from this unfinished source.
5. Rollover does not liquidate exposure in the source Worker. Drawdown enforcement must continue through authoritative Engine risk paths. No tests establish the timing from Worker commit through Engine rehydration and subsequent breach enforcement.

No risk model, historical customer rule, migration or database business policy is changed by this consolidation. Before activation, supply authoritative boundary capture/recovery, reconcile both account types with existing Engine authority, prove sequence coordination and retry/concurrency behavior, and obtain review and CTO acceptance. This is not production-ready risk functionality.
