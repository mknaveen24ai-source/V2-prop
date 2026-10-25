---
name: prop-venturas-architecture
description: Review or change Prop Venturas service boundaries, communication, data ownership and monorepo architecture within an authorized task.
---

# prop-venturas-architecture

Keep the actual modular architecture and deterministic authority boundaries coherent. Activate for the task described in the frontmatter; respect the user's exact scope and read-only constraints.

## Read and locate authority

- [02-architecture/system-overview.md](../../../docs/02-architecture/system-overview.md)
- [02-architecture/service-boundaries.md](../../../docs/02-architecture/service-boundaries.md)
- [02-architecture/data-flow.md](../../../docs/02-architecture/data-flow.md)

Authoritative source entry points:

- [apps/api/src/app.module.ts](../../../apps/api/src/app.module.ts)
- [apps/engine/src/main.ts](../../../apps/engine/src/main.ts)
- [apps/worker/src/main.ts](../../../apps/worker/src/main.ts)
- [tests/boundaries/import-boundaries.test.ts](../../../tests/boundaries/import-boundaries.test.ts)

## Invariants

- API owns human auth/commercial lifecycle; Engine owns execution/live risk; PostgreSQL owns durable truth. Workers must use the specific authoritative path.
- Marketing is static and operationally isolated. Engine supports SINGLE ownership; arbitrary distributed sharding is not established.

## Working procedure

1. Check branch/status/worktrees and the user's architecture scope; preserve all existing changes.
2. Trace the actual caller, transport, contract, transaction and consumer. Update diagrams only after checking reachable code.
3. Preserve transactional outbox, historical snapshots and application import boundaries. Describe missing runtime evidence explicitly.

## Validation

When executable checks are authorized, run pnpm exec vitest run tests/boundaries and relevant package typechecks/tests. Database or deployment claims need separate evidence.

## Prohibited changes and common mistakes

No app-to-app production source imports, speculative microservice split or new infrastructure outside scope. No unauthorized deployment/publication.

Common mistakes: Describing Vite apps as Next.js because of NEXT_PUBLIC names; drawing Pages as the backend host; equating an outbox with automatic exactly-once delivery.

## Handoff

Report before/after responsibility and data flow, exact source/contract changes, boundary validation, historical effects and unresolved runtime limits.
