---
name: prop-venturas-security
description: Review or implement Prop Venturas authentication, authorization, CSRF, internal service trust, secret handling or private KYC/payment data controls.
---

# prop-venturas-security

Preserve real trust and sensitive-data boundaries without inventing compliance claims. Activate for the task described in the frontmatter; respect the user's exact scope and read-only constraints.

## Read and locate authority

- [09-security/security-architecture.md](../../../docs/09-security/security-architecture.md)
- [09-security/secrets-management.md](../../../docs/09-security/secrets-management.md)
- [09-security/data-protection.md](../../../docs/09-security/data-protection.md)
- [09-security/payment-security.md](../../../docs/09-security/payment-security.md)

Authoritative source entry points:

- [apps/api/src/platform/security/](../../../apps/api/src/platform/security/)
- [apps/api/src/modules/auth/](../../../apps/api/src/modules/auth/)
- [apps/api/src/modules/compliance/](../../../apps/api/src/modules/compliance/)
- [apps/api/src/modules/payouts/](../../../apps/api/src/modules/payouts/)
- [packages/providers/src/payments/nowpayments/nowpayments-ipn.ts](../../../packages/providers/src/payments/nowpayments/nowpayments-ipn.ts)

## Invariants

- Credential surfaces and durable ownership/permission/session checks are independent of UI hiding. Internal secrets do not grant browser access.
- Private keys/URLs/tokens/KYC/wallet data never enter docs/logs/public bundles. Selected field encryption does not prove encrypted document storage or legal compliance.

## Working procedure

1. Check authorized scope/current worktree/status, then trace the actual trust boundary and denied paths.
2. Review Origin/CSRF, session revocation/refresh/reauth, resource binding and callback raw-body signature behavior.
3. Inspect module-specific storage/key readers and safe responses. Report deployment/rotation/retention gaps without broadening into unsolicited production changes.

## Validation

Use focused allow/deny HTTP, auth concurrency, document-token, callback and database tests when authorized; add changed-file secret scan. Pattern scans are not a complete security assessment.

## Prohibited changes and common mistakes

No real-secret output, weak-key/CSRF bypass, arbitrary sensitive export, raw provider/KYC logging, certification claim or unauthorized external/production mutation.

Common mistakes: CORS mistaken for CSRF; sorting callback JSON before signature; treating private filesystem bytes as AES-encrypted fields; old audit results presented as current certification.

## Handoff

Report affected trust boundaries, controls and denial evidence, sensitive-data exposure assessment, actual checks and remaining unverified limits.
