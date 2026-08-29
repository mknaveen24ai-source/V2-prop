7 — Authentication & Security

Goal: Strong authentication, fraud-observable sessions, least privilege, auditable privileged actions.

1. Identity Surfaces

Three separate authentication surfaces:

Trader
SUPER_ADMIN
Support Agent

They may share secure infrastructure primitives, but must not share authorization assumptions.

2. Password Security

Use a modern password hashing algorithm:

Argon2id preferred

Alternative accepted only after explicit review.

Requirements:

unique per-user salt;

tuned cost parameters;

password never logged;

hash never sent to clients;

password reset invalidates appropriate sessions;

rate-limit password attempts.

3. Registration

Collect:

first name;

last name;

email;

country;

password + confirmation;

Terms acceptance;

Privacy acceptance;

Risk Disclosure acceptance;

optional marketing consent.

KYC is not collected at registration.

4. Email Verification

Unverified email cannot be treated as fully active trader identity.

Verification token:

random;

single-use;

expiring;

stored hashed where appropriate;

invalidated after use.

Do not reveal whether unrelated accounts exist through error wording.

5. Trader Session Model

Recommended:

short-lived access/session credential;

renewable server-tracked session;

session revocation support.

Session stores:

session_id
user_id
device_id
IP
user-agent
created_at
last_active_at
expires_at
revoked_at

6. Device ID

Browsers do not expose a trustworthy hardware CID.

Generate an application device/client identifier.

Use it as one signal only.

Do not claim it is immutable hardware identity.

Security/fraud correlation may combine:

device ID;

IP;

user-agent;

session behavior;

wallet reuse;

KYC signals.

7. Active Session Limit

Maximum active sessions/devices per trader is admin-configurable.

When limit would be exceeded, recommended default:

reject creation of new session

and tell user to log out an existing session, rather than silently evicting a device.

Admin may later configure another policy.

8. Trader Security Page

Show:

current session marker;

device/user-agent summary;

IP address;

approximate location where safely derivable;

login time;

last active;

session creation time;

logout session;

logout all.

Approximate location must be labeled approximate.

9. IP Logging

Log security-relevant IPs for:

login success;

login failure;

registration;

password reset;

email verification;

session creation;

sensitive security changes;

payout request;

high-risk admin actions where applicable.

Use PostgreSQL inet.

Be proxy-aware:

trust only known reverse proxies;

do not blindly accept client-supplied X-Forwarded-For;

resolve real client IP through trusted edge configuration.

10. Security Log Retention

Admin-configurable.

The configured retention must:

be visible to SUPER_ADMIN;

feed cleanup jobs;

preserve separately required audit/financial records;

not delete permanent audit merely because session-log retention elapsed.

11. Suspicious Login

Signals may include:

new device;

unusual IP;

impossible/rapid location changes;

repeated failed logins;

abnormal session creation;

known linked-account signals.

Current product rule:

log/flag suspicious activity;

do not automatically ban or force OTP solely because it is unusual.

A later fraud policy may escalate.

12. SUPER_ADMIN Authentication

Separate route:

/admin/login

Mandatory 2FA.

Recommended:

TOTP

Backup/recovery codes should be supported securely.

No SMS-only mandatory dependency.

13. Admin Session

Admin sessions should be stricter than trader sessions.

Recommended:

shorter inactivity timeout;

absolute expiry;

re-auth for critical actions;

IP/device/security events;

logout-all;

active sessions.

14. Admin Critical Re-Authentication

Require password + 2FA re-verification for actions such as:

emergency close all positions;

global trading disable;

major balance adjustment;

payout provider-send/paid confirmation;

sensitive security changes;

secret/provider credential changes.

Exact re-auth timeout can be configurable.

15. Support Authentication

Separate support login.

Support agent cannot obtain admin session/role through frontend route changes.

Enforce permissions server-side.

16. Session Cookies / Tokens

For browser apps, prefer secure HTTP-only session/refresh storage.

Requirements:

Secure
HttpOnly
SameSite appropriate to deployment

Avoid storing long-lived bearer tokens in localStorage when a safer cookie/session pattern is available.

17. CSRF

If cookie-authenticated state-changing requests are used:

SameSite protections;

CSRF token/origin verification as appropriate;

reject cross-origin state changes.

Exact implementation depends on chosen auth library/session design.

18. CORS

Explicit allowlist.

Do not use:

Access-Control-Allow-Origin: *

with credentialed private APIs.

Allow only known frontend origins per environment.

19. Rate Limiting

Apply to:

login;

registration;

forgot/reset password;

email verification resend;

payout request;

coupon validation abuse;

affiliate code checks;

support message spam;

admin login;

sensitive admin actions;

realtime connection attempts.

Use IP + identity-aware buckets where safe.

Avoid blocking an entire shared NAT permanently due to one user.

20. Brute Force Protection

Use:

rate limits;

incremental delays;

temporary account/IP throttling;

security events.

Never expose whether password vs account existence caused failure.

21. Authorization

Every protected action validates:

authenticated identity
→ role/permission
→ resource ownership
→ current business state

Frontend route visibility is not authorization.

22. Account Suspension

Suspended trader:

cannot log in normally;

existing sessions revoked;

trading disabled;

payout requests blocked;

history retained.

Admin action requires reason + audit.

23. Country Restrictions

Default allow.

Admin denylist checked during:

registration;

relevant account activation;

potentially login/access according to later compliance policy.

Do not hardcode geopolitical lists into code.

24. 18+ Production Gate

Before production launch:

age requirement 18+;

legal review;

Terms/Privacy/Risk Disclosure;

country availability review.

Implementation must not pretend legal advice was completed merely because the toggle exists.

25. KYC Security

KYC data is highly sensitive.

Requirements:

object storage private by default;

signed/authorized access;

no public object URLs;

encryption at rest through provider;

least-privilege IAM;

access auditing;

sensitive fields encrypted/field-protected where appropriate;

support agents receive only needed view.

26. Wallet Data

Payout wallets are sensitive financial identifiers.

Store:

normalized address for payout;

encrypted/raw as required;

stable hash for duplicate-wallet fraud correlation.

Do not expose unrelated users sharing the wallet to trader/support.

27. Fraud Intelligence

Dedicated SUPER_ADMIN Fraud Center.

Signals:

Shared IP
Shared device ID
Shared payout wallet
Duplicate KYC identity
Suspicious login patterns
Linked accounts
Affiliate/self-referral patterns
Account allocation patterns

System may calculate a risk score, but it must also expose underlying signals.

28. Fraud Decision Rule

Correlation is not automatic guilt.

Default:

signals
→ case/flag
→ SUPER_ADMIN review

Do not auto-ban solely from:

shared IP;

shared device;

shared wallet;

duplicate-like metadata.

Admin action requires reason and audit.

29. Shared Wallet Rule

If same payout wallet appears across unrelated user accounts:

→ create/update fraud signal

Payout is not automatically rejected by this signal alone.

30. Audit Security Events

Audit:

admin login;

2FA changes;

admin session revocation;

role/permission changes;

support account creation/disable;

account suspension;

balance adjustments;

payout decisions;

platform modes;

emergency controls;

provider settings;

retention changes.

31. Secret Management

Never commit:

JWT/session secrets;

encryption keys;

DB credentials;

Redis secrets;

crypto-provider secrets;

SMTP/API keys;

storage credentials;

MT5 credentials;

calendar-provider API keys.

Production uses managed secrets where practical.

32. Environment Isolation

Separate:

local
test
staging
production

No production secret in local .env.example.

No test job against production database/provider.

33. Input Validation

Zod/contracts at API boundaries.

Validate:

lengths;

enum values;

decimal formats;

IDs;

wallet string presence/confirmation;

upload type/size;

pagination limits;

sorting/filter allowlists.

Validation is not authorization.

34. Output Encoding

React escapes by default; do not bypass without sanitization.

For rich support/admin content:

sanitize HTML;

prefer plain text/structured markdown rendering;

protect against stored XSS.

35. File Upload Security

For KYC/support files:

allowlist content types;

enforce size;

generate safe object name;

do not trust filename extension;

malware scanning may be added/provider-assisted;

never execute uploads;

private storage;

authorized download.

36. SQL Injection

Use parameterized Drizzle/pg queries.

Raw SQL must use bound parameters.

No string-concatenated user input.

37. SSRF

Provider/webhook/storage URL handling must not fetch arbitrary user-supplied URLs.

Use configured provider hosts.

38. Webhooks

Payment/provider webhook endpoints:

authenticate provider signature/token;

replay/idempotency protection;

validate timestamp where provider supports;

store normalized event identity;

never trust provider-supplied internal user/account IDs without mapping.

39. Realtime Security

Socket handshake authenticates session.

Room join authorization is server-side.

Never permit client:

join("account:any-id")

without ownership/role validation.

Trading command includes:

authenticated identity;

account permission;

client command ID.

40. Logging Redaction

Redact:

passwords;

tokens;

cookies;

2FA secrets;

API keys;

full KYC document contents;

secret provider payload fields.

Wallets/email/IP may be logged only in controlled security/audit contexts, not casual debug logs.

41. Encryption

TLS for all production external traffic.

Internal sensitive provider connections use TLS where supported.

At rest:

managed DB/storage encryption;

application-level field encryption for selected KYC/PII where justified.

Key rotation plan belongs in operations/security.

42. Backup Security

Automated PostgreSQL backups + PITR where supported.

Backups contain sensitive data and require:

restricted IAM;

encryption;

retention policy;

restore testing.

43. Data Deletion

User deletion request:

disable/deactivate identity;

revoke sessions;

anonymize/delete personal data where legally allowed;

preserve required financial/trading/audit/compliance records.

Do not cascade-delete ledger/trade history.

44. Security Headers

Recommended:

Content-Security-Policy;

HSTS;

X-Content-Type-Options;

Referrer-Policy;

frame-ancestors / clickjacking protection;

Permissions-Policy appropriate to features.

45. Dependency Security

CI:

lockfile committed;

dependency updates reviewed;

vulnerability scanning where practical;

no arbitrary unreviewed postinstall scripts in production path.

46. Security Acceptance Criteria

admin 2FA mandatory;

sessions are revocable;

active session limit configurable;

IP/device logs captured safely;

proxy IP resolution trusted;

fraud correlations visible to admin;

shared IP alone cannot auto-ban;

KYC objects private;

payout wallet immutable after submission;

frontend cannot authorize itself;

secrets absent from Git/logs;

critical admin actions re-authenticated/audited.