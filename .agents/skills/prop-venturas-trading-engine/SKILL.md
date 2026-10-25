---
name: prop-venturas-trading-engine
description: Implement or review Prop Venturas Engine orders, executions, positions, hot state, realtime readiness and restart or liquidation recovery.
---

# prop-venturas-trading-engine

Preserve durable trading authority and recoverable account state. Activate for the task described in the frontmatter; respect the user's exact scope and read-only constraints.

## Read and locate authority

- [05-trading-engine/engine-overview.md](../../../docs/05-trading-engine/engine-overview.md)
- [05-trading-engine/order-lifecycle.md](../../../docs/05-trading-engine/order-lifecycle.md)
- [05-trading-engine/realtime-protocol.md](../../../docs/05-trading-engine/realtime-protocol.md)

Authoritative source entry points:

- [apps/engine/src/modules/runtime/application/engine-runtime.ts](../../../apps/engine/src/modules/runtime/application/engine-runtime.ts)
- [apps/engine/src/modules/runtime/application/account-command-serializer.ts](../../../apps/engine/src/modules/runtime/application/account-command-serializer.ts)
- [apps/engine/src/modules/orders/application/](../../../apps/engine/src/modules/orders/application/)
- [apps/engine/src/modules/orders/infrastructure/](../../../apps/engine/src/modules/orders/infrastructure/)

## Invariants

- Exact Decimal strings/NUMERIC drive prices, volume, balance, margin and P&L. BUY/SELL use the correct executable bid/ask sides.
- Persist before applying hot-state effects. Preserve stable command replay, account/child lock order, accepted/working intent reconstruction and proof-based breach settlement.

## Working procedure

1. Record branch/worktree/status and inspect in-progress Engine work before changing the authorized module.
2. Trace command → serializer → readiness/quote/rule policy → transactional persistence → hot-state/realtime effect.
3. Cover lost responses, restart, stale quotes, partial close and concurrent lifecycle change. Keep realtime quote reception separate from command readiness.

## Validation

Use focused Engine domain/service tests and pnpm --filter @propfirm/engine typecheck. Financial/recovery changes also require selected isolated PostgreSQL integration tests; coverage files alone are not proof.

## Prohibited changes and common mistakes

Do not fabricate quotes/equity, weaken readiness, reinterpret historical rules, write financial decisions in a browser/AI model or alter unrelated roadmap work. No unauthorized commit/push/deploy.

Common mistakes: Treating ACCEPTED as FILLED; letting a new retry key duplicate settlement; using the latest catalog for old accounts; marking failure before exposure is flat.

## Handoff

Report exact scope/SHA, durable and hot-state effects, replay/recovery/financial evidence, unrun gates and remaining runtime risk.
