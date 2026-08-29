13 — KYC & Compliance

Launch mode: Manual in-platform KYC
Trigger: Final challenge phase approved
Funded activation: Blocked until KYC APPROVED

1. KYC Flow

NOT_REQUIRED
→ REQUIRED
→ SUBMITTED
→ UNDER_REVIEW
→ APPROVED

Alternatives:

RESUBMISSION_REQUIRED
REJECTED

2. Required Data

Government-issued ID

Selfie

Proof of address

Date of birth

Residential address

Country

Phone

3. Submission Versioning

Each resubmission creates a new immutable submission version.

Do not overwrite prior rejected/requested documents without retaining review history/reference.

4. Storage

KYC files go through StorageProvider.

Database stores:

secure object reference;

metadata;

submission/version;

review status.

No public bucket/object URLs.

5. Access

Trader:

own KYC status/submission.

SUPER_ADMIN:

full review access.

Support:

status only by default;

document access only with explicit permission if later operationally required.

6. Review Screen

Display:

user display ID;

name;

email;

country;

DOB;

phone;

address;

document previews;

prior submissions;

prior reviews;

duplicate identity/fraud signals;

source challenge;

related support/fraud notes where appropriate.

7. Admin Decisions

APPROVE

KYC APPROVED
→ user eligible for funded mode selection/activation

REJECT

Requires reason.

No funded activation.

REQUEST_RESUBMISSION

Requires reason/instructions.

Trader may submit new version.

8. Duplicate Identity

System may detect/flag possible duplicate verified identity across user accounts.

Default:

flag
→ SUPER_ADMIN fraud/KYC review

Do not auto-ban solely from match signal.

9. Identity Matching Signals

May include, subject to privacy/legal review:

government ID document number hash/extracted identifier;

name + DOB;

address;

selfie/provider/manual review result;

phone;

device/IP linkage.

Avoid retaining more raw biometric/ID data than necessary.

10. Fraud Center Link

KYC case can link to fraud case.

Reviewers should see:

signal type;

related user display IDs;

confidence/evidence summary;

prior admin disposition.

Do not expose related identities to trader.

11. Country Policy

Default country access:

allowed

unless admin denylist restricts it.

Before production, legal review determines actual restricted jurisdictions.

KYC country mismatch can raise review signal.

12. Age

Production default requirement:

18+

If DOB indicates under 18:

KYC cannot be approved

subject to final legal policy.

13. Data Protection

KYC is sensitive PII.

Require:

least privilege;

TLS;

encrypted storage;

private object access;

access logs;

secure signed download/view;

no raw docs in logs;

retention policy.

14. Retention

Exact KYC retention duration must be set from legal/compliance requirements before production.

Admin-configurable generic log retention must not automatically delete KYC records if legal retention says otherwise.

15. User Deletion

Deletion/deactivation request does not automatically destroy legally required KYC/compliance history.

Apply:

anonymization/deletion where permitted;

retain required compliance evidence;

record deletion action.

16. Document Validation

Manual review should check:

readable;

not obviously expired where expiration applies;

name/DOB consistency;

document type accepted;

proof of address recency according to later compliance policy;

selfie reasonably matches identity document.

Do not claim automated forensic verification without a provider/tool.

17. Admin Audit

Every review:

case
submission
decision
reason
admin
timestamp

Document access may also be security-audited.

18. Third-Party Future Provider

Keep KycProvider boundary.

Future provider can normalize:

submission
verification result
risk flags
document status

But platform remains responsible for final funded-activation state.

19. AML / Sanctions

Launch documents should include a compliance integration point, but no unsupported automatic sanctions provider is assumed.

Before production:

legal review;

determine AML/sanctions obligations;

select provider/process if required;

update business rules and KYC provider docs.

20. Compliance Non-Claims

Do not market the system as legally compliant in every jurisdiction merely because:

KYC exists;

age gate exists;

country denylist exists.

Legal approval is a production gate.

21. Acceptance Tests

KYC unavailable before final approval;

final approval → REQUIRED;

funded blocked before approval;

resubmission creates new version;

reject reason required;

duplicate identity creates flag only;

unauthorized support cannot access docs;

under-18 production rule blocks approval;

document URLs private;

user deletion does not cascade financial/compliance history.