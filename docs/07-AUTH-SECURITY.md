07 — Authentication & Security

Applications: apps/web, apps/admin, apps/support, apps/api
Authentication model: Short-lived JWT access tokens + rotating server-tracked refresh sessions
Authorization model: Server-side RBAC + ownership + current business-state checks
Session authority: PostgreSQL durable session state, Redis accelerated revocation/rate-limit state
Password hashing: Argon2id preferred
Admin security: Separate identity surface + mandatory TOTP 2FA + critical-action re-authentication
Primary goal: Strong authentication, rapid revocation, bounded credential lifetime, abuse resistance, least privilege, fraud-observable sessions, and auditable privileged actions.

1. Security Principles

PropFirm V2 authentication must follow:

Short-lived credentials
Server-side revocation
Least privilege
Separate security surfaces
No trust in frontend authorization
No long-lived bearer tokens in localStorage
Rate-limit every abuse-sensitive endpoint
Fail safely
Audit privileged actions
Preserve security evidence

Authentication proves identity.

Authorization determines whether that identity may perform a specific action.

Neither is a substitute for business-state validation.

2. Identity Surfaces

Three separate authentication surfaces exist:

TRADER
SUPER_ADMIN
SUPPORT_AGENT

They may share low-level security libraries, but must not share authorization assumptions, signing keys, cookie names, session namespaces or frontend routes.

3. Surface Separation

Recommended conceptual separation:

Trader
/apps/web
/api/v1/auth/*

SUPER_ADMIN
/apps/admin
/api/v1/admin/auth/*

Support
/apps/support
/api/v1/support/auth/*

Exact route shape follows 06-API-CONTRACTS.md.

4. Separate JWT Trust Domains

Use separate JWT signing configuration per security surface.

Conceptually:

Trader JWT Key
Admin JWT Key
Support JWT Key

A Trader token must never be accepted by an Admin guard.

An Admin token must never be accepted as a Trader token merely because both contain a valid signature.

5. JWT Authentication Model

Use JWT for:

short-lived authenticated access credential

Do not use one long-lived JWT as the entire session system.

Recommended flow:

Login
→ create durable server session
→ issue short-lived Access JWT
→ issue rotating Refresh Credential
→ browser stores both in Secure HttpOnly cookies
→ Access JWT authenticates API requests
→ server validates session/revocation state
→ refresh rotates credential and issues new Access JWT

6. Why JWT + Server Sessions

Pure stateless JWT alone makes immediate revocation difficult.

PropFirm V2 requires:

logout one session
logout all sessions
password-change revocation
suspension revocation
admin emergency revocation
active-session limits
device/session visibility

Therefore:

JWT
+
server-tracked session

is intentional.

7. Access JWT Lifetime

Recommended launch defaults:

Trader Access JWT: 10 minutes
Support Access JWT: 10 minutes
Admin Access JWT: 5 minutes

These are security configuration defaults, not business rules.

They may be adjusted after security/performance testing.

Do not make access JWTs multi-day credentials.

8. Refresh Session Lifetime

Recommended launch defaults:

Trader:
absolute session lifetime = 7 days

Support:
absolute session lifetime = 12 hours

SUPER_ADMIN:
absolute session lifetime = 8 hours
idle timeout = 15 minutes

Admin session policy should remain stricter than trader policy.

Exact values should be centrally configurable within approved security limits.

9. Access JWT Storage

Browser access JWT must be stored in:

Secure
HttpOnly
host-scoped cookie

Do not store access JWT in:

localStorage
sessionStorage
IndexedDB
frontend Zustand/Redux persistence

10. Refresh Credential Storage

Refresh credential also uses:

Secure
HttpOnly
host-scoped cookie

It must never be readable by normal frontend JavaScript.

11. Recommended Cookie Names

Conceptual examples:

__Host-pf-trader-access
__Host-pf-trader-refresh

__Host-pf-admin-access
__Host-pf-admin-refresh

__Host-pf-support-access
__Host-pf-support-refresh

Exact names are implementation details.

Using __Host- style cookies is preferred when deployment topology permits.

12. Cookie Requirements

Authentication cookies:

Secure = true in production
HttpOnly = true
Path = /
Domain omitted where __Host- is used
SameSite = Strict where deployment allows

If a deployment topology requires another SameSite mode, the change must be deliberate and paired with appropriate CSRF controls.

13. Do Not Put Sensitive Identity Data in JWT

JWT payload must remain minimal.

Do not place:

password hashes
KYC data
full address
wallets
fraud relationships
secret provider data

inside tokens.

JWT payload is signed, not automatically confidential.

14. Required JWT Claims

Access JWT should include standard claims such as:

iss
aud
sub
iat
exp
jti

and minimal application claims such as:

sid
surface
role
tokenVersion

where appropriate.

15. JWT sub

sub identifies the authenticated security principal.

Examples:

Trader user ID
Admin identity ID
Support-agent identity ID

Use internal opaque IDs, not public display IDs, as security subjects.

16. JWT sid

sid identifies the server-tracked session.

Every authenticated request can therefore be traced to:

principal
+
session

17. JWT aud

Audience must be validated.

Conceptual values:

propfirm-trader-api
propfirm-admin-api
propfirm-support-api

Do not accept a token issued for one audience on another surface.

18. JWT iss

Issuer must be explicit and validated.

Example conceptual issuer:

propfirm-v2-auth

or separate issuers per surface.

Do not accept arbitrary issuer values.

19. JWT jti

Each Access JWT should contain a unique token identifier.

jti supports:

security logging
incident tracing
replay investigation
targeted denylisting if ever required

Do not use jti as the only session identifier.

20. JWT Algorithm

Use an explicit algorithm allowlist.

Preferred production direction:

asymmetric signing
EdDSA / ES256

or another explicitly reviewed modern algorithm supported by the chosen JWT library/runtime.

If symmetric signing is used inside one trusted boundary, secrets must be high-entropy, rotated and separately managed per security surface.

Never allow:

alg = none
algorithm confusion
client-selected algorithm

21. JWT Library

Use a maintained JWT implementation with explicit verification options.

Preferred Node direction:

jose

or an equally reviewed library.

Verification must explicitly check:

signature
algorithm
issuer
audience
expiration
not-before where used
required claims

22. JWT Key IDs

Signed JWTs should support:

kid

for key rotation.

Verifier resolves only trusted configured keys.

Never fetch arbitrary key URLs from token-controlled headers.

23. JWT Key Rotation

Support:

current signing key
previous verification key(s)

during controlled rotation.

Process:

create new key
→ deploy verification support
→ begin signing with new kid
→ wait for old access JWTs to expire
→ retire old key

Because Access JWTs are short-lived, rotation is simpler.

24. JWT Secrets / Private Keys

Never commit signing material to Git.

Production secrets belong in managed secret storage where practical.

Separate:

local
test
staging
production

keys.

25. Refresh Credential Design

Preferred refresh credential:

opaque random secret

rather than a long-lived bearer JWT.

Example conceptual cookie value:

sessionId.randomSecret

Only a cryptographic hash of the secret is stored server-side.

JWT remains the access credential.

26. Refresh Secret Generation

Use a cryptographically secure random generator.

Recommended entropy:

>= 256 bits

Do not use:

UUID alone as secret
Math.random()
timestamp
user ID

27. Refresh Secret Storage

Store only:

refreshSecretHash

not raw refresh secret.

Hashing may use a fast cryptographic hash/HMAC appropriate for high-entropy random tokens.

The raw token is shown only to the browser cookie.

28. Refresh Rotation

Every successful refresh:

validate current refresh credential
→ atomically invalidate current token
→ generate new refresh secret
→ store new hash
→ increment rotation
→ issue new access JWT
→ issue new refresh cookie

Old refresh credential must no longer be valid.

29. Refresh Reuse Detection

If an immediately previous refresh credential is presented by a request that began after its
committed rotation:

treat as possible token theft
→ revoke affected session/token family
→ create security event
→ require login again

Do not simply issue another token.

PostgreSQL captures attempt start before row-lock contention and persists the consumed generation's
rotation time. A previous credential from a request that began before or at that rotation is a stale
concurrent loser and must reject without family revocation or a compromise event. Credentials that
match neither current nor immediate previous evidence also reject without revocation.

30. Refresh Transaction

Refresh rotation must be atomic.

Two simultaneous uses of the same refresh credential cannot both succeed.

Capture PostgreSQL attempt time before the session row lock, then use row locking and bounded
previous-generation evidence. Do not use process-local clocks, grace windows, or in-memory locks to
order refresh attempts across instances.

31. Session Table

Conceptual durable session fields:

id
principal_id
surface
device_id
refresh_token_hash
refresh_family_id
rotation_counter
created_at
last_active_at
last_refresh_at
expires_at
idle_expires_at where applicable
revoked_at
revoke_reason
created_ip
last_ip
user_agent
token_version

Exact schema belongs to 05-DATABASE-DESIGN.md.

32. PostgreSQL Session Authority

PostgreSQL is the durable source of truth for:

session existence
revocation
expiration
token version
security history

Redis may accelerate lookups but is not the sole authority.

33. Redis Session Cache

Redis may cache:

session active/revoked
principal token version
suspension/security state
rate-limit counters

with short TTLs.

A cache miss falls back to PostgreSQL.

34. Redis Failure

Authentication must not silently bypass revocation checks because Redis is unavailable.

Preferred behavior:

Redis unavailable
→ controlled PostgreSQL fallback
→ rate-limit fallback/degraded protection
→ alert

For highly sensitive admin authentication/rate limiting, fail closed if the system cannot safely enforce protection.

35. Token Version

Each principal may maintain a global:

tokenVersion

or equivalent credential generation.

Access JWT contains the current version.

On events such as:

logout all
password reset/change
account suspension
credential compromise
admin forced revocation

increment version and revoke affected sessions.

36. Single-Session Logout

Single logout:

revoke session sid
clear browser cookies

Other sessions remain active.

37. Logout All

increment principal credential/token version
revoke all active sessions
clear current cookies

This provides a fast killswitch.

38. Password Change

After successful password change:

invalidate existing sessions

Recommended default:

revoke all sessions
→ require fresh login

If current-session preservation is later desired, it must be a deliberate security decision.

39. Account Suspension

Suspension:

mark principal suspended
revoke all sessions
increment token version
block new login
block trading
block payout requests
retain history

40. Account Reactivation

Reactivation does not restore old sessions.

Trader must authenticate again.

41. Access Request Validation

For each protected request:

read access cookie
→ verify JWT signature/claims
→ validate surface/audience
→ locate session sid
→ validate session active
→ validate token version
→ validate principal not suspended/disabled
→ attach authenticated principal
→ continue authorization

42. Access JWT Expired

Expired access JWT may be renewed only through valid refresh flow.

Do not automatically trust expired JWT because refresh cookie exists.

43. Refresh Endpoint

Refresh endpoint:

POST /auth/refresh

or surface-specific equivalent.

Requirements:

refresh cookie required
CSRF/origin protection
session active
refresh secret hash match
rotation atomic
rate limited
security logging on anomaly

44. No Silent Infinite Sessions

Refresh may extend short-term activity but cannot exceed absolute session expiration.

When absolute expiration reached:

login required

45. Trader Registration

Collect:

first name
last name
email
country
password
password confirmation
Terms acceptance
Privacy acceptance
Risk Disclosure acceptance
optional marketing consent

No KYC at registration.

46. Email Normalization

Maintain a deterministic normalized email for identity lookup/uniqueness.

Do not allow duplicate accounts differing only by accidental casing/whitespace according to the platform's chosen normalization policy.

Preserve original display form where useful.

47. Registration Validation

Validate:

field lengths
email syntax
country input
password policy
consent requirements

Validation does not replace rate limiting.

48. Password Policy

Recommended launch security baseline:

minimum 12 characters
maximum bounded length, e.g. 128 characters
no mandatory arbitrary character-class composition
allow password managers/paste

Exact minimum/maximum are security configuration and may be reviewed.

Block clearly compromised/common passwords if a safe local/provider-independent mechanism is later added.

49. Password Hashing

Use:

Argon2id

preferred.

Requirements:

unique salt
modern tuned parameters
server-side parameters centrally configured
password never logged
hash never exposed to clients

50. Argon2 Parameter Review

Parameters should be benchmarked on the production API class.

Target a deliberately expensive but operationally sustainable login hash cost.

Do not copy random internet parameters without testing.

51. Password Comparison

Use the password-hash library's safe verify API.

Do not implement custom string comparison.

52. Login Flow — Trader

POST login
→ validate request
→ apply layered rate limits
→ lookup normalized identity
→ verify password
→ check suspension/access status
→ check session limit
→ create durable session
→ issue Access JWT
→ issue rotating Refresh Credential
→ log successful security event

53. Generic Login Errors

Failed login should normally return one generic response such as:

Invalid email or password.

Do not reveal:

email exists
password wrong
account has 2FA

before authentication permits that information.

54. Login Timing

Avoid obvious timing differences between:

unknown account
known account with wrong password

Use a safe dummy hash verification path where appropriate.

55. Failed Login Evidence

Record safely:

normalized/hashed identity reference where appropriate
IP
device/client ID if available
user-agent
timestamp
reason category internally
rate-limit state

Do not expose internal reason to attacker.

56. Device ID

Browser cannot provide trustworthy immutable hardware CID.

Generate an application device/client identifier.

Treat as:

security/fraud signal

not proof of identity.

57. Device ID Storage

Recommended browser storage may use a first-party cookie or approved local identifier.

Do not place authentication authority in device ID.

Deleting browser storage may legitimately create a new device ID.

58. Active Session Limit

Maximum active Trader sessions/devices is admin-configurable.

Recommended default behavior when limit exceeded:

reject new session
→ tell trader to revoke an existing session

Do not silently evict another session by default.

59. Session Limit Race

Two simultaneous logins must not bypass the maximum active-session count.

Use transactional/session-count-safe logic.

60. Trader Security Page

Show:

current session
device/user-agent
IP
approximate location if safely derived
login/creation time
last active
session state
logout session
logout all

61. Approximate Location

IP-derived location must be labeled:

Approximate

Never present it as precise physical location.

62. Last Active

Do not write session last_active_at to PostgreSQL on every API request.

Use throttled/coalesced updates.

Example:

update at most every several minutes per active session

Exact interval is operational configuration.

63. IP Logging

Log security-relevant IP for:

registration
login success
login failure
refresh anomalies
password reset
email verification
session creation
sensitive account changes
payout request
admin actions
support authentication

Use PostgreSQL inet where appropriate.

64. Trusted Proxy Handling

Trust only known reverse proxies/load balancers.

Never blindly accept:

X-Forwarded-For
X-Real-IP

from arbitrary internet clients.

Configure trusted proxy hops explicitly.

65. Suspicious Login Signals

Signals may include:

new device
unusual IP
rapid location change
repeated failed logins
abnormal session creation
known account-link signals
refresh-token reuse

66. Suspicious Login Product Rule

Current locked behavior:

log / flag / risk-signal

Do not automatically:

ban
force OTP

solely because activity is unusual.

Deterministic credential compromise events such as confirmed refresh-token reuse may still revoke the affected compromised session for security.

67. Security Event Retention

Detailed security-log retention is admin-configurable.

Retention cleanup must not delete separately required:

financial audit
admin audit
trading history
compliance records

68. Email Verification

Verification token should be:

cryptographically random
single-use
expiring

Store:

hash(token)

not plaintext token.

69. Email Verification Is Not JWT

Do not use an ordinary Access JWT as an email-verification token.

Single-use random token is simpler to revoke and consume safely.

70. Verification Flow

registration
→ create hashed verification token
→ send email
→ user submits token
→ validate hash + expiry + unused state
→ mark email verified
→ consume/invalidate token
→ security/account event

71. Verification Token Rotation

Resend should invalidate or clearly supersede prior tokens according to chosen token model.

Avoid unlimited simultaneously-valid verification links.

72. Forgot Password

Public response should be generic.

Example:

If an account exists for that email, reset instructions will be sent.

This avoids account enumeration.

73. Password Reset Token

Use:

cryptographically random
single-use
short-lived
hashed at rest

Do not use a normal Access JWT.

74. Password Reset Success

On successful reset:

update Argon2id password hash
consume reset token
increment tokenVersion
revoke all sessions
log security event
send security notification

75. Password Reset Failure

Invalid/expired token:

generic safe error

Do not reveal internal token state beyond useful user recovery.

76. SUPER_ADMIN Authentication

Separate route:

/admin/login

Mandatory:

password
+
TOTP 2FA

No admin session becomes fully authenticated after password alone.

77. Admin Password Step

admin login request
→ admin-specific rate limits
→ verify identity/password
→ verify account enabled
→ create short-lived pre-auth challenge

Do not issue normal Admin Access JWT yet.

78. Admin Pre-Auth Challenge

A short-lived restricted token may be a purpose-bound JWT.

Claims:

sub
purpose = ADMIN_2FA
jti
iat
exp
aud = admin-2fa

Recommended lifetime:

5 minutes

It must not authorize normal admin APIs.

79. Pre-Auth Replay Protection

Store/track challenge nonce or jti as needed so completed/expired challenges cannot be reused.

80. TOTP

Use standards-compatible TOTP.

Recommended:

6 digits
30-second period
small clock-drift window

Exact implementation must use a reviewed TOTP library.

81. Admin TOTP Secret

TOTP secret is highly sensitive.

Store encrypted at rest using application/managed encryption appropriate to the environment.

Never log it.

82. TOTP Verification Attempts

Rate-limit by:

admin identity/challenge
+
IP

Do not allow unlimited code guessing.

83. TOTP Enrollment

First-time admin enrollment:

password-authenticated setup challenge
→ generate secret
→ show QR/secret once
→ require valid TOTP confirmation
→ persist encrypted secret
→ generate recovery codes
→ complete enrollment

84. TOTP Setup Token

Any enrollment-only JWT must have:

purpose = ADMIN_2FA_ENROLLMENT
short expiry
restricted audience
single workflow scope

It must not authorize payout/system/admin actions.

85. Recovery Codes

Support one-time recovery codes.

Requirements:

high entropy
shown once
stored hashed
single-use
individually revocable/consumable
regeneration invalidates old unused set

86. Recovery Code Use

Using a recovery code:

consume code atomically
create security event
notify admin through approved channel

87. Admin Session Creation

Only after:

password verified
AND
TOTP/recovery code verified

create durable Admin session and issue Admin Access JWT + Refresh Credential.

88. Admin Session Security

Admin session should have:

short Access JWT
short idle timeout
absolute expiration
active-session visibility
logout all
IP/device logs
critical-action re-auth

89. Admin Session Limit

Recommended launch default:

very small, e.g. 2 active sessions

but exact limit is security configuration.

Do not silently allow unlimited admin sessions.

90. Admin Critical Re-Authentication

Require fresh:

password
+
TOTP

for actions including:

Emergency close all positions
Global trading disable
Critical platform-mode changes
Large/material balance adjustments
Payout provider-send/paid confirmation
Certificate revocation (requires fresh Admin password + fresh TOTP)
Sensitive security configuration
Provider credential changes
Session/security administration

Certificate Security Actions:
- Certificate Regenerate: Requires reason and audit logging. Does NOT require fresh password/TOTP re-authentication.
- Certificate Revoke: Requires explicit reason, confirmation, fresh Admin password, fresh TOTP, and audit logging.

TrustedDevice Feature Status:
- FUTURE — NOT IMPLEMENTED AT LAUNCH.
- Do NOT create launch TrustedDevice DB table, API endpoints, or frontend management screens.

91. Re-Auth Proof

Successful critical re-auth may issue a short-lived server-tracked proof.

Conceptually:

reauthenticated_at
reauth_scope

Recommended validity:

5 minutes

Exact value configurable.

92. Re-Auth Is Scope-Bounded

A re-auth performed for one critical action must not automatically authorize every unrelated privileged action forever.

93. Support Authentication

Support has separate login/session/JWT surface.

Support Agent cannot obtain Admin privileges through:

frontend route changes
changing JWT role client-side
calling admin endpoint directly

Server guards enforce permissions.

94. Support JWT

Support Access JWT:

separate audience
separate signing key
surface = SUPPORT
role = SUPPORT_AGENT

Admin API rejects it.

Trader API does not treat it as trader identity.

95. Authorization Pipeline

Every protected action validates:

Authenticated identity
→ surface
→ role/permission
→ resource ownership/scope
→ current business state
→ action-specific security requirement

96. Frontend Is Not Authorization

Hiding a button does not secure the action.

Every privileged API endpoint must enforce authorization server-side.

97. Ownership

Trader access must verify resource belongs to authenticated trader.

Examples:

account
trade
payout
KYC case
certificate
support ticket

Never trust userId sent by client.

98. Admin Authorization

Launch admin model:

SUPER_ADMIN

No hidden additional admin roles.

Support remains separate.

Future admin roles require RBAC/product documentation changes.

99. JWT Role Claims Are Not Sufficient Alone

Even when JWT contains:

role = SUPER_ADMIN

server must still validate:

session active
admin identity enabled
token version current

100. CSRF Threat Model

Because browser authentication uses cookies, state-changing requests require CSRF protection.

HttpOnly does not prevent CSRF.

101. CSRF Controls

For browser state-changing requests use layered controls:

SameSite cookie policy
Origin validation
CSRF token/header
content-type restrictions where useful

102. CSRF Token

Recommended:

server-generated token associated with session

or reviewed double-submit design.

Frontend sends it in a custom header.

Attacker-controlled cross-origin form should not be able to provide that header.

103. CSRF Scope

Require CSRF on state-changing browser routes such as:

POST
PUT
PATCH
DELETE

where cookie authentication is accepted.

Do not blindly exempt sensitive endpoints.

104. Refresh CSRF

Refresh endpoint is state-changing because it rotates credentials.

Protect it with:

SameSite
Origin
CSRF mechanism

105. CORS

Use explicit per-environment allowlists.

Never use:

Access-Control-Allow-Origin: *

with credentialed private APIs.

106. CORS Credentials

If cookies cross frontend/API origins:

Access-Control-Allow-Credentials: true

only for explicitly allowed origins.

Do not reflect arbitrary Origin values.

107. Development CORS

Local development origins are explicit.

Example conceptually:

http://localhost:3000
http://localhost:3001
http://localhost:3002

Production allowlist must not include broad localhost/wildcards.

108. Rate Limiting Architecture

Rate limits protect:

credentials
account enumeration surfaces
expensive endpoints
financial actions
admin actions
spam surfaces
connection handshakes

Use layered keys rather than IP-only limits.

109. Rate-Limit Store

Use Redis for distributed rate-limit counters.

Preferred algorithms:

token bucket
sliding window
GCRA

Avoid fixed-window behavior that allows large boundary bursts unless explicitly controlled.

110. Rate-Limit Keys

Possible dimensions:

IP
principal ID
normalized identity hash
session ID
device ID
resource/account ID
endpoint group

Use the smallest privacy-safe combination appropriate to the abuse case.

111. Identifier Privacy in Rate Limits

Do not store raw emails unnecessarily as Redis keys.

Use:

HMAC(normalizedEmail)

or an equivalent opaque stable key.

112. Rate-Limit Response

On exceeded limit:

HTTP 429
Retry-After
stable error code

Response must not reveal whether a user/account exists.

113. Rate-Limit Headers

Where safe, provide standard rate-limit headers for authenticated non-sensitive APIs.

For public credential endpoints, avoid giving attackers unnecessary precision if it weakens protection.

114. Rate Limits Are Not Business Rules

Rate limits are security/operations configuration.

They may be tuned without changing Challenge/Funded trading business rules.

All default values below are launch security defaults and must be centrally configurable.

115. Global Public API Limit

Recommended baseline:

120 requests / minute / IP

with stricter endpoint-specific limits overriding it.

Do not apply this global limit blindly to market-data streaming connections.

116. Registration Rate Limit

Recommended:

5 registration attempts / hour / IP
3 successful registration creations / day / normalized identity

plus generic abuse detection.

Do not permanently block shared NATs.

117. Trader Login Rate Limits

Recommended layered defaults:

20 login attempts / 15 minutes / IP
10 login attempts / 15 minutes / normalized identity
5 consecutive failures
→ progressive delay

Successful login may reset/reduce relevant failure counters without erasing security history.

118. Admin Login Rate Limits

Stricter:

10 password attempts / 15 minutes / IP
5 password attempts / 15 minutes / admin identity

Escalating failures may temporarily throttle more aggressively.

Do not permanently lock the admin account solely from remote password failures because that enables denial-of-service attacks.

119. Support Login Rate Limits

Recommended:

15 attempts / 15 minutes / IP
8 attempts / 15 minutes / support identity

120. TOTP Rate Limits

Recommended:

5 code attempts / 5 minutes / challenge
10 attempts / 15 minutes / IP

After challenge limit:

invalidate pre-auth challenge
→ require password step again

121. Refresh Rate Limit

Normal clients should refresh infrequently.

Recommended:

30 refresh requests / 10 minutes / session
60 / 10 minutes / IP

Refresh-reuse detection remains separate and stronger than rate limiting.

122. Email Verification Resend Limit

Recommended:

3 resends / 15 minutes / identity
10 / hour / IP

Include resend cooldown in UI.

123. Forgot Password Rate Limit

Recommended:

3 requests / 15 minutes / identity
10 / hour / IP

Always return generic response.

124. Password Reset Submission Limit

Recommended:

5 attempts / hour / reset token/session context
10 / hour / IP

Invalid token attempts may be logged.

125. Logout Rate Limit

Logout should not be aggressively limited.

A user must be able to terminate a session.

Apply only broad abuse protection if required.

126. Session-Management Rate Limit

Recommended:

30 reads/actions / minute / authenticated principal

Revocation actions should remain usable during security incidents.

127. Payout Request Rate Limit

Business rules already allow only one active payout request per account.

Add abuse protection such as:

5 submission attempts / 15 minutes / user
5 / 15 minutes / funded account

A rate limit must not replace the database one-active-payout invariant.

128. Payout Password Re-Auth Limit

Recommended:

5 password failures / 15 minutes / user

with progressive delay/security event.

Do not expose payout eligibility through unauthenticated endpoints.

129. Coupon Validation Rate Limit

Recommended:

30 validations / minute / authenticated user or IP

Use stricter limits for anonymous checkout if abuse appears.

130. Affiliate Code Check Rate Limit

Recommended:

30 checks / minute / principal or IP

Availability checks must still use database uniqueness.

131. Support Message Rate Limit

Recommended:

30 messages / minute / user
60 / minute / IP

Attachments use separate upload limits.

132. File Upload Rate Limit

Recommended:

10 upload initiations / 10 minutes / user

with total size/content-type limits.

KYC workflow may apply its own bounded submission rules.

133. Realtime Handshake Rate Limit

Recommended:

20 connection attempts / minute / IP
10 connection attempts / minute / session

Reconnect backoff should prevent reconnect storms.

134. Admin Sensitive Action Rate Limit

Even authenticated SUPER_ADMIN endpoints should have abuse limits.

Examples:

balance adjustment
payout provider send
platform mode
emergency actions
security changes

Use low bounded limits appropriate to the action, plus idempotency and re-authentication.

Rate limiting is not the main safety mechanism for these actions.

135. Trading Command Limits

Do not reuse generic login/API rate limits as Trading Engine business restrictions.

Any trading command abuse throttle must be designed with 09-TRADING-ENGINE.md and must not silently create a new trading rule.

No arbitrary max-trades-per-minute business rule is introduced by this document.

136. Rate-Limit Failure Mode

If Redis rate-limit state is unavailable:

public auth endpoints
→ fail closed or use conservative gateway/local fallback

critical admin auth/actions
→ fail closed if protection cannot be guaranteed

ordinary authenticated reads
→ may use bounded fallback according to operational policy

Never silently disable all rate limits.

137. Edge / Gateway Rate Limiting

Nginx/cloud edge may add coarse protection.

Application-level rate limits remain necessary because the app understands:

principal
session
resource
identity hash
action type

138. Brute Force Protection

Use:

layered rate limits
progressive delay
temporary throttling
security events

Avoid permanent attacker-triggerable account lockout.

139. Progressive Delay

After repeated password failures, increase response delay within bounded limits.

Example conceptual progression:

normal
→ 1s
→ 2s
→ 4s

Exact tuning is security configuration.

Do not create unbounded worker/thread blocking.

140. Credential Stuffing Signals

Track:

many identities from one IP/device
many failures across accounts
high failure-to-success ratio
known compromised-session patterns

Create fraud/security signals where useful.

Do not auto-ban solely from correlation.

141. Account Enumeration Protection

Protect:

login
forgot password
verification resend
registration conflict
affiliate/user lookup

from revealing unnecessary account existence information.

142. CAPTCHA

CAPTCHA is not required as a launch dependency.

It may be introduced later behind an abuse threshold if attacks justify it.

Do not make authentication depend on a paid external CAPTCHA provider by default.

143. Realtime Authentication

Socket handshake authenticates the current session/JWT.

Validate:

JWT
session sid
token version
surface
principal state

144. Realtime Token Expiry

Long-lived sockets must not remain authenticated forever after Access JWT expiry/revocation.

Design must support:

periodic session validity check
token refresh/re-auth handshake
server disconnect on revoked/suspended session

145. Realtime Room Authorization

Client cannot arbitrarily join:

account:<any-id>
user:<other-id>
admin
support:<other-ticket>

Server resolves allowed rooms from authenticated identity and permissions.

146. Realtime Revocation

On:

logout
logout all
suspension
admin session revoke

disconnect matching authenticated sockets promptly.

147. Trading Command Authentication

Every trading command reaches the Engine with trusted upstream context:

authenticated principal
session ID
account authorization
clientCommandId
correlation ID

Engine still validates account state/ownership contract.

148. Internal API Security

Internal service calls between API/Engine/Worker must not trust public network location alone.

Use:

private network
service authentication
TLS where supported
typed internal contract

as deployment architecture requires.

149. API Input Validation

Use Zod/contracts at boundaries.

Validate:

IDs
enums
strings
lengths
dates
decimal strings
pagination
sorting/filter allowlists
wallet confirmation fields
uploads

Validation is not authorization.

150. SQL Injection

Use:

Drizzle
parameterized pg/raw SQL

Never concatenate untrusted input into SQL.

151. XSS

React escapes text by default.

Do not bypass escaping without sanitization.

For rich support/admin content:

sanitize
prefer structured Markdown/plain text

152. Content Security Policy

Use a restrictive CSP.

Avoid:

unsafe-inline
unsafe-eval

unless a reviewed dependency makes a narrowly-scoped exception unavoidable.

153. Security Headers

Recommended production headers:

Content-Security-Policy
Strict-Transport-Security
X-Content-Type-Options: nosniff
Referrer-Policy
Permissions-Policy
frame-ancestors

Use CSP frame-ancestors for clickjacking defense.

154. TLS

All production browser/API traffic uses HTTPS/TLS.

Do not issue Secure auth cookies over plain HTTP in production.

155. HSTS

Enable HSTS after production HTTPS routing is verified.

Use includeSubDomains/preload only after deployment review.

156. File Upload Security

For KYC/support files:

content-type allowlist
size limit
safe generated object key
no executable handling
private object storage
authorized temporary access
malware scanning where practical

Do not trust filename extension alone.

157. KYC Security

KYC data:

private by default
least privilege
encrypted at rest through provider
audited access
signed/authorized object access

Support receives only required context.

158. KYC URL Security

Never expose permanent public object URLs.

Use short-lived authorized access or server-streamed retrieval.

159. Wallet Data

Payout wallet is a sensitive financial identifier.

Store:

normalized address
raw/encrypted representation as needed
stable hash for duplicate-wallet correlation

Do not expose linked-user information to unrelated traders/support.

160. Payout Destination Immutability

After payout request submission:

asset
network
wallet

are immutable.

Security/Admin UI cannot silently edit them.

Wrong destination follows reject/cancel/new-request workflow.

161. Fraud Intelligence

Signals may include:

shared IP
shared device
shared payout wallet
duplicate KYC identity
suspicious login
linked accounts
affiliate/self-referral patterns
allocation patterns
refresh-token anomalies

162. Fraud Decision Rule

signal
→ case/flag
→ SUPER_ADMIN review

Do not auto-ban solely from:

shared IP
shared device
shared wallet
duplicate-like metadata

163. Self-Referral

Affiliate self-referral is allowed under current product rules.

Security/fraud tooling must not automatically classify self-referral itself as prohibited fraud.

It may still analyze other suspicious payment/account patterns.

164. Shared Wallet

Same payout wallet across unrelated users:

create/update fraud signal

Do not automatically reject payout from this signal alone.

165. Country Restrictions

Default:

allow

Admin denylist applies according to product/compliance rules.

Do not hardcode geopolitical lists into source code.

166. Production Age Gate

Before production:

18+ requirement
legal review
Terms
Privacy
Risk Disclosure
country availability review

Technical implementation does not substitute for legal/compliance approval.

167. Security Audit Events

Audit privileged/security actions such as:

admin login
admin failed/2FA anomaly
2FA enrollment/reset
recovery-code use
admin session revocation
support account creation/disable
account suspension/reactivation
balance adjustment
payout decision
platform mode
emergency control
provider settings
security retention changes
auth key/security configuration changes

168. Authentication Security Events

Security-event stream should include:

REGISTER_SUCCESS
LOGIN_SUCCESS
LOGIN_FAILURE
LOGIN_RATE_LIMITED
REFRESH_SUCCESS
REFRESH_REUSE_DETECTED
SESSION_REVOKED
LOGOUT_ALL
PASSWORD_RESET_REQUEST
PASSWORD_RESET_SUCCESS
EMAIL_VERIFIED
SUSPICIOUS_LOGIN_FLAGGED
ADMIN_2FA_SUCCESS
ADMIN_2FA_FAILURE
ADMIN_REAUTH_SUCCESS
ADMIN_REAUTH_FAILURE

Exact enum can differ.

169. Audit vs Security Log

Security logs and immutable admin audit are related but not identical.

Security log
→ authentication/security telemetry

Audit
→ privileged business/security actions

Retention rules may differ.

170. Logging Redaction

Never log:

passwords
password hashes
Access JWT
Refresh Credential
cookies
CSRF token
TOTP secret
recovery code
API keys
DB credentials
full KYC documents
provider secrets

171. JWT Logging

If token tracing is needed, log:

jti
sid
sub
kid
surface

not raw JWT string.

172. Email/IP/Wallet Logging

Use only in controlled:

security
audit
fraud
reconciliation

contexts.

Do not casually log sensitive identifiers at DEBUG/INFO everywhere.

173. Secret Management

Never commit:

JWT private keys/secrets
refresh-token HMAC keys
encryption keys
DB credentials
Redis credentials
crypto provider credentials
email/API keys
storage credentials
MT5 credentials
calendar provider keys

174. Environment Isolation

Separate secrets for:

local
test
staging
production

Never use production auth keys in test/CI.

175. Secret Rotation

Have documented rotation process for:

JWT signing keys
refresh HMAC/pepper where used
TOTP encryption key
provider secrets
DB credentials

Rotation should not require unsafe manual database edits.

176. Backup Security

PostgreSQL backups/PITR contain sensitive auth/session/security data.

Require:

encryption
restricted IAM
retention
restore testing

177. Data Deletion

User deletion request:

disable/deactivate identity
revoke sessions
anonymize/delete PII where legally appropriate
retain required financial/trading/audit/compliance history

Do not cascade-delete financial history.

178. Session Data Retention

Expired/revoked sessions may be retained for a configured security period.

Sensitive refresh hashes should not remain indefinitely without purpose.

Security history retention is distinct from live-session storage.

179. Dependency Security

CI should include:

lockfile
reviewed updates
vulnerability scanning where practical
no arbitrary unreviewed production postinstall scripts

Authentication dependencies receive higher review priority.

180. Auth Error Codes

Use stable internal/API codes such as:

AUTH_REQUIRED
AUTH_INVALID
AUTH_EXPIRED
SESSION_REVOKED
SESSION_LIMIT_REACHED
CSRF_INVALID
RATE_LIMITED
ADMIN_2FA_REQUIRED
ADMIN_REAUTH_REQUIRED
ACCOUNT_SUSPENDED

Exact names belong in API Contracts.

181. Auth Error Privacy

Public messages must not reveal unnecessary security details.

Internal logs can preserve the precise reason.

182. Session Creation Transaction

Recommended:

validate credentials
→ lock/check active-session count
→ create session
→ update security metadata
→ commit
→ issue cookies

Do not issue a session cookie for a DB session creation that failed.

183. Cookie Issuance Failure

If response cannot safely issue credentials:

do not leave an unintended active session where avoidable

Cleanup/reconciliation path should exist.

184. Refresh Concurrency Test

Two parallel refresh calls with same token:

exactly one succeeds
second is stale and rejects without revocation

the winner's returned refresh credential remains usable

a new request using the consumed credential after commit is replay and revokes only that family

No two valid refresh children from one parent token.

185. Logout Race Test

Concurrent:

API request
logout
refresh

must not permit a new valid session generation after the session has been revoked.

186. Suspension Race Test

Concurrent:

trading request
suspension
refresh

must converge to:

session revoked
trading blocked
payout blocked

according to server state.

187. Admin Re-Auth Race

A re-auth proof cannot be reused beyond its allowed scope/time.

Critical action validates proof at execution time, not only when UI opens the dialog.

188. Authentication Test Categories

Required:

unit
integration
security
concurrency
rate-limit
cookie/CSRF
JWT
session-revocation
2FA
recovery

189. JWT Tests

Must cover:

valid signature
expired token
wrong issuer
wrong audience
wrong surface
wrong algorithm
unknown kid
tampered payload
revoked sid
stale tokenVersion
disabled principal

190. Cookie Tests

Validate production configuration:

Secure
HttpOnly
SameSite
Path
host/domain scope

Ensure Trader/Admin/Support cookies cannot collide.

191. Refresh Tests

valid refresh
rotation
reuse detection
expired session
revoked session
wrong secret
parallel refresh
logout then refresh
password reset then refresh
suspension then refresh

192. Registration Tests

valid registration
duplicate normalized email
invalid input
required consents
marketing optional
rate limit
transaction race on duplicate identity

193. Login Tests

correct password
wrong password
unknown identity
generic error
session limit
suspended account
rate limit
progressive delay
trusted proxy IP

194. Password Reset Tests

generic forgot response
valid reset token
expired token
used token
parallel token use
session revocation
tokenVersion increment
rate limit

195. Admin 2FA Tests

password success does not create full session
valid TOTP
invalid TOTP
expired pre-auth
replayed pre-auth
TOTP rate limit
recovery code
recovery code reuse
mandatory 2FA

196. Authorization Tests

Must include horizontal/vertical privilege failures:

Trader A → Trader B account
Trader → Admin API
Support → Admin financial action
Support → unrelated KYC secret
Admin token → wrong audience endpoint
Unauthenticated → protected resource

197. CSRF Tests

For cookie-authenticated state-changing endpoints:

valid same-site request
missing CSRF
invalid CSRF
bad Origin
cross-origin form
refresh endpoint
payout request
admin critical action

198. CORS Tests

allowed web origin
allowed admin origin
allowed support origin
unknown origin rejected
credentialed wildcard forbidden
preflight behavior

199. Rate-Limit Tests

For each critical limiter:

under limit
exact limit
over limit
Retry-After
independent identity buckets
independent IP buckets
shared NAT behavior
Redis failure behavior
window/burst behavior

200. Rate-Limit Key Isolation Tests

Ensure:

Trader login counters
Admin login counters
Support login counters

cannot unintentionally share namespaces.

201. Realtime Security Tests

valid socket auth
expired token
revoked session
wrong room ownership
logout disconnect
suspension disconnect
reconnect rate limit

202. Security Header Tests

Automated integration/security tests should assert production header configuration.

203. Logging Redaction Tests

Feed representative sensitive values through:

auth failures
provider errors
validation errors
admin actions

and assert secrets/tokens are absent from logs.

204. Load Tests — Auth

Measure:

normal login load
refresh load
1,000 active sessions
Redis cache behavior
DB fallback
rate-limit performance
logout-all fanout
socket revocation

205. Brute-Force Simulation

Security test:

many passwords against one account
many accounts from one IP
distributed low-rate identity attack
TOTP guessing
verification resend abuse

Verify layered controls.

206. Observability

Metrics:

login success/failure
login latency
password hash latency
refresh success/failure
refresh reuse
active sessions
session revocations
JWT verification failures by safe category
rate-limit hits
admin 2FA failures
CSRF failures
CORS rejects
suspicious-login signals

207. Metric Cardinality

Never use raw:

email
userId
sessionId
IP

as high-cardinality metric labels.

Entity specifics belong in secured logs.

208. Alerts

Alert on unusual conditions such as:

admin brute-force spike
refresh-token reuse
large login-failure spike
rate-limit infrastructure failure
mass session revocation
JWT key/config failure
2FA failure spike
unexpected CSRF failure spike

209. Key-Rotation Incident

If signing key compromised:

stop signing with key
deploy replacement
invalidate affected access JWTs
revoke sessions if compromise scope requires
rotate refresh/session secrets if affected
audit incident

Follow incident runbooks.

210. Compromised Refresh Credential

If refresh reuse detected:

revoke affected session/family
disconnect socket
log security event
notify user/admin as appropriate
require fresh login

211. Compromised Trader Account

Admin security action can:

suspend
revoke all sessions
force password reset flow
preserve trading/financial history

No destructive history deletion.

212. Compromised Admin Account

Immediate:

revoke admin sessions
disable admin identity
rotate/review credentials/2FA
review recent privileged audit
review provider/security changes

High-severity incident.

213. API Gateway / Nginx

Edge should provide:

TLS termination or forwarding
request-size limits
coarse abuse limits
trusted proxy headers
security headers where appropriate

Application still enforces authentication/authorization.

214. Request Size Limits

Set bounded body sizes.

Larger file uploads should use dedicated upload flow/object-storage strategy rather than allowing unlimited API bodies.

215. JSON Depth / Complexity

Reject unreasonable payload complexity where parser/framework controls allow.

Avoid denial-of-service through massive nested JSON.

216. Query Pagination Limits

Admin/trader filter endpoints enforce maximum page size.

Authentication does not protect against expensive authorized queries by itself.

217. Webhook Authentication

External provider webhooks do not use Trader/Admin JWT.

They use provider-specific:

signature/token verification
replay protection
timestamp validation where supported
idempotent event identity

218. Internal Scheduled Jobs

Workers do not impersonate a Trader JWT.

Use internal service identity/context.

Privileged job actions must be attributable to:

SYSTEM

or equivalent audit actor.

219. No Shared Master JWT

Do not create one powerful bearer token that can act as:

Trader
Admin
Support
Worker
Engine

Separate trust domains.

220. Security Configuration

Central typed configuration should include:

JWT issuer/audiences
signing key IDs
Access JWT TTLs
session absolute/idle TTLs
cookie settings
CSRF configuration
rate-limit defaults
password hash parameters
TOTP parameters
trusted proxy configuration
allowed origins
security retention

221. Startup Validation

API must fail startup when critical security configuration is invalid.

Examples:

missing production JWT key
weak/missing secret
credentialed CORS wildcard
production cookie Secure=false
invalid issuer/audience
missing Admin 2FA encryption key

222. Production Security Defaults

Production defaults should be secure without requiring an operator to remember to enable them.

Examples:

Secure cookies on
HttpOnly on
CORS allowlist required
CSRF enabled
Admin 2FA mandatory
Rate limiting enabled
Security logging enabled

223. Local Development

Local development may use HTTP and development cookies where necessary.

Do not weaken production config to accommodate local development.

Use environment-specific settings.

224. Staging

Staging should exercise production-equivalent:

JWT
cookies
CSRF
CORS
rate limits
Admin 2FA
session revocation

with non-production secrets.

225. Security Review Gate

Changes to:

JWT claims
signing keys
session model
refresh rotation
password reset
Admin 2FA
rate limiting
CSRF/CORS
authorization guards

require security-focused code review and tests.

226. Authentication Acceptance Criteria

Authentication is acceptable when:

short-lived JWT access tokens are implemented;

Access JWTs are not stored in localStorage;

rotating refresh sessions are server-tracked;

refresh secrets are hashed at rest;

refresh reuse is detected;

sessions are individually revocable;

logout-all works;

password reset revokes sessions;

suspension revokes sessions;

session limits are concurrency-safe.

227. JWT Acceptance Criteria

JWT implementation is acceptable when:

signature verified;

explicit algorithm allowlist used;

issuer checked;

audience checked;

expiration checked;

surface checked;

session sid checked;

token version checked;

signing keys support rotation;

raw JWTs never appear in normal logs.

228. Trader Security Acceptance Criteria

Argon2id preferred;

generic login errors;

email verification single-use/expiring;

password reset single-use/expiring;

active sessions visible;

session/device/IP data visible safely;

configurable active-session maximum;

suspicious logins logged/flagged;

unusual login alone does not auto-ban/force OTP.

229. Admin Security Acceptance Criteria

separate Admin auth surface;

separate Admin JWT signing trust;

mandatory TOTP;

password-only login cannot create full Admin session;

recovery codes supported securely;

Admin sessions have shorter lifetime;

critical actions require fresh password + TOTP;

privileged actions are audited;

admin brute-force limits are stricter than Trader limits.

230. Support Security Acceptance Criteria

separate Support session/JWT surface;

Support token cannot call Admin APIs;

permissions enforced server-side;

sensitive KYC/fraud/admin data remains least privilege.

231. Rate-Limit Acceptance Criteria

Redis-backed distributed limits;

IP + identity/session/resource-aware buckets;

Login, Admin login, TOTP, refresh, reset, resend, payout and realtime handshakes protected;

429 + Retry-After returned appropriately;

shared NAT not permanently blocked because of one user;

Redis failure does not silently disable protection;

rate limits configurable centrally;

rate limits do not replace database invariants/idempotency.

232. CSRF/CORS Acceptance Criteria

cookie-authenticated state changes have CSRF protection;

Refresh endpoint protected;

Origin validation enabled;

explicit CORS allowlist;

credentialed wildcard forbidden;

Trader/Admin/Support origins configured separately where appropriate.

233. Session Revocation Acceptance Criteria

After:

single logout
logout all
password reset
suspension
admin forced revoke
refresh reuse

revoked credentials cannot create a new valid session generation.

Authenticated sockets are disconnected where applicable.

234. Security Logging Acceptance Criteria

IP resolved through trusted proxy config;

device ID treated only as signal;

login failures logged safely;

session events logged;

2FA events logged;

security retention configurable;

passwords/JWTs/refresh/TOTP secrets redacted.

235. Explicit Non-Goals / Do Not Invent

Do not introduce without authoritative approval:

mandatory Trader 2FA
mandatory Support 2FA
automatic suspicious-login OTP
automatic fraud ban from shared IP/device/wallet
social login
OAuth login
passkeys
SMS-only Admin 2FA
biometric authentication
hardware fingerprinting

These may be future features, not launch assumptions.

236. Final Security Rule

Never trade security for apparent JWT simplicity.

PropFirm V2 does not use:

JWT = permanent stateless login

It uses:

Short-lived JWT Access Token
+
Rotating Server-Tracked Refresh Session
+
Immediate Revocation Controls
+
Layered Rate Limits
+
CSRF/CORS Protection
+
Mandatory Admin 2FA
+
Server-Side Authorization

When a credential, session or privileged action is uncertain:

fail safely
preserve evidence
revoke when compromise is confirmed
do not expose secrets
do not guess authorization

Authentication must remain fast enough for normal platform use while being strict enough to protect trading, payouts, KYC data and SUPER_ADMIN controls.

## Days 21–23 implementation status

Trader and Admin now use distinct HS256 signing secrets, audiences, cookie namespaces, session
tables, rate-limit namespaces, surface claims, and authorization checks. PostgreSQL remains session,
revocation, expiry, and token-version authority. Refresh secrets and email/reset tokens are random
256-bit-or-greater values stored only as SHA-256 hashes; passwords use centrally configured
Argon2id. Each refresh transaction captures full-precision PostgreSQL `clock_timestamp()` before it
waits on the authoritative session row lock. CURRENT rotates atomically and persists the same
PostgreSQL clock domain as `previous_refresh_rotated_at`. An immediate-previous match is
STALE_CONCURRENT_PREVIOUS when its attempt began before or at that rotation and rejects without
revocation or replay evidence; it is GENUINE_LATER_REPLAY only when it began afterward, which revokes
only that refresh family and records security evidence. INVALID matches neither retained generation
and rejects without family revocation. The model is shared across API instances through PostgreSQL,
and a new credential is not returned until the rotation transaction commits.

Admin password verification creates only a purpose-bound one-time Redis pre-auth challenge. A full
Admin session is created only after library-backed 6-digit/30-second TOTP or atomic recovery-code
consumption. TOTP secrets use AES-256-GCM encryption at rest. Admin absolute/idle expiry, the small
active-session limit, and short-lived session/scope/token-version-bound Redis reauth proofs fail
closed when security coordination is unavailable. Cookie-authenticated mutations require both an
allowlisted Origin and a double-submit CSRF proof.

Rate counters execute as one Redis Lua operation: new counters are created with expiry, existing
no-TTL counters have expiry repaired before increment, and count plus TTL are returned together.
Sensitive buckets combine route, IP and normalized account/session/pre-auth identity through a
SHA-256 fingerprint; raw email and credential material never appears in Redis key text.

## Day 24 Support authentication status

Support now uses a third pairwise-distinct HS256 signing key and audience, `surface=SUPPORT`,
`role=SUPPORT_AGENT`, Support-only access/refresh/CSRF cookies and the existing durable
`support_sessions` authority. Its access default is 10 minutes and absolute session default is 12
hours. Refresh uses the same PostgreSQL attempt-start, row-lock, current/previous classification and
bounded evidence model as Trader/Admin. Invalid unrelated secrets do not revoke a family; stale
concurrent previous credentials reject without revocation; a genuine later replay revokes only the
affected Support refresh family and records Support security evidence.
