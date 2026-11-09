# Rolling model operator runbook

**Status:** Admin operator procedures for PV-ROLLING-MODEL-002. Routes, permissions and error codes below were re-read from source on 2026-11-09 at HEAD `bbac167` plus the uncommitted Phase 10 working tree, re-checked against source after Phase 10. Implemented in source and locally tested; **not run against any production or staging database, and no operator has used these procedures in production.** No live provider merchant, outgoing payout rail or legal approval is claimed. The runbook is not a deployment authorization.

Audience: Admin and Super Admin operators. Support can read lifecycle state and explain it, but holds none of the financial permissions below. Format follows [RUNBOOK.md](../../RUNBOOK.md): **Symptom, Check, Action, Verify, Escalate.** Release steps are in the [release runbook](rolling-model-release-runbook.md); policy wording is in [rolling model policy](../01-product/rolling-model-policy.md).

## Conventions

- Every route is under `/api/v1`. Admin browser calls need a session cookie, the CSRF header and, for sensitive actions, a single-use TOTP proof in `x-admin-reauth-proof`, a reason, an idempotency key where the table says so, and the expected version. Every mutation lands in the audit log.
- Rolling surfaces answer only when the database owner generation is `LIVE`. Read `GET /api/v1/admin/billing/capabilities` (Trader equivalent `GET /api/v1/billing/capabilities`); any other phase means the Admin controls stay disabled and guarded mutations return 503 `AUTHORITY_GENERATION_MISMATCH`. Nothing in this runbook works until the [release runbook](rolling-model-release-runbook.md) cutover has completed.
- Never edit rows, never clear terminality to settle a liability, never relabel a retired fee, never enter typed risk values. Corrections are new journal entries or new migrations.
- Time values are UTC and come from the server. A week is 168 hours; an account's subscription deadline and inactivity deadline are separate facts.

## Permission and route table

Verified against `apps/api/src/modules/auth/admin/admin-permissions.ts:7-47` and the controllers named in the last column (see [facts](../../output/pv-rolling-model-002/phase11/agentU3/facts.md) for line evidence). SUPER_ADMIN may do everything an ADMIN with the permission may do.

| Procedure                             | Route (`/api/v1/...`)                                                                                                                                                                             | Permission                                                                           | Reauth scope                                             | Controller                                                              |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | -------------------------------------------------------- | ----------------------------------------------------------------------- |
| Payout Proceed preview                | `GET admin/payouts/:payoutId/proceed-preview`                                                                                                                                                     | `PAYOUTS_READ`                                                                       | none                                                     | `payouts/presentation/payout-api.controller.ts`                         |
| Payout Proceed                        | `POST admin/payouts/:payoutId/proceed`                                                                                                                                                            | `PAYOUTS_PROCEED`                                                                    | `PAYOUT_PROCEED`                                         | same                                                                    |
| Payout reconciliation                 | `GET admin/payouts/reconciliation`, `POST admin/payouts/:payoutId/reconciliation/resolve`                                                                                                         | `PAYOUTS_READ` / `PAYOUTS_MANAGE`                                                    | `PAYOUT_MARK_PAID` on resolve                            | `payouts/presentation/admin-payout-reconciliation.controller.ts`        |
| Boundary-day release                  | `GET admin/accounts/:id/boundary-days`, `POST admin/accounts/:id/boundary-days/:day/release`                                                                                                      | `ACCOUNT_OPERATIONS_READ` / `ACCOUNT_OPERATIONS_MANAGE`                              | `RISK_BOUNDARY_DAY_RELEASE`                              | `account-operations/boundary-day-release.controller.ts`                 |
| Challenge review queue and decision   | `GET admin/challenge-reviews[/:attemptId]`, `POST admin/challenge-reviews/:attemptId/decision`                                                                                                    | `CHALLENGE_REVIEW_READ` / `CHALLENGE_REVIEW_DECIDE`                                  | none on decision                                         | `challenges/presentation/admin-challenge-review.controller.ts`          |
| Qualification reconciliation recheck  | `POST admin/challenge-reviews/:attemptId/reconciliation/resolve`                                                                                                                                  | `CHALLENGE_REVIEW_DECIDE`                                                            | `EVALUATION_RECONCILIATION_RESOLVE`                      | `challenges/presentation/admin-qualification-resolve.controller.ts`     |
| Phase history                         | `GET admin/traders/:traderId/evaluations/:challengeId`, `.../phases/:phaseNumber/attempts/:attemptId`, `GET admin/traders/:traderId/trade-history`, `GET admin/accounts/:accountId/trade-history` | Admin session (read)                                                                 | none                                                     | `challenges/presentation/admin-phase-history.controller.ts`             |
| Held-receipt release                  | `POST admin/billing/obligations/:id/release-held-receipt`                                                                                                                                         | `PAYMENTS_REVIEW`                                                                    | `BILLING_RECEIPT_RELEASE`                                | `billing/rolling-billing.controller.ts`                                 |
| Rolling campaigns                     | `POST admin/coupons/rolling`, `PATCH admin/coupons/rolling/:id`                                                                                                                                   | `PRODUCTS_MANAGE`; a campaign that could make an invoice free also needs Super Admin | `COUPON_FREE_GRANT` (free-grant case)                    | same                                                                    |
| Price versions                        | `GET admin/billing/prices`, `GET admin/billing/prices/:plan/:size/history`, `POST admin/billing/prices`                                                                                           | `PRODUCTS_READ` / `PRODUCTS_MANAGE`                                                  | `SUBSCRIPTION_PRICE_PUBLISH`                             | `billing/presentation/admin-subscription-price.controller.ts`           |
| Affiliate directory, ledger, previews | `GET admin/affiliates`, `admin/affiliates/codes`, `admin/affiliates/:id`, `admin/affiliates/:id/ledger`, `admin/affiliate-pricing/preview`                                                        | `AFFILIATES_READ`                                                                    | none                                                     | `affiliates/admin-affiliate-config.controller.ts`                       |
| Commission override                   | `GET`/`PUT admin/affiliates/codes/:codeId/commission-settings`                                                                                                                                    | `AFFILIATES_READ` / `AFFILIATE_COMMISSION_MANAGE`                                    | `AFFILIATE_COMMISSION_CHANGE`                            | same                                                                    |
| Discount settings (D10)               | `admin/affiliate-discounts[/drafts[/:id]                                                                                                                                                          | /preview                                                                             | /:id/activate                                            | /:id/disable]`, `admin/affiliates/codes/:codeId/discount-settings[...]` | `AFFILIATES_READ` (reads) / `AFFILIATE_DISCOUNT_MANAGE` | `AFFILIATE_DISCOUNT_CHANGE` on activate and disable | same |
| Category policy (D18)                 | `GET admin/affiliates/category-policy[/history]`, `POST .../drafts`, `PATCH .../drafts/:id`, `POST .../preview`, `POST .../:id/activate`                                                          | `AFFILIATES_READ` / `AFFILIATE_COMMISSION_MANAGE`                                    | `AFFILIATE_CATEGORY_POLICY_ACTIVATE` on activate         | same                                                                    |
| Affiliate withdrawals                 | `GET admin/affiliates/withdrawals`, `GET .../withdrawals/:id/attempts`, `POST .../withdrawals/:id/decision`, `POST .../withdrawals/:id/attempts`                                                  | `AFFILIATES_READ` / `AFFILIATE_WITHDRAWALS_PROCESS`                                  | `AFFILIATE_WITHDRAWAL_DECISION`                          | `affiliates/admin-affiliate.controller.ts`                              |
| Lifecycle read                        | `GET admin/accounts/:id/lifecycle`; Trader `GET trading/accounts/:accountId/lifecycle`, `GET trading/account-lifecycles`                                                                          | Admin session (read)                                                                 | none                                                     | `account-lifecycle/account-lifecycle-read.controller.ts`                |
| Lifecycle sweep                       | `POST internal/account-lifecycle/sweep`                                                                                                                                                           | service authentication, never an operator tool                                       | n/a                                                      | `account-lifecycle/internal-account-lifecycle.controller.ts`            |
| Account lock and unlock               | `POST admin/accounts/:id/lock`, `POST admin/accounts/:id/unlock`                                                                                                                                  | `ACCOUNT_OPERATIONS_MANAGE`                                                          | none in the controller (reason and idempotency required) | `account-operations/account-operations.controller.ts`                   |

Admin screens (verified in `apps/admin/src/app/app.tsx`): `/payouts`, `/challenge-reviews[/:attemptId]`, `/accounts/:id`, `/traders/:traderId/evaluations/...`, `/affiliates`, `/affiliates/codes/:codeId`, `/subscription-prices`, `/coupons`, `/payment-reviews`, `/system-health`. Held-receipt release and withdrawal decisions have **no Admin control** (grep of `apps/admin/src` finds none; the withdrawals panel is read-only); both are API-only today.

## 1. Payout Proceed

**Symptom:** A Funded account is held after a payout request (the payout was accepted, trading is locked) and the trader asks to continue, or Support escalates a held account.

**Check:** `GET admin/payouts/:payoutId/proceed-preview`. The preview returns `blockers`, each one of `PAYOUT_PROCEED_NO_HOLD`, `_LINEAGE`, `_PAYOUT_NOT_SETTLED`, `_STALE_VERSION`, `_RECONCILIATION_PENDING`, `_LIFECYCLE_NOT_OPEN`, `_SUBSCRIPTION_NOT_ACTIVE`, `_LIQUIDATION_PENDING`, `_EXPOSURE`, `_OTHER_HOLD`, `_ACCOUNT_STATE` (`packages/contracts/src/rolling-billing/index.ts:628`). PAID, REJECTED and CANCELLED payouts never unlock the account by themselves; only Proceed does.

**Action:** If `blockers` is empty, `POST admin/payouts/:payoutId/proceed` with `Idempotency-Key`, `x-admin-reauth-proof`, `expectedPayoutVersion`, `expectedLifecycleVersion` and a reason. If a blocker is present, resolve its cause first: an expired subscription needs the trader's paid Funded renewal; a reconciliation blocker needs payout reconciliation (procedure 2); an exposure or liquidation blocker waits for the system close. Do not use Lock or Unlock to bypass a blocker.

**Verify:** The lifecycle read (procedure 8) shows the hold released and trading restored only if the subscription is current and nothing else holds the account; one `PAYOUT_PROCEED` audit row exists.

**Escalate:** Version conflicts after a fresh preview, or a blocker that does not clear, go to Engineering. A terminal account keeps its approved payable obligation; it is never reactivated to pay it.

## 2. Uncovered or PROCESSING payouts (FQ-P1)

**Symptom:** An approved payout stays `PROCESSING` and the balance was not debited.

**Check:** `GET admin/payouts/reconciliation` and the payout row. FQ-P1 (approved 2026-11-05) says an uncovered approved payout remains PROCESSING without debit pending a reviewed resolution; nothing credits the trader automatically.

**Action:** Follow the existing reviewed workflow: `POST admin/payouts/:payoutId/reconciliation/resolve` (needs `PAYOUTS_MANAGE` and the reauth proof) and, for balance corrections, the reviewed balance-adjustment path in [payout processing](../07-commerce/payout-processing.md). Do not mark PAID without payment evidence; the outgoing payout rail is not verified (see the [release runbook](rolling-model-release-runbook.md) table).

**Verify:** Reconciliation shows the payout resolved or still explicitly pending; the ledger still balances.

**Escalate:** Finance and the founder decide any uncovered amount. Treasury checks are never waived (FQ note).

## 3. Boundary-day flat release

**Symptom:** An account is restricted because the 00:00 UTC daily reference is missing and `GET admin/accounts/:id/boundary-days` lists a blocked day.

**Check:** Open `/accounts/:id` (BoundaryReleaseCard) or call the GET. Release is for **flat** accounts only and requires durable evidence for the reference (an approved FQ decision, see D-78).

**Action:** `POST admin/accounts/:id/boundary-days/:day/release` with `x-admin-reauth-proof` (`RISK_BOUNDARY_DAY_RELEASE`), a reason and a body idempotency key. The database routine is `release_blocked_boundary_day` (migration 0060); audit action `RISK_BOUNDARY_DAY_RELEASE`. Never type balance or equity values. If the calculation is unavailable the account stays gated.

**Verify:** The day shows released with the audit id; the account's restriction clears only if nothing else holds it.

**Escalate:** A non-flat account or missing evidence goes to Engineering; do not force-flat by editing positions.

## 4. REVIEW_REQUIRED resolution

**Symptom:** A phase attempt sits in `REVIEW_REQUIRED` or an equal-timestamp ordering left reconciliation pending.

**Check:** `GET admin/challenge-reviews/:attemptId` (also `/challenge-reviews/:attemptId`).

**Action:** Use the evidence-only recheck `POST admin/challenge-reviews/:attemptId/reconciliation/resolve` (reauth `EVALUATION_RECONCILIATION_RESOLVE`); it reruns the proof, is version-fenced and offers no generic approve override. Decisions use `POST admin/challenge-reviews/:attemptId/decision` (`CHALLENGE_REVIEW_DECIDE`). An equal-timestamp tie stays safe at REVIEW_REQUIRED until the recheck passes.

**Verify:** The attempt leaves the queue with the decision recorded; the account's qualification status shows in the lifecycle read.

**Escalate:** A recheck that keeps failing goes to Engineering with the attempt id.

## 5. Held-receipt release

**Symptom:** A paid receipt is held without entitlement (D17: Funded capacity or KYC was unavailable at confirmation, or a blocked FD-2/FD-3/FD-4 case, or a late confirmation of a legacy invoice).

**Check:** Payment in `/payment-reviews`; `reason` such as `LEGACY_INVOICE_PAID_AFTER_CUTOVER` for a pre-cutover invoice (`legacy-billing-retirement.ts:170`, `:183`). Held money posts once to the unallocated liability and grants no time.

**Action:** For a releasable case only: `POST admin/billing/obligations/:id/release-held-receipt` (`PAYMENTS_REVIEW`, reauth `BILLING_RECEIPT_RELEASE`). A later valid activation starts at approval time. FD-2, FD-3 and FD-4 receipts stay blocked and are not releasable. A receipt whose payment the provider has since refunded, partially refunded, reversed or charged back is refused with `BILLING_RELEASE_PAYMENT_REFUNDED`; Finance resolves it, not this action. A legacy invoice paid after cutover is retained and routed to review; it never grants time, commission or a coupon redemption.

**Verify:** One receipt journal, obligation state updated, no duplicate grant on replay.

**Escalate:** Anything involving refund or credit text goes to the founder; no refund is promised (see [no-refund policy](../07-commerce/no-refund-policy.md)).

## 6. Discounts, rolling campaigns, commission overrides, category policy

**Symptom:** Operators configure affiliate or campaign pricing, or a purchase cannot price.

**Check:** `GET admin/affiliate-discounts`, `GET admin/affiliate-pricing/preview`, per-code `GET admin/affiliates/codes/:codeId/discount-settings` and `commission-settings`.

**Action:**

- D10 discounts: draft, preview, then activate or disable. An incomplete configuration cannot activate; **no default values exist**, so enter only founder-approved values. The higher-USD-discount-wins and no-stacking rules cannot be overridden.
- Rolling campaigns: `POST admin/coupons/rolling` and `PATCH admin/coupons/rolling/:id`. Free Funded activation is prohibited; a campaign that could make an invoice free needs Super Admin and `COUPON_FREE_GRANT` reauth.
- Commission override: `PUT admin/affiliates/codes/:codeId/commission-settings`, 0 to 100%, affecting newly issued invoices only; protected first-purchase and Funded-reactivation rates stay fixed.
- D18 category policy: drafts, preview, activate, history. The editor exists but **no values are set**, so affected cases stay closed. Never activate a value without a founder decision. FD-3 and FD-4 remain blocked regardless.

**Verify:** Preview output matches the intended price; the audit row exists; issued invoices keep their snapshot.

**Escalate:** Any request to change a protected rate, stack discounts or open an FD-blocked path goes to the founder.

## 7. Affiliate withdrawals

**Symptom:** A withdrawal is pending in `/affiliates` or the API queue.

**Check:** `GET admin/affiliates/withdrawals` and `.../withdrawals/:id/attempts`. Minimum is $100 (exactly $100 valid, $99.99 not) from the affiliate's own unreserved balance, independent of trading payouts. The balance is reserved once.

**Action:** `POST admin/affiliates/withdrawals/:id/decision` (approve or reject, reason) and `POST .../:id/attempts` (record payment evidence with a unique reference), permission `AFFILIATE_WITHDRAWALS_PROCESS`, reauth `AFFILIATE_WITHDRAWAL_DECISION`. These are API-only today and **no custody sender exists**, so payment evidence is manual and nothing is sent by the platform.

**Verify:** Withdrawal status and the ledger entry; no second reservation on replay.

**Escalate:** Finance for any payment evidence question.

## 8. Lifecycle read and inspection

**Symptom:** A trader or Support asks why trading is blocked, when time ends, or whether an account closed.

**Check:** `GET admin/accounts/:id/lifecycle` (Trader equivalent `GET trading/accounts/:accountId/lifecycle`). Read the subscription deadline, inactivity deadline, liquidation intent, holds and terminal reason. Stable blockers come from `ACCOUNT_LIFECYCLE_ERROR_CODES` (`packages/contracts/src/account-lifecycle/index.ts:91-102`): `ACCOUNT_LIFECYCLE_NOT_FOUND`, `ACCOUNT_LIFECYCLE_UNAVAILABLE`, `ACCOUNT_LIFECYCLE_VERSION_CONFLICT`, `ACCOUNT_PENDING_ACTIVATION`, `ACCOUNT_SUBSCRIPTION_EXPIRED`, `ACCOUNT_INACTIVITY_DEADLINE_REACHED`, `ACCOUNT_PERMANENTLY_CLOSED`, `ACCOUNT_LIFECYCLE_COMPLETED`, `ACCOUNT_LIQUIDATION_PENDING`, `ACCOUNT_HOLD_ACTIVE`, `PAYOUT_PROCEED_REQUIRED`.

**Action:** Read only. Explain: expiry blocks trading and liquidates at real executable prices; renewal does not cancel that liquidation; an account unpaid 240 hours after expiry, or without a qualifying order or close for 240 hours, closes permanently and unused prepaid time is forfeited with no refund or credit promised; a terminal account is never reactivated. The sweep route is service-authenticated and is never an operator tool.

**Verify:** The same facts appear for the Trader view; Support sees the same state through `GET /support-agent/tickets/:id/account-lifecycles`.

**Escalate:** A deadline that disagrees with the subscription ledger goes to Engineering; never edit lifecycle rows.

## 9. Price versions

**Symptom:** A price change is requested.

**Check:** `GET admin/billing/prices` shows the ten approved prices active (One-Step 14.99000000, 29.99000000, 49.99000000, 69.99000000, 119.99000000 and Two-Step 11.99000000, 23.99000000, 39.99000000, 55.99000000, 95.99000000 for 10K, 25K, 50K, 100K, 200K; migration 0063 seed, [policy](../01-product/rolling-model-policy.md)).

**Action:** Publish a new version only under a separate approved policy: `POST admin/billing/prices` with `PRODUCTS_MANAGE`, reauth `SUBSCRIPTION_PRICE_PUBLISH`, a reason and the audit. Issued invoices keep their price snapshot. The Admin price-publish control stays disabled in the UI until that policy exists, so this is a founder-gated procedure.

**Verify:** History route shows the new version and the previous one retired; quote for each plan and size returns the exact string.

**Escalate:** Founder approval is required before any publish.

## 10. Quarantined legacy Funded accounts (founder-visible limit)

**Symptom:** A legacy Funded account that existed before the cutover was quarantined at adoption (its adoption row is `QUARANTINED`), is locked, and its owner asks to trade or to be paid.

**Check:** The lifecycle read and the adoption manifest class for the account. Confirm the refusal codes: Admin unlock returns `ACCOUNT_LIFECYCLE_QUARANTINED` and writes nothing (`account-operations.service.ts`, UNLOCK branch); the engine balance-adjustment restore to ACTIVE refuses the same code (`admin-balance-adjustment-service.ts`); a payout request fails `PAYOUT_LIFECYCLE_UNMAPPED` (`drizzle-universal-payout-service.ts`). Lock stays allowed. Legacy Funded activation after LIVE is closed: KYC approval of an unmapped legacy challenge creates a shell only, and `POST admin/funded/:id/activate` always refuses (`FUNDED_ACTIVATION_NOT_ALLOWED`, `drizzle-universal-funded-service.ts:463-495`).

**Action:** None is available. **Quarantined legacy Funded accounts have no supported payout or unlock path.** There is no reviewed disposition that lifts a quarantine and adoption rows are immutable. Do not edit rows, force a mapping or use a break-glass balance adjustment.

**Verify:** The account stays locked, with no writes recorded by the refused calls.

**Escalate to the founder.** Resolving it needs a founder decision and a reviewed split design with a new migration. See [release notes](../10-reference/rolling-model-release-notes.md) known limits.

## 11. Cutover findings operators must know

- Adoption CLI: `pnpm --filter @propfirm/database db:rolling-adoption <manifest|freeze|adopt|verify|activate|abort> --expect-database <name> --expect-migrations <n> [--manifest-sha256 <hex>]`. It runs only with `APP_ENV=local` or `APP_ENV=test`, `MIGRATION_MODE=check` and `MIGRATION_DEPLOYMENT_CONTEXT=local`; any other environment is refused with `ADOPTION_ENVIRONMENT_REFUSED`. Migrations apply separately with `MIGRATION_MODE=apply`.
- Freeze and activate refuse **any** other client session on the database (only the runner `rolling-adoption-cli` and explicitly allowed application names pass). The main pools are named `prop-venturas-api`, `prop-venturas-worker` and `prop-venturas-engine`; close psql and BI sessions first. Lock timeouts surface as `FREEZE_LOCK_TIMEOUT` and `ACTIVATION_LOCK_TIMEOUT`.
- Locking a quarantined ACTIVE account after the freeze changes `trading_accounts`, so verify fails with `IMMUTABLE_trading_accounts`. Procedure: abort, lock through the Admin service, freeze again, verify, activate.
- A new legacy obligation after the manifest was reviewed makes activation refuse with `ACTIVATION_MANIFEST_MISMATCH`; review again and use the new manifest sha256.
- Start the Worker and Engine only after the state is `LIVE`; they refuse to start (and the API refuses to boot) at any other generation.

## 12. Support boundaries

Support may explain subscription deadlines, inactivity, liquidation, tier and Proceed states in the words above. Support cannot Proceed, reopen, refund, lift a hold, change a price or release a held receipt, and has no financial permission. Never promise a refund, credit or reactivation.

## What not to do

- Never edit database rows, clear terminality, or relabel the retired 3x fee.
- Never activate D18 values, FD-2, FD-3 or FD-4 paths, or invent a D10 discount.
- Never use Lock or Unlock to bypass a Proceed blocker.
- Never run the adoption CLI against a database you did not name with `--expect-database`.

Related: [rolling model policy](../01-product/rolling-model-policy.md), [release runbook](rolling-model-release-runbook.md), [release notes](../10-reference/rolling-model-release-notes.md), [RUNBOOK.md](../../RUNBOOK.md), [incident runbooks](incident-runbooks.md), [error codes](../10-reference/error-codes.md).

## Verified against

| Source                                                                                        | What was checked                                                   |
| --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `apps/api/src/modules/auth/admin/admin-permissions.ts`                                        | permission names                                                   |
| `apps/api/src/modules/**/*.controller.ts`                                                     | routes, permissions, reauth scopes (re-grep at finish; see report) |
| `packages/contracts/src/account-lifecycle/index.ts:91`, `rolling-billing/index.ts:628`        | error and blocker codes                                            |
| `packages/database/src/operations/rolling-adoption-manifest.ts:856-956`, `rolling-cutover.ts` | CLI guards, lock errors                                            |
| `apps/admin/src/app/app.tsx`                                                                  | Admin screen paths                                                 |
| `output/pv-rolling-model-002/phase9/reports/{U2,R1-FIX-A,R1-FIX-B}.md`                        | runbook findings and quarantine limit                              |
