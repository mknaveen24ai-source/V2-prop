# Risk management and qualification boundaries

**Status:** live equity, daily/trailing/static floor comparison, durable breach claim/liquidation/finalization, and API completion review exist. Several release proof obligations remain unresolved.

## Exact risk authority

[Live position risk](../../apps/engine/src/modules/risk/domain/live-position-risk.ts) values BUY positions at bid and SELL positions at ask, using symbol/conversion data. Equity combines durable balance with computed floating P&L; snapshots carry availability/as-of information. Missing quotes/conversions must not produce fabricated current risk.

Evaluation daily floor is captured closed balance × 0.98. Trailing maximum floor is captured balance high water × 0.96, without a lock. Funded daily floor uses the captured daily closed balance × 0.98; funded maximum floor uses original funded baseline × 0.98. Historical scaling baselines and daily-rule absence remain snapshot-specific.

[Challenge risk policy](../../apps/engine/src/modules/risk/domain/challenge-risk.ts) uses inclusive equity breach comparisons and explicit evaluation suspension for stale/unreconciled prices. No frontend or AI computation may decide a breach.

## Daily rollover implementation and gaps

[ApplyChallengeDailyRollover](../../apps/engine/src/modules/risk/application/challenge-risk-use-cases.ts) requires exact UTC midnight boundary evidence and computes from `eodBalance`; `referenceEquity` is evidence, not the daily reference maximum. The legacy `EOD_MAX` label must not be interpreted as `max(balance,equity)`.

[Current LiveRiskService](../../apps/engine/src/modules/risk/application/live-risk-service.ts) rolls days when risk processing observes a new day, supplying the current hydrated balance/equity and a constructed midnight timestamp. [Challenge persistence](../../apps/engine/src/modules/risk/infrastructure/drizzle-challenge-risk-persistence.ts) deduplicates canonical account/day states, checks conflicting evidence and advances the closed-balance trailing high water transactionally. Funded rollover has its own persistence path.

There is no scheduled daily-risk Worker in current main. Exact boundary capture, silent accounts, startup/downtime catch-up and concurrency across scheduled consumers require accepted new work and evidence. The unfinished P2-006 Worker and startup proposal are [preserved as non-executable `.txt` snapshots](../10-reference/blocked-development/p2-006/README.md); account/day uniqueness and a row lock alone do not prove event-sequence concurrency or restart recovery. The integrated Engine consumer rereads durable state without producing rollover authority. A timestamp formatted as midnight alone does not prove historical midnight balance capture.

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
