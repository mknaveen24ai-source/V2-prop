ultrathink

# Phase 03 — Batch 1: P1 Security & Payments Config

Read `prompts/fix/00-COMMON-RULES.md` first and follow it.

**Preconditions:** Phase 02 is marked complete in `FIX_PROGRESS.md`, no open P0, and the last milestone CI run is green. `DECISIONS.md` #5 and #13 are answered (P-01 is ⏸ until they are).
**Skills to use if installed:** `security-review`, `ecc-security-review`, `fix-finding`, `verify-fix`, `nestjs-patterns`; project refs `prop-venturas-security`, `prop-venturas-payment-integration`.
**Graphify:** required before touching config loading, auth, crypto and payout code (Common Rule 11).

| ID | Done when |
|---|---|
| S-01 | API, Engine **and** Worker refuse to boot in every `APP_ENV` except `local` / `test` when trader/admin/support JWT secrets, TOTP secrets or the internal-service secret are missing, shorter than 32 bytes of entropy, or equal to any known placeholder (keep the list in one place, shared). Tests cover each env × service × secret. The audit's config probe re-implemented as a test prints REFUSES for staging. |
| S-02 + A-02 | KYC and payout-destination AES keys move into `loadApiConfig` (canonical base64, exactly 32 bytes, placeholder rejection) and fail at **boot**, not first use. Ciphertext format gains a key id (`v1:<kid>:…`) so keys can rotate. Existing ciphertexts still decrypt, with a test using pre-change fixtures. All module-level `process.env` reads in those services and `kyc-orphan-reconciler.ts` are removed. A grep shows no `process.env` outside config modules (allowlist anything that's genuinely needed, with a reason). |
| S-03 | The `mock` payment provider is rejected unless `APP_ENV ∈ {local,test}`. Staging must name a provider explicitly. The mock callback secret is random per process. A test shows a callback signed with `mock-plisio-secret` is rejected. |
| S-04 + FE-01 | Caddy sets HSTS (max-age ≥ 1y, includeSubDomains, preload), a strict CSP per host (no `unsafe-inline` scripts; nonce/hash if needed), `frame-ancestors 'none'`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, and Permissions-Policy. The API adds helmet. `curl -D -` evidence for each host. Every SPA loads and works under the CSP: browser check with zero console CSP violations on the main routes of web, admin, support and marketing. |
| P-01 | Requester ≠ approver ≠ payer is **enforced in the database** (trigger/constraint on the decision/status tables), not only in the service. Payouts above the `DECISIONS.md` #13 threshold require 2 distinct approvers. Tests: same admin approving their own reviewed payout, same admin approving and marking paid, below and above the threshold, and a direct SQL bypass attempt. All are rejected where they should be. |
| S-07 | Per-IP and per-account rate limits on register, verify-email (incl. resend), password reset, payout request, KYC upload and checkout, using the existing Redis limiter, plus a global Caddy limit. The Phase 02 rate-limit pen-tests now pass. |
| S-09 | Swagger is only on in `local` / `test`. Test for staging/production → 404. |
| S-10 | Every AES-GCM decipher passes `authTagLength: 16` and rejects shorter tags. A test with a truncated tag fails to decrypt. semgrep `gcm-no-tag-length` reports 0 hits. |
| S-11 | Register returns the same response and similar timing whether or not the email exists; existing users get a "someone tried to register" email through the outbox. Test included. |
| S-12 | Worker config validates `INTERNAL_SERVICE_AUTH_SECRET` with the same rules as the API. |

Also re-run the Phase 02 `security-tests/` suite. Every test related to these findings must pass.

## Done when
- [ ] Every row above is ✅ (or ⏸ with a reason).
- [ ] The full suite plus `security-tests/` is green.
- [ ] semgrep re-run shows no new findings.

End-of-phase protocol. Next: `04-batch2a-deployability.md`.
