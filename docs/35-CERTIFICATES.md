35 — Certificates

Project: PropFirm V2
Status: Canonical certificate lifecycle, generation, storage and access specification
Launch Public Verification: Disabled
Certificate Number Format: CERT-00000001
Rendering: @react-pdf/renderer recommended
Storage: StorageProvider
Generation Runtime: apps/worker
Authority: 01-PRODUCT-REQUIREMENTS.md → 04-BUSINESS-RULES.md → this document → implementation

1. Purpose

Certificates are immutable user-facing artifacts generated from already-authoritative durable business outcomes.

A certificate:

does not create business truth
does not cause Challenge pass
does not activate Funded
does not mark payout PAID
does not finalize a Competition

It reflects a durable result that already exists.

2. Launch Certificate Types

CHALLENGE_PASSED
FUNDED_TRADER
PAYOUT
COMPETITION_ACHIEVEMENT

Additional types require Product/Business Rules update.

3. Trigger — Challenge Passed

Generate:

CHALLENGE_PASSED

only after the final Challenge phase is approved by SUPER_ADMIN.

Sequence:

final phase numerically eligible
→ PENDING_ADMIN_REVIEW
→ SUPER_ADMIN APPROVE
→ Challenge PASSED
→ KYC REQUIRED
→ certificate generation job

Do not wait for KYC approval.

Do not generate before Admin approval.

4. Trigger — Funded Trader

Generate:

FUNDED_TRADER

when:

final Challenge approved
+
KYC APPROVED
+
FundedAccount ACTIVE

This is distinct from the Challenge-passed certificate.

5. Trigger — Payout

Generate:

PAYOUT

only when payout reaches durable:

PAID

Do not generate at:

REQUESTED
UNDER_REVIEW
APPROVED
PROCESSING

Certificate failure never rolls back PAID.

6. Trigger — Competition Achievement

Generate:

COMPETITION_ACHIEVEMENT

only after:

Competition FINALIZED
+
eligible REAL participant/entry
+
achievement entitlement finalized

TEST, DEMO, or SIMULATION entries cannot receive a real achievement/prize certificate.

7. Public Verification — Launch Lock

At launch:

NO public certificate verification page
NO public certificate verification API
NO public verification ID/hash
NO QR verification requirement

Future public verification requires explicit Product/API/Security/Privacy review.

8. Certificate Number

Launch format:

CERT-00000001
CERT-00000002
...

Rules:

globally unique;

centrally allocated;

immutable;

non-secret;

separate from internal PK;

no MAX()+1;

zero-padded sequence width starts at 8 digits.

If the sequence exceeds 8 digits, do not truncate; allow natural expansion.

9. Internal ID

Internal certificate identity remains an opaque stable ID.

Recommended:

UUIDv7 or equivalent

Display number is not the internal PK.

10. Certificate State

Recommended lifecycle:

PENDING
→ GENERATING
→ GENERATED

Failure alternatives:

FAILED_RETRYABLE
FAILED_FINAL

Administrative terminal state:

REVOKED

A historical generation is never silently overwritten.

11. Frozen Metadata Snapshot

At first logical issuance, persist a frozen metadata snapshot.

Possible safe fields by certificate type:

user display name
public user/account ID
certificate number
certificate type
source type
source public/display ID
Challenge model
Challenge size
Funded size/mode
payout amount where allowed
competition title/rank/achievement
issue timestamp

Regeneration uses this frozen snapshot.

12. Snapshot Immutability

Later changes to:

profile name
product configuration
Challenge catalog
Funded baseline
Competition title

must not silently alter the historical certificate content.

A legitimate correction requires an explicit audited correction/regeneration workflow.

13. Sensitive Data Prohibition

Do not place on certificates:

email address unless Product explicitly requires
DOB
home address
KYC document details
fraud signals
provider secrets
private wallet data
auth/session data

Payout certificate must not expose provider TXID to Trader.

14. Artifact Format

Launch artifact:

PDF

Recommended rendering technology:

@react-pdf/renderer

Rendering is internal application infrastructure.

There is no CertificateProvider.

15. Worker Placement

Recommended:

apps/worker/src/certificates/
├── renderer/
├── templates/
├── jobs/
└── tests/

Do not create packages/templates at launch solely for this capability.

16. Storage

Generated artifacts use:

StorageProvider

Requirements:

private object;

opaque object key;

authorized download;

signed temporary URL or controlled stream;

no public bucket;

storage metadata persisted.

17. Artifact Metadata

Persist:

storage_object_ref
mime_type
file_size_bytes
checksum_sha256
template_version
generation_version

Checksum is integrity evidence, not a public verification mechanism.

18. Database Model

Recommended certificates:

id
certificate_number
user_id
certificate_type
source_type
source_id
metadata_snapshot jsonb
status
storage_object_ref
mime_type
file_size_bytes
checksum_sha256
template_version
generation_version
created_at
generated_at
failed_at
revoked_at
revocation_reason
updated_at

Recommended constraints:

certificate_number unique;

one logical issuance identity per certificate source/type/user;

generation version unique within logical certificate lineage;

source/user ownership valid.

19. Logical Idempotency Key

Recommended:

certificateType
+
sourceType
+
sourceId
+
userId

Duplicate triggering event produces one logical certificate.

20. Generation Flow

authoritative outcome committed
→ outbox/domain event
→ certificate logical row/claim
→ worker job
→ load frozen snapshot
→ render PDF
→ checksum
→ StorageProvider upload
→ mark GENERATED
→ notification

21. Failure Isolation

If rendering/storage fails:

Challenge stays PASSED
Funded stays ACTIVE
Payout stays PAID
Competition stays FINALIZED

Retry only the certificate work.

22. Regeneration

SUPER_ADMIN may regenerate.

Requirements:

reason required
explicit action
idempotent request
uses frozen snapshot
increments generation_version
creates new artifact
preserves old generation evidence
audit required

Fresh Re-Authentication

Regeneration does not require fresh password + TOTP at launch.

Normal authenticated SUPER_ADMIN authorization still applies.

23. Revocation

SUPER_ADMIN may revoke.

Requirements:

reason required
explicit confirmation
audit required
revoked_at
revocation_reason

Fresh Re-Authentication — Locked

Revocation requires:

fresh Admin password
+
valid TOTP

according to 07-AUTH-SECURITY.md.

24. Revoked Artifact

After revocation:

do not present revoked generation as active/current;

retain historical evidence;

preserve audit;

do not hard-delete merely because it was revoked.

Whether historical artifact bytes remain downloadable by Admin follows retention/security policy.

25. Trader Access

Trader may:

list own certificates;

read own safe metadata;

download own GENERATED non-revoked certificate.

Trader may not:

regenerate;

revoke;

access another user's certificate.

26. Admin Access

SUPER_ADMIN may:

list/search/filter;

inspect source;

inspect generation status;

inspect failure;

regenerate;

revoke.

Admin cannot directly edit frozen metadata snapshot as a generic field editor.

27. Support Access

Support may see safe:

certificate number;

certificate type;

status;

issue/generation date;

source public reference;

whether download is available to Trader.

Support cannot:

regenerate;

revoke;

edit;

bypass ownership/security;

access sensitive source fields.

28. Trader API

Recommended:

GET /api/v1/certificates
GET /api/v1/certificates/:certificateId
GET /api/v1/certificates/:certificateId/download

Ownership authorization is mandatory.

29. Admin API

Recommended:

GET  /api/v1/admin/certificates
GET  /api/v1/admin/certificates/:certificateId
POST /api/v1/admin/certificates/:certificateId/regenerate
POST /api/v1/admin/certificates/:certificateId/revoke

Use existing canonical Admin prefix if current API differs.

30. Regenerate Request

Recommended:

{
  "reason": "Verified rendering defect"
}

No password/TOTP fields required for regenerate at launch.

31. Revoke Request

Must pass critical Admin re-auth channel defined by Auth Security.

Business request:

{
  "reason": "Certificate issued from an invalidated source outcome"
}

Do not embed raw password/TOTP in long-lived audit payload.

32. Error Codes

Adopt if API contract requires:

CERTIFICATE_NOT_FOUND
CERTIFICATE_NOT_READY
CERTIFICATE_REVOKED
CERTIFICATE_INVALID_STATE
CERTIFICATE_REGENERATION_IN_PROGRESS

Revocation re-auth uses canonical Admin Auth error codes.

33. Notifications

Potential durable events:

certificate.generated
certificate.regenerated
certificate.revoked

User delivery uses 30-NOTIFICATIONS.md.

34. Realtime

Realtime may notify UI of generation status.

Realtime is not durable certificate truth.

Reconnect reloads authoritative API state.

35. Observability

Track:

generation requested;

generated;

retryable failure;

final failure;

render duration;

storage upload duration;

retries;

regenerations;

revocations;

stuck GENERATING.

Avoid high-cardinality IDs as metric labels.

36. Retention — Unresolved

Exact certificate/artifact retention duration is intentionally:

TBD

Until Product/Legal/Compliance defines it:

do not auto-delete production certificate evidence;

do not claim permanent legal retention;

keep storage lifecycle compatible with future policy.

37. Security

Required:

private object storage;

ownership authorization;

opaque object key;

signed URL expiration;

no public verification at launch;

no sensitive metadata leakage;

audit regeneration/revocation;

fresh password + TOTP for revoke.

38. Challenge Tests

Must include:

final target alone does not issue;

PENDING_ADMIN_REVIEW does not issue;

final Admin APPROVE issues one;

duplicate approve/outbox replay does not duplicate.

39. Funded Tests

Must include:

Challenge pass alone does not issue Funded certificate;

KYC APPROVED + Funded ACTIVE issues one;

duplicate activation does not duplicate.

40. Payout Tests

Must include:

APPROVED does not issue;

PROCESSING does not issue;

PAID issues one;

duplicate PAID/provider event does not duplicate;

certificate failure leaves payout PAID.

41. Competition Tests

Must include:

non-finalized competition does not issue;

finalized eligible REAL participant issues;

TEST/DEMO/SIMULATION cannot receive real certificate.

42. Regeneration Tests

Must include:

reason required;

no fresh password/TOTP required;

frozen snapshot reused;

generation version increments;

old generation evidence remains.

43. Revocation Tests

Must include:

reason required;

confirmation required;

fresh password required;

TOTP required;

audit written;

revoked certificate unavailable as active Trader artifact.

44. Authorization Tests

Must include:

Trader cross-user IDOR denied;

Support regeneration denied;

Support revocation denied;

unauthenticated download denied.

45. Launch Acceptance Criteria

Complete when:

certificate format is CERT-00000001;

triggers are authoritative and exactly-once;

public verification remains absent;

frozen snapshot exists;

rendering is Worker-owned;

storage is private;

regenerate is audited and does not require fresh re-auth;

revoke is audited and requires fresh password + TOTP;

retention is explicitly TBD;

API/DB/RBAC/Testing/Notifications docs are synchronized.