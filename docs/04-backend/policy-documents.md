# Policy documents and acceptances

**Status:** versioned Terms, Privacy Notice, Risk Disclosure, Refund Policy and Payout Terms with acceptance evidence are implemented (L-03, L-01 code). **The wording is the founder's, and nothing here is legal advice: every page stays marked `DRAFT — REQUIRES LEGAL REVIEW` until the founder publishes a version, and counsel review is tracked in `LEGAL_REVIEW.md`.**

Rolling-model note (2026-11-09): subscription time, forfeiture and refund wording is not drafted in this mechanism. No refund, credit or reactivation text is invented here, and [LEGAL_REVIEW.md](../../LEGAL_REVIEW.md) still records legal review as not performed.

## Model

Migration `0054` adds `policy_documents` (type, version label, title, content, `content_sha256`, `published_at`, `effective_at`) and `policy_acceptances` (user, document, version, hash, time, IP, user agent, context). Database guards make a published version final (content, hash and identity never change and it is never deleted), an acceptance row append-only, and bind each acceptance to the exact version and hash it names. Types: `TERMS`, `PRIVACY`, `RISK_DISCLOSURE`, `REFUND`, `PAYOUT`.

The `*_accepted_at` profile columns are backfilled as acceptances of a placeholder version `legacy-unversioned` (context `LEGACY_BACKFILL`). The placeholder holds no wording, is never shown as page text, and is superseded by the first real version.

## Lifecycle (Admin, `POLICIES_MANAGE`, every change audited)

1. **Draft** a version in Admin › Legal documents (`POST /admin/policies`). The label is unique per type (`POLICY_VERSION_EXISTS`); `legacy-unversioned` is reserved. The hash is computed by the database from the exact text. A draft can be discarded; it is shown nowhere except the public page's DRAFT fallback.
2. **Publish** it exactly once (`POST /admin/policies/:id/publish`). `effectiveAt` defaults to now and may be later to give notice; it cannot be earlier (`POLICY_EFFECTIVE_DATE_INVALID`). A second publish is `POLICY_ALREADY_PUBLISHED`.
3. To change a published text, publish a new version. History is kept.

The text is plain text (blank line = new paragraph) and is rendered as text everywhere, never as markup. The 100 KB JSON request limit applies before the 200,000-character schema limit.

## Where it is shown

| Surface                                                                     | Behaviour                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API `GET /policies/:type`, `GET /policies/:type/versions/:version` (public) | The latest effective published version (not the placeholder); else the latest draft with the banner `DRAFT — REQUIRES LEGAL REVIEW`; else nothing. History and the next scheduled version are included.                                                                                                                                                                                                                                            |
| Web `/legal/:slug`                                                          | Renders that API response with the banner, history and `?version=`.                                                                                                                                                                                                                                                                                                                                                                                |
| Marketing                                                                   | Static under a strict CSP: it reads `src/data/policy-snapshot.json`, filled by the founder-run `pnpm --filter @propfirm/marketing policies:sync -- --api <origin>`, which copies **published** documents only and checks each hash. Unpublished documents keep their built-in DRAFT text (including `/refund` and `/payout-terms`). Once published, a document replaces the built-in website draft on `/terms`, `/privacy` and `/risk-disclosure`. |

## Acceptance evidence

- **Registration** records the current published Terms, Privacy and Risk Disclosure (context `REGISTER`) with IP and user agent.
- **Checkout (D-49)**: one required checkbox, "Terms, Refund Policy and Risk Disclosure". `POST /billing/subscriptions` (and `POST /billing/funded-activations`) must send `acceptCheckoutPolicies: true` (otherwise `POLICY_CHECKOUT_ACCEPTANCE_REQUIRED`, 400), then records the current published version of each of the three (context `CHECKOUT`, once per purchase; a type with no published version is skipped, so Refund is recorded once it exists). The record is written when the purchase is submitted, before it runs, so a failed purchase still leaves the evidence of the click. The jurisdiction check runs first.
- **Re-acceptance (D-09)**: when a Terms, Privacy or Risk Disclosure version other than the placeholder becomes effective, a trader who has not accepted it is blocked: trader API routes answer `POLICY_ACCEPTANCE_REQUIRED` (403) until `POST /me/policies/accept` records it (context `REACCEPTANCE`). `GET /me/policies` lists what is outstanding. Refund and Payout versions never block. Enforcement is the global [`PolicyAcceptanceGuard`](../../apps/api/src/modules/policies/presentation/policy-acceptance.guard.ts): it checks the access token's signature and expiry only (the controller still does the full session check) and exempts other surfaces (`admin`, `support-agent`, `internal`, `webhooks`, `health`) and the trader roots `auth`, `me`, `policies`, `privacy`, `data-export`, `data-exports`, so a blocked trader can still sign out, read the policy and export their data. A scheduled version blocks only from its effective time.
- **Retention and erasure**: the version, hash and time are kept for the retention period; the data-subject erasure workflow may null only `ip` and `user_agent` (guard allows exactly that under the `prop_venturas.subject_erasure_id` setting). Counsel confirms the retention period.

## Tests

`policy.service.integration.test.ts` (lifecycle, page rules, acceptances, re-acceptance), `policy-http.integration.test.ts` (guard routing, controllers, CSRF, permission), `packages/database/src/policy-documents.integration.test.ts` (constraints, immutability, backfill), `auth-persistence.integration.test.ts` (register), `rolling-billing-http.integration.test.ts` (checkout consent on `POST /billing/subscriptions`; the earlier `billing-http.integration.test.ts` was removed with the legacy controller), the Admin `policies-route.test.tsx`, the Web policy tests and the Marketing `policies.test.tsx`.

Related: [compliance gates](compliance-kyc.md#compliance-gates-f-03), [no-refund boundary](../07-commerce/no-refund-policy.md), [data protection](../09-security/data-protection.md), [marketing website](../06-frontend/marketing-website.md).
