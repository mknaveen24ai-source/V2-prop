# Authorization

**Status:** resource ownership and separate closed permission catalogs are implemented, updated for PV-ROLLING-MODEL-002 on 2026-11-09 (HEAD `bbac167` plus uncommitted Phase 10 work). Frontend route hiding is presentation, not an authorization boundary. The rolling Admin surfaces are additionally closed until the database owner generation is `LIVE` (guarded mutations return 503 `AUTHORITY_GENERATION_MISMATCH`).

## Trader ownership

Resolve the authenticated user before account, order, position, challenge, checkout, KYC or ticket reads. Child-resource ownership must be scoped through the owned parent. Trading service reads/commands return the selected unavailable/not-found behavior rather than disclosing another trader's resources.

A UUID or public account number is an identifier, never a capability. Order/position IDs must match the owned trading account. Analytics/history queries retain account scope after ownership resolution.

## Admin and Support

The [Admin catalog](../../apps/api/src/modules/auth/admin/admin-permissions.ts) includes `TRADER_360_READ`, account read/manage, analytics, KYC read/review, challenge review read/decide, payment read/review, product/inventory read/manage, bundles, funded read/manage, payouts read/manage, competitions read/manage, system health, audit and governance permissions.

PV-ROLLING-MODEL-002 added exactly these permission names and no new role (`admin-permissions.test.ts`): `AFFILIATES_READ`, `AFFILIATE_COMMISSION_MANAGE`, `AFFILIATE_DISCOUNT_MANAGE`, `AFFILIATE_WITHDRAWALS_PROCESS` and `PAYOUTS_PROCEED`. Single-use TOTP reauth scopes for money-affecting actions: `AFFILIATE_COMMISSION_CHANGE`, `AFFILIATE_DISCOUNT_CHANGE`, `AFFILIATE_CATEGORY_POLICY_ACTIVATE`, `AFFILIATE_WITHDRAWAL_DECISION`, `BILLING_RECEIPT_RELEASE`, `PAYOUT_PROCEED`, `RISK_BOUNDARY_DAY_RELEASE`, `EVALUATION_RECONCILIATION_RESOLVE`, `SUBSCRIPTION_PRICE_PUBLISH` and the existing `COUPON_FREE_GRANT` (free-grant campaigns also need Super Admin). Held-receipt release reuses `PAYMENTS_REVIEW`; price publication reuses `PRODUCTS_MANAGE`; boundary-day release reuses `ACCOUNT_OPERATIONS_MANAGE`. The route-to-permission table is in the [operator runbook](../08-infrastructure/rolling-model-operator-runbook.md#permission-and-route-table). Support holds none of the financial permissions and cannot Proceed, reopen, refund or release a held receipt.

Ordinary Admins require the durable permission row. SUPER_ADMIN bypass is implemented by the authorization helper; it does not remove the specific command's CSRF, reason, audit, reauth or four-eyes requirements.

Support credentials authorize only the Support surface. Queue/team membership, assignment and ticket-level checks apply in the [Support module](../../apps/api/src/modules/support/). Support read views do not authorize trade, payment, KYC approval or balance mutation.

Break-glass operations are explicit, scoped and audited. Account locks/unlocks preserve trading/financial records and require lifecycle guards; they are not a generic override of terminal breaches. A quarantined legacy Funded account refuses Admin unlock with `ACCOUNT_LIFECYCLE_QUARANTINED` (Lock stays allowed), and Lock or Unlock never bypasses a Proceed blocker. Deletion preview is a read/report workflow, not implemented account erasure.

## Procedure and validation

Trace controller authentication → permission/ownership → use case → transactional persistence. Check denial paths as well as success, cross-surface credentials, revoked sessions, CSRF, stale reauth proof, unrelated account IDs and replay conflicts.

Sources: [auth surface](../../apps/api/src/platform/security/auth-surface.ts), [trading service](../../apps/api/src/modules/trading/application/trading.service.ts), [account operations](../../apps/api/src/modules/account-operations/), [governance](../../apps/api/src/modules/admin-governance/), and [Admin permissions](../../apps/api/src/modules/auth/admin/admin-permissions.ts). Coverage exists in those modules; no security certification or full penetration test is claimed.

Related: [authentication](authentication.md), [Admin UI](../06-frontend/admin-dashboard.md), [Support UI](../06-frontend/support-dashboard.md).
