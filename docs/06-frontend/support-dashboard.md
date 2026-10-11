# Support workspace

**Status:** source-backed Support application and separate Support-agent API/authentication. No live queue or mailbox was operated by DOCS-001.

## Routes and workflow

[Support routing](../../apps/support/src/app/app.tsx) defines login, queue overview, ticket list/detail, security and competition read views. The API separates trader ticket creation/messages/reopen from agent queue/ticket operations.

Agent routes support search, claim/release/transfer, customer messages, internal notes, escalation, resolve and reopen. Queue/team membership and assignment controls apply in the [Support module](../../apps/api/src/modules/support/). Internal notes and internal review reasons must not leak into customer-safe responses.

Support sessions use their own cookies, audience, durable refresh/revocation and CSRF handling. A Support credential cannot authorize Admin, Engine, payout or KYC-review operations.

## Interaction and limitations

Use loading/empty/error/session-ended states and refresh after authoritative commands. Do not optimistically claim ownership, mark a ticket resolved or invent account/payment outcomes. Competition read access is a restricted lookup, not permission to alter ranks or rewards.

The founder contact address in marketing is an external email route, separate from database-backed support tickets. There is no source-proven connection between incoming Gmail and the Support ticket system.

## Sources and validation

Read [Support controllers](../../apps/api/src/modules/support/presentation/), [Support auth](../../apps/api/src/modules/auth/support/), [Support schema](../../packages/database/src/schema/support/), [UI routes](../../apps/support/src/routes/) and [manifest](../../apps/support/package.json).

Component, auth and Support PostgreSQL coverage exists; production staffing, SLA, attachment scanning, mailbox synchronization and support automation are not established. Related: [authentication](../04-backend/authentication.md), [authorization](../04-backend/authorization.md), [data protection](../09-security/data-protection.md).
