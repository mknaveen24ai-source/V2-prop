# Authorization

**Status:** resource ownership and separate closed permission catalogs are implemented. Frontend route hiding is presentation, not an authorization boundary.

## Trader ownership

Resolve the authenticated user before account, order, position, challenge, checkout, KYC or ticket reads. Child-resource ownership must be scoped through the owned parent. Trading service reads/commands return the selected unavailable/not-found behavior rather than disclosing another trader's resources.

A UUID or public account number is an identifier, never a capability. Order/position IDs must match the owned trading account. Analytics/history queries retain account scope after ownership resolution.

## Admin and Support

The [Admin catalog](../../apps/api/src/modules/auth/admin/admin-permissions.ts) includes `TRADER_360_READ`, account read/manage, analytics, KYC read/review, challenge review read/decide, payment read/review, product/inventory read/manage, bundles, funded read/manage, payouts read/manage, competitions read/manage, system health, audit and governance permissions.

Ordinary Admins require the durable permission row. SUPER_ADMIN bypass is implemented by the authorization helper; it does not remove the specific command's CSRF, reason, audit, reauth or four-eyes requirements.

Support credentials authorize only the Support surface. Queue/team membership, assignment and ticket-level checks apply in the [Support module](../../apps/api/src/modules/support/). Support read views do not authorize trade, payment, KYC approval or balance mutation.

Break-glass operations are explicit, scoped and audited. Account locks/unlocks preserve trading/financial records and require lifecycle guards; they are not a generic override of terminal breaches. Deletion preview is a read/report workflow, not implemented account erasure.

## Procedure and validation

Trace controller authentication → permission/ownership → use case → transactional persistence. Check denial paths as well as success, cross-surface credentials, revoked sessions, CSRF, stale reauth proof, unrelated account IDs and replay conflicts.

Sources: [auth surface](../../apps/api/src/platform/security/auth-surface.ts), [trading service](../../apps/api/src/modules/trading/application/trading.service.ts), [account operations](../../apps/api/src/modules/account-operations/), [governance](../../apps/api/src/modules/admin-governance/), and [Admin permissions](../../apps/api/src/modules/auth/admin/admin-permissions.ts). Coverage exists in those modules; no security certification or full penetration test is claimed.

Related: [authentication](authentication.md), [Admin UI](../06-frontend/admin-dashboard.md), [Support UI](../06-frontend/support-dashboard.md).
