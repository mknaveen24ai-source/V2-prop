---
name: prop-venturas-risk-management
description: Inspect or implement Prop Venturas evaluation and funded drawdown, daily rollover, breach liquidation, qualification and historical purchased-rule logic.
---

# prop-venturas-risk-management

Keep risk and qualification deterministic, exact and tied to durable purchased authority. Activate for the task described in the frontmatter; respect the user's exact scope and read-only constraints.

## Read and locate authority

- [01-product/evaluation-rules.md](../../../docs/01-product/evaluation-rules.md)
- [01-product/funded-rules.md](../../../docs/01-product/funded-rules.md)
- [05-trading-engine/risk-management.md](../../../docs/05-trading-engine/risk-management.md)

Authoritative source entry points:

- [apps/engine/src/modules/risk/domain/challenge-risk.ts](../../../apps/engine/src/modules/risk/domain/challenge-risk.ts)
- [apps/engine/src/modules/risk/application/live-risk-service.ts](../../../apps/engine/src/modules/risk/application/live-risk-service.ts)
- [apps/engine/src/modules/risk/infrastructure/](../../../apps/engine/src/modules/risk/infrastructure/)
- [apps/api/src/modules/challenges/domain/completion-policy.ts](../../../apps/api/src/modules/challenges/domain/completion-policy.ts)

## Invariants

- P0-BR-002 uses inclusive 35% consistency across One-Step development accounts, including prior rule versions aligned by migration 0034. Resolve the aligned model_rule_version_id and snapshots; do not add old 40%/50% compatibility branches.
- Implemented daily reference follows the rule snapshot `dailyReferenceMode` in `packages/shared/src/challenge-products/index.ts`: `EOD_CLOSED_BALANCE` for rule versions 1-3, `EOD_MAX_BALANCE_EQUITY` for version 4 and later (unaccepted Phase 07 WIP on this branch; migration 0059 is not applied in the development database). Trailing high water uses captured closed balance and no lock; funded static baseline stays fixed. Equity equality breaches. Qualification requires settled flat authority plus all policy gates.
- Approved but not yet implemented (PV-ROLLING-MODEL-002, [specification](../../../docs/engineering/PV-ROLLING-MODEL-002-IMPLEMENTATION-SPEC.md) §4.4 and §28 D1-D4, DECISIONS D-73): both evaluation plans use daily floor = EOD equity R - 2% of S and maximum floor = highest committed closed balance H - 4% of S (S is the original phase principal; 8 dp half-up; no lock; no intraday ratchet), and qualification is snapshotted before flat reconciliation. Do not build new evaluation rules on reference×0.98 or peak×0.96; the Funded S×0.98 static floor is unchanged.

## Working procedure

1. Check branch/worktree/status and exact requested risk scope. Read current source before adopting a stated business value.
2. Trace boundary/reference evidence, UTC calendar, Decimal comparison, locks/version/replay, breach proof and consumer handoff.
3. Treat settlement/order events as triggers only. Record silent-day/downtime/calendar freshness gaps; do not certify scheduled P2-006 work from tick rollover source.

## Validation

Run selected risk/completion policy tests when authorized. Require isolated PostgreSQL boundary/replay/concurrency/liquidation evidence for mutations. Report production gaps separately.

## Prohibited changes and common mistakes

No floating-point decisions, max(balance,equity) reinterpretation of historical EOD_MAX labels, rounded consistency gate, target-only pass or unauthorized historical migration. No live risk action/deploy without scope.

Common mistakes: Calling daily 2% a permanent starting-balance floor; treating no news rows as fresh-calendar safety; applying evaluation consistency to universal funded accounts.

## Handoff

Report exact formulas/references, purchased-version behavior, boundaries/equality/replay evidence, missing runtime proof and task completion status.
