# Manual KYC implementation

**Status:** manual KYC cases, submissions, review decisions and authorized document access are implemented. This is technical functionality, not certification of regulatory or privacy compliance.

## Workflow

The API exposes trader-owned KYC read/submission routes and separate Admin review routes. Persisted states are REQUIRED, SUBMITTED, UNDER_REVIEW, RESUBMISSION_REQUIRED, APPROVED and REJECTED; no case is displayed as NOT_REQUIRED.

A submission includes identity/contact fields and government ID, selfie and proof of address. Policy requires complete evidence and exactly the expected document kinds. Review requires internal reasons; non-approval results require customer-safe reasons, and resubmission includes correction instructions. Duplicate identity signals are review evidence, not automatic denial.

Approved KYC is checked before Funded activation and payout eligibility. A browser status display does not grant either action.

**Funded activation (PV-ROLLING-MODEL-002).** Funded activation needs a separately purchased Funded subscription (purpose `FUNDED_ACTIVATION`); evaluation prepaid time never transfers. The shell must be unpaid, lifecycle-mapped, KYC-approved and within capacity at sale (`rolling-billing-service.ts` T11 target check) and the checks run again at payment confirmation (D17). If KYC or capacity is unavailable at confirmation the receipt is held without entitlement and routed to review; held money consumes no time. KYC approval of a legacy challenge that is not mapped into the lifecycle creates a Funded shell only (R1-FIX-B), and the legacy Admin activation route always refuses with `FUNDED_ACTIVATION_NOT_ALLOWED`. See the [rolling model policy](../01-product/rolling-model-policy.md).

## Storage and access

[DrizzleKycService](../../apps/api/src/modules/compliance/infrastructure/drizzle-kyc-service.ts) encrypts selected identity fields with AES-256-GCM. Document files use private filesystem storage, with size, canonical base64 and signature/MIME checks for JPEG/PNG/PDF. These checks are not a deployed antivirus or content-disarm service; any future scanner must run inside the API on the plaintext, because the volume holds only sealed files.

**Document files are encrypted at rest (KYC-FILES, D-84).** [KycDocumentStore](../../apps/api/src/modules/compliance/infrastructure/kyc-document-store.ts) seals each file with whole-file AES-256-GCM under the KYC keyring ([file-encryption.ts](../../apps/api/src/platform/security/file-encryption.ts); header `PVKF`, version, key id, nonce, tag). The case, submission, document id, slot and content type are authenticated, so a file copied to another document's path does not open. The upload fsyncs each file and its directory before the database row is written. The Admin download decrypts it; the response, its file name and the `KYC_REVIEW` permission are unchanged, and a refused file returns `INTERNAL_ERROR` without a path. The file header decides the format, not a database marker: a file without the header (written before this release) is served only when its signature, size and SHA-256 equal the row. The [backfill](../../apps/api/src/modules/compliance/infrastructure/kyc-file-backfill.ts) seals those files and has a read-only `--check` (runbook in [backup and restore](../08-infrastructure/backup-restore.md)). At start-up the API opens up to the 5 newest files and refuses to start only when none of the sealed ones decrypts.

Production requires an absolute private storage root. A relative template root does not establish a production private mount. The volume, its permissions (directory 0700, files 0600) and backups still need operator evidence; the files on it are ciphertext.

Document access tokens are hashed, short lived, tied to Admin/session context, and audited by the access workflow. Authorized URLs must never become public marketing assets or general support attachments.

## Compliance gates (F-03)

Founder decisions: D-08 (blocked countries, minimum age, where enforced), D-41 (starting country list), D-42 (sanctions/PEP attestation) and D-43 (no IP-country source yet). This is technical enforcement, not a legal conclusion; **counsel confirms the list, the age rule and the screening method** (see `LEGAL_REVIEW.md`).

**Restricted countries.** The list is one constant, [`restricted-jurisdictions.ts`](../../apps/api/src/modules/compliance/domain/restricted-jurisdictions.ts): US, CU, IR, KP, SY, MM, RU and BY. Ukraine is not blocked, because occupied regions share its country code; the Admin KYC page shows a "check the region" warning for it (D-41). Every available country source is checked on its own, so a clean declared country never hides a restricted KYC or IP country. A refusal is `JURISDICTION_RESTRICTED` (HTTP 403) with the generic message "This service is not available for your location."; the response never names the country or the source.

| Gate                                                                                                                                       | Country sources checked                                              | Also checked                                                                       |
| ------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Sign-up (`POST /auth/register`)                                                                                                            | declared country, IP country                                         | —                                                                                  |
| Profile change (`PATCH /me/profile`)                                                                                                       | the new country                                                      | —                                                                                  |
| Purchase and payment (`POST /billing/subscriptions`, `POST /billing/funded-activations`, `POST /billing/subscriptions/:id/renewals`, `POST /billing/obligations/:id/payments`) | profile, the user's latest KYC submission, IP country                | —                                                                                  |
| KYC approval                                                                                                                               | submission country, profile country                                  | age from the decrypted date of birth, recorded screening                           |
| Payout request (funded and prize)                                                                                                          | profile, latest KYC submission, approved-case submission, IP country | age; the case must have a submission (`COMPLIANCE_KYC_EVIDENCE_MISSING` otherwise) |
| Payout release (APPROVE, MARK_PROCESSING, PAID)                                                                                            | profile, latest KYC submission, approved-case submission             | age, then sanctions/PEP screening                                                  |

KYC timing is unchanged (D-08): KYC is still required before funding and payout, not before purchase. Rejecting or cancelling a payout is never blocked by these gates.

**IP country (D-43).** There is no source yet: [`GeoIpResolver`](../../apps/api/src/modules/compliance/domain/geo-ip-resolver.ts) is wired to an implementation that answers "unknown", and a gate uses the IP country only when a resolver returns one. A source (for example the Cloudflare `CF-IPCountry` header or a GeoIP database) is a new implementation of that interface; no gate changes.

**Minimum age.** 18, from the KYC date of birth, evaluated server-side on UTC calendar dates ([`minimum-age.ts`](../../apps/api/src/modules/compliance/domain/minimum-age.ts)); someone born on 29 February reaches 18 on 1 March in a year without a 29 February. A submission with an invalid or future date of birth is `KYC_DATE_OF_BIRTH_INVALID` (400); under 18 is `KYC_UNDER_MINIMUM_AGE` (403). Approval and payout re-read the date from the encrypted submission, so a row inserted by another path is still caught.

**Sanctions and PEP screening (D-17, D-42).** The founder approves and rejects KYC, so screening is a recorded manual attestation. Approving a case requires `screening: { outcome: "NO_MATCH", listsChecked, reasonCodes }` where a no-match covers the PEP list and at least one sanctions list (`SANCTIONS_OFAC`, `_UN`, `_EU`, `_UK`, `_OTHER`); any other outcome (`SANCTIONS_MATCH`, `PEP_MATCH`, `POSSIBLE_MATCH`) is recorded but blocks approval (`SANCTIONS_APPROVAL_BLOCKED`). Rows go to the append-only `kyc_screening_attestations` table: codes only, no names or free text. A result for an already approved case (older approvals, or a later match) is added with `POST /admin/kyc/:caseId/screening` (`KYC_REVIEW`, audited `KYC_SCREENING_RECORD`). Payout release asks a [`SanctionsScreener`](../../apps/api/src/modules/compliance/infrastructure/sanctions-screener.ts), chosen by `SANCTIONS_SCREENING_ADAPTER`:

- `manual` (default in staging and production): the latest attestation of the approved case must be `NO_MATCH` (`SANCTIONS_SCREENING_REQUIRED` without one, `SANCTIONS_MATCH_RECORDED` after a match). **Approved cases that predate this change have no attestation, so their payouts stay blocked until an admin records one**; no backfill is written, because that would fabricate a screening.
- `stub` (default in local and test): passes there and fails closed everywhere else (`SANCTIONS_SCREENING_NOT_CONFIGURED`, with an admin-facing message saying payout approval is blocked).

A vendor (ComplyAdvantage, Sumsub, ...) is a further implementation of the same interface.

**Tests.** `payout-compliance-gates.integration.test.ts` and the prize-payout suite (request and release), `compliance-gates.integration.test.ts` (sign-up and checkout), `drizzle-kyc-service.compliance.integration.test.ts` and `kyc-api.schemas.test.ts` (age, attestation, flags), `auth-persistence.integration.test.ts` (register), `rolling-billing-http.integration.test.ts` and `billing-payment-http.integration.test.ts` (the earlier `billing-http.integration.test.ts` was removed with the legacy billing controller), the Admin `kyc-screening-route.test.tsx` and the domain unit tests next to the code.

## Sources, configuration and validation

Read [KYC policy](../../apps/api/src/modules/compliance/domain/kyc-policy.ts), [controllers](../../apps/api/src/modules/compliance/presentation/), [persistence](../../apps/api/src/modules/compliance/infrastructure/drizzle-kyc-service.ts), and [schema](../../packages/database/src/schema/compliance/).

Configure `KYC_DATA_ENCRYPTION_KEY_BASE64` and `KYC_PRIVATE_STORAGE_ROOT` through approved private runtime handling. KYC policy/controller/PostgreSQL tests exist; no real identity upload, storage mount, retention/deletion process or compliance assessment was performed in DOCS-001.

Related: [policy documents](policy-documents.md), [data protection](../09-security/data-protection.md), [authorization](authorization.md), [funded rules](../01-product/funded-rules.md).
