# Risk management and qualification boundaries

**Status:** live equity, daily/trailing/static floor comparison, durable breach claim/liquidation/finalization, and API completion review exist. Several release proof obligations remain unresolved.

## Exact risk authority

[Live position risk](../../apps/engine/src/modules/risk/domain/live-position-risk.ts) values BUY positions at bid and SELL positions at ask, using symbol/conversion data. Equity combines durable balance with computed floating P&L; snapshots carry availability/as-of information. Missing quotes/conversions must not produce fabricated current risk.

Evaluation daily floor is captured closed balance × 0.98. Trailing maximum floor is captured balance high water × 0.96, without a lock. Funded daily floor uses the captured daily closed balance × 0.98; funded maximum floor uses original funded baseline × 0.98. Historical scaling baselines and daily-rule absence remain snapshot-specific.

[Challenge risk policy](../../apps/engine/src/modules/risk/domain/challenge-risk.ts) uses inclusive equity breach comparisons and explicit evaluation suspension for stale/unreconciled prices. No frontend or AI computation may decide a breach.

## P0-RISK-002 daily rollover safety guard and recovery blocker

[ApplyChallengeDailyRollover](../../apps/engine/src/modules/risk/application/challenge-risk-use-cases.ts) requires exact UTC midnight boundary evidence and computes from `eodBalance`; `referenceEquity` is evidence, not the daily reference maximum. The legacy `EOD_MAX` label must not be interpreted as `max(balance,equity)`.

[LiveRiskService](../../apps/engine/src/modules/risk/application/live-risk-service.ts) previously supplied current hydrated balance/equity with a constructed midnight timestamp and could omit intermediate missed days. P0-RISK-002 removes that challenge/funded fallback. Stale, missing or future UTC daily state now rejects evaluation/settlement preparation with `MISSING_AUTHORITATIVE_BOUNDARY_EVIDENCE` before any rollover persistence or hot risk update. No boundary balance resolver has been accepted or implemented.

[EngineRuntime](../../apps/engine/src/modules/runtime/application/engine-runtime.ts) checks hydrated active challenge and daily-enabled funded accounts against the current UTC date before market-data startup/READY. A missing day holds the Engine in the existing global `RECONCILIATION_FAILED` state; readiness, realtime readiness and external account/replay/accepted-tick admission are unavailable. It rechecks after awaited market-data startup, during readiness refresh and at serialized command admission/execution. Silent accounts therefore block without ticks, including a UTC day change while already running. Newly added or synchronized active accounts must also have current daily state before replacing hot state. The day-change scan reads memory once per UTC date change; it performs no per-tick database reads.

The existing Engine midnight timer remains, uses the shared clock, and emits structured `DAILY_RISK_RECOVERY_BLOCKED` diagnostics containing internal account IDs and day identities rather than balances, equity, personal data or secrets. With missing evidence it cannot create a risk row. Existing account serialization, single-owner PostgreSQL ownership and in-flight command draining remain. An already admitted settlement can finish its transaction across midnight; subsequent queued trading/rollover work is rejected, and its financial evidence is retained.

The audit traced account creation/reset, position settlement including liquidation/costs, admin force-balance adjustments and Universal payout debits. Trade executions are not a complete balance ledger. Settlement uses caller-supplied `executedAt`; adjustment rows/ledger use application time without a common account-event sequence; payout posting uses caller-supplied `at`. None establishes a complete ordered historical balance history or a committed UTC boundary watermark. Existing daily rows have no independent provenance proving that the old hot balance actually existed at midnight. Empty trade history, no positions, `updated_at`, ledger posting time or a formatted midnight timestamp cannot supply the missing proof.

[Challenge persistence](../../apps/engine/src/modules/risk/infrastructure/drizzle-challenge-risk-persistence.ts) retains its closed-balance daily reference and authorized EOD trailing high-water operation for a future verified caller. [Funded persistence](../../apps/engine/src/modules/risk/infrastructure/drizzle-funded-static-risk-persistence.ts) keeps the original static baseline/floor and now rejects conflicting replay balance, equity, daily reference/floor, rule version, source or capture time under its existing account row lock. Decimal comparisons accept equivalent numeric representations. These persistence contracts alone do not verify a supplied boundary.

**Status: BLOCKED; partial safe fix implemented, unstaged and uncommitted on main for CTO review.** Normal midnight, four-hour restart, 48-hour/weekend gaps and silent accounts safely stop when the current day is absent. No missed days are reconstructed or skipped, and no manual override is introduced. Same-day pre-existing daily rows retain their existing durable authority; this guard does not independently certify their historical provenance or detect older gaps behind an already current latest row. Competition rollover and existing funded snapshots without the configured daily rule retain their existing behavior. The operational consequence is that an affected account can stop the entire Engine at the next UTC boundary until an accepted evidence mechanism restores authority.

The [P0-RISK-002 implementation report](../10-reference/p0-risk-002-implementation-report.md) records the writer audit, exact manifest, executed commands, 454 Engine unit / 172 Engine PostgreSQL / 76 evaluation-payout policy tests, and follow-up requirements. Local checks pass for the guard; deterministic recovery and production readiness remain **NOT VERIFIED**. The unfinished P2-006 Worker remains [preserved as non-executable snapshots](../10-reference/blocked-development/p2-006/README.md). Its activation and external account-event sequence writers are not part of this change.

## Terminal breach and recovery

Claim preserves immutable observed equity/floors/quote/time/rule-version evidence and changes the account to BREACH_PROCESSING. New trading must remain blocked. Liquidation has stable operation identity and exact settlement proof; finalization checks settled balance, flat positions and zero working orders before FAILED state and lifecycle events.

[Challenge recovery](../../apps/engine/src/modules/risk/application/challenge-breach-recovery-service.ts) and [funded static persistence](../../apps/engine/src/modules/risk/infrastructure/drizzle-funded-static-risk-persistence.ts) contain recovery paths. Run actual database/restart scenarios before claiming recovery complete in a deployed environment. Funded inactivity failure is a different Worker path; its status mutation alone does not prove liquidation.

## News and rule restrictions

The [news domain](../../apps/engine/src/modules/challenge-rules/domain/news-restriction.ts) can represent calendar unavailability. The [runtime guard](../../apps/engine/src/modules/challenge-rules/infrastructure/drizzle-news-window-guard.ts) queries relevant persisted HIGH-impact events; no matching row returns no restriction. Ingestion is optional by configuration. That is not a demonstrated freshness gate or fail-closed behavior when the feed is empty/stale/unconfigured.

First/second strike and onset/protection/command paths exist. Configured news-symbol mappings and Forex Factory feed freshness require independent validation. Broad anti-abuse promises in old drafts are not proof of an implemented detector.

## Qualification and validation

Settlement and terminal-order events only trigger the API [completion policy](../../apps/api/src/modules/challenges/domain/completion-policy.ts). It rereads purchased rules, settled equity/net profit, inclusive unrounded consistency, flatness, lifecycle, breach and deadline evidence. Reaching target alone cannot pass an account.

Run Engine risk/runtime/settlement PostgreSQL tests and cross-application qualification tests against isolated databases. Margin affordability, cost accounting, calendar freshness, scheduled rollover and production recovery remain release gates until explicit evidence closes them.

Related: [evaluation rules](../01-product/evaluation-rules.md), [funded rules](../01-product/funded-rules.md), [current state](../11-roadmap/current-state.md).

## P0-RISK-002C1-L1 funded lock correction

The retained legacy test confirms the original trading-first settlement versus funded-first payout deadlock. L1 aligns payout operations, inactivity failure, scaling review/activation replay and funded breach finalization to explicit trading → funded → instance authority locks. Funded finalization now locks each row separately and revalidates the current instance before failing it. Payout cancellation cannot revive BREACH_PROCESSING or FAILED authority. Settlement retains its existing account-first transaction and exact balance/cost accounting; the inactivity Worker skips an in-flight settlement and rechecks an extended deadline after discovery.

Local evidence includes actual close/payout/Worker/finalization methods, provider replay and an actual PostgreSQL victim rollback/retry fixture. Scaling review is raced against controlled settlement SQL, and payout cancellation/rejection/PAID races use a settled close replay because payout creation requires flat exposure. See the [combined report](../10-reference/p0-risk-002c1-implementation-report.md) for results and limits. The resumed C1 evidence foundation adds migration 0035 and transactionally enforced balance transitions. Full/partial/SL/TP/liquidation/news/competition-end closes share the existing settlement writer and identify evidence by execution UUID. Admin adjustment uses its adjustment UUID; payouts use the payout UUID and approved gross debit. Challenge and competition breach finalizers supply breach UUIDs only when their balance assignments actually change the value. No-op finalization creates no mutation version. Immediate row triggers capture every intermediate transition rather than checking only the final account row.

New accounts have creation anchors; pre-migration accounts remain explicitly `LEGACY_UNANCHORED`. Diagnostic journal timestamps cannot establish commit time or UTC effective ordering. Evidence completeness from creation is not boundary completeness. P0-RISK-002A containment, READY behavior, evaluation 12% target/35% consistency/2% EOD daily/4% trailing-without-lock, funded 2% EOD daily/2% static risk, purchased rules and payout principal protection remain unchanged. Serialized UTC cutover, midnight capture, intermediate-day recovery, event coordination and restart/duplicate proof require later authorization; archived P2-006 remains inactive.
