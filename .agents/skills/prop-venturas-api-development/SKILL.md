---
name: prop-venturas-api-development
description: Implement or review Prop Venturas NestJS controllers, response contracts, ownership, permissions and authenticated lifecycle or commercial API commands.
---

# prop-venturas-api-development

Extend actual API behavior without inventing routes or bypassing authority. Activate for the task described in the frontmatter; respect the user's exact scope and read-only constraints.

## Read and locate authority

- [04-backend/api-overview.md](../../../docs/04-backend/api-overview.md)
- [04-backend/authentication.md](../../../docs/04-backend/authentication.md)
- [04-backend/authorization.md](../../../docs/04-backend/authorization.md)

Authoritative source entry points:

- [apps/api/src/application.ts](../../../apps/api/src/application.ts)
- [apps/api/src/app.module.ts](../../../apps/api/src/app.module.ts)
- [apps/api/src/platform/security/](../../../apps/api/src/platform/security/)
- [packages/contracts/src/](../../../packages/contracts/src/)

## Invariants

- Global prefix is /api/v1. Trader/Admin/Support credentials and permissions remain distinct; ownership precedes sensitive reads/commands.
- Browser mutations preserve Origin/CSRF, actor/reason, selected reauth and stable scoped idempotency. Internal service routes reject browser-origin use and do not replace user authorization.

## Working procedure

1. Check current branch/worktree/status and task allowlist. Inspect existing controller/schema/service/persistence before changing a route.
2. Trace valid and denied credentials, parent/child ownership, validation, request IDs/errors and transactional effects.
3. Keep API lifecycle math authoritative and shared DTOs exact. Derive full endpoint schema from actual OpenAPI/controllers, not old drafts.

## Validation

When authorized, run relevant controller/service HTTP tests, contracts/API typecheck and selected PostgreSQL ownership/replay/concurrency tests. A mocked controller test is not persistence proof.

## Prohibited changes and common mistakes

No invented endpoint, raw SQL/secret error leakage, cross-surface bypass, frontend qualification/money math or unrelated Engine policy change. No unauthorized external messages/deploy.

Common mistakes: Checking only UI route visibility; treating a public ID as capability; assuming every mutation has the same retry key/schema; stale built contracts mistaken for absent exports.

## Handoff

Report actual route/contract behavior, auth/permission/ownership gates, durable effects, executable evidence and unverified boundaries.
