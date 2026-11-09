# Support workspace

**Status:** source-backed Support application and separate Support-agent API/authentication, described against HEAD `7a9456b` plus uncommitted Phase 8–10 work on 2026-11-08. No live queue or mailbox was operated.

## Routes and workflow

[Support routing](../../apps/support/src/app/app.tsx) defines login, queue overview, ticket list/detail, security and competition read views. The API separates trader ticket creation/messages/reopen from agent queue/ticket operations.

Agent routes support search, claim/release/transfer, customer messages, internal notes, escalation, resolve and reopen. Queue/team membership and assignment controls apply in the [Support module](../../apps/api/src/modules/support/). Internal notes and internal review reasons must not leak into customer-safe responses.

Support sessions use their own cookies, audience, durable refresh/revocation and CSRF handling. A Support credential cannot authorize Admin, Engine, payout or KYC-review operations.

## Account lifecycle context (rolling model)

The ticket detail aside shows a read-only account lifecycle context ([`account-lifecycle-context.tsx`](../../apps/support/src/components/account-lifecycle-context.tsx)) from `GET /api/v1/support-agent/tickets/:id/account-lifecycles` (cursor paging, load more). It carries only safe facts: the lifecycle state, the server UTC subscription and inactivity deadlines, and an assistance code that tells the agent what to explain: renewal (coverage must be renewed by the customer), liquidation (positions are being closed because the account is being closed out), termination (support cannot reopen it; an Admin decides), a hold (support cannot release holds), or escalate to Admin. The field is `null` without customer-context permission or when the lifecycle read is unavailable, and unknown keys are dropped. Support cannot Proceed a payout, release a hold, reopen a terminal account, approve, refund, change prices or change an account. Deadlines are explanations of server state, never browser authority (W9).

Implemented in source with UI-fixture tests (`apps/support/src/test/account-lifecycle-context.test.tsx`, `support-api.test.ts`); not exercised against a live API. The Support app has no `@propfirm/contracts` dependency, so the parser hand-validates the shape. Report: `output/pv-rolling-model-002/phase8/reports/ADMIN-AFF.md`.

## Interaction and limitations

Use loading/empty/error/session-ended states and refresh after authoritative commands. Do not optimistically claim ownership, mark a ticket resolved or invent account/payment outcomes. Competition read access is a restricted lookup, not permission to alter ranks or rewards.

The founder contact address in marketing is an external email route, separate from database-backed support tickets. There is no source-proven connection between incoming Gmail and the Support ticket system.

## Sources and validation

Read [Support controllers](../../apps/api/src/modules/support/presentation/), [Support auth](../../apps/api/src/modules/auth/support/), [Support schema](../../packages/database/src/schema/support/), [UI routes](../../apps/support/src/routes/) and [manifest](../../apps/support/package.json).

Component, auth and Support PostgreSQL coverage exists; production staffing, SLA, attachment scanning, mailbox synchronization and support automation are not established. Related: [authentication](../04-backend/authentication.md), [authorization](../04-backend/authorization.md), [data protection](../09-security/data-protection.md).
