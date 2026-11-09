---
name: prop-venturas-payment-integration
description: Inspect, document, test or change Prop Venturas incoming payments, NOWPayments IPN intake, the durable payment inbox, settlement evidence policy and reconciliation within the authorized scope. Excludes outgoing funded payouts unless explicitly requested. Plisio is retired and historical.
---

# Prop Venturas payment integration

Activate for incoming checkout/invoice, IPN authentication, inbox processing, money binding, fulfillment replay or provider recovery work. The current incoming provider is **NOWPayments** (founder decision X15, 2026-11-08); Plisio is retired and kept only as history. First read the user's allowlist and current branch/HEAD/index/status. Documentation authorization permits source inspection; **payment source changes require explicit CTO review and authorization before editing**. This skill grants no permission to access secrets, configure a merchant, publish Git changes or deploy.

## Canonical documents and source

- [NOWPayments integration](../../../docs/07-commerce/nowpayments-integration.md) (contract, intent, IPN, inbox, settlement policy, reconciliation, deployment verification), [payment processing](../../../docs/07-commerce/payment-processing.md), [payment security](../../../docs/09-security/payment-security.md), [fulfillment](../../../docs/07-commerce/order-fulfillment.md), [provider history](../../../docs/07-commerce/payment-provider-history.md), [environment variables](../../../docs/03-development/environment-variables.md#payment-configuration-and-operation). The [retired Plisio record](../../../docs/07-commerce/plisio-integration.md) is historical only.
- [NOWPayments provider package](../../../packages/providers/src/payments/nowpayments/) (lossless JSON, client, IPN verifier, provider), [fake NOWPayments `MOCK`](../../../packages/providers/src/payments/mock/), [provider contract](../../../packages/providers/src/payments/payment-provider.ts), [runtime config](../../../packages/config/src/server.ts) and [NOWPayments config rules](../../../packages/config/src/nowpayments.ts).
- [Commerce composition](../../../apps/api/src/modules/commerce/commerce.module.ts), [settlement policy](../../../apps/api/src/modules/commerce/domain/nowpayments-policy.ts), [intent creator](../../../apps/api/src/modules/commerce/application/payment-intent-creator.ts), [application use cases](../../../apps/api/src/modules/commerce/application/) (`receive-payment-ipn`, `process-payment-inbox`, `reconcile-payments`).
- [Payment persistence](../../../apps/api/src/modules/commerce/infrastructure/drizzle-payment-persistence.ts), [commerce persistence](../../../apps/api/src/modules/commerce/infrastructure/drizzle-commerce-persistence.ts), [schema](../../../packages/database/src/schema/commerce/), [migration 0067](../../../packages/database/src/migrations/0067_nowpayments_incoming_provider.sql) (historical runtime: [0030](../../../packages/database/src/migrations/0030_plisio_payment_runtime.sql)).
- [IPN controller](../../../apps/api/src/modules/commerce/presentation/nowpayments-ipn.controller.ts), [internal reconciliation controller](../../../apps/api/src/modules/commerce/presentation/internal-payment-reconciliation.controller.ts), [Worker](../../../apps/worker/src/payment-reconciliation-worker.ts).

## Non-negotiable payment invariants

1. The IPN is a **trigger, never evidence**. Verify the raw Buffer with HMAC-SHA512 over each known canonicalization profile (NP-R1: `SORTED_RECURSIVE_JS_NUMBERS`, `SORTED_RECURSIVE_RAW_TOKENS`, `SORTED_TOP_LEVEL_JS_NUMBERS`), constant-time compare over equal-length buffers, single `x-nowpayments-sig` header of 128 hex characters, secret `NOWPAYMENTS_IPN_SECRET`. `NOWPAYMENTS_IPN_SIGNATURE_PROFILE` is an optional pin; an unpinned profile never blocks creation or ingestion. Preserve `rawBody: true`, the 65,536-byte bound, the Redis limit and rejection before any database work.
2. Store a verified IPN with one `INSERT ... ON CONFLICT DO NOTHING` into `payment_provider_inbox` and answer `200`; a database failure before commit answers `503` so the provider retries; a bad signature answers `401` plus the `NOWPAYMENTS_IPN_SIGNATURE_INVALID` security event. Raw SHA-256 and the financial identity are the delivery identities; HMAC is authenticity. Durable markers, claim fencing and locks, not a timestamp, prevent repeated financial effects.
3. Settle only from authenticated retrieval (`GET /v1/payment/{id}` with the API key) through the pure fail-closed policy: exact local public payment id as `order_id`, bound invoice, exact original USD price (never `outcome_amount`), approved coin and network, one payment (no summing), mapped status and independent proof that the received crypto amount covers the first-seen required quantity. Anything else is a held review. Provider status alone, a redirect, a browser amount or an Admin label cannot mark paid.
4. Preserve the durable intent: the local `CREATED` row and `intent_fingerprint` are committed before any provider call, one caller wins the claim, ambiguous creation stays `CREATE_UNKNOWN` (never retried, recreated or adopted by an empty lookup), and `NOWPAYMENTS_CREATE_ENABLED` (default `false`) gates only new invoices, never ingestion or reconciliation. Keep the three deadlines (`checkout_deadline_at`, `provider_expires_at`, `quote_expires_at`) separate.
5. Use Decimal and exact strings. Preserve `NUMERIC(24,8)` USD and `NUMERIC(38,18)` crypto precision and the lossless provider JSON parser. No float tolerance or rounded mismatch suppression.
6. Keep confirmation, receipt, grant, discount, commission, obligation or order settlement, inbox completion and outbox on the same PostgreSQL transaction under the authoritative lock order; external provider calls and later Engine activation are outside it. Complete an inbox claim only inside that transaction fenced by claim id and generation.
7. Preserve unique payment, checkout, provider-reference, inbox and obligation identities and purchased rule snapshots. Do not create another invoice or account to bypass an uncertain response or conflict.
8. Reconcile pending payments by polling with no cumulative attempt cap (F3: success resets the failure counter), consecutive-failure backoff to `MANUAL_REVIEW`, claim UUID and TTL, and safe failure codes. Missed-IPN recovery needs the optional listing credentials. Exhaustion, unbound inbox rows and late funds need review.
9. Keep historical `PLISIO` and `BTCPAY_SERVER` identities readable. They have no selectable adapter and are never polled; never relabel old rows or revive old credentials, routes or `PLISIO_*` configuration without a separately reviewed task.
10. Incoming payments are separate from funded payouts, competition prizes, withdrawals and refunds. Report **NOWPAYMENTS: IMPLEMENTED IN SOURCE, CREATION OFF BY DEFAULT, MERCHANT OPERATION NOT VERIFIED** until independent merchant and live operation evidence exists (see the deployment verification in the integration document).

## Bounded work and validation

Trace caller, policy, transaction and consumer before editing. For source changes, present the concrete proposed source boundary and obtain the required CTO authorization unless already explicit in the session. Preserve the user's stricter read-only/documentation limits. Never inspect a private `.env`, print the API key, IPN secret, listing password or tokens, or log raw IPNs or credential-bearing causes.

Use existing manifest commands and dependencies. Relevant unit checks, when authorized and available:

```bash
pnpm --filter @propfirm/providers test
pnpm --filter @propfirm/api exec vitest run src/modules/commerce/domain/nowpayments-policy.test.ts src/modules/commerce/domain/payment-policy.test.ts src/modules/commerce/application/payment-intent-creator.test.ts src/modules/commerce/presentation/nowpayments-ipn.controller.test.ts
pnpm --filter @propfirm/config test
```

For changed durable financial behavior, require isolated PostgreSQL payment, inbox, settlement, commerce/bundle, inventory and lifecycle tests (for example `payment-inbox.integration.test.ts`, `nowpayments-settlement.integration.test.ts`, `packages/database/src/nowpayments-schema.integration.test.ts`) covering duplicate and reserialized IPN, IPN/poll race, rollback, lost claim, exact amount and currency, wrong coin or network, multi-payment, expired reservation, lost commit response and stale-claim recovery. Inspect the actual current test list first; [testing guidance](../../../docs/03-development/testing-guide.md) and database test utilities define isolation and authorization. Never run destructive tests against a shared database or apply migrations solely to validate docs.

For documentation work, check relative/source links, metadata, formatter with docs ignore override, tracked/untracked whitespace, secret patterns, compatibility consumers and source/protected hashes. Missing dependencies mean NOT RUN, not automatic installation. Report commands/counts/limits and unresolved behavior without inventing a pass.

No automatic staging, commit, push, PR, merge, payment configuration, DNS change or deployment. Existing action-specific user authorization persists; passing tests never supplies missing publication authorization.
