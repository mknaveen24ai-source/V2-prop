21 — Error Handling

Goal: predictable domain errors, safe infrastructure failures, actionable UI messages.

1. Error Layers

Validation
Authentication
Authorization
Domain
Application conflict
Provider
Infrastructure
Unexpected

Do not expose provider/database internals directly.

2. Standard API Error

{
  "error": {
    "code": "OPEN_POSITION_LIMIT_REACHED",
    "message": "Open-position limit reached.",
    "details": {
      "limit": 10
    }
  },
  "meta": {
    "requestId": "..."
  }
}

3. HTTP Mapping

Recommended:

400 validation
401 authentication
403 authorization/business permission
404 resource not found
409 state/conflict/idempotency conflict
422 semantic business validation where useful
429 rate limit
502 provider upstream failure
503 temporary system/feed unavailable
500 unexpected internal

Consistency more important than perfect taxonomy.

4. Stable Domain Codes

Trading:

ACCOUNT_NOT_ACTIVE
ACCOUNT_LOCKED
ACCOUNT_FAILED
TRADING_DISABLED
FEED_UNAVAILABLE
SYMBOL_NOT_TRADABLE
INSUFFICIENT_MARGIN
OPEN_POSITION_LIMIT_REACHED
NEWS_RESTRICTED
INVALID_ORDER
INVALID_SL_TP
DUPLICATE_COMMAND

5. Challenge Codes

CHALLENGE_NOT_ACTIVE
PHASE_EXPIRED
PHASE_NOT_REVIEWABLE
PHASE_ALREADY_REVIEWED
CHALLENGE_RESET_NOT_ALLOWED
CHALLENGE_RESET_PAYMENT_REQUIRED

6. Payout Codes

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

7. Payment Codes

PAYMENT_NOT_FOUND
PAYMENT_ALREADY_CONFIRMED
PAYMENT_MISMATCH_REVIEW
PAYMENT_EXPIRED
PAYMENT_PROVIDER_UNAVAILABLE

8. Coupon/Affiliate

COUPON_INVALID
COUPON_EXPIRED
COUPON_INACTIVE
COUPON_NOT_APPLICABLE
COUPON_MINIMUM_NOT_MET
COUPON_USAGE_EXCEEDED
COUPON_ALREADY_USED
COUPON_AFFILIATE_MUTUALLY_EXCLUSIVE

AFFILIATE_CODE_NOT_FOUND
AFFILIATE_CODE_UNAVAILABLE

9. KYC

KYC_NOT_REQUIRED
KYC_ALREADY_APPROVED
KYC_SUBMISSION_INCOMPLETE
KYC_REVIEW_REQUIRED
FUNDED_KYC_NOT_APPROVED

10. Auth

Generic external errors:

INVALID_CREDENTIALS
SESSION_EXPIRED
SESSION_REVOKED
TOO_MANY_SESSIONS
EMAIL_NOT_VERIFIED
ACCOUNT_SUSPENDED
TWO_FACTOR_REQUIRED
TWO_FACTOR_INVALID
RATE_LIMITED

Avoid account enumeration.

11. Error Details

Details may include safe structured context:

limit
currentCount
requiredMinimum
currentStatus
retryAfter

Never include:

SQL;

stack;

secret;

password;

provider token;

unrelated user info.

12. Provider Errors

Adapter maps raw provider errors to:

ProviderUnavailable
ProviderTimeout
ProviderRejected
ProviderInvalidResponse
ProviderAuthenticationFailure

Log raw safe provider context internally.

Client gets normalized code.

13. Market Feed Errors

Feed unavailable is a first-class operational state.

Trading UI should receive:

FEED_UNAVAILABLE

not generic 500.

14. Idempotency

Same key + same request:

return prior result where safe.

Same key + different request fingerprint:

409 IDEMPOTENCY_KEY_CONFLICT

15. Database Conflict

Unique/row conflict maps to domain conflict where known.

Do not show:

duplicate key violates unique constraint ...

to user.

16. Unexpected Error

Generate request/correlation ID.

External:

Something went wrong. Reference: <requestId>

Internal logs include stack/context.

17. UI Mapping

Each high-frequency error has trader-safe copy.

Example:

INSUFFICIENT_MARGIN
"Your account does not have enough available margin for this order."

18. Admin Errors

Admin UI can show more operational detail, but still not secrets.

For failed critical action show:

what failed;

whether any state committed;

reference ID;

next safe action.

19. Worker Errors

Jobs:

retry only retryable failures;

bounded attempts;

exponential backoff where appropriate;

dead/failure queue;

alert after threshold.

Do not retry permanent validation failures forever.

20. Engine Errors

A bad command must not crash Engine.

Classify:

CommandRejected
AccountStateConflict
PersistenceFailure
FeedFailure
InvariantViolation
UnexpectedEngineError

Persistence failure on trade mutation should fail safe.

21. Partial Failure

For multi-step critical operations, design transaction/outbox so external follow-up failure does not leave ambiguous core state.

Example:

payout marked PAID
certificate job fails

Payout remains PAID; certificate job retries.

22. Logging

Error log includes:

code;

request ID;

user/account IDs where safe;

operation;

stack for unexpected;

provider;

retryability.

Redact sensitive data.

23. Acceptance Criteria

stable codes;

no leaked internals;

feed failure explicit;

idempotency conflict explicit;

UI has actionable copy;

worker retry classification;

critical partial failure recoverable.