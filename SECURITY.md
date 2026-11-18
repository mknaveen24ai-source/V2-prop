# Security Policy

Prop Venturas is a proprietary prop-firm platform that holds real money, identity documents and payout destinations. This file states the security model reviewers and reporters should assume. Detailed controls live in [docs/09-security/](docs/09-security/) and [docs/04-backend/](docs/04-backend/); operational procedures live in [RUNBOOK.md](RUNBOOK.md).

## Reporting a vulnerability

- **Contact:** `<SECURITY_CONTACT_EMAIL — founder to fill in>` (PGP key: `<optional — founder to fill in>`).
- Do not open a public issue, post in chat or test against production accounts that are not yours.
- Include: affected host/endpoint, steps to reproduce, impact, and the time you tested.
- Response targets (D-36): acknowledgement within 3 business days, first assessment within 10 business days, coordinated disclosure after 90 days or when a fix ships, whichever comes first. We tell you when the issue is fixed and, if you wish, credit you.
- Safe harbour (D-36, pending legal review): if you act in good faith and follow this policy, we consider your research authorised, will not pursue or support legal action against you for it, and will work with you to understand and fix the issue. Good faith means: test only accounts you own or have written permission to use; never access, change or keep other people's data (stop and report as soon as you see any); never move, withdraw or attempt to withdraw money, alter trading, evaluation or payout results, or submit KYC documents that are not yours; do not degrade the service; use the minimum access needed to show the issue; and keep details confidential until we agree on disclosure. If a third party brings a claim related to research that met these conditions, we will make it known that you acted under this policy.
- Out of scope: load or denial-of-service testing, social engineering, physical attacks, and attacks on third parties (NOWPayments, Resend, Cloudflare, the managed PostgreSQL provider).

There is no bug bounty at this time.

## System and scope

| Component                                         | Exposure                                                                    | Notes                                                                              |
| ------------------------------------------------- | --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Edge (Caddy, `deploy/Caddyfile`)                  | Internet: TLS on 443, HTTP→HTTPS on 80                                      | Only public service. Denies `internal/*` routes on every host; HSTS, CSP, headers. |
| Trader SPA (`apps/web`) + API `/api/v1/*`         | Internet via the trader host                                                | Staff API paths (`/admin/*`, `/support-agent/*`) are denied on the trader host.    |
| Admin SPA (`apps/admin`) + API `/api/v1/admin/*`  | Internet via the admin host, optionally restricted by `ADMIN_ALLOWED_CIDRS` | TOTP, re-auth proofs, four-eyes payout duties.                                     |
| Support SPA (`apps/support`) + `/support-agent/*` | Internet via the support host, same optional allowlist                      | Narrow ticket/queue scope.                                                         |
| Marketing (`apps/marketing`)                      | Internet, static                                                            | No API, database or secret access.                                                 |
| Engine (`apps/engine`) `/realtime` WebSocket      | Internet via `/realtime` only (single-use tickets from the API)             | Every other Engine route is internal.                                              |
| API internal routes, Engine HTTP, Worker, metrics | Docker `internal` network only                                              | Bearer `INTERNAL_SERVICE_AUTH_SECRET`; never routed by the edge.                   |
| PostgreSQL (managed, PITR), Redis (self-hosted)   | Private                                                                     | `DATABASE_URL`; Redis requires a password and never evicts security keys.          |

Deployment target (D-16): one Linux VPS running `docker-compose.prod.yml`, managed PostgreSQL, self-hosted Redis, Cloudflare in front of the edge (D-24).

## Authentication model per surface

| Surface  | Credentials                                                                                                     | Access token                                   | Session                                                                                      | Extra controls                                                                                                      |
| -------- | --------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Trader   | Email + password (Argon2id)                                                                                     | HS256 JWT, own secret/audience, 15 min default | Durable session row + token version checked on every request; opaque refresh secret (hashed) | Rate limits per IP and per account (S-07); identical responses for existing emails (S-11)                           |
| Admin    | Email + password (Argon2id) + TOTP (seed encrypted with the `ADMIN_TOTP_ENCRYPTION_KEY` keyring, key ids, S-15) | HS256 JWT, own secret/audience, 5 min default  | 8 h session, 15 min idle, max 2 concurrent                                                   | Single-use re-auth proofs (5 min) for sensitive actions; break-glass; governance self-approval denied; IP allowlist |
| Support  | Email + password (Argon2id)                                                                                     | HS256 JWT, own secret/audience, 10 min default | 12 h session                                                                                 | Team/queue/assignment checks; cannot trade, pay, approve KYC or move balances                                       |
| Engine   | Single-use WebSocket ticket issued by the API to an authenticated trader                                        | —                                              | Server-derived account scope                                                                 | Origin allowlist, `maxPayload`                                                                                      |
| Internal | `INTERNAL_SERVICE_AUTH_SECRET` bearer (API ↔ Engine ↔ Worker)                                                   | —                                              | —                                                                                            | Browser-origin requests rejected; edge denies the routes                                                            |

Common to all browser surfaces: separate cookies per surface (HttpOnly, `SameSite=Strict`, `Secure` outside local), CSRF double-submit plus Origin allowlist on every mutation, cross-surface credentials rejected. Details: [authentication](docs/04-backend/authentication.md), [authorization](docs/04-backend/authorization.md).

## Roles and permissions

| Role            | Surface | Permissions                                                                                                                                                                                                            |
| --------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TRADER`        | Trader  | Own resources only (accounts, orders, positions, challenges, checkout, KYC, payouts, tickets). IDs are never capabilities.                                                                                             |
| `ADMIN`         | Admin   | The rows granted in `admin_permissions` from the closed catalog in [`admin-permissions.ts`](apps/api/src/modules/auth/admin/admin-permissions.ts). Founder rule (D-23): every admin account gets the same permissions. |
| `SUPER_ADMIN`   | Admin   | Every catalog permission, plus Super-Admin-only actions (e.g. dismissing a risk hold). It never bypasses CSRF, reasons, re-auth proofs, audit or payout separation of duties.                                          |
| `SUPPORT_AGENT` | Support | Ticket and queue work within team/assignment scope; read-only trader context.                                                                                                                                          |

Admin permission catalog (each `*_READ` is read-only; `*_MANAGE`/`*_REVIEW`/`*_DECIDE`/`*_RESOLVE` mutate):

| Area                 | Read                                                  | Mutate                                                               |
| -------------------- | ----------------------------------------------------- | -------------------------------------------------------------------- |
| News calendar        | `NEWS_CALENDAR_READ`                                  | `NEWS_CALENDAR_MANAGE`                                               |
| Traders / accounts   | `TRADER_360_READ`, `ACCOUNT_OPERATIONS_READ`          | `ACCOUNT_OPERATIONS_MANAGE`                                          |
| Analytics            | `ANALYTICS_READ`                                      | —                                                                    |
| KYC                  | `KYC_READ`                                            | `KYC_REVIEW`                                                         |
| Challenge reviews    | `CHALLENGE_REVIEW_READ`                               | `CHALLENGE_REVIEW_DECIDE`                                            |
| Payments             | `PAYMENTS_READ`                                       | `PAYMENTS_REVIEW`                                                    |
| Products / inventory | `PRODUCTS_READ`, `INVENTORY_READ`, `BUNDLES_READ`     | `PRODUCTS_MANAGE`, `INVENTORY_MANAGE`                                |
| Funded accounts      | `FUNDED_READ`                                         | `FUNDED_MANAGE`                                                      |
| Payouts              | `PAYOUTS_READ`                                        | `PAYOUTS_MANAGE` (reviewer ≠ approver ≠ payer, DB-enforced)          |
| Competitions         | `COMPETITIONS_READ`                                   | `COMPETITIONS_MANAGE`                                                |
| Risk holds           | `RISK_HOLDS_READ`                                     | `RISK_HOLDS_RESOLVE` (+ re-auth proof; `NO_CLAIM` needs Super Admin) |
| Legal documents      | —                                                     | `POLICIES_MANAGE` (draft, publish once, discard drafts)              |
| System / governance  | `SYSTEM_HEALTH_READ`, `AUDIT_READ`, `GOVERNANCE_READ` | Governance actions (re-auth, self-approval denied)                   |

Every admin and support-agent mutation writes one row to the append-only `admin_audit_events` table in the same database transaction (O-02).

## Security invariants

These must hold; breaking one is a reportable finding:

- Every request re-checks the session row and token version; HS256 is pinned; passwords use Argon2id.
- Every browser mutation passes the Origin allowlist and CSRF double-submit check.
- Money is `NUMERIC(24,8)` and Decimal end to end; prices are computed server side; all timestamps are `timestamptz`.
- NOWPayments IPNs: raw-body HMAC-SHA512 with timing-safe compare, durably stored once, replay-safe; an IPN is only a trigger, so settlement re-reads the payment through the authenticated API and needs exact order, invoice, USD amount, approved coin/network and independent proof of the full crypto amount ([payment security](docs/09-security/payment-security.md)).
- Payouts: ordered `FOR UPDATE` locks, partial unique index, idempotency, KYC `APPROVED` gate, database-enforced reviewer ≠ approver ≠ payer.
- The balance journal (`balance_mutations`) and audit tables are append-only, enforced by database triggers.
- Risk recovery fails closed in UTC; a missing market or calendar input blocks rather than allows.
- KYC fields/documents and payout destinations are AES-256-GCM encrypted with separate keys.
- Internal routes and metrics are unreachable from the internet; the edge is the only public service.
- Error reports and logs carry no emails, names, tokens, wallet addresses or KYC fields.

## Secrets handling

- Secrets live only in the server's `.env` (mode `0600`, never committed) or an approved secret manager. `.env.example` lists every variable with no values; the services refuse to boot outside local/test with a missing, placeholder, short or low-entropy secret (S-01/S-02).
- Every service secret is distinct (32 random bytes, canonical base64). Generate with `openssl rand -base64 32` (`openssl rand -hex 32` for `REDIS_PASSWORD`).
- Only reviewed public values may use the `VITE_`/`NEXT_PUBLIC_` prefixes; they ship to browsers.
- Never paste secrets into issues, chat, logs, screenshots, commit messages or command lines that are logged.
- CI runs gitleaks on every push and pull request. A leaked secret is an incident: follow [RUNBOOK.md › Leaked secret](RUNBOOK.md#leaked-secret).

## Key rotation

| Key class                                                                                         | Rotation                                                                                                                                                                                                                                                                                                                                                                                                        | Effect                                                                             |
| ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `TRADER_JWT_SECRET`, `ADMIN_JWT_SECRET`, `SUPPORT_JWT_SECRET`                                     | Replace and restart API + Engine together. Refresh credentials are opaque session secrets, not JWTs, so signed-in users get a new access token on their next refresh.                                                                                                                                                                                                                                           | Outstanding access tokens (≤ 15 min) stop working.                                 |
| `INTERNAL_SERVICE_AUTH_SECRET`                                                                    | Replace and restart API, Engine and Worker together.                                                                                                                                                                                                                                                                                                                                                            | Internal calls fail for the seconds the services disagree; jobs retry.             |
| `KYC_DATA_ENCRYPTION_KEY_BASE64` / `PAYOUT_DESTINATION_ENCRYPTION_KEY_BASE64`                     | Keyring with ids (S-02): move the current key to `*_PREVIOUS_KEYS` as `id:base64`, set a new key and a new `*_KEY_ID`, restart. New writes use the new id; old values stay readable.                                                                                                                                                                                                                            | None, as long as previous keys stay until every value is re-encrypted.             |
| `IDENTITY_LINKAGE_HMAC_KEY_BASE64`                                                                | Blind-index key for fraud identity linkage (F-01). Replace on API and Worker, then delete the `identity_signals` rows and the `IDENTITY_SIGNAL_SYNC` / `IDENTITY_LINKAGE` rows of `fraud_scan_state`; the next identity scan rebuilds every hash from the source data. Existing risk flags keep their old truncated hashes as history. See [fraud detection](docs/09-security/fraud-detection.md#key-rotation). | Linkage is blind until the rebuild scan finishes; run it before approving payouts. |
| `ADMIN_TOTP_ENCRYPTION_KEY`                                                                       | Keyring with ids (S-15): move the current key to `ADMIN_TOTP_PREVIOUS_KEYS` as `id:base64`, set a new key and `ADMIN_TOTP_ENCRYPTION_KEY_ID`, restart the API, run `rewrap-admin-totp.js` until `--check` exits 0, then remove the old key. Only after a suspected leak or a key-holder change, plus one rehearsal (D-90). Steps: RUNBOOK.md › Rotate the Admin TOTP key.                                       | None; the API refuses to start if a stored key id has no key.                      |
| `AUTH_EMAIL_ENCRYPTION_KEY_BASE64`                                                                | Drain the email queue first (no pending jobs), then replace on API and Worker together.                                                                                                                                                                                                                                                                                                                         | Queued jobs encrypted with the old key would fail.                                 |
| `REDIS_PASSWORD`, `DATABASE_URL` credentials, `RESEND_API_KEY`, `BACKUP_*` keys                   | Rotate at the provider, update `.env`, restart the consumers.                                                                                                                                                                                                                                                                                                                                                   | Short reconnect.                                                                   |
| `NOWPAYMENTS_API_KEY`, `NOWPAYMENTS_IPN_SECRET`, `NOWPAYMENTS_AUTH_PASSWORD` (incoming checkouts) | Rotate at NOWPayments and in `.env`, then restart API and Worker together. The IPN secret must stay different from the API key. No signature profile change is needed.                                                                                                                                                                                                                                          | IPNs signed with the old secret return 401 until both sides match.                 |

Step-by-step commands with verification are in [RUNBOOK.md › Rotate secrets and keys](RUNBOOK.md#rotate-secrets-and-keys). Backup-encryption key escrow is described in [RUNBOOK.md › Restore the database](RUNBOOK.md#restore-the-database).

## Known limitations and accepted risks

Status of every finding is tracked in [FIX_PROGRESS.md](FIX_PROGRESS.md). At the time of writing:

- Internal routes share the API listener and use a static bearer (S-05/S-06 remainder, Phase 08).
- The Engine is a single instance with supervised restart (D-14, accepted risk).
- JWT tampering pen-tests were not run (D-21).
- A global edge rate limit is configured at Cloudflare at deployment (D-24), not in the repository.
- No third-party penetration test or certification has been performed.
- NOWPayments is implemented in source with invoice creation off by default; the exact bytes it signs, its live API shape and merchant operation are not verified, so every known IPN signature profile is accepted until one is pinned after a real callback is checked (NP-R1, [NOWPayments integration](docs/07-commerce/nowpayments-integration.md)).
