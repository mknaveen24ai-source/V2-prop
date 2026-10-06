Current product authority: [P0-002A](P0-002A-BUSINESS-MODEL.md). New purchases have one evaluation; multi-phase examples below concern historical contracts only.

13 — KYC & Compliance

Project: PropFirm V2
Architecture: Permanent manual in-platform KYC
KYC Trigger: Final challenge phase approved OR Competition real cash prize entitlement
Funded Activation: Blocked until KYC = APPROVED
Competition Cash Payout: Blocked until KYC = APPROVED
External KYC Verification Provider: Forbidden unless Product Requirements is explicitly changed
Primary Reviewer: SUPER_ADMIN
Support Access: Status/context only by default; no raw documents
Storage: Private StorageProvider objects + PostgreSQL metadata
Authority: 01-PRODUCT-REQUIREMENTS.md → 04-BUSINESS-RULES.md → this document
Core Rules: KYC-001 through KYC-011

This document defines the product and engineering compliance workflow. It is not legal advice and does not claim the platform is legally compliant in every jurisdiction. Jurisdiction-specific AML, sanctions, privacy, age, retention, identity-verification and licensing obligations require qualified legal/compliance review before production.

1. Purpose

The KYC & Compliance subsystem exists to:

verify identity before Funded activation
verify identity before Competition REAL cash prize payout
collect the minimum required identity evidence
allow secure manual review
support resubmission without destroying history
surface duplicate-identity/fraud signals
protect sensitive documents and PII
create auditable Admin decisions
keep verification permanently inside the authenticated application/domain workflow
avoid unnecessary KYC friction before a trader reaches Funded eligibility

It must not become:

a generic document-storage system
an automatic fraud-ban engine
a hidden sanctions engine
a substitute for legal/compliance review
a reason to expose identity documents to Support

2. Canonical KYC Timing

KYC begins only after:

Final Challenge Phase
→ SUPER_ADMIN APPROVE
→ KYC REQUIRED

or:

Competition finalized
→ REAL cash-prize entitlement
→ KYC REQUIRED

Competition KYC does not create, require or fabricate a Challenge.

Rule:

KYC-001

3. No KYC at Registration

KYC is not required during initial user registration.

Rule:

KYC-002

Registration may collect only the normal account/profile fields defined elsewhere.

Do not block challenge purchase because KYC has not been completed under the current launch model.

4. No KYC Before Final Challenge Approval

A Trader in:

Phase 1
Phase 2
Phase 3
PENDING_ADMIN_REVIEW before final approval
FAILED
EXPIRED

does not automatically enter KYC under the current rules.

5. Funded Activation Gate

Funded activation is blocked until:

KYC = APPROVED

Rule:

KYC-005

No frontend-only bypass.

No Admin UI checkbox that silently skips the rule.

6. Final Challenge Approval Flow

Canonical flow:

Final Challenge Phase PENDING_ADMIN_REVIEW
→ SUPER_ADMIN APPROVE
→ Challenge PASSED
→ KYC REQUIRED
→ Trader submits identity evidence
→ KYC SUBMITTED
→ KYC UNDER_REVIEW
→ APPROVED / REJECTED / RESUBMISSION_REQUIRED

7. Funded Eligibility After Approval

When KYC becomes:

APPROVED

the Trader may proceed into the Funded mode-selection/activation workflow according to Funded rules.

KYC approval itself does not choose:

NON_SCALING
SCALING

and does not activate Funded trading independently of the Funded lifecycle.

8. Canonical KYC States

NOT_REQUIRED
REQUIRED
SUBMITTED
UNDER_REVIEW
RESUBMISSION_REQUIRED
APPROVED
REJECTED

`NOT_REQUIRED` is the derived read-model/domain absence state: no `kyc_cases` row exists. Persisted
`kyc_cases.status` begins at `REQUIRED` and contains only the other six states. These semantics must
remain synchronized with Domain Model, API Contracts and Database Design.

9. NOT_REQUIRED

Used before the Trader reaches final Challenge approval or a Competition REAL cash-prize
entitlement. It is not physically stored on a KYC case.

No KYC submission UI should be required.

10. REQUIRED

Means:

Trader has reached the point where KYC is required
AND
no active completed submission is currently under review

Trader may begin submission.

11. SUBMITTED

Submission package has been successfully created and finalized by the Trader.

It is immutable as a historical submission version.

12. UNDER_REVIEW

A valid submission is queued/claimed for manual SUPER_ADMIN review.

Trader cannot alter the submitted evidence in place.

13. RESUBMISSION_REQUIRED

SUPER_ADMIN has determined that a new submission/version is needed.

Trader sees:

customer-safe reason
required correction
which document/data needs replacement where appropriate

14. APPROVED

Identity review has passed the platform's current KYC process.

Funded gate may now be cleared.

15. REJECTED

Current KYC case is rejected according to the review decision.

No Funded activation.

Rejection requires an Admin reason and audit history.

16. State Transition Rules

Recommended valid transitions:

NOT_REQUIRED
→ REQUIRED

REQUIRED
→ SUBMITTED

SUBMITTED
→ UNDER_REVIEW

UNDER_REVIEW
→ APPROVED
→ REJECTED
→ RESUBMISSION_REQUIRED

RESUBMISSION_REQUIRED
→ SUBMITTED

APPROVED
→ no ordinary Trader transition

REJECTED
→ no automatic transition

If Product later permits reconsideration after REJECTED, define a named Admin workflow first.

17. No Generic Status Mutation

Forbidden:

PATCH /kyc/:id { status: "APPROVED" }

Use named domain actions:

approve
reject
request-resubmission

18. Required KYC Data

Current required data:

Government-issued ID
Selfie
Proof of address
Date of birth
Residential address
Country
Phone

Rule:

KYC-003

19. Government ID

Accepted document classes should be configured/defined by compliance policy.

Possible examples:

Passport
National ID
Driver Licence

Do not assume all document types are legally/operationally accepted in every country.

20. ID Metadata

Where required, capture only necessary metadata such as:

document type
issuing country
document number or normalized protected identifier
expiry date where applicable
date of birth
name

Do not store unnecessary extracted fields merely because OCR tooling can return them.

21. Selfie

Selfie supports identity/liveness/manual visual comparison.

In the permanent manual workflow:

SUPER_ADMIN reviews selfie against identity document

Do not claim automated biometric/liveness verification. The KYC decision remains manual.

22. Proof of Address

Possible document classes may include, subject to compliance policy:

utility bill
bank statement
government correspondence
other approved proof

Exact accepted types and recency window require legal/compliance definition.

23. Proof-of-Address Recency

Do not hardcode:

30 days
60 days
90 days

unless compliance policy formally approves the value.

24. Date of Birth

DOB is sensitive PII.

Store encrypted or otherwise protected according to data-protection design.

25. Residential Address

Store only required structured address components.

Recommended conceptual fields:

addressLine1
addressLine2 optional
city
region/state optional
postalCode
countryCode

Exact schema may vary by country.

26. Country

Use normalized country code such as:

ISO 3166-1 alpha-2

if adopted by platform contracts.

Do not store free-text country names as the only canonical value.

27. Phone

Normalize where possible to:

E.164

or platform-defined canonical form.

Phone is not proof of identity by itself.

28. Data Minimization

Collect only data needed for:

identity verification
eligibility/compliance review
fraud linkage where legally permitted
audit/legal obligations

Avoid unnecessary personal data.

29. Submission Versioning

Every resubmission creates a new immutable KYC submission version.

Rule:

KYC-007

Do not overwrite the old version.

30. Submission Number

Example:

Submission 1
Submission 2
Submission 3

Each submission links to the same KYC case.

31. Submission Contents

Recommended submission snapshot:

Case ID
Submission Number
User ID
Trigger Type
Source Challenge when Trigger Type = CHALLENGE
Profile identity values
DOB
Address
Country
Phone
Government ID document metadata
Selfie document metadata
Proof-of-address metadata
Submitted timestamp
Consent/attestation where required
Schema/version

32. Submission Immutability

After SUBMITTED:

Trader cannot edit fields in-place
Trader cannot replace documents in-place
Admin cannot silently replace documents

Correction occurs through:

RESUBMISSION_REQUIRED
→ new version

33. Draft Submission

The UI may maintain an incomplete draft before final submission.

Draft is not:

SUBMITTED
UNDER_REVIEW

A draft may be replaceable by the Trader.

34. Draft Expiry

Exact draft retention/expiry is operational policy.

Do not invent a permanent duration.

35. Final Submission Validation

Before accepting final submission:

all required fields present
required documents uploaded
uploads passed file/security validation
user owns KYC case
case is in an allowed state
country/age basic checks available

36. Client Validation

Frontend validation improves UX.

Server performs authoritative validation.

37. File Upload Architecture

KYC files go through:

StorageProvider

Database stores:

private object reference
metadata
submission/version
document type
review state

The existing source explicitly requires private object storage rather than public URLs. fileciteturn31file0L58-L69

38. No KYC BLOBs in PostgreSQL

Recommended launch architecture:

Object Storage → binary document
PostgreSQL → metadata/reference

Do not store large raw documents in ordinary database rows unless a future architecture decision requires it.

39. Private Storage

KYC storage must be:

private
non-public
access-controlled
encrypted at rest where supported
TLS in transit

40. No Public Object URL

Forbidden:

https://bucket.example/kyc/user123/passport.jpg

with permanent public access.

41. Signed Access

Document viewing/download should use:

short-lived authorized signed URL
or
authenticated streaming endpoint

42. Signed URL TTL

Use a short operational TTL.

Exact number is security configuration.

Do not expose long-lived links.

43. Access Check Before Signed URL

Before generating a signed URL:

authenticate
authorize
verify KYC document permission
verify case/resource scope
audit if required

44. File Type Allowlist

Recommended accepted formats:

JPEG
PNG
PDF

only if approved by product/security.

Do not accept arbitrary executable/archive types.

45. MIME Validation

Validate:

declared Content-Type
file signature/magic bytes
extension consistency

Do not trust filename extension alone.

46. File Size Limits

Define explicit maximum upload size.

Exact size is infrastructure/product configuration.

Do not allow unbounded uploads.

47. Image/PDF Safety

Uploaded files should not be executed.

Apply safe handling for:

malware scanning if available
content validation
metadata stripping where appropriate
safe preview generation

48. Malware Scan State

If scanning is implemented, document metadata may include:

PENDING
CLEAN
REJECTED
ERROR

Do not allow Admin preview of known malicious content through unsafe renderer.

49. Preview

Admin preview should use a safe viewer.

Never embed untrusted documents into privileged Admin DOM with unsafe scripting.

50. Filename Privacy

Original filename may contain PII.

Do not use original filename as object-storage path.

Use opaque generated object keys.

51. Object Key

Recommended conceptual key:

kyc/<opaque-user-or-case>/<submission>/<document-id>

not:

passport-john-doe-1999.pdf

52. Storage Encryption

Use provider/server-side encryption.

For especially sensitive structured PII, use application/field encryption where defined by Auth/Security/Database Design.

53. Structured PII Protection

Sensitive structured fields include:

DOB
residential address
phone
document identifier

Protect using the project's approved encryption strategy.

54. Document Number

If duplicate matching needs stable comparison:

normalized value
→ cryptographic HMAC/hash for matching

and separately encrypted raw value only if business/legal need requires retaining it.

55. Do Not Plain-Hash Low-Entropy IDs

A simple unsalted hash of predictable document number may be reversible by enumeration.

Use:

keyed HMAC

or approved privacy-preserving strategy.

56. Biometric Data

Selfie may constitute highly sensitive/biometric-related data depending jurisdiction/use.

Do not build facial embeddings or biometric matching database unless legal/security/product requirements explicitly approve it.

57. No Unapproved Face Recognition

Manual selfie comparison does not authorize:

automated face-recognition database
cross-user facial embedding search
biometric profiling

58. Document Validation — Manual Launch

Manual review should check:

readable
not obviously manipulated
accepted document type
name consistency
DOB consistency
expiry where applicable
issuing country
proof-of-address recency per policy
address consistency
selfie reasonably matches identity document

59. No Unsupported Forensic Claim

Do not claim:

document authenticity verified cryptographically
liveness verified
sanctions cleared
AML cleared

unless an actual approved process/provider supports the claim.

60. Admin Review Queue

SUPER_ADMIN KYC queue should support:

Unassigned / Pending Review
Under Review
Resubmission Required
Approved
Rejected
High Risk / Fraud Linked
Oldest First
Recently Submitted

Only `SUPER_ADMIN` may review, so assignment remains within that authority.

61. Review Queue Columns

Recommended:

User
Public User ID
Country
Submitted At
Waiting Time
Submission Number
Trigger Type / Source Challenge when applicable
KYC Status
Duplicate Identity Flag
Fraud Flag
Document Completeness
Age Check

62. Review Queue Filters

Useful filters:

Status
Country
Submission Date
Waiting Time
Submission Number
Has Duplicate Signal
Has Fraud Case
Age Flag
Document Type Missing
Trigger Type / Source Challenge model
Account Size
Prior Resubmission
Prior Rejection

63. Saved Admin Views

Recommended:

New Submissions
Oldest First
Duplicate Identity Review
Resubmissions
High-Risk Review
Approved Today
Rejected Today

Saved views are UI preferences, not compliance state.

64. Admin KYC Detail Layout

Recommended:

Header / Identity Summary
Submission Documents
Structured Identity Data
Validation Checklist
Duplicate/Fraud Signals
Previous Submissions
Review History
Related Challenge
Related Support/Fraud Context
Decision Panel
Audit/Access History

65. Identity Summary

Show:

Public User ID
Name
Email
Country
DOB
Age
Phone
Residential Address
Account Status
Challenge Source

only to authorized Admin.

66. Document Panel

For each document:

Document Type
Preview
Submitted At
File Metadata
Issuing Country where relevant
Expiry where relevant
Validation Status
Reviewer Notes

67. Side-by-Side Review

Useful Admin UX:

Government ID
↔
Selfie

and:

Submitted Address
↔
Proof of Address

68. Previous Submission Comparison

When resubmitted:

previous version
current version
changed fields
changed documents
previous review reason

Do not silently discard the prior version.

69. Review Checklist

A checklist can improve consistency.

Example categories:

Identity Document
Selfie Match
Name
DOB
Age
Address
Proof of Address
Country
Document Expiry
Duplicate Identity Signals
Fraud Signals

Checklist aids review; final decision remains explicit.

70. Checklist Is Not Automatic Approval

Checking all boxes in frontend must not automatically approve unless the server-side review action is executed.

71. Admin Decision — APPROVE

SUPER_ADMIN may:

APPROVE

Rule:

KYC-004

Requires:

current state UNDER_REVIEW
valid complete submission
reason/notes according to policy
audit

72. APPROVE Result

KYC → APPROVED
→ Funded gate becomes eligible to clear
→ notification/outbox

73. Approval Does Not Erase Fraud History

If a fraud signal existed and was reviewed/cleared:

retain signal + disposition history

Do not delete it.

74. Admin Decision — REJECT

SUPER_ADMIN may:

REJECT

Rule:

KYC-004

Reason required.

75. Rejection Result

KYC → REJECTED
Funded activation remains blocked

76. Rejection Reason

Store:

internal reason
customer-safe reason

as separate concepts if needed.

Do not expose internal fraud intelligence to the Trader.

77. Admin Decision — REQUEST_RESUBMISSION

SUPER_ADMIN may:

REQUEST_RESUBMISSION

Rule:

KYC-004

Reason/instructions required.

78. Resubmission Result

KYC → RESUBMISSION_REQUIRED
→ Trader notified
→ Trader submits new version
→ SUBMITTED
→ UNDER_REVIEW

79. Resubmission Scope

Admin may request:

all documents
specific document
specific data field

depending workflow.

The new submission version should still preserve a coherent snapshot.

80. No Document Editing by Admin

SUPER_ADMIN should not:

crop user ID
replace selfie
change DOB to make it match
change address

to force approval.

Request resubmission/correction from Trader.

81. Review Concurrency

At launch one SUPER_ADMIN reduces reviewer races, but API must still protect against:

double-click approve
approve + reject race
stale submission version
duplicate resubmission action

Use:

row lock/version/idempotency

82. Review Version Check

Decision applies to a specific:

KYC Case
+
Submission ID/Version

If a newer submission exists unexpectedly:

reject stale review

83. Audit Every Review

Each decision records:

case
submission
decision
reason
SUPER_ADMIN
timestamp

The existing source requires this review audit trail. fileciteturn31file1L285-L298

84. Document Access Audit

Authorized document access may also record:

actor
document
case
action VIEW/DOWNLOAD
timestamp
reason where required
IP/session

85. No Audit Mutation

KYC review/access audit is append-only under ordinary behavior.

86. Duplicate Identity Rule

Possible duplicate identity:

flag
→ SUPER_ADMIN KYC/Fraud review

Never:

duplicate signal
→ automatic ban

Rule:

KYC-006

The current source explicitly requires review rather than auto-ban. fileciteturn31file0L133-L144

87. Identity Matching Signals

Potential signals, subject to legal/privacy approval:

Government ID identifier HMAC
Name + DOB
Address
Phone
Selfie/manual review result
Provider identity reference
Device/IP linkage

88. Signal Strength

Each signal should indicate:

signal type
confidence/quality where meaningful
source
created at
related users
review status

Do not imply mathematical certainty where none exists.

89. Same Name

Same name alone:

weak signal

not proof.

90. Same DOB

Same DOB alone:

weak signal

not proof.

91. Same Name + DOB

Stronger than either alone, but still not automatic fraud proof.

92. Same Government ID Identifier

A stable normalized exact document identifier may be a strong duplicate signal.

Still route through review; allow for:

data entry error
provider extraction error
legitimate account history edge case

93. Same Address

Shared family/household address can be legitimate.

Flag only as contextual evidence.

94. Same Phone

May be a signal.

Do not auto-ban solely because a phone was reused.

95. Shared Device/IP

KYC review may incorporate platform fraud linkage.

Shared IP/device alone is not proof.

96. Duplicate Identity Case

Recommended workflow:

match detected
→ identity_link_signal
→ Fraud/KYC review
→ compare evidence
→ disposition

97. Duplicate Signal Dispositions

Possible:

OPEN
REVIEWED
DISMISSED
CONFIRMED_RELATION

A confirmed relation still does not automatically mean policy violation unless an explicit rule says so.

98. Fraud Center Link

KYC case may link to Fraud case.

Admin may see:

Signal Type
Related User Public IDs
Evidence Summary
Prior Disposition
Device/IP/Wallet context where authorized

99. Trader Fraud Visibility

Trader must not see:

related user identity
fraud graph
risk score
internal notes
duplicate match target

100. Support Fraud Visibility

Support must not see detailed cross-user fraud graph by default.

They may see:

Administrative review in progress

or similarly minimal operational status if needed.

101. Support KYC Access

Base Support may read:

KYC status
submitted timestamp
resubmission required
customer-safe reason
required document category

102. Support Cannot View Raw Documents

Base SUPPORT_AGENT cannot access:

Government ID image
Selfie
Proof of Address
Raw Document Number
Full Duplicate Identity Evidence

103. Support Cannot Review KYC

Denied:

APPROVE
REJECT
REQUEST_RESUBMISSION

Support can:

explain
collect ticket context
escalate

104. Trader KYC Permissions

TRADER may:

read own KYC status
create own allowed submission
upload own documents
read own customer-safe review outcome
resubmit when required

105. Trader Cannot Read Internal Review Data

No access to:

internal reviewer notes
fraud signals
related users
Admin audit
document matching keys

106. SUPER_ADMIN KYC Permissions

SUPER_ADMIN may:

list/search KYC cases
read case/submission
view private documents
review
approve
reject
request resubmission
read duplicate/fraud context
read review history

subject to security/audit.

107. No Other Admin Roles

There is no:

KYC_ADMIN
COMPLIANCE_OFFICER
RISK_ADMIN

role with KYC review authority.

Only SUPER_ADMIN performs review.

108. Review Authority Lock

Only `SUPER_ADMIN` may approve, reject or request KYC resubmission. `SUPPORT_AGENT` cannot review
KYC and cannot read unrestricted raw KYC documents. Changing reviewer authority requires an
explicit Product/RBAC decision before implementation.

109. Age Policy

Current recommended production requirement:

18+

Rule:

KYC-010

This remains subject to final legal policy.

110. Age Calculation

Use:

DOB
+
authoritative current date

server-side.

Do not accept frontend-computed age.

111. Under-18 Result

Under the current production policy:

under 18
→ KYC cannot be approved

subject to legal finalization.

112. Age Boundary Test

Test:

day before 18th birthday
exact 18th birthday
day after
leap-year DOB
timezone/date boundary

113. Country Policy

Default product policy:

ALLOW

unless Admin/global denylist restricts it.

Actual production availability remains subject to legal review.

114. Global Denylist

A globally restricted country cannot be re-enabled by a KYC case.

115. Country Mismatch

Examples:

Profile Country != ID Issuing Country
Profile Country != Residential Country
Residential Country != Proof-of-Address Country

may create review signals.

They are not automatically fraudulent.

116. Country Update

If KYC reveals a legitimate profile-country correction:

use explicit profile/compliance correction workflow

Do not silently alter history.

117. Legal/Compliance Launch Gate

Before production, qualified review must determine:

eligible jurisdictions
restricted jurisdictions
age requirements
AML obligations
sanctions-screening obligations
identity-verification standard
data-retention requirements
privacy notices/consents
cross-border data-transfer requirements
recordkeeping obligations

118. AML / Sanctions

Current launch documents provide an integration point only.

They do not assume an automatic sanctions/AML provider.

The prior KYC document explicitly says obligations/process/provider must be determined before production. fileciteturn31file1L319-L340

119. No Hidden Sanctions Check

Do not write:

sanctionsStatus = CLEAR

without an actual approved screening process.

120. Future Screening Provider

Possible future interface:

ComplianceScreeningProvider

Must normalize:

screening type
provider reference
result
match confidence
review state
checked at

121. Screening Match

A provider "possible match" should normally become:

REVIEW REQUIRED

unless compliance policy explicitly defines automatic action.

122. PEP / Sanctions / AML Terminology

Do not add these statuses to Trader-facing UI unless a real process exists and legal/compliance approves messaging.

123. Permanent Manual KYC Boundary

KYC verification is permanently owned by the in-platform application/domain workflow. The
`KycProvider` and `ManualKycProvider` concepts are forbidden, as are external KYC SDKs, provider
applicant/session/result fields, provider webhooks, polling, provider reconciliation and provider
secrets. Do not preserve vendor optionality.

124. Storage Boundary

`StorageProvider` is not a KYC verification provider. It stores government-ID, selfie and
proof-of-address files in private object storage. PostgreSQL stores encrypted PII, metadata and
private object references only; never raw bytes, base64, public URLs or signed URLs.

125. Manual Workflow

Trader finalizes a versioned evidence submission
→ application places the case under review
→ `SUPER_ADMIN` reads authorized private evidence
→ one authoritative decision is appended for the exact submission
→ application transaction updates current `kyc_cases` state.

126. Manual Decision Authority

Only `SUPER_ADMIN` may `APPROVE`, `REJECT` or `REQUEST_RESUBMISSION`. The internal review reason is
not returned to the Trader by default. Customer-facing explanations use `customer_safe_reason` and
actionable `required_corrections`.

127. Funded and Competition Authority

Manual KYC approval clears only the relevant eligibility gate. It does not directly create or
activate a Funded account, select a Funded mode or pay a Competition prize.

128. No KYC Verification Webhook

There is no KYC provider webhook, provider event deduplication or provider state mapping. Ordinary
request idempotency, optimistic concurrency, audit and outbox rules still apply to the internal
workflow.

129. Review Race Safety

One finalized submission receives one authoritative review. A resubmission is a new immutable
submission number and receives its own review. The future review transaction locks the case and
rejects stale or duplicate decisions.

130. Internal KYC System or Storage Outage

Preserve approved state, do not fake approval, do not lose finalized submissions, fail private
document access closed, surface temporary unavailability and reconcile database document references
with private object storage after recovery.

131. Data Protection

KYC is sensitive PII.

Required:

least privilege
TLS
private encrypted storage
secure signed access
field protection
access logging
no raw documents in logs
retention policy

Rule:

KYC-008

132. Logging

Never log:

full document number
DOB unnecessarily
full residential address unnecessarily
raw KYC document
selfie bytes
signed document URL
provider secret
biometric template

133. Safe Log Identifiers

Prefer:

kycCaseId
submissionId
documentId
userId/public ID where appropriate
review action
status
correlationId

134. Analytics

KYC operational analytics should use aggregate/low-cardinality data.

Do not expose PII in metrics.

135. KYC Metrics

Recommended:

kyc_cases_required_total
kyc_submissions_total
kyc_under_review
kyc_approved_total
kyc_rejected_total
kyc_resubmission_total
kyc_review_duration_seconds
kyc_queue_oldest_age_seconds
kyc_duplicate_signal_total
kyc_document_access_failures_total
kyc_upload_failures_total

136. Safe Metric Labels

Possible:

status
country group if privacy-approved
document type
decision
submission number bucket

Avoid:

userId
email
phone
document number

137. KYC Admin Dashboard

Useful KPI cards:

Pending Review
Oldest Waiting
Approved Today
Rejected Today
Resubmission Required
Duplicate Identity Flags
Median Review Time

138. KYC Charts

Useful:

Submissions Over Time
Decision Distribution
Review Time Trend
Country Distribution
Resubmission Rate
Duplicate Signal Trend
Document Failure Reasons

139. Chart Drill-Down

Charts should drill to filtered KYC queue where useful.

140. No Compliance Theater

Do not display:

99.9% verified
AML certified
global compliance
fraud-free

without real evidence and approved legal basis.

141. Retention

Exact KYC retention duration is not defined by Product.

Rule:

KYC-009

It must be set from legal/compliance requirements before production.

142. Different Retention Classes

Do not use one generic TTL for:

KYC Documents
KYC Structured PII
Review History
Audit
Fraud Signals
Security Logs
Financial Records

143. Retention Metadata

Recommended:

retentionPolicyVersion
retentionBasis
eligibleDeletionAt
legalHold flag if needed

only after legal policy is defined.

144. Legal Hold

If required in future, legal hold must prevent automatic deletion of affected evidence.

Do not invent it unless legal workflow requires it.

145. User Deletion Request

User deletion/deactivation does not automatically destroy legally required KYC/compliance records.

The existing source explicitly requires retaining required evidence while applying deletion/anonymization where permitted. fileciteturn31file1L258-L266

146. Anonymization

Where legally permitted:

remove unnecessary profile PII
retain required compliance evidence
preserve immutable financial/trading linkage through safe identifiers

147. Cascade Delete Prohibition

Do not configure:

DELETE user
→ cascade KYC

for required compliance history.

148. KYC Case Model

Recommended:

kyc_cases
kyc_submissions
kyc_documents
kyc_reviews

Day 11 creates exactly these four application tables. Identity/fraud signals and general audit
records are outside the Day 11 schema slice. Exact schema is owned by Database Design.

149. kyc_cases

Conceptual fields:

id
userId
triggerType
sourceChallengeId nullable
status
createdAt
submittedAt
reviewedAt
version

Persisted status excludes `NOT_REQUIRED`. The trigger/source CHECK requires CHALLENGE with an exact
Challenge source or COMPETITION with no Challenge source. There is no `UNIQUE(userId)` lifetime
cardinality constraint.

150. kyc_submissions

Conceptual:

id
kycCaseId
submissionNumber
firstNameEncrypted
lastNameEncrypted
dateOfBirthEncrypted
residentialAddressEncrypted
countryCode
phoneEncrypted
submittedAt

All structured identity fields except normalized `countryCode` are opaque encrypted text at the
database boundary. A row represents only a finalized immutable evidence snapshot.

151. kyc_documents

Conceptual:

id
kycSubmissionId
documentType
storageObjectRef
contentType
sizeBytes
checksum
scanStatus
uploadedAt

Document type is exactly `GOVERNMENT_ID`, `SELFIE` or `PROOF_OF_ADDRESS`; size is positive. Multiple
documents of one type are allowed. `scanStatus` remains open nullable text. `storageObjectRef` is a
private reference, never a public/signed URL or raw file payload.

152. kyc_reviews

Append-oriented:

id
kycCaseId
submissionId
adminId
decision
internalReason
customerSafeReason
requiredCorrections
createdAt

`UNIQUE(submissionId)` enforces one authoritative review for an exact submission. History across
later submission versions remains append-oriented. `internalReason` is required and is not exposed
to the Trader by default; `customerSafeReason` is nullable and `requiredCorrections` defaults to an
empty JSON array. The application validates customer-safe reason/correction requirements.

153. Identity-Link Signals

Separate signal storage from KYC decision.

Do not overload:

kyc_status

with fraud linkage details.

154. KYC Review Transaction — Approve

Conceptual:

BEGIN
→ lock KYC case/submission
→ verify UNDER_REVIEW
→ verify submission is current
→ validate required review conditions
→ insert immutable review record
→ transition KYC APPROVED
→ create outbox event
→ COMMIT

Funded activation may happen in a separate idempotent workflow.

155. Reject Transaction

BEGIN
→ lock case
→ verify current submission/state
→ require reason
→ insert review
→ transition REJECTED
→ outbox
→ COMMIT

156. Request-Resubmission Transaction

BEGIN
→ lock case
→ verify current submission/state
→ require instructions/reason
→ insert review
→ transition RESUBMISSION_REQUIRED
→ outbox
→ COMMIT

157. New Submission Transaction

BEGIN
→ lock case
→ verify REQUIRED or RESUBMISSION_REQUIRED
→ allocate next submission number
→ validate uploaded document ownership
→ snapshot identity data
→ create immutable submission
→ transition SUBMITTED
→ outbox
→ COMMIT

158. Queue Transition

Worker/use case may transition:

SUBMITTED
→ UNDER_REVIEW

idempotently.

159. Review Claim

With one SUPER_ADMIN, explicit claim is optional.

If multi-reviewer future design is introduced:

claim ownership
row lock
timeout/release

must be defined.

160. Funded Activation Race

If KYC approval and Funded creation workers race/retry:

one Funded lineage only

Use database uniqueness/idempotency.

161. Approval Retry

Repeated approve request:

must not create duplicate Funded account
duplicate notification
duplicate audit decision

162. Notification Events

KYC events include:

KYC_REQUIRED
KYC_SUBMITTED
KYC_UNDER_REVIEW
KYC_RESUBMISSION_REQUIRED
KYC_APPROVED
KYC_REJECTED

163. KYC Required Notification

After final Challenge approval or Competition REAL cash-prize entitlement:

in-app
email

with deep link to:

/KYC

or canonical Trader KYC route.

164. Submission Confirmation

May notify:

KYC submitted successfully

Do not imply approved.

165. Resubmission Notification

Must include:

customer-safe reason
clear next action

Do not expose internal fraud evidence.

166. Approval Notification

Must be emitted only after:

KYC = APPROVED

167. Rejection Notification

Use approved customer-safe reason.

No raw fraud intelligence.

168. Notification Privacy

Never include:

ID image
document number
selfie
full proof-of-address
duplicate user details
fraud graph

in notification content.

169. Trader KYC Page

Route:

/KYC

should be state-aware.

170. KYC — NOT_REQUIRED UI

Show:

Identity verification will be available after your final challenge approval.

No upload controls.

171. KYC — REQUIRED UI

Show:

Why verification is required
Required information
Required documents
Privacy/security summary
Start Verification

172. KYC Stepper

Recommended:

1. Personal Details
2. Government ID
3. Selfie
4. Proof of Address
5. Review
6. Submit

173. Personal Details Form

Fields:

Legal First Name
Legal Last Name
DOB
Residential Address
Country
Phone

Use accessibility-friendly labels.

174. Government ID Upload

UI displays:

accepted file formats
max size
document quality tips
accepted document types
expiry requirement if applicable

175. Selfie Upload

UI instructions:

clear face
good lighting
no major obstruction

Do not claim "biometric verification" under manual launch.

176. Proof-of-Address Upload

Display only formally approved document/recency requirements.

If recency policy remains TBD, do not invent it.

177. Review Step

Before submit show:

entered personal data
document types uploaded
confirmation checkbox if required
privacy notice link

Do not render sensitive files larger than necessary.

178. Submission Confirmation

After submit:

status = SUBMITTED / UNDER_REVIEW
submitted time
what happens next

No promise of review time unless an actual SLA is configured.

179. UNDER_REVIEW UI

Read-only.

Show:

Under Review
Submitted At
Current Submission Number

No edits.

180. RESUBMISSION_REQUIRED UI

Show:

reason
what must change
previous submission reference
Start Resubmission

181. APPROVED UI

Show:

Verified / Approved
Approval Date
Funded next action

Do not expose reviewer/internal details.

182. REJECTED UI

Show:

Rejected
customer-safe reason
support/contact path if permitted

Do not reveal confidential fraud signals.

183. Upload Progress

Use:

progress
cancel before final submit
retry failed upload

where technically supported.

184. Upload Failure

A failed upload must not mark the KYC submission complete.

185. Partial Upload

Draft may retain successfully uploaded private object refs according to draft policy.

Final submit checks completeness.

186. Duplicate File Upload

If Trader retries same file:

dedupe or create one current draft reference

without duplicate final submission evidence.

187. Browser Refresh

Draft should recover safely where possible.

Do not lose already finalized submission state.

188. Mobile UX

KYC must work on mobile:

camera/photo upload
file picker
responsive previews
clear progress
large touch targets

189. Accessibility

Target:

keyboard access
screen-reader labels
error summaries
focus management
non-color status
accessible upload controls

190. Privacy Copy

UI should explain:

what data is collected
why
how it is protected
who can access it at a high level
retention/privacy policy link

Exact legal wording requires approved Privacy Policy.

191. No Dark Pattern

Do not:

hide why documents are needed
pre-check unrelated marketing consent
bundle marketing consent into KYC requirement

192. API — Read Own KYC

Recommended:

GET /kyc

Returns customer-safe current state.

193. API — Create/Update Draft

Possible:

POST/PATCH /kyc/draft

if draft persistence is implemented.

194. API — Upload Document

Recommended flow:

POST /kyc/uploads

or signed-upload flow defined by API/Storage docs.

Server authorizes KYC case first.

195. API — Submit

POST /kyc/submit

Requires complete current draft/package.

Use idempotency where appropriate.

196. API — Resubmit

May use the same submit endpoint with state validation.

Do not permit arbitrary submission number from client.

197. Trader API Response

Customer-safe fields only:

status
submissionNumber
requiredDocuments
submittedAt
reviewedAt
customerSafeReason
nextAction

198. Admin API — Queue

GET /admin/kyc/cases

with server pagination/filtering.

199. Admin API — Case Detail

GET /admin/kyc/cases/:caseId

SUPER_ADMIN only.

200. Admin API — Document Access

POST /admin/kyc/documents/:documentId/access

or equivalent secure signed-view action.

Do not return permanent public URL.

201. Admin API — Approve

POST /admin/kyc/cases/:caseId/approve

Payload:

submissionId
reason/notes according to policy

202. Admin API — Reject

POST /admin/kyc/cases/:caseId/reject

Requires reason.

203. Admin API — Request Resubmission

POST /admin/kyc/cases/:caseId/request-resubmission

Requires customer-safe instructions.

204. Support API

Permission-safe:

GET /support-agent/context/users/:userId/kyc

or ticket-scoped equivalent.

No raw document URLs.

205. Pagination

Admin queues use cursor pagination.

Stable sort examples:

submittedAt DESC, id DESC
oldest first for queue

206. Search

SUPER_ADMIN KYC search may use:

User Public ID
Name
Email
KYC Case ID
Source Challenge ID
Trigger Type

Do not expose raw document number in broad search by default.

207. Filter State

Admin filters should be URL-shareable where safe.

Do not put sensitive PII in query parameters.

208. Export

Broad raw KYC export is not a launch requirement.

Do not add:

Export all documents
Export all DOB/address/ID numbers

to Admin by default.

209. Future Compliance Export

If legally required later:

explicit permission
audited
encrypted
bounded
purpose-limited

210. Database Access Control

Application DB roles should not give every service unrestricted KYC-table access.

211. Service Access

Typical:

API
→ KYC application workflow

Worker
→ notifications/provider/reconciliation where needed

Engine
→ no raw KYC document access

Trading Engine needs only a funded-eligibility result if at all.

212. Engine KYC Boundary

Trading Engine should not load:

DOB
documents
address
selfie

It only needs account lifecycle state already gated by API/domain.

213. Frontend KYC Boundary

Frontend never receives storage credentials/private provider secrets.

214. Support Boundary

Support gets purpose-built KYC DTO.

Never reuse Admin KYC DTO and hide fields in React.

215. Data Integrity Invariants

Important:

one current KYC case per lifecycle policy, enforced later by a locking application transaction
submission numbers unique per case
submitted version immutable
document belongs to one submission
review references one submission
approval references current submission
Funded activation impossible unless KYC APPROVED
duplicate identity signal does not auto-ban

216. One KYC Case Scope

Current product is user-driven and may be triggered by final Challenge approval or Competition REAL
cash-prize entitlement.

Exact rule for reusing one approved KYC across future funded accounts should be defined by Product/Compliance if not already explicit.

Do not invent automatic lifetime reuse.

217. KYC Expiry/Reverification

Not currently defined.

Do not invent:

annual KYC
document-expiry-triggered re-KYC
payout-triggered re-KYC

without policy.

218. Name Change

Future legal name-change workflow is not defined.

Do not edit approved historical KYC silently.

219. Address Change

Profile address change after KYC does not automatically rewrite approved submission.

If reverification is required, define policy.

220. Lost/Expired ID

No automatic re-KYC policy is currently defined.

Mark as TBD.

221. Reconciliation

KYC reconciliation should verify:

case current status
latest finalized submission
review history
document references
Funded gate state
notification/outbox state
fraud-link consistency

222. Orphaned Documents

Background job may detect private objects not attached to a valid draft/submission.

Deletion must obey draft/retention/legal policy.

223. Missing Object

If DB references a missing KYC object:

raise high-severity integrity issue
do not approve case

224. Approved Case Missing Document

Must trigger compliance/incident review.

Do not silently ignore.

225. Storage Provider Failure

If upload storage unavailable:

submission remains incomplete
show retry
do not mark SUBMITTED

226. Signed-URL Failure

Admin gets safe retry/error.

Do not change KYC decision state.

227. Database Failure During Submit

Transaction rollback.

Already uploaded draft files remain private and can be reconciled/cleaned safely.

228. Notification Failure

KYC state remains committed.

Notification retries asynchronously.

229. Fraud Service Failure

If duplicate-signal computation is unavailable and policy requires it before approval:

hold review
surface degraded dependency

Do not silently mark no match.

If signal is advisory only, policy may allow manual review to proceed.

230. Review Evidence

For every decision preserve:

submission version
document refs
review checklist snapshot if used
signals seen
reason
actor
time

within privacy/retention rules.

231. Review Reason Taxonomy

Possible standardized reason categories:

DOCUMENT_UNREADABLE
DOCUMENT_EXPIRED
DOCUMENT_TYPE_UNSUPPORTED
NAME_MISMATCH
DOB_MISMATCH
ADDRESS_MISMATCH
PROOF_OF_ADDRESS_INVALID
SELFIE_MISMATCH
UNDERAGE
COUNTRY_RESTRICTED
DUPLICATE_IDENTITY_REVIEW
OTHER

Only use categories actually approved by compliance.

232. Customer-Safe Reason Mapping

Internal:

DUPLICATE_IDENTITY_REVIEW

may map to safer Trader-facing wording such as:

Your verification requires additional review. Please contact Support.

Exact wording should be approved.

233. Do Not Lie in Reason Mapping

Customer-safe wording may protect sensitive fraud information.

It must not falsely state a different reason.

234. KYC SLA

No specific KYC review SLA is locked.

Do not promise:

10 minutes
24 hours

unless Admin/Product config introduces an SLA.

235. Queue Aging

Admin may track:

waiting time
oldest submission
median review time

without promising a public SLA.

236. Operational Priority

Potential priority inputs:

oldest waiting
Funded activation blocked
resubmission
fraud/duplicate review
incident

Do not create discriminatory or legally problematic prioritization logic without review.

237. Security Threats

Threat model includes:

IDOR/cross-user access
public object exposure
signed URL leakage
malicious uploads
Admin session compromise
Support over-permission
PII logs
mass export
duplicate-identity data leakage
storage misconfiguration
provider webhook spoofing

238. IDOR Protection

Trader A cannot read:

Trader B KYC status
Trader B documents
Trader B review reason

239. Admin Session Security

Raw document review requires valid:

SUPER_ADMIN
Admin session
mandatory Admin 2FA completed

according to Auth/RBAC.

240. Critical KYC Action Re-Auth

Whether approve/reject requires fresh Admin password+TOTP re-auth is policy-dependent.

Keep synchronized with RBAC/Auth.

Do not invent a separate KYC MFA system.

241. CSRF

Cookie-authenticated state-changing KYC endpoints require normal CSRF/origin protection.

242. Rate Limits

Rate-limit:

upload initialization
submission
resubmission
document access
Admin review actions

with appropriate authenticated limits.

243. Upload Abuse

Enforce:

file-count limit
file-size limit
type allowlist
rate limit

244. Signed URL Leakage

Do not log signed URLs.

Do not put them in analytics.

Do not include them in email.

245. Admin Browser Cache

Sensitive document responses should use restrictive cache headers.

246. Clipboard/Download

Admin document download may be allowed if operationally required.

Preview should be preferred when possible.

Every download may be auditable.

247. Screenshot Reality

Web software cannot reliably prevent an authorized Admin from taking a screenshot.

Do not make false DRM claims.

Use:

least privilege
audit
policy
secure device practices

248. Security Incident

Suspected KYC data exposure follows Incident Runbooks.

Preserve:

access logs
object access history
Admin session evidence
affected records

249. Privacy Incident

Legal/privacy notification obligations vary by jurisdiction and must be handled through approved incident/legal process.

Do not hardcode universal notification deadlines in this spec.

250. Testing — State Machine

Test:

NOT_REQUIRED → REQUIRED
REQUIRED → SUBMITTED
SUBMITTED → UNDER_REVIEW
UNDER_REVIEW → APPROVED
UNDER_REVIEW → REJECTED
UNDER_REVIEW → RESUBMISSION_REQUIRED
RESUBMISSION_REQUIRED → SUBMITTED
invalid transitions rejected

251. Testing — KYC Timing

registration does not require KYC
challenge purchase does not require KYC
Phase 1 unaffected
Phase 2 unaffected
Phase 3 before approval unaffected
final Admin approval → REQUIRED
Funded blocked before APPROVED
Funded allowed after APPROVED

252. Testing — Required Data

Missing each required field/document should block final submit.

253. Testing — Versioning

Submission 1 rejected/resubmission requested
Submission 2 created
Submission 1 unchanged
review history preserved
current submission points to 2

254. Testing — Upload Security

allowed JPEG
allowed PNG
allowed PDF
wrong magic bytes
oversized file
unsupported executable
cross-user object attach
malware result if scanner exists

255. Testing — Private Storage

Verify:

no public bucket
permanent URL unavailable
signed URL short-lived
unauthorized signed URL generation denied

256. Testing — Document Access

Trader own workflow only
Trader other user denied
Support raw doc denied
SUPER_ADMIN allowed
access audit created if enabled

257. Testing — Admin Review

approve current submission
reject reason required
resubmission instructions required
double approve
approve/reject race
stale submission version

258. Testing — Age

under 18
exactly 18
over 18
leap day DOB
invalid future DOB

259. Testing — Country

allowed country
global denylisted country
profile/ID mismatch signal
competition of country fields

260. Testing — Duplicate Identity

same document HMAC
same name only
same DOB only
same name+DOB
shared address
shared phone
shared IP/device
signal created
no auto-ban
Admin review

261. Testing — Support

status visible
customer-safe reason visible
raw documents absent
fraud graph absent
approve endpoint denied
reject endpoint denied

262. Testing — Notifications

KYC_REQUIRED
SUBMITTED
RESUBMISSION_REQUIRED
APPROVED
REJECTED
no raw PII in message
duplicate event deduped

263. Testing — Funded Gate

Parallel:

KYC approval
Funded activation retry

must produce one valid Funded account only.

264. Testing — User Deletion

Verify:

profile anonymization/deactivation
KYC retention follows policy
no accidental cascade
audit preserved

265. Testing — Logs

Scan logs for absence of:

document number
DOB
address
signed URLs
raw document bytes
TOTP/JWT/provider secrets

266. Testing — Retention

Once legal policy exists:

not deleted before eligible date
deletion after eligibility
legal hold if implemented
audit
object + metadata consistency

267. Testing — Provider Future

Mock provider:

approved
rejected
review required
webhook duplicate
invalid signature
outage
timeout
reconciliation

268. Testing — Reconciliation

Deliberately create:

missing document object
orphan object
stale currentSubmissionId
APPROVED with no review record
Funded active while KYC not approved

System must detect.

269. Acceptance Criteria — Product

Complete when:

KYC is not required at registration;

KYC starts only after final Challenge approval or Competition REAL cash-prize entitlement;

required data matches Product Requirements;

Funded activation is impossible before KYC APPROVED;

manual Admin review works;

permanent manual-only KYC contains no external verification provider.

270. Acceptance Criteria — Lifecycle

Complete when:

canonical states are implemented;

invalid transitions fail;

resubmission creates a new immutable version;

old submissions remain historical;

review points to exact submission version.

271. Acceptance Criteria — Security

Complete when:

documents are private;

no public object URLs exist;

structured PII is protected;

signed document access is short-lived/authorized;

Support cannot read raw documents;

secrets/PII are redacted from logs;

cross-user IDOR is tested.

272. Acceptance Criteria — Admin

Complete when SUPER_ADMIN can:

filter/search queue;

review identity data;

preview authorized documents;

compare resubmissions;

inspect duplicate/fraud signals;

APPROVE;

REJECT;

REQUEST_RESUBMISSION;

see review history;

audit decisions.

273. Acceptance Criteria — Trader UX

Complete when Trader can:

see KYC state;

start verification only when REQUIRED;

enter personal details;

upload ID/selfie/proof of address;

review submission;

submit;

see UNDER_REVIEW;

respond to RESUBMISSION_REQUIRED;

see APPROVED/REJECTED customer-safe outcome.

274. Acceptance Criteria — Duplicate Identity

Complete when:

matching signals can be produced;

signals are protected;

duplicate identity routes to review;

no duplicate signal alone auto-bans;

Trader/Support cannot inspect linked identities.

275. Acceptance Criteria — Compliance Integrity

Complete when:

legal/compliance TBDs are explicit;

no universal compliance claim exists;

age/country rules remain subject to final policy;

AML/sanctions are not falsely marked complete;

retention is not invented.

276. Acceptance Criteria — Operations

Complete when:

upload/storage failures are recoverable;

review actions are idempotent;

outbox notifications are async;

reconciliation detects impossible KYC/Funded states;

KYC queue health is observable.

277. Explicit Non-Goals at Launch

Do not introduce without an explicit Product Requirements change:

external KYC verification provider
automated face recognition database
biometric identity graph
automatic sanctions clearance without provider/process
automatic fraud ban from duplicate identity
KYC before challenge purchase
KYC before final challenge approval
Support access to raw KYC documents
public KYC document URLs
mass Admin export of KYC files
generic Admin KYC-row editor

278. Explicit TBD / Legal Decisions

Must be finalized before production where applicable:

exact eligible/restricted jurisdictions
exact legal age requirement by jurisdiction
accepted government ID types by country
proof-of-address accepted types
proof-of-address recency window
KYC retention period
document deletion schedule
AML obligations
sanctions-screening obligations
PEP screening obligations
privacy notice wording
consent/legal basis
cross-border data-transfer requirements
whether approved KYC can be reused across future funded accounts
KYC expiry/reverification policy
name/address change reverification policy
formal rejection appeal/reconsideration policy

279. Compliance Non-Claims

Do not market:

"Fully compliant worldwide"
"AML certified"
"Government verified"
"Fraud proof"
"Biometrically verified"

merely because:

documents are collected
Admin reviewed them
age is checked
country denylist exists

280. AI / Codex Rules

AI coding agents must not infer:

90-day proof-of-address rule
specific sanctions provider
specific KYC retention years
automatic duplicate ban
automatic KYC expiration
mandatory KYC at registration

unless authoritative docs are updated.

281. AI Conflict Rule

If another document says:

KYC before challenge purchase

while Product/Business Rules say final approval:

STOP
report conflict
follow higher-authority source
synchronize docs

Do not silently implement whichever is easier.

282. Final KYC Principle

The canonical permanent manual flow is:

Final Challenge Approved OR Competition REAL cash-prize entitlement
→ KYC REQUIRED
→ Trader Submits
→ Manual SUPER_ADMIN Review
→ APPROVED / REJECTED / RESUBMISSION_REQUIRED

Funded activation requires:

KYC = APPROVED

KYC evidence must be:

private
versioned
least-privilege
auditable
retention-aware

Duplicate identity must be treated as:

signal
→ review

not:

signal
→ automatic guilt

And where legal/compliance obligations are not yet defined:

mark TBD
obtain qualified review
update authoritative documentation
then implement

PropFirm V2 must never replace a missing legal decision with an AI-generated assumption.

## Day 19 manual KYC policy implementation

Pure domain/application policies now expose only named manual lifecycle actions for REQUIRED,
SUBMITTED, UNDER_REVIEW, RESUBMISSION_REQUIRED, APPROVED, and REJECTED. `NOT_REQUIRED` remains a
derived result and is rejected as persisted state. Submission evidence is completeness-checked and
each resubmission creates a new immutable version rather than overwriting history. Internal review
reason and customer-safe reason are distinct, and Trader-facing results omit internal reasoning.
The storage boundary is a private `StorageProvider` port designed for authenticated, scoped,
short-lived, auditable access; no cloud adapter, public permanent URL, biometric automation, provider
SDK, automatic approval, or duplicate-signal auto-rejection is included.

Decision commands validate the nonblank Admin identity, current-state transition, internal reason,
customer-safe reason and action-specific corrections before any persistence mutation. REJECT and
REQUEST_RESUBMISSION require a customer-safe reason; REQUEST_RESUBMISSION also requires at least one
nonblank actionable correction. The immutable review and case transition cross one atomic
persistence boundary, while Trader results keep internal and customer-safe reasoning separate.
