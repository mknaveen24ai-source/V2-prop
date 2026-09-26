21 — Error Handling

Project: PropFirm V2
Status: Canonical error taxonomy, API error contract, retry/failure semantics and UI mapping specification
Primary Goal: Predictable domain errors, safe infrastructure failures, actionable UI messages, explicit uncertainty, and recoverable critical workflows
Shared Contract Location: packages/contracts/errors or equivalent under packages/contracts
Logging: Pino structured logs
Authority: 01-PRODUCT-REQUIREMENTS.md → 04-BUSINESS-RULES.md → specialized domain docs → this error-handling specification → implementation
Related Docs: 06-API-CONTRACTS.md, 07-AUTH-SECURITY.md, 09-TRADING-ENGINE.md, 10-RISK-ENGINE.md, 12-PAYMENTS-PAYOUTS.md, 21-ERROR-HANDLING.md, 22-OBSERVABILITY.md, 25-REALTIME-EVENTS.md, 26-DATA-INTEGRITY.md, 31-PROVIDER-INTEGRATIONS.md

1. Purpose

PropFirm V2 must fail in ways that are:

predictable
typed
safe
actionable
observable
idempotent where required
recoverable
privacy-preserving
consistent across HTTP, Socket.IO, Engine, Worker and Provider boundaries

The system must never require a client or operator to infer a critical outcome from:

a generic 500
a raw database error
a provider SDK string
a timeout alone
a frontend guess
an absent websocket event

2. Core Principle

Every handled failure should answer:

What category is this?
What stable code identifies it?
Was any durable state committed?
Can the caller safely retry?
If retrying, should it use the same operation identity?
Does the user need to change input?
Is reconciliation required?
What safe message should the current surface display?
What request/correlation ID can operators use?

3. Error Layers

Canonical layers:

Validation
Authentication
Authorization
Domain
Application Conflict
Provider
Infrastructure
Unexpected

These describe where the error originates, not necessarily its public HTTP status.

4. Validation Errors

Validation errors mean the request shape/value is invalid before a valid domain operation can proceed.

Examples:

missing field
invalid decimal string
unsupported enum
malformed UUID
invalid cursor
invalid date
invalid order payload

5. Authentication Errors

Authentication errors mean the request cannot establish a valid principal/session.

Examples:

missing auth
invalid access token
expired access token
revoked session
invalid credentials
invalid 2FA

6. Authorization Errors

Authorization errors mean the principal is authenticated but is not allowed to perform the action or access the resource.

Examples:

wrong surface
wrong role
missing Support permission
resource not owned
Admin-only operation

7. Domain Errors

Domain errors represent valid requests that violate business state/rules.

Examples:

account locked
insufficient margin
position limit reached
Challenge not active
payout not eligible
KYC not approved

8. Application Conflicts

Application conflicts occur when a request conflicts with current state or concurrent mutation.

Examples:

resource version conflict
idempotency key reused with different payload
already reviewed
active payout already exists
ticket already claimed

9. Provider Errors

Provider errors are normalized at adapter boundary.

Raw vendor-specific errors must not leak through domain/API.

10. Infrastructure Errors

Examples:

PostgreSQL unavailable
Redis unavailable
queue unavailable
object storage unavailable
internal service transport unavailable

11. Unexpected Errors

Unexpected error means:

the application did not have a recognized safe error mapping

It must be:

logged
correlated
sanitized externally

and investigated.

12. Do Not Expose Internals

Never send to Trader/Support/Admin clients:

SQL
constraint names
table names
stack traces
filesystem paths
internal hostnames
provider tokens
provider raw secrets
JWT content
private keys
Redis keys
KYC document contents
unrelated user data

13. Canonical Public Error Envelope

{
  "error": {
    "code": "OPEN_POSITION_LIMIT_REACHED",
    "message": "Open-position limit reached.",
    "details": {
      "limit": 10
    }
  },
  "meta": {
    "requestId": "req_..."
  }
}

14. Error Envelope Fields

Required:

error.code
error.message
meta.requestId

Optional:

error.details
meta.correlationId

Only expose correlationId where API contract permits.

15. error.code

Stable machine-readable identifier.

Rules:

UPPER_SNAKE_CASE
semantic
domain-owned
versioned through contract
not translated

16. error.message

Human-readable safe default.

Do not make clients parse message text.

17. error.details

Optional safe structured context.

Examples:

limit
currentCount
maximumOpenPositions
requiredMinimum
eligibleAmount
currentStatus
retryAfterSeconds
field errors
expectedVersion

18. meta.requestId

Always present for API error response when possible.

Used for:

Support investigation
Admin diagnostics
log correlation
incident analysis

19. Error Contract Is Shared

Canonical error code types/schemas live under:

packages/contracts

Recommended:

packages/contracts/errors/

20. No Duplicated Error Enums

Do not independently define:

web error codes
API error codes
Engine error codes
Admin error codes
Support error codes

for the same public contract.

21. Internal Error vs Public Error

An internal error type may be richer than public DTO.

Example:

ProviderTimeout {
  provider,
  operation,
  retryable,
  safeToRepeat,
  providerOperationId,
  cause
}

maps externally to a stable safe code.

22. Recommended Internal Error Base

Conceptual:

interface AppError {
  code: ErrorCode;
  category: ErrorCategory;
  message: string;
  details?: Record<string, unknown>;
  retryability: Retryability;
  commitState: CommitState;
  httpStatus?: number;
  cause?: unknown;
}

Exact implementation may use classes or discriminated unions.

23. Error Categories

Recommended internal enum:

VALIDATION
AUTHENTICATION
AUTHORIZATION
DOMAIN
CONFLICT
PROVIDER
INFRASTRUCTURE
UNEXPECTED

24. Retryability

Recommended internal classification:

NOT_RETRYABLE
RETRY_SAME_OPERATION
RETRY_AFTER
RECONCILE_FIRST
UNKNOWN

25. NOT_RETRYABLE

Caller must change input/state before retry.

Examples:

INVALID_ORDER
INSUFFICIENT_MARGIN
PAYOUT_MINIMUM_NOT_MET
KYC_SUBMISSION_INCOMPLETE

26. RETRY_SAME_OPERATION

Retry may be safe only with the same durable/client operation identity.

Examples:

transient DB transport error before confirmed commit
Engine command outcome recovery
idempotent worker operation

27. RETRY_AFTER

Temporary condition where retry is acceptable after a delay.

Examples:

RATE_LIMITED
provider unavailable for safe read operation
temporary feed unavailable

28. RECONCILE_FIRST

Critical for uncertain external side effect.

Examples:

outbound payout send timed out after request may have reached provider
refund outcome unknown
Engine command forwarded but response lost

Do not repeat with a new operation ID.

29. UNKNOWN

Use internally when retry safety has not been established.

Fail closed.

30. Commit State

Recommended internal classification:

NOT_COMMITTED
COMMITTED
PARTIALLY_COMMITTED_EXTERNAL_PENDING
OUTCOME_UNKNOWN

31. NOT_COMMITTED

No durable business mutation committed.

32. COMMITTED

Core transaction committed.

Later notification/certificate failure must not pretend core operation failed.

33. PARTIALLY_COMMITTED_EXTERNAL_PENDING

Core durable operation exists but external side effect is still pending/retrying.

34. OUTCOME_UNKNOWN

Cannot safely assert whether the external/Engine operation took effect.

Requires reconciliation.

35. HTTP Status Mapping

Recommended:

400 malformed request / envelope
401 authentication
403 authorization/business permission gate
404 not found / privacy-preserving non-disclosure
409 state/version/idempotency conflict
412 failed optimistic precondition where If-Match is used
422 semantic/domain validation where useful
429 rate limit
500 unexpected internal
502 provider upstream failure
503 temporary required subsystem/feed/Engine unavailable

Consistency is more important than perfect academic taxonomy.

36. 400 vs 422

Recommended:

400
→ malformed syntax/envelope

422
→ structurally valid request but semantic/domain input invalid

Use consistently.

37. 401

Use for:

not authenticated
invalid access credential
expired access credential
session revoked

Do not expose unnecessary reason publicly where it creates enumeration/security leakage.

38. 403

Use when authenticated but:

role not allowed
permission denied
resource action forbidden
business security gate blocks action

39. 404 Privacy

For sensitive resource ownership boundaries, return:

404

when revealing resource existence would leak another user's data.

Use consistently.

40. 409 Conflict

Use for:

resource version conflict
active payout exists
already reviewed state
funded mode immutable
idempotency mismatch
claim conflict

41. 412 Precondition Failed

Use when endpoint explicitly requires:

If-Match
version precondition

and current version differs.

Do not use randomly instead of 409.

42. 429 Rate Limit

Return:

Retry-After: <seconds>

where applicable.

43. 502

Use when:

an upstream provider returned unusable failure

and the request can accurately be represented as upstream failure.

44. 503

Use when a required subsystem is temporarily unavailable.

Examples:

Trading Engine unavailable
Market feed unavailable
required payment provider unavailable
database unavailable

Return domain-specific code, not only generic SERVICE_UNAVAILABLE.

45. 500

Unexpected unclassified server failure.

External response remains sanitized.

46. Validation Error Code

Canonical general code:

VALIDATION_ERROR

47. Validation Response

{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Request validation failed.",
    "details": {
      "fields": [
        {
          "field": "volume",
          "code": "INVALID_DECIMAL",
          "message": "Volume must be a valid decimal string."
        }
      ]
    }
  },
  "meta": {
    "requestId": "req_..."
  }
}

48. Validation Field Path

Use stable safe API field path:

volume
takeProfit
walletAddress

Do not expose internal DTO/class/schema path.

49. Zod Mapping

Do not send raw Zod issue objects directly.

Map:

ZodIssue
→ safe field error

50. Unknown Fields

If strict contract rejects unknown fields, map to validation error.

51. Decimal Validation

Use specific field subcodes:

INVALID_DECIMAL
DECIMAL_OUT_OF_RANGE
DECIMAL_SCALE_EXCEEDED

where shared contracts need them.

52. Date Validation

Potential field codes:

INVALID_DATE
INVALID_DATE_RANGE

53. Enum Validation

Potential:

INVALID_ENUM_VALUE

54. Pagination Validation

Potential:

INVALID_CURSOR
INVALID_LIMIT
INVALID_SORT
INVALID_FILTER

55. Core Trading Codes

Canonical stable set:

ACCOUNT_NOT_ACTIVE
ACCOUNT_LOCKED
ACCOUNT_FAILED
TRADING_DISABLED
READ_ONLY_MODE
MAINTENANCE_MODE
FEED_UNAVAILABLE
SYMBOL_NOT_TRADABLE
MARKET_CLOSED
INVALID_VOLUME
INVALID_PRICE
INVALID_ORDER
INVALID_SL_TP
INSUFFICIENT_MARGIN
OPEN_POSITION_LIMIT_REACHED
HEDGING_RESTRICTED
NEWS_RESTRICTED
POSITION_NOT_OPEN
ORDER_NOT_PENDING
DUPLICATE_COMMAND
COMMAND_OUTCOME_UNKNOWN
ENGINE_UNAVAILABLE

56. ACCOUNT_NOT_ACTIVE

Meaning:

TradingAccount exists but current lifecycle state does not permit trading.

57. ACCOUNT_LOCKED

Meaning:

account has an authoritative trading lock

Possible causes:

payout
scaling
risk
Admin/system
reconciliation

Do not expose internal fencing token.

58. ACCOUNT_FAILED

Meaning:

account is terminally failed and cannot trade

59. TRADING_DISABLED

Meaning:

platform/account trading disabled by durable system mode/control

60. READ_ONLY_MODE

Meaning:

platform/surface currently permits reads but mutation/trading is disabled

61. MAINTENANCE_MODE

Meaning:

operation unavailable due to authoritative maintenance mode

62. FEED_UNAVAILABLE

Meaning:

required fresh market quote is unavailable

This is a first-class operational state, not generic 500.

63. SYMBOL_NOT_TRADABLE

Meaning:

symbol unavailable through active allowlist/session/provider policy

64. MARKET_CLOSED

Meaning:

symbol/session is currently closed according to authoritative provider/spec policy

65. INVALID_VOLUME

Meaning:

volume does not satisfy symbol/min/max/step rules

Safe details may include valid bounds where policy permits.

66. INVALID_PRICE

Meaning:

submitted pending/order price invalid for order/spec semantics

67. INVALID_ORDER

Generic only when no narrower trading validation code exists.

68. INVALID_SL_TP

Meaning:

stop-loss/take-profit values violate active symbol/order constraints

SL/TP remains optional when product permits.

69. INSUFFICIENT_MARGIN

Meaning:

available margin is insufficient under authoritative Engine calculation

70. OPEN_POSITION_LIMIT_REACHED

Challenge max open positions:

10

Safe details:

currentOpenPositions
maximumOpenPositions

71. HEDGING_RESTRICTED

Challenge hedging prohibited according to active Challenge rules.

72. NEWS_RESTRICTED

Operation blocked during relevant Challenge high-impact news window.

73. POSITION_NOT_OPEN

Position cannot accept requested close/modify operation because it is no longer open.

74. ORDER_NOT_PENDING

Order cannot accept cancel/modify because it is no longer pending.

75. DUPLICATE_COMMAND

Used when duplicate command is recognized and cannot simply return the prior result through normal idempotent path.

Where prior result is known, prefer returning/reusing original result.

76. COMMAND_OUTCOME_UNKNOWN

Critical semantics:

gateway forwarded command
but cannot prove accepted/rejected outcome

Client must:

query/reconcile using same commandId
or
retry same commandId if contract supports

Never retry with a new command ID blindly.

77. ENGINE_UNAVAILABLE

Meaning:

Trading Engine is not reachable/ready for the required operation

Typically 503.

78. Trading Error Detail Safety

Never expose:

raw Engine state object
internal ownership token
risk hot-state memory
provider bridge hostname
DB state

79. Challenge Codes

Canonical baseline:

CHALLENGE_NOT_ACTIVE
PHASE_EXPIRED
PHASE_NOT_REVIEWABLE
PHASE_ALREADY_REVIEWED
CHALLENGE_RESET_NOT_ALLOWED
CHALLENGE_RESET_PAYMENT_REQUIRED

80. CHALLENGE_NOT_ACTIVE

Requested Challenge operation requires ACTIVE current phase/account.

81. PHASE_EXPIRED

Phase deadline has passed under authoritative broker/server timing rules.

82. PHASE_NOT_REVIEWABLE

Phase has not reached numerical/eligibility state required for review.

83. PHASE_ALREADY_REVIEWED

Concurrent/repeated Admin decision attempted after review already finalized.

84. CHALLENGE_RESET_NOT_ALLOWED

Reset unavailable because current state/model does not permit it.

85. CHALLENGE_RESET_PAYMENT_REQUIRED

Reset requires payment under locked reset pricing rules.

86. Challenge Completion-Hold Errors

Do not model:

SCALPING_WARNING_1
SCALPING_SECOND_BREACH

because current scalping rule is completion dilution gate, not violation-counter failure.

87. Recommended Challenge Hold Code

If API needs explicit error for attempted progression while completion gate is not met, use a generic/reasoned code only after shared contract is updated.

Recommended direction:

CHALLENGE_COMPLETION_GATE_NOT_MET

with safe detail:

reason = CONSISTENCY | SCALPING

This is a recommended extension, not part of the original baseline code list.

88. Review Pending Is Not Error

When Challenge is:

PENDING_ADMIN_REVIEW

normal read API should return state, not an error.

Mutation may return conflict if action not allowed.

89. Payout Codes

Canonical baseline:

PAYOUT_NOT_ELIGIBLE
PAYOUT_MINIMUM_NOT_MET
PAYOUT_OPEN_POSITIONS
PAYOUT_PENDING_ORDERS
PAYOUT_ALREADY_ACTIVE
PAYOUT_DESTINATION_MISMATCH
PAYOUT_DESTINATION_IMMUTABLE
PAYOUT_INVALID_STATE
PAYOUT_AMOUNT_EXCEEDS_ELIGIBLE
PAYOUT_ADMIN_AMOUNT_INCREASE_FORBIDDEN

90. PAYOUT_NOT_ELIGIBLE

Generic eligibility failure when no more specific safe code is appropriate.

91. PAYOUT_MINIMUM_NOT_MET

Non-scaling minimum currently:

$50

Safe details:

requiredMinimum
eligibleAmount

using decimal strings.

92. PAYOUT_OPEN_POSITIONS

Payout request blocked because account has open position(s).

93. PAYOUT_PENDING_ORDERS

Payout request blocked because account has pending order(s).

94. PAYOUT_ALREADY_ACTIVE

One active payout already exists for account.

Equivalent data-integrity concept:

ACTIVE_PAYOUT_EXISTS

should not become a competing public code. Prefer canonical public code:

PAYOUT_ALREADY_ACTIVE

and keep internal invariant names separate.

95. PAYOUT_DESTINATION_MISMATCH

Use when submitted/expected asset/network/wallet semantics do not match allowed payout configuration.

96. PAYOUT_DESTINATION_IMMUTABLE

After submission:

asset
network
wallet

cannot be edited.

97. PAYOUT_INVALID_STATE

Action not valid for current payout state.

Safe detail:

currentStatus

may be included.

98. PAYOUT_AMOUNT_EXCEEDS_ELIGIBLE

Requested payout exceeds server-authoritative eligible settled amount.

99. PAYOUT_ADMIN_AMOUNT_INCREASE_FORBIDDEN

Admin may reduce payout but never increase requested amount.

100. Payout Provider Unknown

Do not map uncertain provider send to simple:

PAYOUT_PROVIDER_FAILED

if transfer may actually have succeeded.

Use a normalized operational state/error requiring reconciliation.

Recommended public/Admin code:

PAYOUT_PROVIDER_OUTCOME_UNKNOWN

This is a recommended extension.

101. Payout Unknown Retry Rule

RECONCILE_FIRST

Never resend with new provider operation ID blindly.

102. Payout Destination Privacy

Error detail must not echo full wallet unless the user just submitted it and API policy explicitly permits.

Prefer masked display/fingerprint.

103. Payment Codes

Canonical baseline:

PAYMENT_NOT_FOUND
PAYMENT_ALREADY_CONFIRMED
PAYMENT_MISMATCH_REVIEW
PAYMENT_EXPIRED
PAYMENT_PROVIDER_UNAVAILABLE

104. PAYMENT_NOT_FOUND

Use privacy-safe not found semantics.

105. PAYMENT_ALREADY_CONFIRMED

Repeated operation after confirmation.

If exact same idempotent confirm event is replayed internally, it may return previous result rather than surface as error.

106. PAYMENT_MISMATCH_REVIEW

Payment under/over amount requires Admin review.

Do not auto-fulfill.

107. PAYMENT_EXPIRED

Payment session/order is expired under provider/platform rules.

108. PAYMENT_PROVIDER_UNAVAILABLE

Provider cannot service operation currently.

109. Payment Unknown Outcome

For outbound refund or provider operation where outcome may be uncertain, use:

RECONCILE_FIRST

not simple retry.

Recommended internal/public extension:

PAYMENT_PROVIDER_OUTCOME_UNKNOWN

where client/admin needs explicit state.

110. Coupon Codes

Canonical:

COUPON_INVALID
COUPON_EXPIRED
COUPON_INACTIVE
COUPON_NOT_APPLICABLE
COUPON_MINIMUM_NOT_MET
COUPON_USAGE_EXCEEDED
COUPON_ALREADY_USED
COUPON_AFFILIATE_MUTUALLY_EXCLUSIVE

111. COUPON_INVALID

Generic invalid format/code where distinguishing not found could leak unnecessary details.

112. COUPON_EXPIRED

Coupon existed/validated but expiry passed.

113. COUPON_INACTIVE

Admin disabled.

114. COUPON_NOT_APPLICABLE

Wrong model/size/product context.

115. COUPON_MINIMUM_NOT_MET

Order does not satisfy configured minimum amount.

116. COUPON_USAGE_EXCEEDED

Global usage limit exhausted.

117. COUPON_ALREADY_USED

Use only if configured per-user reuse policy disallows another redemption.

118. COUPON_AFFILIATE_MUTUALLY_EXCLUSIVE

One purchase cannot combine coupon + affiliate code.

119. Affiliate Codes

Canonical:

AFFILIATE_CODE_NOT_FOUND
AFFILIATE_CODE_UNAVAILABLE

120. AFFILIATE_CODE_NOT_FOUND

No available matching code.

Do not leak unnecessary owner information.

121. AFFILIATE_CODE_UNAVAILABLE

Requested custom code is already globally reserved/unavailable.

122. Affiliate Self-Referral

Self-referral is allowed.

Do not create:

AFFILIATE_SELF_REFERRAL_FORBIDDEN

unless product rules change.

123. KYC Codes

Canonical baseline:

KYC_NOT_REQUIRED
KYC_ALREADY_APPROVED
KYC_SUBMISSION_INCOMPLETE
KYC_REVIEW_REQUIRED
FUNDED_KYC_NOT_APPROVED

124. KYC_NOT_REQUIRED

Current workflow does not require KYC at requested point.

125. KYC_ALREADY_APPROVED

Attempted resubmission/re-review incompatible with approved state.

126. KYC_SUBMISSION_INCOMPLETE

Required KYC data/documents missing.

Do not list overly sensitive details in broad error response.

127. KYC_REVIEW_REQUIRED

Operation requires completion of manual KYC review.

128. FUNDED_KYC_NOT_APPROVED

Funded activation/trading/payout gate requires:

KYC APPROVED

129. KYC File Errors

Recommended separate safe codes if upload contract needs them:

KYC_FILE_TYPE_NOT_ALLOWED
KYC_FILE_TOO_LARGE
KYC_FILE_INVALID
KYC_STORAGE_UNAVAILABLE

Exact size/type limits remain in KYC/Storage owning docs.

130. KYC Malware/Validation Error

Do not reveal scanner internals.

Return safe:

KYC_FILE_INVALID

or specific approved code.

131. Auth Codes

Generic external codes:

INVALID_CREDENTIALS
SESSION_EXPIRED
SESSION_REVOKED
TOO_MANY_SESSIONS
EMAIL_NOT_VERIFIED
ACCOUNT_SUSPENDED
TWO_FACTOR_REQUIRED
TWO_FACTOR_INVALID
RATE_LIMITED

132. Avoid Account Enumeration

Login/forgot-password/verification responses must not reveal whether arbitrary email exists when Auth policy forbids it.

133. INVALID_CREDENTIALS

Generic for invalid login credentials.

Do not distinguish:

email not found
wrong password

externally.

134. SESSION_EXPIRED

Session/access credentials no longer valid due time expiry.

135. SESSION_REVOKED

Session explicitly invalidated.

Public response may still be generalized where security requires.

136. TOO_MANY_SESSIONS

Configured active-session limit reached.

137. EMAIL_NOT_VERIFIED

Action requires verified email.

Use only where revealing verification state is safe for authenticated user.

138. ACCOUNT_SUSPENDED

Account cannot perform operation due durable suspension.

Do not reveal internal fraud/security reason automatically.

139. TWO_FACTOR_REQUIRED

Admin auth/critical re-auth requires TOTP step.

140. TWO_FACTOR_INVALID

Invalid TOTP/recovery authentication.

Avoid detailed timing/replay clues.

141. RATE_LIMITED

Rate limit response.

Safe detail:

retryAfterSeconds

142. CSRF Error

Recommended:

CSRF_VALIDATION_FAILED

for authenticated browser state-changing request failing CSRF control.

May map to 403.

143. Origin Error

Recommended:

ORIGIN_NOT_ALLOWED

for browser security-origin rejection.

Do not leak full allowlist.

144. Permission Codes

Recommended generic:

FORBIDDEN
INSUFFICIENT_PERMISSION

Use consistently with RBAC contract.

145. Resource Codes

Recommended generic:

RESOURCE_NOT_FOUND
RESOURCE_VERSION_CONFLICT
STATE_CONFLICT

146. RESOURCE_VERSION_CONFLICT

Optimistic concurrency expected version differs.

Safe details may include:

currentVersion

only where exposing it is safe.

147. STATE_CONFLICT

Generic current-state conflict when no narrower domain code exists.

Prefer narrower code if available.

148. Idempotency Code

Canonical public code from original file:

IDEMPOTENCY_KEY_CONFLICT

Data-integrity internal shorthand:

IDEMPOTENCY_CONFLICT

must not create two competing external codes.

Use:

IDEMPOTENCY_KEY_CONFLICT

externally unless API Contracts are deliberately changed.

149. Same Idempotency Key + Same Payload

Return/reuse prior result where safe.

Do not return conflict merely because operation already exists.

150. Same Key + Different Fingerprint

Return:

409
IDEMPOTENCY_KEY_CONFLICT

151. Idempotency Details

Do not expose stored request body/fingerprint.

Safe message:

This idempotency key was already used for a different request.

152. Idempotency Persistence Error

If durable idempotency store is unavailable for a critical financial operation:

fail closed

with infrastructure/temporary error.

Do not process without idempotency.

153. Database Error Translation

Database/Drizzle/pg errors remain infrastructure-internal.

154. Unique Constraint Translation

Map known uniqueness violations to domain code.

Examples:

one active payout
coupon code unique
affiliate code unique
public display ID unique
one phase number per Challenge

155. Expected Constraint Error Is Not 500

If a race hits a known unique/check constraint:

translate

to stable conflict/domain error.

156. Unknown Constraint Error

Log safely and fail closed.

External:

500
INTERNAL_ERROR

or service-standard unexpected code.

Do not expose constraint text.

157. Foreign Key Error

If caused by stale/missing resource and mapping is known:

RESOURCE_NOT_FOUND
or domain-specific code

Else unexpected/internal.

158. Check Constraint Error

Map only when constraint is intentionally part of domain guardrail and has stable mapping.

159. Serialization/Deadlock Error

If transaction is safely retryable:

retry internally with bounded attempts

If retry exhausted:

temporary conflict/infrastructure error

based on use case.

160. DB Connection Failure

If durable mutation cannot safely proceed:

fail closed

Typically:

503
SERVICE_UNAVAILABLE / domain-specific code

161. DB Commit Uncertainty

Critical case:

client lost response around commit

Use idempotency/operation query to determine outcome.

Do not tell client to repeat with a new operation identity.

162. Provider Error Boundary

Adapter normalizes provider-specific failures.

Provider contract minimum categories:

AUTHENTICATION_FAILED
AUTHORIZATION_FAILED
INVALID_REQUEST
RATE_LIMITED
TIMEOUT
UNAVAILABLE
INVALID_RESPONSE
NOT_FOUND
CONFLICT
REJECTED
UNKNOWN

163. Compatibility With Original Provider Classes

Original error file used:

ProviderUnavailable
ProviderTimeout
ProviderRejected
ProviderInvalidResponse
ProviderAuthenticationFailure

These are valid internal class names if they map to the normalized provider categories above.

164. Provider Authentication Failure

Usually:

non-retryable until configuration fixed
operator alert

Do not tell Trader:

API key invalid

165. Provider Authorization Failure

Usually configuration/account permission issue.

Normalize internally.

External message:

The service is temporarily unavailable.

where appropriate.

166. Provider Invalid Request

Usually permanent for same payload.

Can indicate adapter bug if domain already validated.

167. Provider Rate Limited

Potentially retryable with:

Retry-After/provider backoff

168. Provider Timeout

Retryability depends on operation.

Read-only:

usually retryable

Financial side effect:

possibly UNKNOWN → reconcile first

169. Provider Unavailable

Temporary provider outage.

170. Provider Invalid Response

Treat as provider/integration failure.

Preserve safe raw response reference for investigation.

171. Provider Not Found

Map according to operation:

payment/provider reference not found

may become domain not-found/reconciliation issue.

172. Provider Conflict

Map to normalized domain conflict where known.

173. Provider Rejected

Permanent or business rejection depending operation.

Do not retry blindly.

174. Provider UNKNOWN

Critical:

outcome cannot be determined safely

Use durable provider operation + reconciliation.

175. Provider Raw Context Logging

Internal logs may include:

provider
operation
normalized category
safe raw error code
provider reference
correlationId

Do not log secret/raw sensitive payload.

176. Market Feed Errors

FEED_UNAVAILABLE is first-class.

177. Feed Stale

If stale quote makes order unsafe:

FEED_UNAVAILABLE

unless contracts later define narrower:

FEED_STALE

Do not invent distinct UI code without registry update.

178. Invalid Feed Price

Internal market adapter may classify:

INVALID_RESPONSE
invalid tick
quote quarantined

Trader usually receives:

FEED_UNAVAILABLE

for blocked market-dependent operation.

179. Feed Reconnect

Do not clear error merely because socket/provider reconnects.

Trading resumes only after feed reconciliation/readiness.

180. Engine Internal Error Classes

Baseline:

CommandRejected
AccountStateConflict
PersistenceFailure
FeedFailure
InvariantViolation
UnexpectedEngineError

181. CommandRejected

Expected domain rejection.

Does not crash Engine.

182. AccountStateConflict

Command conflicts with authoritative current account/order/position state.

Maps to stable trading/domain code.

183. PersistenceFailure

Durable mutation could not be safely committed.

Engine must fail safe.

184. FeedFailure

Required quote/feed state unavailable/invalid.

Maps to:

FEED_UNAVAILABLE

or appropriate internal recovery state.

185. InvariantViolation

Internal invariant unexpectedly broken.

High severity.

Do not expose invariant detail to Trader.

May require account/platform lock and reconciliation.

186. UnexpectedEngineError

Unclassified Engine exception.

Log/alert.

Do not crash whole Engine for one bad user command if containment is possible.

187. Engine Process Safety

One malformed command must not terminate Engine process.

188. Engine Account Safety

If one account enters inconsistent state:

lock affected account
reconcile

before risking contamination of other accounts.

189. Engine Persistence Failure

If a trade mutation cannot persist:

do not report durable success

Outcome handling follows exact commit/operation identity.

190. Engine Command Timeout

Gateway timeout does not prove rejection.

Use:

COMMAND_OUTCOME_UNKNOWN

when outcome uncertain.

191. Engine Unavailable Before Forward

If gateway knows command never reached Engine:

ENGINE_UNAVAILABLE

safe retry later with same/new client intent according to UI.

192. Engine Outcome Unknown After Forward

Client must preserve:

clientCommandId

and reconcile.

193. Realtime Error Envelope

Socket command errors should use the same stable code registry.

Recommended:

{
  "code": "ACCOUNT_LOCKED",
  "message": "Trading is currently unavailable for this account.",
  "retryable": false,
  "correlationId": "cor_..."
}

194. Realtime Ack Outcomes

Trading command transport should distinguish:

ACCEPTED
REJECTED
UNKNOWN

where needed.

195. Socket Disconnect Is Not Command Failure

If connection drops after send:

outcome may be unknown

Reconnect → snapshot/status query.

196. Worker Error Model

Every worker error classified by:

retryable?
safe to repeat?
provider outcome known?
attempt count
next action

197. Worker Permanent Failure

Examples:

invalid stored payload
unsupported network
permanent provider rejection
missing required business state

Do not retry forever.

198. Worker Transient Failure

Examples:

temporary network error
provider unavailable
rate limited
temporary storage failure

Use bounded retry/backoff.

199. Worker Unknown External Outcome

Examples:

payout send timeout
refund timeout

Do not put back on blind "retry send" loop.

Transition to:

reconciliation workflow

200. Worker Retry Metadata

Store/log:

jobId
businessOperationId
attempt
errorCategory
retryability
nextAttemptAt
providerOperationId

201. Worker Backoff

Use provider-aware:

exponential backoff
jitter
Retry-After

as appropriate.

Exact timings configurable/provider-specific.

202. Max Attempts

Bounded.

Exact limits per job/provider.

203. Dead/Failure Queue

Permanent/exhausted failure visible in Admin/observability.

204. Worker Alerting

Alert based on:

criticality
age
attempt count
queue backlog
financial risk

not every single email retry.

205. Partial Failure Principle

For critical multi-step workflow:

core durable state
+
outbox/provider operation

must make failure state explicit/recoverable.

206. Example — Payout Paid, Certificate Fails

Payout PAID committed
certificate generation fails

Correct:

Payout remains PAID
certificate job retries

Incorrect:

rollback PAID

207. Example — Payment Confirmed, Email Fails

Payment CONFIRMED
Challenge created
email fails

Correct:

business transaction remains committed
notification/email retries

208. Example — KYC Approved, Notification Fails

KYC remains APPROVED.

Notification retry independent.

209. Example — Trade Closed, Realtime Emit Fails

Trade/execution/ledger remains committed.

Client reconnects/snapshots.

210. Example — DB Commit Fails Before Outbox

If transaction includes:

business mutation + outbox

both roll back.

No downstream event should assume success.

211. Example — Outbox Publish Fails

Business mutation remains committed.

Outbox publisher retries.

212. Example — Provider Send Unknown

Core provider operation remains:

PROCESSING / RECONCILIATION_REQUIRED

Do not mark PAID/FAILED until safe evidence.

213. Critical Commit-State UI

Admin failed critical action should show:

what failed
whether durable state committed
reference ID
next safe action

214. Admin Error Detail

Admin can receive more operational context than Trader but still not:

secrets
raw SQL
full stack
full provider credential
KYC unrelated PII

215. Admin Error Example

{
  "error": {
    "code": "PAYOUT_PROVIDER_OUTCOME_UNKNOWN",
    "message": "The provider outcome could not be confirmed.",
    "details": {
      "commitState": "PARTIALLY_COMMITTED_EXTERNAL_PENDING",
      "nextAction": "RECONCILE_PROVIDER"
    }
  },
  "meta": {
    "requestId": "req_..."
  }
}

Only expose fields approved by Admin API contract.

216. Support Error Detail

Support should receive:

customer-safe explanation
ticket/context reference
request/correlation ID
known incident state

not Admin-only controls/provider secrets.

217. Trader UI Mapping

Each high-frequency error should have:

short title
clear explanation
safe next action

218. Example — Insufficient Margin

INSUFFICIENT_MARGIN

Copy:

Your account does not have enough available margin for this order.

219. Example — Position Limit

OPEN_POSITION_LIMIT_REACHED

Copy:

This challenge allows up to 10 open positions at a time. Close a position before opening another.

220. Example — Feed Unavailable

FEED_UNAVAILABLE

Copy:

Live market data is temporarily unavailable. New market-dependent orders are paused.

Do not imply current positions vanished.

221. Example — Engine Unavailable

ENGINE_UNAVAILABLE

Copy:

Trading is temporarily unavailable. Your existing account data is preserved.

222. Example — Unknown Command Outcome

COMMAND_OUTCOME_UNKNOWN

Copy:

We could not confirm the result of this trading command. Refreshing the account will verify its status.

Do not invite a second click/new order.

223. Example — Account Locked

ACCOUNT_LOCKED

Copy can depend on safe lock reason.

224. Example — News Restricted

NEWS_RESTRICTED

Copy:

This action is not allowed during the current high-impact news restriction window.

225. Example — Payout Active

PAYOUT_ALREADY_ACTIVE

Copy:

This account already has an active payout request.

226. Example — Payout Min

PAYOUT_MINIMUM_NOT_MET

Copy may safely show:

The minimum payout is $50.

when current product rule applies.

227. Example — Wallet Immutable

PAYOUT_DESTINATION_IMMUTABLE

Copy:

The payout destination cannot be changed after submission. Reject/cancel the request and create a new one if the details are wrong.

Trader cannot cancel by current rules; surface wording must match role. For Trader:

Contact Support if the submitted destination is incorrect.

228. Example — KYC Gate

FUNDED_KYC_NOT_APPROVED

Copy:

KYC approval is required before this funded account can be activated.

229. Example — Rate Limit

RATE_LIMITED

Copy:

Too many requests. Try again later.

Use Retry-After when available.

230. UI Message Registry

Recommended frontend/shared mapping:

ErrorCode
→ title
→ message
→ action
→ severity

231. UI Does Not Hardcode Business Calculations

Frontend error text should not recalculate:

margin
payout eligible amount
risk floor
position count

Use safe server details.

232. UI Unknown Code

Fallback:

Something went wrong. Reference: <requestId>

Log client-side unknown code safely.

233. UI Must Preserve Code

For Support/debug view where appropriate, keep:

error.code
requestId

even if user-facing copy differs.

234. UI Toast vs Inline

Validation:

inline near field

Operation failure:

toast/banner

Critical unknown outcome:

persistent status + refresh/reconcile

Avoid vanishing toast for uncertain trading/payout action.

235. Destructive Action Failure

Admin UI must not allow immediate blind retry if OUTCOME_UNKNOWN.

236. Authentication UI

INVALID_CREDENTIALS:

Invalid email or password.

No enumeration.

237. 2FA UI

TWO_FACTOR_INVALID:

The verification code is invalid or expired.

Do not reveal exact clock drift/window.

238. Session Expired UI

Prompt re-login.

Preserve unsaved non-sensitive form state where safe.

239. Account Suspended UI

Show generic account restriction message and Support route.

Do not reveal internal fraud signal details.

240. Provider Error Public Copy

Do not surface:

Plisio raw API error body or credential-bearing request URL
BiQuote SignalR transport connection error
Cloud SQL connection string

Normalize all provider errors through internal ProviderError categories:

ProviderAuthenticationFailure
ProviderUnavailable
ProviderTimeout
ProviderRejected
ProviderInvalidResponse

For ResendEmailProvider:
- Normalize delivery errors, rate limits, and network issues into typed EmailProviderError.
- Redact Resend API keys, authorization tokens, and webhook secrets from error responses and logs.

Domain Error Codes Normalized:
- CERTIFICATE_NOT_FOUND
- CERTIFICATE_ALREADY_REVOKED
- CERTIFICATE_REAUTH_REQUIRED
- COUPON_NOT_FOUND
- COUPON_INACTIVE
- COUPON_EXPIRED
- COUPON_USAGE_EXCEEDED
- COUPON_AFFILIATE_CONFLICT
- COMPETITION_PRIZE_KYC_REQUIRED

Expose only typed PropFirm error codes to clients (e.g. PAYMENT_PROVIDER_UNAVAILABLE, EMAIL_PROVIDER_UNAVAILABLE).

241. Error Cause Chain

Internal errors may preserve:

cause

for logs/tracing.

Public serializer strips it.

242. Error Serialization Boundary

All external handlers go through one serializer/interceptor/filter.

NestJS example direction:

global exception filter

but exact framework class is implementation detail.

243. No Controller-Specific Ad Hoc Shape

Forbidden:

{ "message": "bad" }

on one endpoint and canonical envelope elsewhere.

244. GraphQL

Not used at launch.

No GraphQL-specific error format needed.

245. Socket.IO Mapping

Socket errors use same code registry, with transport-appropriate envelope.

246. Worker Mapping

Worker does not create public HTTP error.

It classifies to:

retry
reconcile
dead/fail
alert

247. Engine Mapping

Engine returns typed result/rejection.

API/realtime gateway maps to public code.

248. Provider Mapping

Adapter:

raw provider error
→ normalized ProviderError

Application:

ProviderError
→ domain/provider outcome

API:

outcome
→ public ErrorResponse

249. Database Mapping

Repository/application:

known constraint
→ domain conflict

Unknown DB errors:

InfrastructureError / Unexpected

250. Error Registry

Maintain one canonical registry with fields:

code
category
defaultHttpStatus
defaultMessage
retryability
safeDetails schema
surfaces
owner
deprecated?
replacement?

251. Error Registry Owner

Recommended:

packages/contracts/errors

with documentation generation.

252. Error Code Stability

Do not rename/remove public code casually.

Frontend, tests, Support and clients may depend on it.

253. Deprecating Code

Process:

add replacement
support old during compatibility window
update clients/tests/docs
remove old later

254. Do Not Reuse Code Meaning

Never change:

PAYOUT_NOT_ELIGIBLE

from payout business eligibility to provider failure.

255. New Error Code Review

Every new code answers:

Does an existing code already represent this?
Is it public or internal only?
Is the message safe?
What HTTP status?
Retryability?
What safe details?
Which UI action?
What tests?

256. Error Details Schema

Each code may define typed details.

Example:

type OpenPositionLimitDetails = {
  currentOpenPositions: number;
  maximumOpenPositions: number;
};

257. Avoid Record<string, any>

Public details should be typed for frequent stable errors.

258. Error Code Namespace

Current codes are flat uppercase identifiers.

Do not introduce nested TRADING.ACCOUNT_LOCKED unless a deliberate contract migration is approved.

259. Request/Correlation IDs

Unexpected/critical errors must attach:

requestId
correlationId internally

260. Unknown Error External Message

Canonical:

Something went wrong. Reference: <requestId>

261. Unexpected Error Internal Log

Include:

error code/category
requestId
correlationId
service
operation
user/account ID where safe
stack
deployment version
config revision where useful

262. Unexpected Error Alert

Alert based on:

rate
severity
financial/trading impact

not necessarily every individual 500.

263. Invariant Violation Alert

High severity even at low volume.

264. Financial Unknown Outcome Alert

High priority.

265. Error Logging Fields

Recommended:

event
code
category
requestId
correlationId
service
operation
retryability
commitState
userId?
accountId?
provider?
providerOperationId?
jobId?
errorType
durationMs

266. Logging Redaction

Use centralized Pino redaction.

267. No Full Request Body by Default

Especially for:

login
KYC
payout wallet
provider webhook
support attachment

268. Error Metrics

Track bounded:

errors_total{service,category,code}

only when code cardinality is controlled.

269. No Request ID Metric Label

Never use:

requestId
userId
accountId

as metrics labels.

270. Retry Metrics

Track:

worker_retry_total
provider_retry_total
outcome_unknown_total
reconciliation_required_total

271. Error Budgets

May be added later when SLOs exist.

Not required for this contract.

272. Idempotent Response Replay

If prior response body stored and still valid/safe:

return prior logical result

with new requestId in response metadata if implementation chooses, while preserving operation identity.

273. Replayed Error

Same idempotent request may replay same deterministic domain error if operation did not mutate and contract supports persistence of failures.

Exact storage policy belongs to API/Data Integrity.

274. Do Not Persist Every Validation Error as Idempotency Record

Only endpoints requiring idempotency need durable handling.

275. Command Idempotency

Trading command:

clientCommandId

is separate from generic HTTP Idempotency-Key unless architecture explicitly unifies them.

276. Duplicate Command Same Payload

Return/reconcile prior Engine outcome.

277. Duplicate Command Different Payload

Recommended conflict:

DUPLICATE_COMMAND
or
IDEMPOTENCY_KEY_CONFLICT

depending command contract.

Do not execute second request.

278. Resource Versioning

Mutable Admin/support resources may use:

version
If-Match

279. Version Conflict UI

Admin should:

reload latest data
show what changed
require decision again

Do not overwrite silently.

280. Support Claim Conflict

Recommended public/internal code:

TICKET_ALREADY_ASSIGNED

if Support contract defines it.

Otherwise map to:

STATE_CONFLICT

until registry updated.

281. Competition Error Extensions

Recommended only if required by Competition API:

COMPETITION_NOT_OPEN
COMPETITION_FULL
COMPETITION_ALREADY_REGISTERED
COMPETITION_ENTRY_NOT_ACTIVE
COMPETITION_FINALIZED
COMPETITION_PRIZE_NOT_ELIGIBLE

These are extensions and must be synchronized with 29-COMPETITIONS.md/API contracts before implementation.

282. Notification Error Extensions

Potential:

NOTIFICATION_NOT_FOUND
NOTIFICATION_ALREADY_READ

Only add if API needs explicit errors.

283. Certificate Error Extensions

Potential:

CERTIFICATE_NOT_READY
CERTIFICATE_NOT_FOUND

284. Support Error Extensions

Potential:

TICKET_NOT_FOUND
TICKET_ALREADY_ASSIGNED
TICKET_NOT_ASSIGNED_TO_AGENT
TICKET_ALREADY_RESOLVED
SUPPORT_ATTACHMENT_INVALID

Synchronize with Support/API contracts.

285. Admin Error Extensions

Potential:

CRITICAL_REAUTH_REQUIRED
ADMIN_CONFIRMATION_REQUIRED
ADMIN_REASON_REQUIRED

if Auth/API contracts use explicit codes.

286. System Mode Errors

Canonical trading-facing:

TRADING_DISABLED
READ_ONLY_MODE
MAINTENANCE_MODE

Do not invent client behavior from environment flags.

287. Emergency Operation Errors

Potential:

EMERGENCY_OPERATION_ALREADY_ACTIVE
EMERGENCY_OPERATION_INVALID_STATE

only after Incident/Admin contracts define them.

288. Object Storage Errors

Normalize:

STORAGE_UNAVAILABLE
STORAGE_UPLOAD_FAILED
STORAGE_OBJECT_NOT_FOUND

for internal/API use where required.

Never expose bucket/internal path.

289. Email Errors

Email failure usually asynchronous.

Do not fail completed payment/payout just because notification email failed.

290. Realtime Delivery Errors

Missing Socket.IO event is not business failure.

Client recovers through snapshot/API.

291. Notification Delivery Error

Notification record may be durable while email/realtime delivery fails.

Surface separately.

292. Certificate Generation Error

Payout/Challenge state remains committed.

Certificate job retry.

293. Reconciliation Error

When deterministic business outcome cannot be asserted:

RECONCILIATION_REQUIRED

may be used internally/Admin if shared contracts adopt it.

Do not expose as vague Trader error unless useful.

294. Safe Retry Header

For temporary HTTP error, API may include:

Retry-After

when meaningful.

295. Retry-After Semantics

Retry-After does not guarantee success.

It means:

do not retry before this delay

296. Frontend Automatic Retry

Safe candidates:

GET/read requests
idempotent snapshot fetch
some transient 503 reads

297. Frontend Must Not Auto-Retry Blindly

Do not auto-repeat:

trade placement with new command ID
payout request with new idempotency key
refund
Admin balance adjustment
payout provider send

298. Mutation Retry

Use same operation identity when safe.

299. POST Is Not Automatically Non-Retryable

A properly idempotent POST may be retried safely with same key.

300. GET Is Not Always Cheap

Frontend retry policy should still use bounded attempts/backoff.

301. Network Offline

Browser network failure before receiving response may create outcome uncertainty for mutations.

Use:

idempotency
status query
snapshot

302. Timeout Budget

Each boundary should have explicit timeout:

HTTP
Engine command
provider
storage
DB

Exact values belong to configuration/provider implementation.

303. Timeout Is Not Universal Failure

For local/internal read:

timeout may mean no result

For external financial mutation:

timeout may mean outcome unknown

304. Circuit Breaker

May be added for unstable providers if measured need exists.

Not mandatory at launch.

Do not use circuit breaker to hide unknown financial outcomes.

305. Bulk Operation Errors

If Admin bulk operation exists, report per-item result.

Do not return generic success when some items failed.

306. Bulk Response

Recommended:

succeeded[]
failed[{ id, code, request/reference }]

without secrets.

307. Export Errors

Large export may be async.

Failure belongs to export job state, not long-held HTTP request.

308. File Upload Errors

Use:

type
size
validation
storage
malware/safety

safe codes.

No raw storage exception.

309. Security Error Privacy

Do not reveal:

whether another user exists
whether a wallet matches another user
fraud graph
device matches
internal blacklist reason

through errors.

310. Fraud-Related Denial

If fraud/security policy blocks action, external code/message may be generic.

Detailed reason remains internal/Admin.

311. Country Restriction Error

Recommended if API needs explicit:

COUNTRY_NOT_SUPPORTED

after legal country policy is finalized.

312. Age Gate Error

Recommended:

AGE_REQUIREMENT_NOT_MET

if production legal flow needs it.

313. Public Production Gate

Do not implement legal/compliance codes until owning requirements are finalized.

314. Error Localization

Initial contract messages may be English.

Clients should key localization by:

error.code

not raw server message.

315. Error Accessibility

UI error:

announced to screen reader
associated with invalid field
not conveyed by color alone

316. Error Persistence in Forms

Do not erase all user input after recoverable validation error.

Never retain sensitive secrets unnecessarily.

317. Trading Terminal Error Placement

Order ticket:

inline validation

Execution rejection:

prominent but non-blocking terminal notification

Unknown outcome:

persistent verification state

318. Payout UI Error Placement

Eligibility:

inline eligibility explanation

Provider unknown:

status screen
not repeated submit button

319. KYC Error Placement

Document-specific validation near upload.

System/storage failure:

retry-safe banner

without losing already persisted valid submission state.

320. Admin Critical Error Placement

Must state:

NO CHANGE COMMITTED
or
CHANGE COMMITTED / FOLLOW-UP FAILED
or
OUTCOME UNKNOWN / RECONCILIATION REQUIRED

when known.

321. Support Error Placement

Support Agent should see safe next step:

retry
refresh
escalate
incident link

322. Error Boundary Frontend

React error boundary catches rendering failures.

It must not convert backend business failures into React crashes.

323. Global Frontend Error Boundary

Show:

safe fallback
reload action
reference/release info where available

324. Route-Level Error Boundary

Useful for:

terminal panel
analytics
Admin table
Support context panel

so one UI failure does not crash entire app.

325. Unexpected Frontend Error

Send privacy-safe telemetry if configured.

326. Error Logging vs Audit

Logs:

diagnosis

Audit:

durable privileged action evidence

327. Failed Admin Action Audit

If action fails before mutation, security/audit policy may still log attempt depending sensitivity.

Do not create misleading "completed" audit.

328. Successful Critical Action Audit

Must not rely on logs alone.

329. Error Event in Audit

Audit should distinguish:

attempted
completed
rejected
failed

where design supports it.

330. Error Observability

Metrics by:

service
category
stable code
provider
operation

bounded only.

331. Error Rate Alert

Alert on:

5xx spike
Engine invariant violation
provider unknown financial outcome
DB failures
high idempotency conflicts unexpectedly

332. Do Not Page on Expected Domain Errors

High-volume:

INSUFFICIENT_MARGIN
OPEN_POSITION_LIMIT_REACHED
RATE_LIMITED

are metrics/operational signals, not automatically incidents.

333. Suspicious Error Spike

Unexpected spike in:

IDEMPOTENCY_KEY_CONFLICT
TWO_FACTOR_INVALID
forbidden room joins

may indicate client bug/abuse.

334. Provider Auth Error Alert

Production provider credential failure is operational alert.

335. Feed Unavailable Alert

Market feed outage follows Incident Runbooks.

336. Engine Invariant Alert

Treat as high severity.

337. Reconciliation Required Alert

Financial/provider reconciliation aging should alert.

338. Error Testing Strategy

Every stable error needs tests for:

trigger
status
code
message safety
details schema
retryability
UI mapping
logging

where relevant.

339. Contract Tests

API contract test validates canonical envelope.

340. Validation Tests

Cover:

missing required
invalid decimal
invalid enum
unknown field
invalid date

341. Auth Error Tests

Cover:

invalid credentials
expired session
revoked session
2FA required
2FA invalid
rate limit
enumeration resistance

342. Authorization Tests

Cover:

Trader→Admin denied
Support→Admin financial denied
cross-user resource denied/404
missing Support permission

343. Trading Error Tests

Cover all canonical codes:

ACCOUNT_NOT_ACTIVE
ACCOUNT_LOCKED
ACCOUNT_FAILED
TRADING_DISABLED
READ_ONLY_MODE
MAINTENANCE_MODE
FEED_UNAVAILABLE
SYMBOL_NOT_TRADABLE
MARKET_CLOSED
INVALID_VOLUME
INVALID_PRICE
INVALID_ORDER
INVALID_SL_TP
INSUFFICIENT_MARGIN
OPEN_POSITION_LIMIT_REACHED
HEDGING_RESTRICTED
NEWS_RESTRICTED
POSITION_NOT_OPEN
ORDER_NOT_PENDING
DUPLICATE_COMMAND
COMMAND_OUTCOME_UNKNOWN
ENGINE_UNAVAILABLE

344. Position Limit Race Test

At 9 positions + two concurrent opens:

one opens #10
one gets OPEN_POSITION_LIMIT_REACHED

No 11th position.

345. News Error Test

Blocked news-window command:

NEWS_RESTRICTED

Correct warning/failure domain events remain separate.

346. Scalping Error Test

No:

SCALPING_SECOND_BREACH

because current scalping model is completion hold.

347. Challenge Error Tests

Cover:

inactive
expired
not reviewable
already reviewed
reset not allowed
reset payment required

348. Payout Error Tests

Cover:

not eligible
min not met
open positions
pending orders
already active
destination immutable
invalid state
amount > eligible
Admin increase forbidden
provider unknown if extension adopted

349. Payment Error Tests

Cover:

not found
already confirmed
mismatch review
expired
provider unavailable
provider outcome unknown for refund if adopted

350. Coupon/Affiliate Tests

Cover:

expired
inactive
not applicable
min
usage
reuse
mutual exclusion
code unavailable
self-referral does not error

351. KYC Error Tests

Cover:

not required
already approved
incomplete
review required
funded gate
file validation
storage temporary failure

352. Idempotency Tests

Same key + same payload:

same logical result

Same key + different payload:

409 IDEMPOTENCY_KEY_CONFLICT

353. Command Unknown Test

Simulate:

Engine accepts command
gateway loses response

Expected:

COMMAND_OUTCOME_UNKNOWN
same commandId preserved
no blind second execution

354. DB Constraint Translation Test

Trigger known unique constraint race.

Assert domain code, not SQL.

355. DB Unknown Error Test

Inject unknown DB error.

Assert sanitized 500.

356. Provider Mapping Test

For each normalized provider category:

correct retryability
correct public mapping
raw secret absent

357. Payout Timeout Test

Simulate timeout after provider may accept transfer.

Assert:

RECONCILE_FIRST
no automatic resend

358. Worker Retry Test

Permanent error:

no repeated retry

Transient error:

bounded retry/backoff

359. Partial Failure Test

Payout PAID + certificate failure:

Payout remains PAID
certificate retries

360. Realtime Delivery Failure Test

Durable state commits but socket publish fails.

Reconnect snapshot reflects correct state.

361. Error Redaction Test

Inject sentinel secrets:

password
JWT
cookie
provider token
wallet
KYC document

assert absent.

362. UI Mapping Test

Every high-frequency code resolves to:

title
message
action

363. Unknown UI Code Test

Fallback includes request ID.

364. Admin Commit-State Test

Critical failure UI correctly distinguishes:

not committed
committed follow-up failed
outcome unknown

365. Error Registry CI

CI should fail if:

duplicate code
missing default mapping
unsafe details schema
frontend references unknown code
deprecated code newly introduced

where tooling supports it.

366. API Acceptance Criteria

Complete when:

all errors use canonical envelope;

stable code exists;

request ID exists;

HTTP mapping is consistent;

safe details are typed;

no DB/provider internals leak.

367. Trading Acceptance Criteria

Complete when:

Engine returns typed rejection;

gateway preserves code;

feed errors are explicit;

unknown command outcome is representable;

duplicate command cannot execute twice;

bad command does not crash Engine.

368. Challenge Acceptance Criteria

Complete when:

review/expiry/reset conflicts have stable codes;

no auto-pass error semantics are invented;

scalping completion hold is not modeled as warning/fail errors.

369. Payout Acceptance Criteria

Complete when:

eligibility failures are explicit;

wallet immutability is explicit;

active payout conflict is explicit;

Admin cannot increase amount;

provider unknown outcome does not blind-retry;

Trader does not receive TXID/provider internals.

370. Payment Acceptance Criteria

Complete when:

mismatch is explicit;

confirmation retry is idempotent;

provider failure normalized;

refund/provider unknown state is reconcilable.

371. Auth Acceptance Criteria

Complete when:

invalid credentials generic;

no enumeration;

session expiry/revocation stable;

2FA errors stable;

rate limit uses 429 + Retry-After where applicable.

372. Provider Acceptance Criteria

Complete when:

adapters normalize raw errors;

retryability is provider-aware;

UNKNOWN is representable;

raw SDK types/messages do not leak;

credentials never appear in error response/log.

373. Database Acceptance Criteria

Complete when:

known constraint conflicts map to domain codes;

unknown DB errors are sanitized;

deadlock/serialization retries bounded;

commit uncertainty handled through operation/idempotency state.

374. Worker Acceptance Criteria

Complete when:

retryable/permanent/unknown are distinguished;

attempts bounded;

backoff supported;

dead/failure state visible;

financial UNKNOWN routes to reconciliation.

375. UI Acceptance Criteria

Complete when:

high-frequency codes have actionable copy;

user never sees raw provider/SQL;

unknown code fallback includes reference;

critical unknown outcome is persistent, not fleeting toast;

Admin shows commit-state/next-safe-action where known.

376. Observability Acceptance Criteria

Complete when:

errors log stable code/category;

request/correlation IDs present;

sensitive data redacted;

expected domain errors do not page by default;

invariant/financial unknown errors alert appropriately.

377. Partial Failure Acceptance Criteria

Complete when:

core transaction does not roll back because email/certificate fails;

outbox recovers downstream delivery;

external financial uncertainty is preserved;

no false success/failure is reported.

378. Explicit Non-Goals

Do not introduce:

raw provider error passthrough
raw SQL error passthrough
one generic 500 for every failure
frontend parsing message text
blind mutation retries
automatic resend after uncertain payout/refund
error-code generation from exception class names
per-provider error codes in public API
generic Admin "force status" recovery

379. Explicit TBDs

Remain implementation/domain-specific:

exact timeout values
exact worker max retry attempts
exact backoff intervals
exact provider retry policies
exact error-code compatibility window
exact localization system
exact circuit-breaker thresholds if introduced
exact public use of commitState metadata
exact Support-specific public error extensions
exact Competition-specific error extensions
exact KYC file-size/type codes if not finalized elsewhere

380. AI / Codex Rule — Stable Code First

When handling a known domain failure:

use canonical stable code

Do not invent a new message-only response.

381. AI / Codex Rule — No Raw Exception to Client

Never:

return res.status(500).json({ error: err.message })

for arbitrary internal/provider/DB error.

382. AI / Codex Rule — Preserve Unknown Outcomes

Timeout after external/Engine mutation may be:

OUTCOME_UNKNOWN

Do not assume failure.

383. AI / Codex Rule — Same Operation Identity

When retry safety depends on idempotency:

reuse same Idempotency-Key
or same clientCommandId/providerOperationId

as appropriate.

384. AI / Codex Rule — No Blind Financial Retry

Unknown payout/refund/provider send:

reconcile first

385. AI / Codex Rule — Database Errors Are Internal

Translate known constraint.

Sanitize unknown DB failure.

386. AI / Codex Rule — Provider Errors Are Normalized

Do not import vendor error strings into domain/UI.

387. AI / Codex Rule — No Scalping Warning Errors

Current scalping rule is completion dilution.

Do not add:

SCALPING_WARNING
SCALPING_SECOND_BREACH

388. AI / Codex Rule — No Self-Referral Error

Affiliate self-referral is currently allowed.

389. AI / Codex Rule — Do Not Retry Permanent Errors Forever

Validation/rejection/auth configuration failures require correction, not infinite retry.

390. AI / Codex Rule — Partial Failure Must Be Honest

If core state committed:

do not return a failure implying it rolled back

because a noncritical follow-up failed.

391. AI / Codex Rule — UI Copy Is Not Business Logic

Do not calculate eligibility/risk/margin in error copy.

Use authoritative server details.

392. AI / Codex Rule — Error Details Are Allowlisted

Do not dump internal context object into details.

393. AI / Codex Rule — Unknown Code Fallback

Frontend must gracefully handle newer server code.

394. Final Error Handling Principle

The safe path is:

Failure
→ typed internal error/result
→ stable error code
→ retryability + commit-state classification
→ safe transport mapping
→ actionable UI copy
→ correlated structured log
→ metric/alert if operationally meaningful

For external critical operations:

Provider timeout
→ determine whether outcome is known
→ if unknown, preserve operation identity
→ reconcile
→ only then retry/finalize

For critical business mutations:

transaction
→ commit or rollback
→ downstream outbox follow-up

Never:

raw exception
→ client

Never:

timeout
→ assume failure
→ send money again

Never:

generic 500
→ user guesses what happened

PropFirm V2 error handling is complete only when failures remain:

safe
stable
typed
recoverable
observable
idempotent where required
honest about uncertainty

## Checkout capacity failures

`CHECKOUT_QUANTITY_INVALID` rejects values outside integer 1–10. Capacity errors reject atomically
before IDs or writes. Missing singleton limits fail closed without a hardcoded fallback.
`COUPON_QUANTITY_INVALID` rejects one-time coupon bundles. A second Payment is a cardinality conflict.

## API error boundary

Every API error response now uses `{ error: { code, message, details? }, meta: { requestId } }` and
returns `X-Request-Id`. Reusable public mappings distinguish validation, authentication, CSRF/Origin,
rate-limit, security-coordination, conflict, and unknown failures. Unknown exceptions become a fixed
internal error and never serialize stacks, SQL, constraint names, credentials, token material, TOTP
secrets, or private KYC storage paths.

## Day 31 Orders error boundary

The internal order application boundary uses the existing canonical concepts:
`ENGINE_UNAVAILABLE`, `ACCOUNT_NOT_ACTIVE`/`ACCOUNT_LOCKED`, `SYMBOL_NOT_TRADABLE`,
`FEED_UNAVAILABLE`, `INVALID_ORDER`, `IDEMPOTENCY_KEY_CONFLICT`, `ORDER_NOT_FOUND` and
`ORDER_NOT_PENDING`. Identical `clientCommandId` replay returns the durable order; a different
semantic payload returns `IDEMPOTENCY_KEY_CONFLICT`, even while current market data is unavailable.
Only genuinely new commands require current runtime/feed readiness. PostgreSQL/provider
implementation errors are normalized to typed safe failures and never escape as raw driver,
Drizzle, BiQuote or SignalR data.
