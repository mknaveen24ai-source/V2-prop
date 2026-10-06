06 — API Contracts

Current product/risk authority: [P0-002A](P0-002A-BUSINESS-MODEL.md). New sales have one evaluation; retained multi-phase and scalping-hold examples describe historical contracts only.


Project: PropFirm V2
Primary style: REST + Socket.IO realtime
Base path: /api/v1
Documentation: OpenAPI 3.1 / Swagger
Authentication: Short-lived JWT access token + rotating server-tracked refresh session
Browser transport: Secure HttpOnly cookies + CSRF protection
Serialization: JSON, decimal-safe strings, ISO-8601 UTC timestamps
Primary rule: APIs expose bounded business use cases, not unrestricted database mutation.

1. Purpose

This document defines the external and application-facing HTTP contract for PropFirm V2.

It governs:

Routes
Request/response shape
Authentication transport
Authorization boundaries
Error contracts
Idempotency
Pagination
Filtering
Sorting
Concurrency
Trading commands
Challenge lifecycle
Funded lifecycle
Payments
Payouts
KYC
Affiliates
Competitions
Notifications
Support
SUPER_ADMIN operations
Realtime handshake boundaries
OpenAPI conventions

Business formulas remain governed by the authoritative product/business/domain documents.

2. API Design Principles

All endpoints should follow:

Explicit use case
Explicit authorization
Explicit validation
Stable error code
Idempotency where required
Decimal-safe money
No hidden state mutation
No generic table editor
No frontend-owned business decisions

3. Base URL

Canonical versioned API:

/api/v1

Example:

GET /api/v1/trading-accounts

4. Versioning

Breaking external API changes require a new major API version when backward compatibility cannot be preserved.

Example:

/api/v1
/api/v2

Do not version every small feature.

5. API Versioning vs Product Versioning

API version:

contract compatibility

Product release version:

application release

They are not the same thing.

6. Content Type

Normal JSON endpoints:

Content-Type: application/json
Accept: application/json

File upload/download endpoints may use their documented content type.

7. Timestamp Format

All canonical API timestamps:

ISO-8601 UTC

Example:

"2026-08-29T10:30:45.123Z"

Frontend may display local/broker time separately.

8. Date-Only Fields

When business meaning is a calendar date rather than instant:

YYYY-MM-DD

Example:

"brokerDay": "2026-08-29"

9. Decimal Serialization

Authoritative money, prices, percentages and volumes are serialized as strings.

Example:

{
  "balance": "100000.00",
  "equity": "99842.37",
  "price": "1.08453",
  "volume": "1.00",
  "percentage": "7.5000"
}

Do not serialize authoritative decimal values assuming JavaScript binary floating-point safety.

10. Integer Fields

Counts may be JSON numbers where they are bounded integers.

Example:

{
  "openPositions": 4,
  "warningCount": 1
}

11. Boolean Fields

Use actual JSON booleans:

{
  "eligible": true,
  "emailVerified": false
}

Do not use:

"true"
"false"

unless an external provider contract forces it at an adapter boundary.

12. IDs

API resources have internal opaque IDs where required.

Trader/admin-visible entities also expose canonical display IDs.

Example:

{
  "id": "018f8d5f-...",
  "displayId": "2S1P000421"
}

13. Public Display IDs

Canonical examples:

User
#000000001

1-Step
1S000001

2-Step
2S1P000001
2S2P000001

3-Step
3S1P000001
3S2P000001
3S3P000001

Funded
F0000001

Reset
2S1P000001-R1

Do not derive authorization from display IDs alone.

14. JSON Naming

Use:

camelCase

Example:

{
  "displayId": "F0000001",
  "createdAt": "2026-08-29T10:00:00Z"
}

15. Nullability

Use null only when absence is meaningful and part of the contract.

Prefer:

{
  "paidAt": null
}

over inconsistent omission when the field is conceptually always part of the resource.

16. Standard Success Envelope

Single resource:

{
  "data": {},
  "meta": {
    "requestId": "req_..."
  }
}

17. Collection Envelope

{
  "data": [],
  "meta": {
    "requestId": "req_...",
    "nextCursor": null,
    "hasMore": false
  }
}

Optional collection metadata may include:

totalApprox
appliedFilters
sort
freshness

only when useful.

18. Mutation Response

Recommended:

{
  "data": {
    "id": "...",
    "status": "..."
  },
  "meta": {
    "requestId": "req_..."
  }
}

Do not return raw ORM rows.

19. Standard Error Envelope

{
  "error": {
    "code": "PAYOUT_NOT_ELIGIBLE",
    "message": "Payout is not currently eligible.",
    "details": {
      "reason": "OPEN_POSITIONS"
    }
  },
  "meta": {
    "requestId": "req_..."
  }
}

20. Error Privacy

Never expose:

stack trace
SQL
DB constraint name
password hash
JWT
refresh token
TOTP secret
provider credential
raw private KYC path
internal service topology

21. Request ID

Every request receives a correlation/request ID.

Recommended response header:

X-Request-Id: req_...

and response metadata:

{
  "meta": {
    "requestId": "req_..."
  }
}

22. Client Request ID

For ordinary non-financial operations, a client may optionally supply:

X-Request-Id

if format is validated.

Server may replace invalid/untrusted values.

23. Idempotency Header

Critical mutations require:

Idempotency-Key: <client-generated-unique-key>

Recommended key:

UUIDv4 / UUIDv7

or equivalent high-entropy identifier.

24. Required Idempotent Operations

At minimum:

Challenge order creation
Challenge reset order
Funded reset order
Payout request
Admin payout decision
Provider payout send
Refund
Balance adjustment
Scaling review decision
Emergency close-all
Payment confirmation handling
Challenge creation from payment
Affiliate commission recognition/reversal
Coupon consumption
Breach finalization

Some Engine commands also have their own:

clientCommandId

25. Idempotency Scope

Idempotency key uniqueness should be scoped to:

authenticated actor
+
endpoint/use case

where appropriate.

A reused key with identical request returns the original result.

A reused key with different request payload returns conflict.

26. Idempotency Conflict

Recommended:

409 Conflict

Error:

IDEMPOTENCY_KEY_REUSED

27. Idempotency Storage

Persist enough to validate:

key
actor
operation
request hash
result/status
createdAt
expiresAt where appropriate

Financial idempotency retention must be long enough for safe retries/reconciliation.

28. Authentication Transport

Browser apps use:

short-lived JWT Access Token cookie
+
rotating Refresh Credential cookie

according to 07-AUTH-SECURITY.md.

The API must not require frontend JavaScript to read the JWT.

29. Access JWT Cookie

Conceptual:

Secure
HttpOnly
SameSite

Surface-specific cookie names.

Trader/Admin/Support credentials must not collide.

30. Authorization Header

For trusted non-browser clients or internal tooling, bearer authorization may be supported only if explicitly approved.

Example:

Authorization: Bearer <access-jwt>

Browser default remains HttpOnly cookie.

Do not expose long-lived bearer tokens to frontend code.

31. JWT Validation

Protected API request validates:

signature
algorithm
issuer
audience
expiration
surface
subject
session ID
session active/revoked state
token version
principal status

32. JWT Surface Separation

Trader token:

cannot call Admin API
cannot call Support-Agent API

Admin token:

cannot automatically act as Trader

Support token:

cannot call Admin financial controls

33. CSRF

Cookie-authenticated state-changing requests require CSRF protection.

Recommended request header:

X-CSRF-Token: <session-bound-token>

Exact token mechanism follows Auth/Security implementation.

34. CSRF Scope

Require on:

POST
PUT
PATCH
DELETE

for authenticated browser routes unless a specifically reviewed endpoint is exempt.

Refresh is also protected.

35. Origin Validation

State-changing browser requests validate:

Origin

against explicit environment allowlist.

36. CORS

Credentialed private APIs use explicit origin allowlists.

Never:

Access-Control-Allow-Origin: *

with auth cookies.

37. Rate-Limit Contract

When rate limited:

HTTP/1.1 429 Too Many Requests
Retry-After: 30

Response:

{
  "error": {
    "code": "RATE_LIMITED",
    "message": "Too many requests. Try again later.",
    "details": {
      "retryAfterSeconds": 30
    }
  },
  "meta": {
    "requestId": "req_..."
  }
}

38. Rate-Limit Values

Endpoint-specific defaults are defined in 07-AUTH-SECURITY.md.

API contracts should not duplicate security configuration in controllers.

39. HTTP Status Conventions

Recommended:

200 OK
201 Created
202 Accepted
204 No Content
400 Bad Request
401 Unauthorized
403 Forbidden
404 Not Found
409 Conflict
412 Precondition Failed
422 Unprocessable Entity
429 Too Many Requests
500 Internal Server Error
502 Bad Gateway
503 Service Unavailable

40. 400 vs 422

Use consistently.

Recommended:

400
→ malformed request / invalid syntax / impossible envelope

422
→ structurally valid request but domain/input validation failed

Exact framework mapping must remain consistent.

41. 401

Use when:

not authenticated
invalid/expired access credential
session revoked

Do not expose unnecessary reason publicly.

42. 403

Use when authenticated but:

role not allowed
resource not owned
permission denied
business security gate blocks action

43. 404 Privacy

For sensitive ownership boundaries, it is acceptable to return:

404

instead of revealing existence of another user's resource.

Use consistently.

44. 409 Conflict

Use for current-state conflicts such as:

duplicate active payout
funded mode immutable
resource version conflict
already-reviewed state
idempotency mismatch

45. 503

Use when a required subsystem is unavailable.

Examples:

Trading Engine unavailable
Market feed unavailable
critical provider unavailable

Domain-specific stable error code must still be supplied.

46. Validation Errors

Example:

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

Do not expose internal Zod stack structures directly.

47. Query Pagination

Preferred large-list pagination:

cursor

Example:

GET /trades?limit=50&cursor=ey...

48. Pagination Parameters

Standard:

limit
cursor

Recommended maximum:

100

unless endpoint specifically requires another limit.

Server validates maximum.

49. Pagination Response

{
  "data": [],
  "meta": {
    "requestId": "req_...",
    "nextCursor": "ey...",
    "hasMore": true
  }
}

50. Cursor Opaqueness

Clients must treat cursor as opaque.

Do not require clients to parse internal DB IDs/timestamps from it.

51. Offset Pagination

May be used for small static datasets.

Avoid deep offset pagination for:

Trades
Audit Logs
Security Events
Payments
Payouts
Notifications
Support messages
Admin queues

52. Standard Sorting

Recommended query:

sort=<field>
order=asc|desc

Example:

GET /admin/payouts?sort=createdAt&order=asc

Only allowlisted fields.

53. Multi-Sort

Not required at launch unless a specific admin table needs it.

Avoid arbitrary SQL order expressions from client input.

54. Date Filters

Standard:

from
to

ISO-8601 timestamps.

Example:

?from=2026-08-01T00:00:00Z&to=2026-08-31T23:59:59Z

55. Relative Date Presets

Frontend presets such as:

Today
7D
30D
MTD
YTD

should normally resolve to explicit from/to before API call.

Server may additionally support explicit named presets for admin analytics where documented.

56. Filter Allowlist

Never expose generic:

field
operator
raw SQL value

without explicit safe parser.

Each endpoint declares supported filter fields/operators.

57. Standard Filter Operators

Where needed:

eq
in
gte
lte
contains
has

Implementation may use explicit query parameters rather than a generic operator grammar.

58. Admin Advanced Filtering

Admin list endpoints may support a bounded structured filter body for complex saved views.

Recommended:

POST /admin/<resource>/search

Request:

{
  "filters": [
    {
      "field": "status",
      "operator": "IN",
      "value": ["ACTIVE", "PENDING_ADMIN_REVIEW"]
    },
    {
      "field": "createdAt",
      "operator": "GTE",
      "value": "2026-08-01T00:00:00Z"
    }
  ],
  "sort": {
    "field": "createdAt",
    "direction": "DESC"
  },
  "limit": 50,
  "cursor": null
}

59. Admin Filter Safety

Server validates:

filter field allowlist
operator allowlist
value schema
maximum filters
maximum list lengths
date ranges
sort fields
page size

No raw column names from untrusted input.

60. Saved Views

Saved views are user/admin preferences.

They may persist:

filters
sort
visible columns
column order
density
date range preference

They are not business truth.

Suggested endpoints:

GET    /me/saved-views
POST   /me/saved-views
PATCH  /me/saved-views/:id
DELETE /me/saved-views/:id

Admin-specific views may use an admin namespace.

61. Field Selection

Do not implement unrestricted GraphQL-like arbitrary field selection in REST at launch.

Return purpose-designed DTOs.

62. Expand Parameters

Limited expansion may be supported when beneficial.

Example:

?include=summary,risk

Only explicit allowlisted expansions.

Avoid recursive object graphs.

63. Resource Version

Mutable business resources may expose:

{
  "version": 12
}

for optimistic concurrency.

64. If-Match

Where used:

If-Match: "12"

If stale:

412 Precondition Failed

Error:

RESOURCE_VERSION_CONFLICT

65. Optimistic Versioning Is Not Enough

Critical financial actions still require:

database transaction
row lock
unique constraint
idempotency

where appropriate.

66. Authentication Routes — Trader

POST /auth/register
POST /auth/verify-email
POST /auth/resend-verification
POST /auth/login
POST /auth/refresh
POST /auth/logout
POST /auth/logout-all
POST /auth/forgot-password
POST /auth/reset-password
GET  /auth/sessions
DELETE /auth/sessions/:sessionId

67. Register Request

{
  "firstName": "Naveen",
  "lastName": "MK",
  "email": "user@example.com",
  "country": "IN",
  "password": "example-password",
  "passwordConfirmation": "example-password",
  "acceptTerms": true,
  "acceptPrivacy": true,
  "acceptRiskDisclosure": true,
  "acceptMarketing": false
}

68. Register Response

{
  "data": {
    "userId": "018f...",
    "displayId": "#000000421",
    "emailVerificationRequired": true
  },
  "meta": {
    "requestId": "req_..."
  }
}

Do not issue full trading session if the product requires verified email first.

69. Verify Email

Request:

{
  "token": "<single-use-token>"
}

Response:

{
  "data": {
    "verified": true
  },
  "meta": {
    "requestId": "req_..."
  }
}

70. Verification Resend

POST /auth/resend-verification

Request:

{
  "email": "user@example.com"
}

Public response remains enumeration-safe.

71. Trader Login Request

{
  "email": "user@example.com",
  "password": "..."
}

Device identifier may be supplied through approved cookie/header mechanism, not trusted as identity.

72. Trader Login Success

Response body:

{
  "data": {
    "user": {
      "id": "018f...",
      "displayId": "#000000421",
      "firstName": "Naveen",
      "lastName": "MK",
      "emailVerified": true,
      "status": "ACTIVE"
    },
    "session": {
      "id": "018f...",
      "expiresAt": "2026-09-05T10:00:00Z"
    }
  },
  "meta": {
    "requestId": "req_..."
  }
}

Access/refresh credentials are established via secure cookies.

Do not return raw JWT to browser JavaScript by default.

73. Trader Refresh

POST /auth/refresh

Requires:

refresh cookie
CSRF
Origin validation

On success:

rotate refresh credential
issue new access JWT
return session-safe response

74. Refresh Response

Recommended:

{
  "data": {
    "refreshed": true
  },
  "meta": {
    "requestId": "req_..."
  }
}

Do not include raw refresh secret.

75. Logout

POST /auth/logout

Revokes current session and clears cookies.

76. Logout All

POST /auth/logout-all

Revokes all Trader sessions.

77. Session List

GET /auth/sessions

Response item:

{
  "id": "018f...",
  "current": true,
  "device": "Chrome on Fedora",
  "userAgent": "...",
  "ip": "203.0.113.10",
  "approximateLocation": "Chennai, IN",
  "createdAt": "2026-08-28T08:00:00Z",
  "lastActiveAt": "2026-08-29T10:00:00Z",
  "expiresAt": "2026-09-04T08:00:00Z"
}

Approximate location may be null.

78. Session Revoke

DELETE /auth/sessions/:sessionId

A Trader can revoke only their own session.

79. Forgot Password

{
  "email": "user@example.com"
}

Always return generic success-style response if request shape is valid.

80. Reset Password

{
  "token": "...",
  "newPassword": "...",
  "newPasswordConfirmation": "..."
}

Successful reset revokes existing sessions.

81. Current User

GET /me

Response contains user-safe profile and account summary.

82. Trader Profile

GET   /me/profile
PATCH /me/profile

No generic mutation of:

role
status
KYC approval
fraud state
funded mode

83. Trader Security

GET /me/security

May summarize:

activeSessionCount
sessionLimit
recentSecurityEvents where product exposes them

84. Trader Preferences

Suggested:

GET   /me/preferences
PATCH /me/preferences

Preferences may include:

theme
table density
display timezone
default account

They do not alter broker/risk timezone.

85. Challenge Product Catalog

GET /challenge-products
GET /challenge-products/:id

86. Challenge Product Response

Example:

{
  "data": {
    "id": "product-id",
    "model": "TWO_STEP",
    "accountSize": "100000.00",
    "basePrice": "100.00",
    "dailyLossPercent": "2.0000",
    "maxDrawdownPercent": "4.0000",
    "phaseDurationDays": 30,
    "phases": [
      {
        "phase": 1,
        "profitTargetPercent": "7.5000"
      },
      {
        "phase": 2,
        "profitTargetPercent": "7.5000"
      }
    ],
    "active": true
  }
}

87. Coupon Validation

POST /checkout/coupon/validate

Request:

{
  "challengeProductId": "...",
  "couponCode": "SUMMER100"
}

88. Coupon Validation Response

{
  "data": {
    "valid": true,
    "baseAmount": "100.00",
    "discountAmount": "100.00",
    "finalAmount": "0.00",
    "code": "SUMMER100"
  },
  "meta": {
    "requestId": "req_..."
  }
}

Validation does not consume coupon.

Consumption occurs atomically with order creation.

89. Affiliate Code Check

Checkout-level code check:

POST /checkout/affiliate/validate

Request:

{
  "challengeProductId": "...",
  "affiliateCode": "ALPHA"
}

Response states whether code is currently usable.

No permanent attribution is created until purchase/order transaction is committed.

90. Coupon + Affiliate Mutual Exclusion

Challenge-order request may include:

couponCode
OR
affiliateCode

Never both.

Error:

CHECKOUT_PROMOTION_CONFLICT

91. Challenge Order Creation

POST /challenge-orders

Requires:

Idempotency-Key

92. Challenge Order — Paid Request

{
  "challengeProductId": "...",
  "affiliateCode": "ALPHA"
}

or coupon alternative.

93. Paid Challenge Order Response

{
  "data": {
    "orderId": "018f...",
    "status": "AWAITING_PAYMENT",
    "pricing": {
      "baseAmount": "100.00",
      "discountAmount": "0.00",
      "finalAmount": "100.00"
    },
    "payment": {
      "supportedAssets": [
        {
          "asset": "BTC",
          "networks": ["PROVIDER_CONFIGURED"]
        },
        {
          "asset": "USDT",
          "networks": ["PROVIDER_CONFIGURED"]
        }
      ]
    }
  },
  "meta": {
    "requestId": "req_..."
  }
}

Do not hardcode USDT network in API contract.

94. Free Challenge Order

If final amount is zero:

coupon consumed
→ order COMPLETED
→ challenge created

in one safe workflow.

Response:

{
  "data": {
    "orderId": "...",
    "status": "COMPLETED",
    "challengeId": "...",
    "paymentRequired": false
  }
}

95. Challenge Order Read

GET /challenge-orders
GET /challenge-orders/:id

Filters:

status
from
to

96. Challenge Payment Start

If provider requires explicit asset/network selection:

POST /challenge-orders/:id/payment

Request:

{
  "asset": "USDT",
  "network": "CONFIGURED_NETWORK"
}

Provider-specific address/reference returned in normalized form.

97. Payment Status

Trader:

GET /challenge-orders/:id/payment

Response uses normalized Payment state:

CREATED
AWAITING_PAYMENT
DETECTED
CONFIRMING
CONFIRMED
MISMATCH_REVIEW
EXPIRED
FAILED
REFUNDED

98. Payment Response

Example:

{
  "data": {
    "paymentId": "...",
    "status": "CONFIRMING",
    "asset": "USDT",
    "network": "CONFIGURED_NETWORK",
    "expectedAmount": "100.00",
    "receivedAmount": "100.00",
    "providerConfirmations": null,
    "confirmedAt": null
  }
}

Do not promise a hardcoded confirmation count.

99. Challenge Routes

GET /challenges
GET /challenges/:challengeId
GET /challenges/:challengeId/phases
GET /challenge-phases/:phaseId
POST /challenge-phases/:phaseId/reset-order

100. Challenge List Filters

Trader:

status
model
from
to

Optional search:

displayId

101. Challenge Detail

Response includes:

model
size
status
current phase
phase history
purchase source
progress summary
review status
reset availability

Do not allow Trader to mutate review outcome.

102. Challenge Phase Detail

Example conceptual response:

{
  "data": {
    "id": "...",
    "displayId": "2S1P000421",
    "phase": 1,
    "status": "ACTIVE",
    "startedAt": "2026-08-29T08:00:00Z",
    "deadlineAt": "2026-09-28T08:00:00Z",
    "target": {
      "requiredPercent": "7.5000",
      "currentNetProfit": "4200.00",
      "reached": false
    },
    "consistency": {
      "currentPercent": "18.4000",
      "requiredMaximumPercent": "20.0000",
      "compliant": true
    },
    "scalping": {
      "currentPercent": "12.1000",
      "requiredMaximumPercent": "20.0000",
      "completionHold": false
    }
  }
}

103. Challenge Progress

Dedicated response:

GET /challenge-phases/:phaseId/progress

May return:

target
daily loss
max DD
consistency
scalping
warnings
deadline
review eligibility

This is a read model, not a mutation endpoint.

104. Challenge Daily Risk DTO

Example:

{
  "dailyLoss": {
    "reference": "100000.00",
    "floor": "98000.00",
    "equity": "99640.00",
    "remainingBuffer": "1640.00",
    "brokerDay": "2026-08-29",
    "source": "STARTING_BALANCE"
  }
}

After first rollover source may indicate normal EOD snapshot.

105. Challenge Max DD DTO

{
  "maximumDrawdown": {
    "type": "TRAILING_BALANCE",
    "reference": "101200.00",
    "floor": "97152.00",
    "equity": "99640.00",
    "remainingBuffer": "2488.00"
  }
}

106. Completion Hold DTO

P0-004B challenge progress preserves `target.requiredNetProfit` and `target.currentNetProfit` and
adds exact decimal strings `target.currentEquity` and `target.targetEquity`.
`target.reached` and `completion.targetReached` compare persisted equity with
`startingBalance + requiredProfit`, without rounding the target for comparison.
Completion additionally requires settled equity, no open positions, no unfilled
PENDING/ACCEPTED/TRIGGERED orders, and all captured qualification/risk gates.
`consistency.requiredMaximumPercent` comes from the purchased version: 40% for new v2 One-Step
accounts, 50% for v1, and unchanged historical Two/Three-Step rules.

The authenticated Worker-only command is
`POST /internal/challenges/attempts/:attemptId/evaluate-completion` under `/api/v1`.
It requires configured internal Bearer authentication and rejects Browser Origin headers.
It returns only `data.type` (`REQUESTED`, `REPLAYED`, `NOT_ELIGIBLE`, or the existing unresolved
boundary results), delegating DB authority and immutable review evidence to the lifecycle use case.

Examples:

{
  "completion": {
    "targetReached": true,
    "eligibleForAdminReview": false,
    "holdReasons": [
      "SCALPING_CONTRIBUTION_ABOVE_LIMIT"
    ]
  }
}

Consistency and scalping holds must not be represented as FAILED.

For Challenge progress/read models, `consistency.currentPercent` and `scalping.currentPercent` are nullable. They must be null when the corresponding total net profit is non-positive, because the ratio is undefined. When total net profit is positive the value is present. Consistency may exceed 100; scalping contribution may be negative or exceed 100. API/contracts validation must preserve these representable values rather than clamp them.

107. Challenge Reset Order

POST /challenge-phases/:phaseId/reset-order

Requires:

Idempotency-Key

Server computes price.

Client does not submit reset multiplier.

108. Trading Account Routes

GET /trading-accounts
GET /trading-accounts/:accountId
GET /trading-accounts/:accountId/snapshot
GET /trading-accounts/:accountId/events
GET /trading-accounts/:accountId/positions
GET /trading-accounts/:accountId/orders
GET /trading-accounts/:accountId/trades

109. Trading Account List Filters

purpose
status
model
phase
fundedMode
competitionId

Search:

displayId

110. Trading Account Snapshot

Example:

{
  "data": {
    "id": "...",
    "displayId": "2S1P000421",
    "purpose": "CHALLENGE",
    "status": "ACTIVE",
    "balance": "100000.00",
    "equity": "99840.25",
    "floatingPnl": "-159.75",
    "usedMargin": "3200.00",
    "freeMargin": "96640.25",
    "openPositions": 2,
    "pendingOrders": 1,
    "feed": {
      "state": "LIVE",
      "updatedAt": "2026-08-29T10:30:00.120Z"
    },
    "sequence": 48122
  }
}

111. Trading Commands

REST command surface:

POST /trading-accounts/:accountId/orders
POST /trading-accounts/:accountId/orders/:orderId/cancel
POST /trading-accounts/:accountId/positions/:positionId/modify
POST /api/v1/trading/accounts/:accountId/positions/:positionId/close
POST /trading-accounts/:accountId/positions/close-all

112. Trading clientCommandId

Every trading command request includes:

{
  "clientCommandId": "uuid"
}

This is independent of HTTP Idempotency-Key.

Engine uses it to deduplicate command execution.

113. Market Order Request

{
  "clientCommandId": "uuid",
  "type": "MARKET",
  "side": "BUY",
  "symbol": "EURUSD",
  "volume": "1.00",
  "stopLoss": "1.08000",
  "takeProfit": "1.09500"
}

stopLoss and takeProfit may be null.

114. Limit Order Request

{
  "clientCommandId": "uuid",
  "type": "LIMIT",
  "side": "BUY",
  "symbol": "EURUSD",
  "volume": "1.00",
  "price": "1.08000",
  "stopLoss": null,
  "takeProfit": "1.09000"
}

115. Stop Order Request

{
  "clientCommandId": "uuid",
  "type": "STOP",
  "side": "BUY",
  "symbol": "EURUSD",
  "volume": "1.00",
  "price": "1.09000",
  "stopLoss": "1.08500",
  "takeProfit": "1.10000"
}

116. Trading Command Response

Possible accepted market response:

{
  "data": {
    "clientCommandId": "uuid",
    "status": "FILLED",
    "orderId": "...",
    "executionId": "...",
    "positionId": "...",
    "fill": {
      "price": "1.08457",
      "volume": "1.00"
    }
  },
  "meta": {
    "requestId": "req_..."
  }
}

117. Pending Accepted Response

{
  "data": {
    "clientCommandId": "uuid",
    "status": "PENDING",
    "orderId": "...",
    "triggerPrice": "1.09000"
  }
}

118. Command Uncertain Timeout

If API times out after forwarding to Engine, it must not tell client to blindly retry with a new clientCommandId.

Recommended error/state:

COMMAND_OUTCOME_UNKNOWN

Client should query command/order status using the same command ID if contract supports it.

119. Command Status

Recommended:

GET /trading-accounts/:accountId/commands/:clientCommandId

Response can return original final outcome.

120. Cancel Pending Order

POST /trading-accounts/:accountId/orders/:orderId/cancel

Request:

{
  "clientCommandId": "uuid"
}

121. Modify Position

POST /trading-accounts/:accountId/positions/:positionId/modify

Request:

{
  "clientCommandId": "uuid",
  "stopLoss": "1.08100",
  "takeProfit": "1.09600"
}

Use null to remove SL/TP where allowed.

122. Partial Close

POST /api/v1/trading/accounts/:accountId/positions/:positionId/close

Requires authenticated trader cookies, existing origin/CSRF proof and an `Idempotency-Key`
header matching `[A-Za-z0-9._:-]{1,128}`. `accountId` is the public account ID;
`positionId` is a UUID. The API resolves ownership before calling the authoritative Engine.

Request:

{
  "volume": "0.50"
}

Volume is a positive canonical decimal string with at most 16 integer and 8 fractional
digits, less than the current open volume for a partial close. The same route handles
full close. No separate public partial-close endpoint is used by the terminal.

123. Full Close

POST /api/v1/trading/accounts/:accountId/positions/:positionId/close

Request:

{
  "volume": "1.00000000"
}

Send the exact current `openVolume` and the same authentication/CSRF/idempotency headers
as partial close. Response status is 200 with `{ data, meta: { requestId } }`; `data`
contains `executionId`, `positionId`, `closedVolume`, `remainingVolume`,
`positionVersion` (string), `balance`, `realizedPnl`, `netRealizedPnl`,
`openingRequiredMargin`, `dailyRiskState` and `replayed` (boolean). Existing errors use
`{ error: { code, message }, meta }`. Engine serialization and durable replay remain
authoritative for stale positions and racing SL/TP, liquidation or manual closes.

124. Close All

POST /trading-accounts/:accountId/positions/close-all

Request:

{
  "clientCommandId": "uuid"
}

125. Trading Command Trust

Server ignores client-supplied:

balance
equity
margin
fill price
risk state
spread
commission
swap
drawdown floor
profit target status

126. Trading Error Codes

Stable examples:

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

127. Trading Rejection Details

Example:

{
  "error": {
    "code": "OPEN_POSITION_LIMIT_REACHED",
    "message": "The account has reached its open-position limit.",
    "details": {
      "currentOpenPositions": 10,
      "maximumOpenPositions": 10
    }
  }
}

Do not include sensitive internal Engine state.

128. Positions Collection

GET /trading-accounts/:accountId/positions

Filters:

symbol
side
profitState

129. Position DTO

{
  "id": "...",
  "symbol": "XAUUSD",
  "side": "BUY",
  "volume": "1.00",
  "entryPrice": "2500.10",
  "currentPrice": "2504.20",
  "stopLoss": "2488.00",
  "takeProfit": "2525.00",
  "floatingPnl": "410.00",
  "openedAt": "2026-08-29T09:30:00Z"
}

130. Orders Collection

GET /trading-accounts/:accountId/orders

Filters:

status
type
symbol
side
from
to

131. Trades Collection

GET /trading-accounts/:accountId/trades

Filters:

from
to
symbol
side
result
orderType
durationMin
durationMax
scalping
newsWindow
pnlMin
pnlMax
volumeMin
volumeMax

Sort allowlist:

openedAt
closedAt
netPnl
duration

132. Trade DTO

{
  "id": "...",
  "displayId": "TR-...",
  "symbol": "XAUUSD",
  "side": "BUY",
  "volume": "1.00",
  "entryPrice": "2500.10",
  "exitPrice": "2505.00",
  "grossPnl": "490.00",
  "commission": "-10.00",
  "swap": "0.00",
  "netPnl": "480.00",
  "openedAt": "2026-08-29T09:30:00Z",
  "closedAt": "2026-08-29T10:00:00Z",
  "durationSeconds": 1800,
  "scalping": false,
  "newsWindow": false
}

133. Account Events

GET /trading-accounts/:accountId/events

Cursor paginated.

May include:

ORDER_ACCEPTED
ORDER_REJECTED
POSITION_OPENED
POSITION_CLOSED
RISK_WARNING
BREACH_STARTED
BREACH_COMPLETED
SCALING_TARGET_REACHED
ACCOUNT_LOCKED

134. Analytics Routes

GET /analytics/accounts/:accountId/summary
GET /analytics/accounts/:accountId/equity-curve
GET /analytics/accounts/:accountId/calendar
GET /analytics/accounts/:accountId/symbols
GET /analytics/accounts/:accountId/sessions
GET /analytics/accounts/:accountId/days
GET /analytics/accounts/:accountId/time-of-day
GET /analytics/accounts/:accountId/duration
GET /analytics/accounts/:accountId/long-short
GET /analytics/accounts/:accountId/risk
GET /analytics/accounts/:accountId/consistency
GET /analytics/accounts/:accountId/scalping

135. Analytics Filters

Standard:

from
to
symbol
side
session
result
durationMin
durationMax
displayZone

Rule accounting remains broker-day based.

displayZone changes display aggregation only where semantically allowed.

136. Analytics Summary

Example:

{
  "data": {
    "netPnl": "4120.00",
    "tradeCount": 82,
    "winRate": "58.5366",
    "averageWin": "210.43",
    "averageLoss": "-145.21",
    "averageDurationSeconds": 1920,
    "bestTrade": "810.00",
    "worstTrade": "-390.00"
  }
}

Do not expose undefined metrics without a documented formula.

137. Equity Curve

Response points:

{
  "timestamp": "2026-08-29T10:00:00Z",
  "balance": "101200.00",
  "equity": "101050.00"
}

Use bounded/downsampled series where necessary.

138. Calendar Analytics

Return broker-day aggregates and display metadata.

Example:

{
  "brokerDay": "2026-08-29",
  "netPnl": "420.00",
  "tradeCount": 5,
  "warningCount": 0
}

139. KYC Routes — Trader

GET  /kyc/case
POST /kyc/submissions
GET  /kyc/submissions
POST /kyc/uploads/init
POST /kyc/uploads/complete

Exact upload flow depends on StorageProvider.

140. KYC Case DTO

Before KYC is required, no physical KYC case exists; the read model returns `NOT_REQUIRED`. A
persisted case begins at `REQUIRED` and is triggered by final Challenge approval or a finalized
Competition REAL cash-prize entitlement.

{
  "data": {
    "status": "REQUIRED",
    "requiredDocuments": [
      "GOVERNMENT_ID",
      "SELFIE",
      "PROOF_OF_ADDRESS"
    ],
    "latestSubmissionId": null,
    "resubmissionReason": null
  }
}

141. KYC Upload Init

Request:

{
  "documentType": "GOVERNMENT_ID",
  "fileName": "passport.jpg",
  "contentType": "image/jpeg",
  "sizeBytes": 1048576
}

Server validates size/type and returns authorized upload contract.

Do not expose permanent storage credentials.

142. KYC Submission

{
  "firstName": "...",
  "lastName": "...",
  "dateOfBirth": "2000-01-01",
  "country": "IN",
  "address": {
    "line1": "...",
    "city": "...",
    "region": "...",
    "postalCode": "...",
    "country": "IN"
  },
  "phone": "...",
  "documents": [
    {
      "type": "GOVERNMENT_ID",
      "uploadId": "..."
    }
  ]
}

143. Funded Routes

GET  /funded-accounts
GET  /funded-accounts/:id
POST /funded-accounts/:id/select-mode
POST /funded-accounts/:id/reset-order
GET  /funded-accounts/:id/scaling
GET  /funded-accounts/:id/payout-eligibility
POST /funded-accounts/:id/payouts

144. Funded Mode Selection

Request:

{
  "mode": "NON_SCALING"
}

or:

{
  "mode": "SCALING"
}

Requires:

Idempotency-Key

145. Funded Mode Immutable Error

Conflicting repeated mode selection:

FUNDED_MODE_IMMUTABLE

Recommended status:

409

146. Funded Detail

Response should include:

mode
size
baseline
balance
equity
static DD
payoutable profit
scaling state
account status

Only relevant fields need values.

147. Funded Static Risk

Example:

{
  "staticDrawdown": {
    "reference": "100000.00",
    "floor": "98000.00",
    "equity": "103200.00",
    "remainingBuffer": "5200.00"
  }
}

148. Scaling DTO

{
  "data": {
    "level": 2,
    "maximumLevel": 5,
    "currentSize": "200000.00",
    "baseline": "200000.00",
    "targetEquity": "204000.00",
    "currentEquity": "203100.00",
    "paidQualifyingPayouts": 1,
    "requiredPaidQualifyingPayouts": 2,
    "state": "ACTIVE"
  }
}

Target basis is Equity.

149. Scaling Target State

When reached:

{
  "state": "TARGET_REACHED_LOCKED",
  "targetEquity": "204000.00",
  "qualifyingGrossAmount": "4000.00",
  "tradingLocked": true
}

This state is only returned after server/Engine authoritative detection.

150. Scaling Liquidation Progress

If the Engine exposes operation progress:

{
  "state": "SETTLING",
  "pendingOrdersRemaining": 0,
  "openPositionsRemaining": 1
}

Do not imply payout finality before settlement completes.

151. Funded Reset Order

POST /funded-accounts/:id/reset-order

Allowed only:

failed NON_SCALING funded account

Server computes:

1.5% account size

Client does not submit price.

152. Payout Eligibility

GET /funded-accounts/:id/payout-eligibility

153. Non-Scaling Payout Eligibility Response

{
  "data": {
    "eligible": true,
    "payoutMode": "NON_SCALING",
    "maximumGrossAmount": "4000.00",
    "minimumAmount": "50.00",
    "openPositions": 0,
    "pendingOrders": 0,
    "blockingReasons": []
  }
}

154. Scaling Payout Eligibility Response

{
  "data": {
    "eligible": true,
    "payoutMode": "SCALING",
    "qualifyingGrossAmount": "2000.00",
    "traderShareAmount": "1000.00",
    "firmShareAmount": "1000.00",
    "openPositions": 0,
    "pendingOrders": 0,
    "targetState": "LOCKED_READY_FOR_PAYOUT"
  }
}

The exact split comes from server-side funded/scaling rules.

155. Payout Request

POST /funded-accounts/:id/payouts

Requires:

Idempotency-Key

and password re-auth according to security policy.

156. Payout Request — Non-Scaling

{
  "amount": "1000.00",
  "asset": "USDT",
  "network": "CONFIGURED_NETWORK",
  "walletAddress": "...",
  "confirmWalletAddress": "...",
  "password": "..."
}

157. Payout Request — Scaling

Client may omit/submit the fixed amount depending final API design.

Preferred:

{
  "asset": "USDT",
  "network": "CONFIGURED_NETWORK",
  "walletAddress": "...",
  "confirmWalletAddress": "...",
  "password": "..."
}

Server obtains exact qualifying amount from locked scaling cycle.

Do not trust a client-supplied qualifying amount.

158. Payout Creation Response

{
  "data": {
    "id": "...",
    "status": "REQUESTED",
    "requestedGrossAmount": "1000.00",
    "asset": "USDT",
    "network": "CONFIGURED_NETWORK",
    "walletMasked": "TQ8...9AV",
    "requestedAt": "2026-08-29T10:00:00Z"
  }
}

159. Payout Read Routes

GET /payouts
GET /payouts/:id

Filters:

accountId
status
asset
from
to

160. Trader Payout DTO

Trader-facing response excludes:

blockchain TXID/hash
provider secret metadata
internal fraud linkage
admin-only notes

161. Payout State Timeline

May include:

{
  "statusHistory": [
    {
      "status": "REQUESTED",
      "at": "2026-08-29T10:00:00Z"
    },
    {
      "status": "UNDER_REVIEW",
      "at": "2026-08-29T10:10:00Z"
    }
  ]
}

162. Payout Immutable Destination

No route exists to:

PATCH payout wallet
PATCH payout asset
PATCH payout network

after submission.

This is intentional.

163. Affiliate Trader API

GET  /affiliate
POST /affiliate/activate
GET  /affiliate/codes
POST /affiliate/code/check
PATCH /affiliate/code
GET  /affiliate/attributions
GET  /affiliate/commissions
GET  /affiliate/payouts
POST /affiliate/payouts

164. Affiliate Activation

If affiliate program requires explicit activation:

POST /affiliate/activate

Response returns created profile and generated code.

165. Affiliate Code Check

POST /affiliate/code/check

Request:

{
  "code": "NAVEEN"
}

Response:

{
  "data": {
    "available": true,
    "normalizedCode": "NAVEEN"
  }
}

166. Affiliate Code Update

PATCH /affiliate/code

Request:

{
  "code": "NAVEEN"
}

Server enforces platform-wide uniqueness atomically.

167. Affiliate Tier

Canonical commission thresholds come from Product/Business Rules.

API returns computed current tier/rate.

Do not hardcode tier tables independently in frontend.

168. Affiliate Attribution

Attribution is purchase-level/code-based.

Response item may include:

purchase
challenge product
paid amount
commission rate
commission amount
status

No cookie ownership semantics.

169. Affiliate Self-Referral

Self-referral is allowed.

API must not reject solely because:

affiliate.userId == buyer.userId

170. Affiliate Payout Request

Uses same supported crypto payout rail concept as funded payouts.

Request fields:

asset
network
wallet
confirm wallet
amount if partial payouts are allowed by authoritative affiliate payout rules

Threshold remains server-configured.

171. Competitions — Trader

GET  /competitions
GET  /competitions/:id
POST /competitions/:id/join
GET  /competitions/:id/leaderboard
GET  /competitions/:id/me

172. Competition Filters

status
registration
from
to

173. Competition Join

Requires current eligibility.

Free at launch.

Response returns:

registration status
competition account ID

when created/available.

174. Leaderboard

Cursor or rank-window pagination.

Response fields:

rank
participant display
metric
status
test/demo label

TEST/DEMO/SIMULATION participants are visibly marked and excluded from real-prize qualification.

175. Certificates

GET /certificates
GET /certificates/:id
GET /certificates/:id/download

Filters:
- type (CHALLENGE_PASSED | FUNDED_TRADER | PAYOUT | COMPETITION_ACHIEVEMENT)
- from
- to

176. Certificate Download

Use authenticated trader authorization.
Response may:
- stream file
- or return short-lived authorized download URL.

Launch public certificate verification: DISABLED.
Do NOT add public verification endpoints (such as GET /certificates/verify/:hash) or QR verification endpoints at launch.

177. Notifications

GET  /notifications
GET  /notifications/unread-count
POST /notifications/:id/read
POST /notifications/read-all

Cursor pagination.

178. Notification Filters

Optional:

unread
category
from
to

No full standalone notifications page is required in frontend.

179. Notification DTO

{
  "id": "...",
  "category": "PAYOUT",
  "title": "Payout under review",
  "message": "Your payout request is now under review.",
  "read": false,
  "createdAt": "2026-08-29T10:00:00Z",
  "deepLink": "/payouts?id=..."
}

Deep link must be internal/allowlisted, not arbitrary external URL.

180. Support — Trader

GET  /support/tickets
POST /support/tickets
GET  /support/tickets/:id
POST /support/tickets/:id/messages
POST /support/tickets/:id/reopen

181. Ticket Creation

{
  "category": "TRADING",
  "subject": "Execution question",
  "description": "...",
  "relatedAccountId": "...",
  "relatedTradeId": "...",
  "attachments": []
}

Only relation fields relevant to category need be supplied.

Server validates ownership.

182. Support Message

{
  "message": "...",
  "attachments": []
}

Rate limited.

183. Support Ticket Filters

Trader:

status
category
from
to

184. SUPER_ADMIN Auth Routes

Separate namespace:

POST /admin/auth/login
POST /admin/auth/verify-2fa
POST /admin/auth/refresh
POST /admin/auth/logout
POST /admin/auth/logout-all
GET  /admin/auth/sessions
DELETE /admin/auth/sessions/:sessionId
POST /admin/auth/reauth

185. Admin Login Step 1

Request:

{
  "email": "admin@example.com",
  "password": "..."
}

Successful password step does not create full Admin session.

186. Admin Login Step 1 Response

{
  "data": {
    "twoFactorRequired": true,
    "challengeExpiresAt": "2026-08-29T10:05:00Z"
  }
}

Restricted pre-auth credential is established according to Auth/Security.

187. Verify Admin 2FA

{
  "code": "123456"
}

or recovery-code alternative where endpoint design permits.

On success:

create Admin session
issue Admin access/refresh cookies

188. Admin Re-Auth

POST /admin/auth/reauth

Request:

{
  "password": "...",
  "totpCode": "123456",
  "scope": "PAYOUT_PROVIDER_SEND"
}

Response:

{
  "data": {
    "reauthenticated": true,
    "scope": "PAYOUT_PROVIDER_SEND",
    "expiresAt": "2026-08-29T10:05:00Z"
  }
}

Exact proof may be server-side/session-bound rather than exposed bearer token.

189. Admin API Authorization

All /admin/* routes require:

authenticated Admin session
SUPER_ADMIN
current permission/security state

Critical endpoints additionally require recent scoped re-auth.

190. Admin Global Search

GET /admin/search?q=

Supported search includes:

user display ID
name
email
phone
account display ID
trade/order ID
payment ID
payout ID
challenge ID
competition ID
ticket ID
affiliate code
coupon code
provider reference where permitted
correlation ID

191. Global Search Result

{
  "type": "USER",
  "id": "...",
  "displayId": "#000000421",
  "title": "Naveen MK",
  "subtitle": "user@example.com",
  "status": "ACTIVE"
}

Return typed, permission-safe DTOs.

192. Admin Dashboard Summary

Suggested:

GET /admin/dashboard/summary

Query:

from
to
compare=previous_period

Response groups:

customers
challenges
finance
trading
operations
system

193. Admin Dashboard Charts

Suggested endpoints:

GET /admin/dashboard/revenue-trend
GET /admin/dashboard/payout-trend
GET /admin/dashboard/challenge-funnel
GET /admin/dashboard/challenge-outcomes
GET /admin/dashboard/risk-breaches
GET /admin/dashboard/payment-health
GET /admin/dashboard/payout-sla

Each supports bounded date filters.

194. Chart Drill-Down

Charts should return enough dimension keys to open underlying filtered list.

Example chart point:

{
  "date": "2026-08-28",
  "status": "FAILED",
  "count": 42,
  "drilldown": {
    "resource": "CHALLENGES",
    "filters": {
      "status": ["FAILED"],
      "from": "2026-08-28T00:00:00Z",
      "to": "2026-08-28T23:59:59Z"
    }
  }
}

Frontend need not invent filter semantics.

195. Admin Users

GET  /admin/users
POST /admin/users/search
GET  /admin/users/:id
POST /admin/users/:id/suspend
POST /admin/users/:id/reactivate
GET  /admin/users/:id/sessions
POST /admin/users/:id/logout-all

196. Admin User Filters

Support:

status
country
kycStatus
createdFrom
createdTo
lastLoginFrom
lastLoginTo
funded
fundedAllocationMin
fundedAllocationMax
fraudFlag
affiliate
openSupportTicket

197. Admin User Detail Tabs

Read APIs may be split or aggregated.

Potential:

GET /admin/users/:id/overview
GET /admin/users/:id/accounts
GET /admin/users/:id/challenges
GET /admin/users/:id/funded
GET /admin/users/:id/payments
GET /admin/users/:id/payouts
GET /admin/users/:id/support
GET /admin/users/:id/security
GET /admin/users/:id/fraud
GET /admin/users/:id/audit

Avoid one giant unbounded response.

198. User Suspension

POST /admin/users/:id/suspend

Request:

{
  "reason": "..."
}

Requires confirmation in UI.

Security effects handled server-side.

199. Admin Trading Accounts

GET  /admin/trading-accounts
POST /admin/trading-accounts/search
GET  /admin/trading-accounts/:id
GET  /admin/trading-accounts/:id/risk
GET  /admin/trading-accounts/:id/events
GET  /admin/trading-accounts/:id/trades
GET  /admin/trading-accounts/:id/positions
GET  /admin/trading-accounts/:id/orders

200. Admin Account Filters

Support:

purpose
status
model
phase
fundedMode
sizeMin
sizeMax
balanceMin
balanceMax
equityMin
equityMax
dailyLossUsedMin
maxDdUsedMin
targetReached
hasOpenPositions
hasPendingOrders
hasWarning
hasBreach
fraudFlag
createdFrom
createdTo

201. Admin Trades

GET  /admin/trades
POST /admin/trades/search
GET  /admin/trades/:id
POST /admin/trades/:id/corrections

Correction is a domain action, not raw PATCH.

202. Admin Trade Filters

Support:

userId
accountId
purpose
model
fundedMode
symbol
side
orderType
status
profitState
pnlMin
pnlMax
volumeMin
volumeMax
durationMin
durationMax
scalping
newsWindow
corrected
from
to
providerReference

203. Trade Correction Request

{
  "reason": "Verified technical execution error",
  "evidence": "...",
  "correction": {
    "type": "COMPENSATING_ADJUSTMENT",
    "amount": "125.00"
  }
}

Exact correction variants must match domain/ledger rules.

Never expose arbitrary execution-field editing.

204. Admin Trading Exposure

Suggested:

GET /admin/trading/exposure
GET /admin/trading/exposure/by-symbol
GET /admin/trading/exposure/top-accounts

Filters:

symbol
assetClass
purpose
model
fundedMode
accountSize
country
side

205. Exposure DTO

Example:

{
  "symbol": "XAUUSD",
  "longVolume": "120.00",
  "shortVolume": "98.00",
  "netVolume": "22.00",
  "accounts": 124,
  "floatingPnl": "-4820.00"
}

206. Admin Risk

GET  /admin/risk/accounts
POST /admin/risk/accounts/search
GET  /admin/risk/accounts/:accountId
GET  /admin/risk/breaches
GET  /admin/risk/warnings

207. Admin Risk Filters

purpose
model
phase
fundedMode
riskStatus
dailyLossUsedMin
maxDdUsedMin
consistencyMin
scalpingMin
warningCountMin
breachReason
symbol
from
to

208. Risk Detail

Response includes evidence-safe:

references
floors
current balance/equity
warning history
breach history
consistency
scalping
news events
risk timeline
rule snapshot version

209. Admin Challenge Review

GET  /admin/challenge-reviews
POST /admin/challenge-reviews/search
GET  /admin/challenge-reviews/:id
POST /admin/challenge-phases/:id/review

210. Challenge Review Request

{
  "decision": "APPROVE",
  "reason": "Requirements verified."
}

Supported:

APPROVE
HOLD
REJECT

211. Challenge Review Filters

model
phase
size
reviewAgeMin
reviewAgeMax
consistencyState
scalpingState
warningPresent
newsFlag
fraudFlag
supportDispute
country
profitPercentMin
profitPercentMax

212. Challenge Review Evidence DTO

{
  "target": {
    "required": "7.5000",
    "actual": "8.1000",
    "status": "PASS"
  },
  "consistency": {
    "requiredMaximum": "20.0000",
    "actual": "18.2000",
    "status": "PASS"
  },
  "scalping": {
    "requiredMaximum": "20.0000",
    "actual": "21.5000",
    "status": "HOLD"
  }
}

213. Admin KYC

GET  /admin/kyc
POST /admin/kyc/search
GET  /admin/kyc/:caseId
POST /admin/kyc/:caseId/review
GET  /admin/kyc/:caseId/documents/:documentId/access

214. KYC Review Request

{
  "decision": "REQUEST_RESUBMISSION",
  "reason": "Internal review rationale not returned to the Trader by default.",
  "customerSafeReason": "Please upload a readable proof of address.",
  "requiredCorrections": [
    "PROOF_OF_ADDRESS"
  ]
}

Supported decisions:

APPROVE
REJECT
REQUEST_RESUBMISSION

Only `SUPER_ADMIN` may perform this action. `reason` is internal review intelligence and must not
appear in Trader DTOs by default. `customerSafeReason` is the Trader-safe explanation and
`requiredCorrections` contains customer-actionable correction instructions where applicable.

215. KYC Admin Filters

status
country
submittedFrom
submittedTo
ageMin
duplicateIdentity
fraudFlag
fundedActivationWaiting
resubmissionCountMin

216. KYC Document Access

Return short-lived authorized access only.

Never return permanent raw storage credentials.

Every access is auditable where required.

217. Admin Payments

GET  /admin/payments
POST /admin/payments/search
GET  /admin/payments/:id
POST /admin/payments/:id/mismatch-decision
POST /admin/payments/:id/refunds

218. Payment Filters

status
asset
network
provider
expectedMin
expectedMax
receivedMin
receivedMax
mismatchType
userId
challengeModel
accountSize
providerReference
from
to
refunded

219. Payment Mismatch Decision

Exact choices remain governed by Payments document.

Request should be explicit.

Example:

{
  "decision": "MANUAL_ACCEPT",
  "reason": "..."
}

Do not invent automatic refund/credit behavior.

220. Refund Request

POST /admin/payments/:id/refunds

Requires:

Idempotency-Key

Request:

{
  "amount": "100.00",
  "reason": "..."
}

Provider/network destination details are derived safely from payment/provider data.

221. Admin Payouts

GET  /admin/payouts
POST /admin/payouts/search
GET  /admin/payouts/:id
POST /admin/payouts/:id/start-review
POST /admin/payouts/:id/approve
POST /admin/payouts/:id/reject
POST /admin/payouts/:id/cancel
POST /admin/payouts/:id/mark-processing
POST /admin/payouts/:id/provider-send
POST /admin/payouts/:id/mark-paid

222. Payout Filters

status
fundedMode
scalingLevel
requestedMin
requestedMax
eligibleMin
eligibleMax
asset
network
ageMin
slaState
kycStatus
fraudFlag
country
userId
accountId
hasPriorPayout
from
to

223. Payout Start Review

POST /admin/payouts/:id/start-review

Idempotent state transition.

224. Payout Approve

Requires:

Idempotency-Key

Request:

{
  "approvedGrossAmount": "800.00",
  "reason": "Approved after review."
}

Server ensures:

approved <= requested
approved <= eligible

Admin cannot increase.

225. Payout Reduction

When:

approved < requested

server computes:

forfeited amount

and creates financial records according to Ledger/Payout rules.

226. Payout Reject

Request:

{
  "reason": "...",
  "profitTreatment": "KEEP"
}

or:

{
  "reason": "...",
  "profitTreatment": "FORFEIT",
  "forfeitAmount": "500.00"
}

Exact allowed combinations follow payout rules.

227. Payout Cancel

Admin-only.

Request:

{
  "reason": "..."
}

Trader has no payout-cancel route.

228. Payout Provider Send

Critical endpoint:

POST /admin/payouts/:id/provider-send

Requires:

Idempotency-Key
recent scoped re-auth
approved state
provider-safe retry semantics

Do not blindly retry uncertain transfer.

229. Mark Paid

POST /admin/payouts/:id/mark-paid

Must follow provider/reconciliation rules.

Trader response still hides TXID.

230. Payout Destination Immutability — Admin

No Admin endpoint may mutate:

wallet
asset
network

after request submission.

231. Admin Scaling Reviews

GET  /admin/scaling-reviews
POST /admin/scaling-reviews/search
GET  /admin/scaling-reviews/:id
POST /admin/scaling-reviews/:id/approve
POST /admin/scaling-reviews/:id/hold
POST /admin/scaling-reviews/:id/reject-continue
POST /admin/scaling-reviews/:id/reject-breach

232. Scaling Review Decision

All decision routes require:

Idempotency-Key

and reason.

233. Scaling Approve Response

{
  "data": {
    "status": "APPROVED",
    "previousSize": "100000.00",
    "newSize": "200000.00",
    "previousBaseline": "100000.00",
    "newBaseline": "200000.00",
    "newLevel": 1,
    "paidQualifyingPayouts": 0
  }
}

Server computes transition.

Admin does not submit arbitrary new size.

234. Admin Balance Adjustment

POST /admin/funded-accounts/:id/balance-adjustments

Requires:

Idempotency-Key

and critical re-auth when security policy requires.

235. Balance Adjustment Request

{
  "direction": "DEBIT",
  "amount": "5000.00",
  "reason": "Verified technical correction"
}

Do not expose raw balance = ... mutation.

236. Balance Adjustment Response

Should expose financial consequence:

{
  "data": {
    "adjustmentId": "...",
    "previousBalance": "100000.00",
    "newBalance": "95000.00",
    "staticRiskReference": "100000.00",
    "riskReevaluated": true,
    "accountStatus": "FAILED"
  }
}

if authoritative risk outcome is immediate.

237. Admin Finance / Ledger

GET  /admin/ledger
POST /admin/ledger/search
GET  /admin/ledger/:id
GET  /admin/finance/summary
GET  /admin/finance/reconciliation

No mutation endpoint for historical ledger rows.

238. Ledger Filters

entryType
scope
userId
accountId
paymentId
payoutId
affiliateId
competitionId
amountMin
amountMax
corrected
from
to
reference

239. Ledger DTO

{
  "id": "...",
  "type": "PAYOUT_FORFEITURE",
  "scope": "FUNDED_ACCOUNT",
  "accountId": "...",
  "amount": "200.00",
  "currency": "USD",
  "createdAt": "2026-08-29T10:00:00Z",
  "reference": {
    "type": "PAYOUT",
    "id": "..."
  }
}

240. Finance Summary

Financial analytics must distinguish:

real platform cash/revenue
simulation trading balances

Do not aggregate simulated account equity into company cash.

241. Reconciliation API

GET /admin/finance/reconciliation
GET /admin/finance/reconciliation/:id
POST /admin/finance/reconciliation/:id/recheck

Any manual correction must route to the domain-specific corrective action, not generic edit.

241A. Admin Certificates

GET  /admin/certificates
GET  /admin/certificates/:id
POST /admin/certificates/:id/regenerate
POST /admin/certificates/:id/revoke

Certificate Number format: CERT-00000001, CERT-00000002...

Regenerate Request:
{
  "reason": "Corrected legal name per KYC verification",
  "auditNote": "..."
}
(Requires reason + audit; does NOT require fresh password/TOTP re-authentication).

Revoke Request:
{
  "reason": "Breach of funded agreement terms",
  "confirmation": true,
  "password": "...",
  "totpCode": "123456"
}
(Requires reason + confirmation + fresh Admin password + fresh TOTP re-authentication).

242. Admin Coupons

GET    /admin/coupons
POST   /admin/coupons
GET    /admin/coupons/:id
PATCH  /admin/coupons/:id
POST   /admin/coupons/:id/activate
POST   /admin/coupons/:id/deactivate

243. Coupon Create

Request may include:

code
type
value
usageLimit
expiry
active
minimumAmount
models
sizes
reuse policy

Validation uses authoritative coupon rules.

244. Coupon Update

Only mutable configuration fields.

Do not allow mutation of:

past redemption history
historical consumed order attribution

245. Admin Affiliates

GET  /admin/affiliates
POST /admin/affiliates/search
GET  /admin/affiliates/:id
PATCH /admin/affiliates/:id/commission-override
GET  /admin/affiliate-payouts
POST /admin/affiliate-payouts/search
POST /admin/affiliate-payouts/:id/review
POST /admin/affiliate-payouts/:id/mark-processing
POST /admin/affiliate-payouts/:id/mark-paid

246. Affiliate Filters

tier
code
overrideActive
purchaseCountMin
purchaseCountMax
earnedMin
availableMin
payoutStatus
createdFrom
createdTo
lastPurchaseFrom

247. Commission Override

Request:
{
  "ratePercent": "22.0000",
  "reason": "Top partner agreement override"
}

Override is a FULL REPLACEMENT RATE:
If tier rate is 15% and override is 22%, the effective rate becomes 22% (NOT 15% + 22%).

If override semantics allow null to remove:
{
  "ratePercent": null,
  "reason": "Return to tier rate."
}

248. Admin Competitions

GET  /admin/competitions
POST /admin/competitions
GET  /admin/competitions/:id
PATCH /admin/competitions/:id
POST /admin/competitions/:id/open-registration
POST /admin/competitions/:id/start
POST /admin/competitions/:id/end
POST /admin/competitions/:id/corrections
POST /admin/competitions/:id/test-participants

249. Test Participant Creation

Must include explicit:

TEST
DEMO
SIMULATION

type.

Server ensures those participants cannot qualify for real prizes.

250. Competition Corrections

Correction request must preserve:

before
after
reason
actor
evidence
audit

No silent leaderboard rewrite.

251. Admin Fraud Center

GET  /admin/fraud/cases
POST /admin/fraud/cases/search
GET  /admin/fraud/cases/:id
POST /admin/fraud/cases/:id/notes
POST /admin/fraud/cases/:id/assign
POST /admin/fraud/cases/:id/clear
POST /admin/fraud/cases/:id/action
GET  /admin/fraud/link-analysis

252. Fraud Filters

caseStatus
riskLevel
signalType
country
userId
accountId
sharedWallet
sharedDevice
sharedIp
duplicateKyc
createdFrom
createdTo
lastActivityFrom

253. Fraud Link Analysis

Request/query may specify one starting entity.

Example:

?userId=...

Response includes typed nodes/edges.

The API must not label correlation as confirmed fraud automatically.

254. Fraud Action

Any punitive Admin action requires:

explicit action type
reason
audit

and uses the appropriate domain use case.

No generic:

POST /fraud/cases/:id/ban-everything

without defined semantics.

255. Admin Transparency

GET  /admin/transparency
POST /admin/transparency/:metricKey/override
POST /admin/transparency/:metricKey/revert

256. Transparency Override

{
  "value": "12345",
  "reason": "Verified reporting correction",
  "expiresAt": null
}

Only metrics explicitly allowed to override.

Real-data rule remains mandatory.

257. Transparency Public API

Suggested:

GET /public/transparency

Response exposes only approved public real metrics.

No admin metadata.

258. Admin Audit Logs

GET  /admin/audit-logs
POST /admin/audit-logs/search
GET  /admin/audit-logs/:id

No delete/update.

259. Audit Filters

actorId
action
targetType
targetId
category
correlationId
ip
from
to

260. Audit DTO

{
  "id": "...",
  "actor": {
    "type": "SUPER_ADMIN",
    "id": "..."
  },
  "action": "PAYOUT_APPROVED",
  "target": {
    "type": "PAYOUT",
    "id": "..."
  },
  "reason": "...",
  "createdAt": "2026-08-29T10:00:00Z",
  "requestId": "req_..."
}

Sensitive before/after metadata only where authorization allows.

261. Admin System Health

GET /admin/system/health
GET /admin/system/providers
GET /admin/system/queues
GET /admin/system/metrics/summary

262. Health DTO

{
  "service": "TRADING_ENGINE",
  "status": "HEALTHY",
  "latencyMs": 18,
  "lastSuccessAt": "2026-08-29T10:00:00Z"
}

Do not expose secrets/internal hostnames unnecessarily.

263. Platform Mode

GET  /admin/system/platform-mode
POST /admin/system/platform-mode

Request:

{
  "mode": "TRADING_DISABLED",
  "reason": "..."
}

264. Emergency Disable New Trading

POST /admin/system/emergency/disable-new-trading

Requires:

reason
confirmation
recent re-auth
Idempotency-Key

265. Emergency Close All

POST /admin/system/emergency/close-all-positions

Requires:

Idempotency-Key

Request:

{
  "reason": "...",
  "confirmation": "CLOSE ALL POSITIONS"
}

Server validates recent scoped re-auth.

266. Emergency Operation Response

Use:

202 Accepted

if processed asynchronously.

Example:

{
  "data": {
    "operationId": "...",
    "status": "QUEUED",
    "affectedAccounts": 418,
    "affectedPositions": 1284
  }
}

267. Emergency Operation Status

GET /admin/system/emergency/operations/:id

Response:

QUEUED
RUNNING
PARTIALLY_BLOCKED
COMPLETED
FAILED

with counts.

268. Admin Settings

GET  /admin/settings/platform-limits
PATCH /admin/settings/platform-limits

GET  /admin/settings/country-restrictions
PUT  /admin/settings/country-restrictions/:countryCode

GET  /admin/settings/security-retention
PATCH /admin/settings/security-retention

GET  /admin/settings/execution
PATCH /admin/settings/execution

GET  /admin/settings/providers
PATCH /admin/settings/providers

Exact grouping may evolve.

269. Settings Change

All setting mutations require:

validated typed field
reason
audit

Sensitive settings may require re-auth.

No generic JSON blob editor.

270. Support-Agent Authentication

Separate namespace:

POST /support-agent/auth/login
POST /support-agent/auth/refresh
POST /support-agent/auth/logout
POST /support-agent/auth/logout-all
GET  /support-agent/auth/sessions
DELETE /support-agent/auth/sessions/:sessionId

271. Support-Agent API

GET  /support-agent/queues
GET  /support-agent/tickets
POST /support-agent/tickets/search
GET  /support-agent/tickets/:id
POST /support-agent/tickets/:id/claim
POST /support-agent/tickets/:id/release
POST /support-agent/tickets/:id/transfer
POST /support-agent/tickets/:id/messages
POST /support-agent/tickets/:id/internal-notes
POST /support-agent/tickets/:id/escalate
POST /support-agent/tickets/:id/resolve
POST /support-agent/tickets/:id/reopen

272. Support Filters

status
queue
category
priority
owner
slaState
userId
accountId
from
to

273. Support Ticket Context

Support detail may include permission-safe:

user summary
account summary
challenge
trade/order
payment
payout
KYC state
risk events

Do not expose full unrelated fraud graph or unrestricted KYC documents.

274. Ticket Claim Concurrency

Claim must be atomic.

If already owned:

409 TICKET_ALREADY_CLAIMED

unless caller has supervisor override permission.

Durable ownership and lifecycle behavior is locked as follows:

- a new ticket is `NEW` with `assignedAgentId = null`;
- claim assigns the caller and changes only `NEW` to `OPEN`;
- release, transfer, reassign and override do not change lifecycle status;
- override is a supervisor-permission operation and requires a reason;
- escalation creates `support_escalations` evidence, changes status to `ESCALATED`, and does not
  create an assignment action or change ownership;
- resolve changes status to `RESOLVED`;
- reopen accepts only `RESOLVED` or `CLOSED` and changes status to `OPEN`; there is no `REOPENED`
  status.

275. Internal Notes

Support internal notes are not visible to Trader.

API must use separate DTO/endpoint from public message.

276. Public Health

Optional:

GET /health/live
GET /health/ready

or infrastructure equivalents.

Public health should reveal minimal information.

277. Internal Detailed Health

Detailed component health should remain protected/internal/admin-only.

278. Realtime Namespaces

Recommended:

/trading
/support
/system

Detailed event contracts remain in:

25-REALTIME-EVENTS.md

279. Realtime Authentication

Socket handshake authenticates:

Access JWT/session
surface
principal

Room authorization is server-side.

280. Realtime Refresh/Expiry

Long-lived socket must not outlive revoked/expired security state indefinitely.

Realtime layer supports session revalidation/disconnect.

281. Trader Rooms

Examples:

user:<id>
account:<id>
symbol:<symbol>

Client may request symbol subscription, but server checks permission/rate/cap.

282. Support Rooms

Examples:

support:agent:<id>
support:ticket:<id>

Only authorized ticket participants/agents may join.

283. Admin/System Rooms

Admin/system broadcasts are restricted to authenticated Admin sessions.

Trader token cannot join.

284. Realtime Event Envelope

Recommended:

{
  "event": "account.updated",
  "version": 1,
  "sequence": 48123,
  "occurredAt": "2026-08-29T10:00:00.123Z",
  "data": {}
}

284A. Durable Account-Event Contract

The `account_events.payload` JSONB value is a versioned application-contract envelope validated at the later contracts/Zod boundary. `event_type` is intentionally extensible and must not be modeled as a closed API registry merely because Domain Model documents examples. Event sequence is account-local ordering, may contain gaps, and is not a request idempotency key.

This durable account event is distinct from outbox delivery, realtime transport envelopes, audit records, ledger entries, executions and current risk state. Day 7 adds no separate `source`, `category` or `payloadVersion` physical fields.

285. Snapshot + Event Model

On reconnect:

GET authoritative snapshot
→ record sequence
→ subscribe/resume events

Socket stream is not durable truth.

286. API ↔ Engine Internal Contract

Trading API must forward:

authenticated principal
session ID
authorized account ID
clientCommandId
correlation ID
command payload

Engine does not trust browser identity fields.

287. Engine Timeout Semantics

API timeout to Engine must differentiate:

command definitely rejected
command definitely accepted
outcome unknown

Do not translate unknown into safe-to-retry without same command ID.

288. Provider Webhooks

External providers use separate dedicated routes:

POST /api/v1/webhooks/payments/plisio
POST /api/v1/webhooks/resend
POST /webhooks/payouts/:provider

KYC has no provider webhook. Its permanent manual workflow uses authenticated Trader submission
and `SUPER_ADMIN` review routes plus private `StorageProvider` document access.

Canonical Plisio inbound route:
POST /api/v1/webhooks/payments/plisio?json=true

Canonical Resend inbound route:
POST /api/v1/webhooks/resend
- Validates Resend webhook signature inside Resend adapter.
- Normalizes unknown raw payload to internal EmailProvider event contract.
- Handles bounce/complaint suppression updates idempotently.
- Never exposes provider API keys or secrets in logs or responses.

289. Webhook Security

Provider webhook endpoint validates:

signature/token
timestamp where supported
event schema
provider identity
replay/idempotency

For Plisio JSON callbacks: remove `verify_hash`, HMAC-SHA1 the otherwise unmodified JSON object
serialization with the server-only secret, and compare exact-length digests in constant time.
Reject with HTTP 4xx immediately if signature or `ipn_type=invoice` validation fails.
Do not mutate any state on invalid signature.

No Trader/Admin JWT required.

290. Webhook Response

Respond promptly after durable receipt/normalization.

Heavy processing may move to worker/outbox.

Do not keep provider connection open for unrelated long processing.

291. Payment Webhook Idempotency

Normalize provider event identity.

Duplicate webhook must not:

create duplicate challenge
credit twice
create duplicate refund

Deduplication must be durable (UNIQUE constraint on provider event ID).
In-memory-only deduplication is not acceptable.

292. Payment Confirmation

Provider event:

CONFIRMED

may trigger:

payment confirmed
→ exactly one challenge/reset

according to associated order type.

Plisio state mapping:

`pending internal` → CONFIRMING (not CONFIRMED, does NOT trigger fulfillment)
`completed` → CONFIRMED (triggers fulfillment exactly once)

Do not fulfill Challenge while payment is DETECTING or CONFIRMING.

293. Payment Mismatch

Under/overpayment:

MISMATCH_REVIEW

No automatic refund/credit/fail unless later business rule changes.

294. Provider Error Mapping

Provider-specific errors map to stable internal codes.

Example:

PROVIDER_UNAVAILABLE
PROVIDER_TIMEOUT
PROVIDER_REJECTED
PROVIDER_OUTCOME_UNKNOWN

Raw provider error bodies are not sent to normal clients.

295. Export API

Admin may request CSV export for allowed datasets.

Recommended:

POST /admin/exports
GET  /admin/exports/:id
GET  /admin/exports/:id/download

296. Export Request

{
  "resource": "PAYOUTS",
  "filters": {
    "status": ["PAID"],
    "from": "2026-08-01T00:00:00Z",
    "to": "2026-08-31T23:59:59Z"
  },
  "columns": [
    "payoutId",
    "userDisplayId",
    "amount",
    "status"
  ]
}

Server validates allowed resource/columns.

297. Export Async Response

202 Accepted

{
  "data": {
    "exportId": "...",
    "status": "QUEUED"
  }
}

298. Export Security

Exports inherit interactive authorization.

Sensitive fields require explicit allowlisting.

Export creation/download may be audited.

299. Bulk Actions

Do not create generic bulk-mutation endpoint.

Potential safe bulk actions only when explicitly defined.

Forbidden at launch without further approval:

bulk payout approval
bulk KYC approval
bulk challenge pass
bulk balance adjustment
bulk refund

300. OpenAPI Source

OpenAPI should be generated from the same typed contracts/controllers where practical.

Do not maintain an unrelated handwritten Swagger spec that silently drifts from code.

301. OpenAPI Version

Target:

OpenAPI 3.1

if supported cleanly by selected tooling.

Otherwise use the latest supported compatible version deliberately.

302. OpenAPI Requirements

Document:

method
path
summary
auth
request schema
response schemas
stable errors
examples
rate-limit behavior where relevant
idempotency requirement

303. OpenAPI Security Schemes

Document cookie-based JWT session.

Possible conceptual schemes:

TraderAccessCookie
AdminAccessCookie
SupportAccessCookie
CsrfHeader

Do not publish actual secret values.

304. Swagger Production Exposure

Admin/dev API docs should not necessarily be publicly exposed in production.

Recommended:

local/staging enabled
production protected or disabled

305. Contract Package

Shared DTO/schema definitions belong in:

packages/contracts

Use:

Zod
TypeScript types inferred from Zod where practical

Avoid separately handwritten request interfaces that drift from validation schemas.

306. Request DTO Rule

External request DTOs must not equal raw DB models.

Example:

AdminPayoutApproveRequest

contains only allowed inputs.

Not:

PayoutRow

307. Response DTO Rule

Response DTOs expose client-safe fields only.

Provider/internal/audit fields remain private unless explicitly required.

308. Domain Enum Exposure

Expose stable API enum names intentionally.

Do not leak random database enum names that may change implementation.

If domain and API enum are intentionally identical, define them in shared contracts.

309. Deprecation

Deprecated endpoint/field should be marked in OpenAPI.

For major clients, provide migration period where practical.

Do not silently change semantics under same field.

310. Error Code Registry

Maintain stable error-code registry in:

packages/contracts

Group examples:

AUTH_*
VALIDATION_*
CHALLENGE_*
TRADING_*
RISK_*
PAYMENT_*
PAYOUT_*
KYC_*
AFFILIATE_*
COMPETITION_*
SUPPORT_*
ADMIN_*
PROVIDER_*
SYSTEM_*

311. Common Auth Errors

AUTH_REQUIRED
AUTH_INVALID
AUTH_EXPIRED
SESSION_REVOKED
SESSION_LIMIT_REACHED
CSRF_INVALID
RATE_LIMITED
ACCOUNT_SUSPENDED
ADMIN_2FA_REQUIRED
ADMIN_REAUTH_REQUIRED

312. Challenge Errors

Examples:

CHALLENGE_NOT_FOUND
CHALLENGE_NOT_ACTIVE
PHASE_NOT_ACTIVE
PHASE_NOT_RESETTABLE
PHASE_REVIEW_PENDING
CHALLENGE_EXPIRED
CHECKOUT_PROMOTION_CONFLICT
COUPON_INVALID
AFFILIATE_CODE_INVALID

313. Risk Errors

Examples:

ACCOUNT_LOCKED
RISK_BREACH_PROCESSING
NEWS_RESTRICTED
OPEN_POSITION_LIMIT_REACHED
SCALING_TARGET_LOCKED

314. Payout Errors

Examples:

PAYOUT_NOT_ELIGIBLE
PAYOUT_MINIMUM_NOT_MET
PAYOUT_ACTIVE_REQUEST_EXISTS
PAYOUT_OPEN_POSITIONS
PAYOUT_PENDING_ORDERS
PAYOUT_DESTINATION_MISMATCH
PAYOUT_DESTINATION_IMMUTABLE
PAYOUT_AMOUNT_EXCEEDS_ELIGIBLE
PAYOUT_INVALID_STATE

315. KYC Errors

Examples:

KYC_NOT_REQUIRED
KYC_ALREADY_APPROVED
KYC_INVALID_STATE
KYC_UPLOAD_INVALID
KYC_DOCUMENT_REQUIRED

316. Admin Errors

Examples:

ADMIN_REAUTH_REQUIRED
ADMIN_REASON_REQUIRED
ADMIN_INVALID_STATE_TRANSITION
EMERGENCY_OPERATION_ALREADY_ACTIVE

317. Error Details

details may contain machine-readable safe context.

Do not require client to parse human message.

318. Localization

Stable error.code is canonical.

Human message may later be localized.

Frontend should branch on code, not exact English text.

319. Retryable Errors

Where useful, error details may include:

{
  "retryable": true,
  "retryAfterSeconds": 10
}

Only when retry is genuinely safe.

320. Outcome Unknown

For financial/provider operations, explicitly support:

OUTCOME_UNKNOWN

style states rather than incorrectly claiming failure.

Retry must use same idempotency/reference semantics.

321. Data Freshness Metadata

Read-model responses may include:

{
  "meta": {
    "requestId": "req_...",
    "freshness": {
      "state": "FRESH",
      "asOf": "2026-08-29T10:00:00Z"
    }
  }
}

Useful for analytics/admin dashboards.

322. Stale Read Model

If data is intentionally stale but usable:

state = STALE

Do not show stale data as live silently.

323. Realtime vs REST Authority

REST snapshot:

authoritative current read model

Socket events:

incremental updates

After reconnect or detected sequence gap, reload snapshot.

324. Cache Headers

Private authenticated data:

Cache-Control: private, no-store

or stricter where appropriate.

Public static/catalog data may use safe caching.

325. Sensitive Response Caching

Do not allow shared intermediary caching for:

KYC
payout
sessions
security
fraud
admin
support

326. ETag

ETag may be used for immutable/public/read-heavy resources.

Do not confuse HTTP cache ETag with business resource version unless intentionally designed.

327. File Downloads

Authorized file download should set safe headers:

Content-Type
Content-Disposition
X-Content-Type-Options
Cache-Control

based on file type/use case.

328. KYC File Download

Prefer inline secure viewer where safe.

Never expose unrestricted permanent URL.

329. Request Body Size

Normal JSON body bounded.

File uploads use dedicated limits/path.

Reject oversized payload:

413 Payload Too Large

330. Search Query Length

Global search and free-text fields must have maximum length.

Do not allow multi-megabyte search strings.

331. Filter Complexity Limits

Advanced Admin filter requests should bound:

number of conditions
list size
date span
sort fields
page size

to protect DB.

332. Analytics Range Limits

Very large ranges may require aggregated/downsampled response.

Do not stream millions of points into browser.

333. Async Jobs

Operations that cannot safely complete in normal request time should use:

202 Accepted
+
operation/job ID

Examples:

large export
emergency close all
large reconciliation
certificate regeneration

334. Async Job DTO

{
  "id": "...",
  "type": "EXPORT",
  "status": "RUNNING",
  "progress": {
    "completed": 500,
    "total": 1000
  },
  "createdAt": "...",
  "completedAt": null
}

335. Async Job Polling

Recommended:

GET /operations/:id

or domain-specific status route.

Do not expose unrestricted internal BullMQ job IDs directly if not safe.

336. DELETE Semantics

Use DELETE only when true deletion/revocation semantics fit.

Do not use DELETE for:

financial history
trade execution
ledger
audit

337. PATCH Semantics

PATCH is appropriate for bounded editable profile/config fields.

Do not use generic PATCH for lifecycle transitions.

Prefer:

POST /payouts/:id/approve

over:

PATCH /payouts/:id {"status":"APPROVED"}

338. PUT Semantics

Use PUT for full replacement of a clearly scoped configuration resource.

Example:

PUT /admin/settings/country-restrictions/:countryCode

339. Business Transitions

Lifecycle changes should use named action endpoints when the transition has business meaning.

Examples:

approve
hold
reject
activate
suspend
reopen
resolve

340. API Controller Rule

Controller should:

authenticate
authorize
validate
invoke application use case
map result

No large business workflow inside controller.

341. API Application Service Rule

Application service coordinates:

domain policy
repository
transaction
provider
outbox

without leaking infrastructure to controller.

342. API Repository Rule

Repository does not decide business policy.

It provides durable data operations.

343. Security Audit Integration

Sensitive API use cases should create required:

security event
audit event

server-side.

Frontend cannot choose whether to audit.

344. Idempotent Audit

Retrying an idempotent financial action must not create duplicate business/audit effects that falsely imply multiple independent actions.

345. Provider Calls

Provider calls occur behind provider interfaces.

API contract remains provider-neutral.

Do not expose provider SDK models directly.

346. Provider Reference Exposure

Admin may receive a normalized provider reference where operationally useful.

Trader responses should normally not expose sensitive/internal provider references.

347. API Metrics

Track:

request count
latency
error rate
status code
route template
rate-limit hits
auth failures
DB latency
Engine command latency
provider call latency

Do not use raw user/account IDs as metric labels.

348. Logging

API logs include:

requestId
route template
method
status
latency
authenticated actor type

and safe entity IDs where needed for investigation.

Redact credentials/secrets.

349. No Password Logging

Never log request bodies wholesale on:

login
registration
reset password
payout password re-auth
admin re-auth
2FA

350. API Health

API readiness should fail when required core dependencies prevent safe normal service.

Exact dependency matrix lives in deployment/observability docs.

351. Testing — Contract

Every endpoint should have:

request validation test
auth test
authorization test
success test
domain error mapping test
response schema test

352. Testing — Idempotency

Critical mutation tests:

same key same payload
same key different payload
parallel same key
retry after timeout
persisted original response

353. Testing — Pagination

Test:

first page
next cursor
final page
invalid cursor
limit maximum
stable ordering
new-row insertion behavior

354. Testing — Filtering

For every allowlisted filter:

valid filter
invalid value
unsupported field
boundary values
combined filters

355. Testing — Authorization

Must include:

Trader A accessing Trader B data
Trader token on Admin route
Support token on Admin route
Admin session revoked
suspended Trader
unverified identity where relevant

356. Testing — JWT/Cookies

API integration tests must cover Auth/Security requirements:

valid access cookie
expired JWT
wrong audience
wrong surface
revoked sid
stale token version
CSRF missing
bad Origin
refresh rotation

357. Testing — Trading

Contract tests:

market request
limit request
stop request
invalid decimal
position limit rejection
feed unavailable
duplicate clientCommandId
unknown outcome
partial close
close all

358. Testing — Payouts

eligibility
minimum
open position block
pending order block
one active request
wallet mismatch
destination immutable
admin reduce
admin cannot increase
KEEP/FORFEIT
provider-send idempotency

359. Testing — Admin Filters

High-volume Admin APIs test:

saved-view filter combinations
column-independent query behavior
cursor stability
date range
amount ranges
boolean flags
risk thresholds

360. API Performance Targets

No universal latency promise is created by this document.

Performance testing should separately track:

read APIs
financial mutations
trading command path
analytics
admin searches
exports

361. Global Search Performance

Global Admin search must use indexed/query-safe implementation.

Do not issue sequential full-table scans for every entity type.

362. N+1 Avoidance

List/detail APIs should avoid obvious N+1 query patterns.

Use:

joins
batching
read models

as appropriate.

363. Read Models

Admin/dashboard/analytics APIs may use optimized read models.

Read models never become authority for financial/trading mutation.

364. Compatibility Rule

Frontend apps consume API contracts from:

packages/contracts

Do not duplicate hand-written request/response types in each frontend.

365. OpenAPI CI

CI should generate/validate OpenAPI and detect accidental breaking contract changes where practical.

366. Documentation Sync

When endpoint behavior changes intentionally:

code
+
contract schema
+
OpenAPI
+
tests
+
this document if material
+
CHANGELOG if appropriate

367. No Generic Admin Table API

Forbidden:

PATCH /admin/table/:table/:id
POST /admin/sql
POST /admin/update-row

Every Admin mutation maps to a named use case.

368. No Arbitrary Status Mutation

Forbidden:

{
  "status": "PAID"
}

through generic resource PATCH when transition has financial/business meaning.

Use explicit transition endpoint.

369. No Client-Computed Financial Mutation

Client never supplies authoritative:

new balance
new equity
new risk floor
new payout eligible amount
new scaling baseline
new affiliate tier
new challenge pass result

Server computes.

370. No Client-Computed Admin Review Eligibility

Admin UI can display evidence, but API/domain decides whether transition is structurally valid.

371. Rate Limits Do Not Replace Invariants

Examples:

Payout one-active rule
Affiliate code uniqueness
Coupon usage limit
Position limit
Session limit

must still be enforced transactionally/atomically.

372. Validation Does Not Replace Authorization

Valid UUID/account ID does not mean caller may access it.

373. Authorization Does Not Replace Business State

SUPER_ADMIN may be authorized to call a payout endpoint but server must still reject an impossible transition.

374. Re-Auth Does Not Replace Confirmation

Critical Admin UI confirmation and server re-auth are separate safeguards.

API validates re-auth; frontend handles deliberate confirmation UX.

375. Payment Provider Finality

API should expose normalized state, not hardcode a universal blockchain confirmation count.

Provider adapter owns finality semantics.

376. Payout Provider Uncertainty

If provider send outcome is uncertain:

status = PROCESSING / provider-uncertain internal state

according to payout/provider model.

Do not send a second payout until reconciliation proves safe.

377. Reconciliation API Safety

Recheck/reconcile endpoints should be idempotent and evidence-preserving.

Do not allow them to rewrite history arbitrarily.

378. API Acceptance Criteria — General

The API is acceptable when:

/api/v1 is consistently used;

JSON camelCase is consistent;

timestamps are UTC ISO-8601;

authoritative decimal values are strings;

response/error envelopes are stable;

request IDs are returned;

errors use stable machine codes;

no stack traces/secrets leak.

379. API Acceptance Criteria — Authentication

short-lived JWT access authentication supported;

secure HttpOnly cookie transport supported;

refresh route rotates server-tracked credential;

Trader/Admin/Support trust domains are separated;

CSRF protects cookie-authenticated mutations;

rate-limit errors use 429;

session revocation is honored;

Admin 2FA/reauth contracts exist.

380. API Acceptance Criteria — Financial Safety

Idempotency-Key required where specified;

payout wallet/asset/network have no edit endpoint after submission;

Admin cannot increase payout;

refund/payout/provider sends are idempotent;

financial responses use decimal strings;

generic financial status PATCH endpoints do not exist.

381. API Acceptance Criteria — Trading

trading commands include clientCommandId;

Engine remains authoritative;

client cannot supply fill/balance/equity;

stable rejection codes exist;

command outcome uncertainty is representable;

snapshots include sequence/freshness;

feed-unavailable state is explicit.

382. API Acceptance Criteria — Challenge/Risk

Day-1 risk values can be returned;

challenge progress exposes target/consistency/scalping/risk;

Historical scalping contract only: scalping >20% completion state is HOLD, not automatic failure;

admin review is explicit;

no automatic phase approval endpoint exists for Trader.

383. API Acceptance Criteria — Scaling

target basis is server-authoritative Equity;

scaling target lock can be represented;

qualifying gross is server-derived;

forced settlement progress can be represented if exposed;

Admin scale approval computes next size/baseline server-side;

duplicate scaling action is idempotent.

384. API Acceptance Criteria — Admin UX

major Admin lists support consistent filters;

advanced filter contract is allowlisted and bounded;

cursor pagination supported;

date/amount/risk filters supported where needed;

charts can provide drill-down filters;

global search returns typed results;

exports are permission-safe.

385. API Acceptance Criteria — Support

Support Agent has separate auth namespace;

ticket ownership/claim is concurrency-safe;

internal notes are never exposed to Trader;

support access is permission-scoped.

386. API Acceptance Criteria — Realtime

socket auth uses current session security state;

room joins are server-authorized;

account/user/support/admin namespaces do not cross;

snapshot + sequence recovery supported;

socket stream is not treated as durable truth.

387. Explicit Non-Goals

Do not introduce without approved architecture/product decision:

GraphQL
generic CRUD generator as public/admin API
direct DB query API
public ledger API
public certificate verification
trader-facing payout TXID API
client-side authoritative risk
client-selected provider credentials
long-lived frontend bearer JWT

388. Final API Rule

The API is not a database façade.

It is the stable contract around PropFirm V2 use cases.

When choosing between:

generic endpoint convenience

and:

an explicit business transition

choose the explicit transition.

When choosing between:

client-calculated financial state

and:

server-authoritative calculation

choose the server.

When retry safety is uncertain:

use idempotency
preserve the original operation identity
represent outcome uncertainty honestly
reconcile before repeating financial/provider actions

The API must make the correct behavior easy to use and unsafe behavior difficult to express

## Multi-account checkout contract

Creation accepts one product, integer quantity 1–10, one idempotency key, and at most one coupon or
affiliate code. Response returns checkout/public identity, status, quantity, fixed-scale unit and
total amounts, and N child identities. Paid fulfillment accepts the checkout and its single confirmed
Payment and creates all N Challenges atomically. Capacity errors reject the whole request.

## Implemented authentication API foundation

The Nest API now exposes the canonical `/api/v1` prefix, safe request-ID/error envelopes, strict Zod
request boundaries, credentialed allowlisted CORS, Origin/CSRF enforcement, and OpenAPI at
`/api/v1/docs`. The implemented Trader routes are registration, verification/resend, login/refresh,
logout/logout-all, forgot/reset password, and own-session list/revoke. The implemented Admin routes
are password login, 2FA verification, refresh, logout/logout-all, session list/revoke, and scoped
reauthentication. Browser access and refresh credentials are Secure HttpOnly cookies in production;
normal responses do not return raw JWTs or refresh credentials.

## Days 24–26 API implementation status

Support authentication now implements the six canonical `/support-agent/auth/*` routes with a
separate signing key, audience, surface claim, cookie and session namespace. Commerce exposes the
public Challenge product list/detail plus Trader-owned coupon validation, Affiliate validation and
ChallengeOrder create/list/detail routes. Challenge exposes Trader-owned list/detail, phase list,
phase detail and phase progress reads. Challenge also exposes Trader-only
`POST /api/v1/challenge-phases/:phaseId/reset-order`: Origin, CSRF, access-cookie ownership and a
nonblank `Idempotency-Key` are required; cross-user access is concealed as 404. The request body is
strictly empty. The server selects the latest FAILED attempt, computes settled attempt-only ResetPnl
and the phase-specific price, then creates the dedicated reset order. It does not create the new
attempt, TradingAccount or Plisio invoice; fulfillment remains gated on a later confirmed Payment.
