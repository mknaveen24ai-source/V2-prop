# Secrets management

**Status:** config validates several key/provider requirements; module cryptography and public bundle boundaries exist. A managed secret store, key rotation rollout and production secret inventory were not verified.

## Classification and storage

Private values include database credentials, JWT signing keys, Admin TOTP encryption key, internal service secret, Resend API key, NOWPayments API key and IPN secret, auth-email/KYC/payout encryption keys and authenticated provider settings. Use approved private environment injection; never put actual values in docs, Git, screenshots, issues, API errors or commands that will be logged.

Local/example material is deliberately unsuitable for nonlocal use. Do not copy it into staging/production. Public Vite prefixes `VITE_` and `NEXT_PUBLIC_` expose values to a browser; only reviewed public URLs/display settings belong there.

Marketing disables root env loading and has no need for trading/payment/database/AI secrets. Do not add credentials to Cloudflare Pages merely because the backend needs them.

## Key dependencies and rotation

API/Worker auth-email encryption key must match for queued payloads. Drain jobs or implement a separately reviewed key-version migration before removing old decryption material.

The KYC keyring encrypts both the KYC fields and, since KYC-FILES, the KYC document files (each file header names its key id). Keep every previous KYC key in `KYC_DATA_PREVIOUS_KEYS` and in escrow while any field, file or kept backup set still uses its key id; after a rotation, `kyc-files-backfill --rewrap` re-seals the files (fields have no re-encryption job). Payout destinations use their own key. Losing keys may make preserved identity/destination data unreadable; backup/restore must include approved key-recovery arrangements without copying plaintext into repo artifacts.

JWT/session/TOTP/service-secret rotation requires the selected credential/session/retry behavior to be planned and tested. Config startup validation is not a completed rotation procedure.

## Source and safe validation

Read [server schemas](../../packages/config/src/server.ts), [environment template](../../.env.example) locally without reproducing values, [auth crypto](../../apps/api/src/modules/auth/shared/auth-crypto.ts), [auth token delivery](../../apps/api/src/modules/auth/shared/auth-token-delivery.ts), [KYC persistence](../../apps/api/src/modules/compliance/infrastructure/drizzle-kyc-service.ts) and [payout persistence](../../apps/api/src/modules/payouts/infrastructure/drizzle-universal-payout-service.ts).

Scan changed documents for private keys, credentials in URLs, live token/API-key formats and copied encoded keys. Redacted placeholders are examples, not configured values. A clean pattern scan does not prove every arbitrary secret is absent.

DOCS-001 read no working production environment and changed no secret or template. Related: [environment reference](../03-development/environment-variables.md), [data protection](data-protection.md), [incident recovery](../08-infrastructure/incident-runbooks.md).
