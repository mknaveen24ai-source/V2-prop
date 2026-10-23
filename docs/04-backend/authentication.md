# Authentication and sessions

**Status:** separate Trader, Admin and Support authentication implementations, durable sessions, Redis security coordination, verification/reset email delivery, and Admin TOTP/reauthentication exist in source.

## Trust surfaces

[Auth surface constants](../../apps/api/src/platform/security/auth-surface.ts) define cookies:

| Surface | Access / refresh                                                                 |
| ------- | -------------------------------------------------------------------------------- |
| Trader  | `pf_trader_access` / `pf_trader_refresh`                                         |
| Admin   | `pf_admin_access` / `pf_admin_refresh`; `pf_admin_preauth` for preauthentication |
| Support | `pf_support_access` / `pf_support_refresh`; separate `pf_support_csrf`           |

The default general CSRF cookie is `pf_csrf`. Access/refresh cookies are HttpOnly, SameSite strict, path `/`, and Secure according to validated environment settings. CSRF cookies are readable by the browser so a header can be sent; this does not make them authentication tokens.

Separate signing secrets, audiences, surface/role claims and durable session checks prevent using one surface's credential on another. Public display IDs do not replace session identity. Passwords use Argon2; refresh credentials are secret material stored as hashes.

## Flows

Trader registration starts verification. Registering an email that already has an account returns the same `201 { accepted: true }` after the same Argon2id work (S-11); instead of an error, the owner gets a "someone tried to sign up" email (`TraderRegistrationAttempted` outbox event, `ACCOUNT_EXISTS` template linking to `/login`, no token), at most once per account per hour and dropped if not sent within 24 hours. Residual: the existing-email path also runs one short lookup transaction after the failed insert; Argon2id hashing dominates both paths (the test holds the median ratio within 1/3–3), and the per-account limit caps how many samples one address gives. Login, refresh, logout, logout-all, session listing/revocation, password recovery and reset are implemented controller paths. Email tokens and delivery jobs are durable; Resend is the configured nonlocal delivery provider.

Admin login includes TOTP/preauthentication and short-lived reauth proof for sensitive operations. Support has its own login and refresh concurrency logic; it is not an Admin role shortcut. Refresh rotation and reuse checks use transactional session state. A successful access-token signature alone is insufficient when the corresponding session or identity has been disabled/revoked.

Browser mutations verify allowed Origin and CSRF header/cookie equality. Rate-limit/security coordination failures retain fail-closed behavior where the authentication module requires Redis.

## Configuration and validation

[Server config](../../packages/config/src/server.ts) owns surface JWT secrets/audiences/TTLs, cookie security, Argon2 parameters, Admin TOTP settings, auth rate limits, app origins and email settings. Production rejects default/local weak material. Config checks do not prove key rotation or delivered email.

**Rate limits (S-07).** Register, verify-email, resend-verification, forgot-password, reset-password, payout requests (funded and competition-prize), KYC submissions and checkout (challenge orders, weekly subscriptions and payments) each keep two independent Redis windows: per client IP (`AUTH_RATE_LIMIT_IP_MAX_ATTEMPTS`, default 60) and per account/email (`AUTH_RATE_LIMIT_MAX_ATTEMPTS`, default 10), both over `AUTH_RATE_LIMIT_WINDOW_SECONDS` (default 60). Rotating the email never resets the IP budget and rotating the IP never resets the account budget; excess requests get `429 RATE_LIMITED`. Client IPs are only as trustworthy as `TRUSTED_PROXY_HOPS`, which the API requires explicitly outside local/test. The per-account window on register, resend-verification and forgot-password is keyed on the email alone: that is what caps email-bombing of one address, and the trade-off is that someone flooding an address also delays its owner's own requests until the window ends. A global edge limit is planned at deployment through Cloudflare (founder decision D-24), not in Caddy.

Sources: [auth module](../../apps/api/src/modules/auth/), [browser cookie helper](../../apps/api/src/modules/auth/shared/browser-auth.ts), [origin/CSRF](../../apps/api/src/platform/security/origin-csrf.ts), [Redis security](../../apps/api/src/platform/security/redis-security.ts), and [identity schema](../../packages/database/src/schema/identity/).

Use auth HTTP/service and persistence integration tests, including concurrent refresh and cross-surface rejection. DOCS-001 did not start an authenticated app or send email. Related: [authorization](authorization.md), [security architecture](../09-security/security-architecture.md).
