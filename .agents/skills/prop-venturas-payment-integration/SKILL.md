---
name: prop-venturas-payment-integration
description: Inspect, document, test or change Prop Venturas incoming challenge payments, Plisio callbacks, payment settlement and reconciliation within the authorized scope. Excludes outgoing funded payouts unless explicitly requested.
---

# Prop Venturas payment integration

Activate for incoming checkout/invoice, callback authentication, money binding, fulfillment replay or Plisio recovery work. First read the user's allowlist and current branch/HEAD/index/status. Documentation authorization permits source inspection; **payment source changes require explicit CTO review and authorization before editing**. This skill grants no permission to access secrets, configure a merchant, publish Git changes or deploy.

## Canonical documents and source

- [Plisio specification](../../../docs/07-commerce/plisio-integration.md), [payment security](../../../docs/09-security/payment-security.md), [fulfillment](../../../docs/07-commerce/order-fulfillment.md), [provider history](../../../docs/07-commerce/payment-provider-history.md).
- [Adapter/client/verifier/schemas](../../../packages/providers/src/payments/plisio/), [provider contract](../../../packages/providers/src/payments/payment-provider.ts), [runtime config](../../../packages/config/src/server.ts).
- [Commerce composition](../../../apps/api/src/modules/commerce/commerce.module.ts), [payment policy](../../../apps/api/src/modules/commerce/domain/payment-policy.ts), [application use cases](../../../apps/api/src/modules/commerce/application/).
- [Payment persistence](../../../apps/api/src/modules/commerce/infrastructure/drizzle-payment-persistence.ts), [commerce persistence](../../../apps/api/src/modules/commerce/infrastructure/drizzle-commerce-persistence.ts), [schema](../../../packages/database/src/schema/commerce/), [0030 migration](../../../packages/database/src/migrations/0030_plisio_payment_runtime.sql).
- [Callback controller](../../../apps/api/src/modules/commerce/presentation/plisio-callback.controller.ts), [internal reconciliation controller](../../../apps/api/src/modules/commerce/presentation/internal-payment-reconciliation.controller.ts), [Worker](../../../apps/worker/src/payment-reconciliation-worker.ts).

## Non-negotiable payment invariants

1. Verify the raw Buffer using the existing algorithm: parse object, validate schema, copy original object, remove only `verify_hash`, `JSON.stringify` without key sorting, HMAC-SHA1 using `PLISIO_API_KEY`, length check, `timingSafeEqual`. Do not sign transformed fields or unchanged raw bytes. Preserve `rawBody: true`, body bound, Redis limits and rejection before settlement.
2. Treat raw SHA-256 as delivery identity and HMAC as authenticity; different valid bodies can have different fingerprints. Durable processed markers and locks, rather than a timestamp assumption, prevent repeated financial effects.
3. Preserve `CREATED` / `CREATE_UNKNOWN` recovery and monotonic progress through `AWAITING_PAYMENT`, `DETECTED`, `CONFIRMING`, `CONFIRMED`. Inspect sticky review/terminal rules and authoritative late review. `MANUAL_REVIEW` and historical `REFUNDED` must not be mistaken for auto-refund authority.
4. Bind public payment ID/order number, owned checkout, exact expected USD amount/currency and linked invoice family before confirmation. A redirect, signature alone, browser amount or Admin label cannot mark paid.
5. Use Decimal and exact strings. Preserve `NUMERIC(24,8)` USD and `NUMERIC(38,18)` crypto precision. JSON numeric scalars cannot regain precision by stringification. No float tolerance or rounded mismatch suppression.
6. Keep payment observation, transaction-bound fulfillment, challenge/risk provisioning, applicable outbox/evidence and claim release on the same PostgreSQL transaction. Inspect branch-specific effects; external provider calls and later Engine activation are outside it.
7. Preserve unique payment/checkout/provider/family/event identities, parent/item lineage, established lock order, replay fingerprints and purchased rule snapshots. Do not create another invoice/account to bypass an uncertain response or conflict.
8. Recover ambiguous creation by exact public order number, resolve only the bounded linked child family, and reuse callback/polling settlement. Preserve claim UUID/TTL, attempt cap, safe failure codes and actual retry timing. Exhaustion/late stock require review.
9. Keep `BTCPAY_SERVER` historical identities readable. It has no selectable new-sale adapter; never relabel old rows or revive old credentials/routes without a separately reviewed task.
10. Incoming Plisio is separate from funded payouts, competition prizes, withdrawals and refunds. Report **PLISIO — ACTIVE SOURCE IMPLEMENTATION / PRODUCTION OPERATION NOT VERIFIED** until independent merchant/live operation evidence exists.

## Bounded work and validation

Trace caller → policy → transaction → consumer before editing. For source changes, present the concrete proposed source boundary and obtain the required CTO authorization unless already explicit in the session. Preserve the user's stricter read-only/documentation limits. Never inspect a private `.env`, print the API key, log provider query URLs/raw callbacks or retain credential-bearing transport causes.

Use existing manifest commands and dependencies. Relevant unit checks, when authorized and available:

```bash
pnpm --filter @propfirm/providers test
pnpm --filter @propfirm/api exec vitest run src/modules/commerce/domain/payment-policy.test.ts src/modules/commerce/application/plisio-payment-application.test.ts
pnpm --filter @propfirm/config test
```

For changed durable financial behavior, require isolated PostgreSQL payment, commerce/bundle, inventory and lifecycle tests covering duplicate callback, callback/poll race, rollback, family ownership, exact amount/currency, expired reservation, lost commit response and stale-claim recovery. Inspect the actual current test list first; [testing guidance](../../../docs/03-development/testing-guide.md) and database test utilities define isolation/authorization. Never run destructive tests against a shared database or apply migrations solely to validate docs.

For documentation work, check relative/source links, metadata, formatter with docs ignore override, tracked/untracked whitespace, secret patterns, compatibility consumers and source/protected hashes. Missing dependencies mean NOT RUN, not automatic installation. Report commands/counts/limits and unresolved behavior without inventing a pass.

No automatic staging, commit, push, PR, merge, payment configuration, DNS change or deployment. Existing action-specific user authorization persists; passing tests never supplies missing publication authorization.
