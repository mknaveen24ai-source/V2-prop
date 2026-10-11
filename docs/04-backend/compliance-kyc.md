# Manual KYC implementation

**Status:** manual KYC cases, submissions, review decisions and authorized document access are implemented. This is technical functionality, not certification of regulatory or privacy compliance.

## Workflow

The API exposes trader-owned KYC read/submission routes and separate Admin review routes. Persisted states are REQUIRED, SUBMITTED, UNDER_REVIEW, RESUBMISSION_REQUIRED, APPROVED and REJECTED; no case is displayed as NOT_REQUIRED.

A submission includes identity/contact fields and government ID, selfie and proof of address. Policy requires complete evidence and exactly the expected document kinds. Review requires internal reasons; non-approval results require customer-safe reasons, and resubmission includes correction instructions. Duplicate identity signals are review evidence, not automatic denial.

Approved KYC is checked before universal funded activation and payout eligibility. A browser status display does not grant either action.

## Storage and access

[DrizzleKycService](../../apps/api/src/modules/compliance/infrastructure/drizzle-kyc-service.ts) encrypts selected identity fields with AES-256-GCM. Document files use private filesystem storage, with size, canonical base64 and signature/MIME checks for JPEG/PNG/PDF. These checks are not a deployed antivirus or content-disarm service.

Production requires an absolute private storage root. A relative template root does not establish a production private mount. Files are not asserted to be encrypted at rest by the identity-field cipher; storage encryption and backup/access controls need separate operator evidence.

Document access tokens are hashed, short lived, tied to Admin/session context, and audited by the access workflow. Authorized URLs must never become public marketing assets or general support attachments.

## Sources, configuration and validation

Read [KYC policy](../../apps/api/src/modules/compliance/domain/kyc-policy.ts), [controllers](../../apps/api/src/modules/compliance/presentation/), [persistence](../../apps/api/src/modules/compliance/infrastructure/drizzle-kyc-service.ts), and [schema](../../packages/database/src/schema/compliance/).

Configure `KYC_DATA_ENCRYPTION_KEY_BASE64` and `KYC_PRIVATE_STORAGE_ROOT` through approved private runtime handling. KYC policy/controller/PostgreSQL tests exist; no real identity upload, storage mount, retention/deletion process or compliance assessment was performed in DOCS-001.

Related: [data protection](../09-security/data-protection.md), [authorization](authorization.md), [funded rules](../01-product/funded-rules.md).
