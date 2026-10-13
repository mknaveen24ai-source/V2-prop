# Risk management and qualification boundaries

**Status:** live equity, daily/trailing/static floor comparison, durable breach claim/liquidation/finalization, and API completion review exist. Several release proof obligations remain unresolved.

## Exact risk authority

[Live position risk](../../apps/engine/src/modules/risk/domain/live-position-risk.ts) values BUY positions at bid and SELL positions at ask, using symbol/conversion data. Equity combines durable balance with computed floating P&L; snapshots carry availability/as-of information. Missing quotes/conversions must not produce fabricated current risk.

Evaluation daily floor is captured closed balance × 0.98. Trailing maximum floor is captured balance high water × 0.96, without a lock. Funded daily floor uses the captured daily closed balance × 0.98; funded maximum floor uses original funded baseline × 0.98. Historical scaling baselines and daily-rule absence remain snapshot-specific.

[Challenge risk policy](../../apps/engine/src/modules/risk/domain/challenge-risk.ts) uses inclusive equity breach comparisons and explicit evaluation suspension for stale/unreconciled prices. No frontend or AI computation may decide a breach.

## P0-RISK-002D midnight fencing and chronological recovery

Daily loss resets at exactly **00:00:00.000 UTC**. The authoritative reference is the closed balance proved at that boundary; equity is separate evidence. The historical `EOD_MAX` label does not mean `max(balance,equity)`.

[PostgresUtcRiskBoundary](../../apps/engine/src/modules/risk/infrastructure/postgres-utc-risk-boundary.ts) is the production coordinator. [Migration 0036](../../packages/database/src/migrations/0036_authoritative_utc_risk_fencing.sql) enforces a per-account write exclusion in the last 120 seconds of the UTC day. The account row lock drains financial/exposure writers; a committed frozen snapshot remains unchanged until verified release. A separate PostgreSQL transaction must see that committed fence before midnight, using a different XID. This proves committed visibility before the boundary without inventing a commit timestamp. A capture at 00:00:05 can represent midnight only when this continuous exclusion proves the balance/exposure stayed unchanged.

Every balance writer and all order/position/execution changes consult the same durable authority. Actual opening, closing, triggering, cancellation and protection adapters acquire account authority before children. Opening/closing preserve provider and execution time, reject old-day effects after cutover, and return exact financial replay without duplication. An earlier admitted transaction can still commit across midnight; if its fence cannot be witnessed before midnight, no numeric boundary is certified.

Flat frozen exposure proves equity equals closed balance. Open positions require exactly one opening execution with positive margin and quality-accepted executable quotes timestamped at exactly midnight, including conversion symbols. Missing/conflicting quotes, incomplete position evidence or unknown history create a durable actionable BLOCKED reason and no fabricated daily equity. The immutable closed-balance/exposure capture can remain while the daily risk state is absent. Proven equity at or below an inclusive daily/maximum floor also requires terminal breach reconciliation before READY; a crash after loss commit cannot reopen a breached ACTIVE account. Being flat today proves nothing about a missing earlier midnight.

Evaluation uses the purchased daily-loss percentage (current One-Step 2%) on the verified closed balance. The trailing closed-balance high water only rises, with its purchased maximum percentage (current 4%); no lock is introduced. Daily state, trailing adjustment, account version and `DailyRiskRolledOver` outbox insert are atomic. Funded daily risk is 2%, while static maximum risk remains 2% of original principal. Historical funded snapshots without that daily contract remain contained; the recovery service does not invent a replacement purchased rule.

Payout gross debits and approved Admin adjustments retain their existing financial transaction and idempotency behavior. They preserve the midnight reference and mark `CAPITAL_MOVEMENT_POLICY_UNRESOLVED` in the same transaction, blocking trading and risk evaluation before a capital debit can be classified as trading loss. Another verified boundary does not silently resolve that policy. A reviewed capital-movement contract is required before releasing that containment.

[EngineRuntime](../../apps/engine/src/modules/runtime/application/engine-runtime.ts) acquires ownership before recovery, closes admission, drains commands, inventories every active/locked/breach-processing account, recovers provable missing days chronologically, rehydrates, and checks every readiness condition. Challenge/funded READY requires continuous verified creation-day and UTC-boundary history, current OPEN day authority, rule consistency and existing reconciliation/market readiness. A current-day row cannot hide an intermediate gap. Competition keeps its own risk reference/calendar but must pass shared physical UTC fence/history checks. One unresolved active account keeps the entire Engine in `RECONCILIATION_FAILED`; no per-account trading bypass exists.

The shared-clock scheduler polls every five seconds and starts exclusion processing in the last 120 seconds, also retrying contained reconciliation. A timer is scheduling, not proof. Silent and newly provisioned accounts are included. Market observations remain available during containment to collect exact boundary quotes and support restricted terminal liquidation. Ownership is retained while recovery or already-admitted commands drain at shutdown.

Continuously frozen flat accounts can recover four-hour, 48-hour and weekend restarts without inventing skipped dates. Open exposure needs independent quotes for every intervening midnight. Legacy/unanchored history, unwitnessed fences, cross-boundary writer ambiguity, missing intermediate evidence, conflicting replay and corrupted rules stay durably blocked. Creation-day is the sole verified provisioning exception; pre-migration rows are not retroactively anchored.

The previous [P0-RISK-002 containment report](../10-reference/p0-risk-002-implementation-report.md) records the delivered freshness guard as dated history. The [P0-RISK-002D report](../10-reference/p0-risk-002d-implementation-report.md) records this implementation, executed tests and release limitations. Archived [P2-006](../10-reference/blocked-development/p2-006/README.md) remains inactive. Local proof is not deployed-provider or production proof.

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

New accounts have creation anchors; pre-migration accounts remain explicitly `LEGACY_UNANCHORED`. Diagnostic journal timestamps cannot establish commit time or UTC effective ordering. Evidence completeness from creation is not boundary completeness. P0-RISK-002A containment, READY behavior, evaluation 12% target/35% consistency/2% EOD daily/4% trailing-without-lock, funded 2% EOD daily/2% static risk, purchased rules and payout principal protection remain unchanged. P0-RISK-002D now adds the serialized cutover, provable boundary capture, chronological recovery and continuous-history READY checks described above. Archived P2-006 remains inactive.
