# Security architecture

**Status:** implemented controls described from source. No security certification, legal compliance guarantee, current penetration test or deployed perimeter audit is claimed.

## Trust boundaries

Trader, Admin and Support have separate credential surfaces, signing secrets/audiences, durable sessions and authorization. Ownership checks scope trader resources before reading/mutating. Admin permissions are a closed durable catalog; Support team/assignment scope is narrower.

Browser cookies are host scoped, HttpOnly for authentication and SameSite strict. Mutation Origin and CSRF header/cookie equality are checked. Credentialed CORS allows configured origins rather than arbitrary wildcard hosts. Proxy trust is explicit.

API-to-Engine/internal Worker commands use configured service authentication and reject browser-origin use at their internal controller/handler boundary. Realtime uses one-use API tickets and allowed WebSocket origins; it does not expose direct browser financial command authority.

## Financial and sensitive operations

Keep exact Decimal/NUMERIC values, stable command replay, resource/version/lock checks, immutable settlement/purchase/risk evidence and transactional lifecycle effects. Admin mutation reasons, reauth and four-eyes controls apply where the selected source requires them.

The canonical [payment security specification](payment-security.md) defines NOWPayments IPN raw-body parsing, sorted-JSON HMAC-SHA512 verification, inbox deduplication, callback limits, financial binding, replay and transaction controls. KYC selected fields and payout destinations use AES-256-GCM; private document access checks remain separate. Marketing forbids operational network/package/secret imports and emits static CSP/security headers.

## Known limits

Source guards do not prove runtime TLS/private networking, secret rotation, intrusion detection, cloud account ownership, actual CSP serving or backup encryption. Current news guard does not demonstrate a fresh-calendar fail-closed guarantee. Legal consent and outgoing payout-provider proof remain launch obligations.

## Sources and validation

[Auth/security](../../apps/api/src/platform/security/), [auth modules](../../apps/api/src/modules/auth/), [internal auth](../../packages/shared/src/auth/internal-service-auth.ts), [NOWPayments IPN verifier](../../packages/providers/src/payments/nowpayments/nowpayments-ipn.ts), [KYC](../../apps/api/src/modules/compliance/), [payouts](../../apps/api/src/modules/payouts/) and [marketing build](../../apps/marketing/scripts/build.mjs).

Validate allow/deny and replay paths in focused HTTP/PostgreSQL tests, plus configured deployment checks. DOCS-001 ran a documentation secret-pattern scan, not a security assessment. Related: [secrets](secrets-management.md), [data protection](data-protection.md), [authorization](../04-backend/authorization.md).
