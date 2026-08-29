06 — API Contracts

Primary style: REST + Socket.IO realtime
Documentation: OpenAPI/Swagger
Rule: APIs expose business actions, not unrestricted table mutation.

1. Conventions

Base:

/api/v1

JSON timestamps:

ISO-8601 UTC

Money/price decimal values:

"1000.25"

Never serialize authoritative money as binary floating-point assumptions.

IDs:

API resource ID: opaque internal/public-safe ID;

trader-facing display IDs supplied separately.

Example:

{
  "id": "018f...",
  "displayId": "2S1P000001"
}

2. Standard Response Envelope

Recommended success:

{
  "data": {},
  "meta": {
    "requestId": "..."
  }
}

Collection:

{
  "data": [],
  "meta": {
    "requestId": "...",
    "nextCursor": null
  }
}

Error:

{
  "error": {
    "code": "PAYOUT_NOT_ELIGIBLE",
    "message": "Payout is not currently eligible.",
    "details": {}
  },
  "meta": {
    "requestId": "..."
  }
}

Do not expose stack traces.

3. Idempotency Header

State-changing financial endpoints support:

Idempotency-Key: <client-generated-unique-key>

Required for:

challenge order creation;

payout request;

admin payout action;

refunds;

resets;

balance adjustments;

scaling approval;

selected provider callbacks internally.

4. Authentication Routes

POST /auth/register
POST /auth/verify-email
POST /auth/login
POST /auth/logout
POST /auth/logout-all
POST /auth/refresh
POST /auth/forgot-password
POST /auth/reset-password
GET  /auth/sessions
DELETE /auth/sessions/:sessionId

Trader login returns/establishes a secure session according to auth document.

5. Trader Profile

GET   /me
PATCH /me/profile
GET   /me/security

Do not allow generic role/status mutation.

6. Challenge Catalog

GET /challenge-products
GET /challenge-products/:id

Response includes:

challenge type;

size;

base price;

phase targets;

active availability.

7. Coupon Validation

POST /checkout/coupon/validate

Request:

{
  "challengeProductId": "...",
  "couponCode": "SUMMER100"
}

Response:

{
  "data": {
    "valid": true,
    "baseAmount": "64.00",
    "discountAmount": "64.00",
    "finalAmount": "0.00"
  }
}

Validation does not consume coupon until order transaction commits.

8. Challenge Order Creation

POST /challenge-orders

Request chooses at most one:

{
  "challengeProductId": "...",
  "couponCode": "FREE64"
}

or:

{
  "challengeProductId": "...",
  "affiliateCode": "ALPHA"
}

Never both.

Response for paid:

{
  "data": {
    "orderId": "...",
    "status": "AWAITING_PAYMENT",
    "payment": {
      "assetOptions": ["BTC", "USDT"]
    }
  }
}

Free order:

{
  "data": {
    "orderId": "...",
    "status": "COMPLETED",
    "challengeId": "..."
  }
}

9. Challenge Routes

GET /challenges
GET /challenges/:challengeId
GET /challenges/:challengeId/phases
GET /challenge-phases/:phaseId
POST /challenge-phases/:phaseId/reset-order

Trader cannot approve/reject phase.

10. Trading Account Routes

GET /trading-accounts
GET /trading-accounts/:accountId
GET /trading-accounts/:accountId/events
GET /trading-accounts/:accountId/positions
GET /trading-accounts/:accountId/orders
GET /trading-accounts/:accountId/trades

Public display includes phase/funded display ID.

11. Trading Commands

Recommended low-latency command surface may be HTTP + Engine transport or authenticated Socket.IO command.

REST fallback:

POST /trading-accounts/:accountId/orders
POST /trading-accounts/:accountId/orders/:orderId/cancel
POST /trading-accounts/:accountId/positions/:positionId/modify
POST /trading-accounts/:accountId/positions/:positionId/close
POST /trading-accounts/:accountId/positions/:positionId/partial-close
POST /trading-accounts/:accountId/positions/close-all

Order request:

{
  "clientCommandId": "uuid",
  "type": "MARKET",
  "side": "BUY",
  "symbol": "EURUSD",
  "volume": "1.00",
  "stopLoss": "1.08000",
  "takeProfit": "1.09500"
}

Server ignores any client-supplied balance/equity/fill price.

12. Trading Rejections

Stable error codes:

ACCOUNT_NOT_ACTIVE
ACCOUNT_LOCKED
ACCOUNT_FAILED
TRADING_DISABLED
FEED_UNAVAILABLE
SYMBOL_NOT_TRADABLE
INSUFFICIENT_MARGIN
OPEN_POSITION_LIMIT_REACHED
NEWS_RESTRICTED
INVALID_VOLUME
INVALID_PRICE
INVALID_SL_TP
DUPLICATE_COMMAND

13. Analytics

GET /analytics/accounts/:accountId/summary
GET /analytics/accounts/:accountId/equity-curve
GET /analytics/accounts/:accountId/calendar
GET /analytics/accounts/:accountId/symbols
GET /analytics/accounts/:accountId/sessions
GET /analytics/accounts/:accountId/risk

Use query parameters:

from
to
timezone/displayZone

Rule-accounting remains broker-day based regardless of display timezone.

14. KYC

GET  /kyc/case
POST /kyc/submissions
GET  /kyc/submissions

Uploads use secure direct-upload or multipart route through StorageProvider.

Server response must not expose internal object-store credentials.

15. Funded Mode

GET  /funded-accounts
GET  /funded-accounts/:id
POST /funded-accounts/:id/select-mode

Request:

{
  "mode": "NON_SCALING"
}

or SCALING.

Once activated, repeated conflicting request returns:

FUNDED_MODE_IMMUTABLE

16. Funded Reset

POST /funded-accounts/:id/reset-order

Allowed only non-scaling failed funded account.

17. Payout Eligibility

GET /funded-accounts/:id/payout-eligibility

Response example:

{
  "data": {
    "eligible": true,
    "payoutMode": "NON_SCALING",
    "maximumGrossAmount": "4000.00",
    "minimumAmount": "50.00",
    "openPositions": 0,
    "pendingOrders": 0
  }
}

For scaling, return exact qualifying gross amount only when target lock is active.

18. Payout Request

POST /funded-accounts/:id/payouts

Request:

{
  "amount": "1000.00",
  "asset": "USDT",
  "network": "CONFIGURED_NETWORK",
  "walletAddress": "...",
  "confirmWalletAddress": "...",
  "password": "..."
}

Do not return saved/reusable wallet as authoritative unless later feature added.

19. Payout Read Routes

GET /payouts
GET /payouts/:id

Trader-facing response excludes:

blockchain TXID/hash;

provider secret metadata.

20. Affiliate API

GET  /affiliate
POST /affiliate/activate
GET  /affiliate/commissions
GET  /affiliate/attributions
GET  /affiliate/payouts
POST /affiliate/payouts
POST /affiliate/code/check
PATCH /affiliate/code

Custom code change must check global uniqueness.

21. Competitions

GET  /competitions
GET  /competitions/:id
POST /competitions/:id/join
GET  /competitions/:id/leaderboard
GET  /competitions/:id/me

Leaderboard must visibly label non-real TEST/DEMO/SIMULATION entries and exclude them from real-prize qualification.

22. Certificates

GET /certificates
GET /certificates/:id
GET /certificates/:id/download

No public verification endpoint at launch.

23. Notifications

GET  /notifications
POST /notifications/:id/read
POST /notifications/read-all
GET  /notifications/unread-count

Cursor pagination recommended.

24. Support

Trader:

GET  /support/tickets
POST /support/tickets
GET  /support/tickets/:id
POST /support/tickets/:id/messages
POST /support/tickets/:id/reopen

Attachments use authorized object references.

25. Admin Authentication

Separate namespace:

POST /admin/auth/login
POST /admin/auth/verify-2fa
POST /admin/auth/logout
GET  /admin/auth/sessions
POST /admin/auth/logout-all

Admin endpoints require SUPER_ADMIN authorization.

26. Admin Global Search

GET /admin/search?q=

Supports:

user display ID;

name;

email;

phone;

account display ID;

trade/order/payout/payment/challenge/competition/ticket IDs.

Return typed results, not raw table rows.

27. Admin Challenge Review

GET  /admin/challenge-reviews
GET  /admin/challenge-reviews/:id
POST /admin/challenge-phases/:id/review

Request:

{
  "decision": "APPROVE",
  "reason": "..."
}

Hold/reject require meaningful reason.

28. Admin KYC

GET  /admin/kyc
GET  /admin/kyc/:caseId
POST /admin/kyc/:caseId/review

Decision:

APPROVE
REJECT
REQUEST_RESUBMISSION

29. Admin Payouts

GET  /admin/payouts
GET  /admin/payouts/:id
POST /admin/payouts/:id/start-review
POST /admin/payouts/:id/approve
POST /admin/payouts/:id/reject
POST /admin/payouts/:id/cancel
POST /admin/payouts/:id/mark-processing
POST /admin/payouts/:id/mark-paid

Approve request:

{
  "approvedGrossAmount": "800.00",
  "reason": "..."
}

Server computes forfeited amount when lower than requested.

Admin cannot edit wallet/network/asset.

30. Admin Scaling

GET  /admin/scaling-reviews
GET  /admin/scaling-reviews/:id
POST /admin/scaling-reviews/:id/approve
POST /admin/scaling-reviews/:id/hold
POST /admin/scaling-reviews/:id/reject-continue
POST /admin/scaling-reviews/:id/reject-breach

All require reason.

31. Admin Balance Adjustment

POST /admin/funded-accounts/:id/balance-adjustments

Request:

{
  "direction": "DEBIT",
  "amount": "5000.00",
  "reason": "Verified technical correction"
}

Critical action requires re-auth/2FA according to security policy.

32. Admin Coupons

GET    /admin/coupons
POST   /admin/coupons
GET    /admin/coupons/:id
PATCH  /admin/coupons/:id
POST   /admin/coupons/:id/activate
POST   /admin/coupons/:id/deactivate

Avoid generic PATCH that allows immutable usage history mutation.

33. Admin Affiliates

GET  /admin/affiliates
GET  /admin/affiliates/:id
PATCH /admin/affiliates/:id/commission-override
GET  /admin/affiliate-payouts
POST /admin/affiliate-payouts/:id/review

34. Admin Competition

POST /admin/competitions
PATCH /admin/competitions/:id
POST /admin/competitions/:id/open-registration
POST /admin/competitions/:id/start
POST /admin/competitions/:id/end
POST /admin/competitions/:id/corrections
POST /admin/competitions/:id/test-participants

Non-real participant creation must require explicit type.

35. Admin Transparency

GET  /admin/transparency
POST /admin/transparency/:metricKey/override
POST /admin/transparency/:metricKey/revert

Reason mandatory.

36. Admin Fraud Center

GET  /admin/fraud/cases
GET  /admin/fraud/cases/:id
POST /admin/fraud/cases/:id/notes
POST /admin/fraud/cases/:id/assign
POST /admin/fraud/cases/:id/clear
POST /admin/fraud/cases/:id/action
GET  /admin/fraud/link-analysis

Search/filter signals:

shared IP;

shared device;

shared wallet;

duplicate KYC;

suspicious login;

linked accounts;

affiliate patterns.

A risk signal is evidence for review, not automatic guilt.

37. Admin Platform Controls

GET  /admin/system/platform-mode
POST /admin/system/platform-mode
POST /admin/system/emergency/disable-new-trading
POST /admin/system/emergency/close-all-positions

Emergency close all requires:

second confirmation in UI;

password/2FA re-auth;

explicit reason;

unique idempotency key.

38. Admin Limits / Configuration

GET  /admin/settings/platform-limits
PATCH /admin/settings/platform-limits
GET  /admin/settings/country-restrictions
PUT  /admin/settings/country-restrictions/:countryCode
GET  /admin/settings/security-retention
PATCH /admin/settings/security-retention

Config examples:

max active accounts;

max funded allocation;

max active sessions;

payout SLA;

security-log retention.

39. Support-Agent API

Namespace:

/support-agent/*

Examples:

GET  /support-agent/queues
GET  /support-agent/tickets
POST /support-agent/tickets/:id/claim
POST /support-agent/tickets/:id/release
POST /support-agent/tickets/:id/transfer
POST /support-agent/tickets/:id/messages
POST /support-agent/tickets/:id/internal-notes
POST /support-agent/tickets/:id/escalate
POST /support-agent/tickets/:id/resolve

Server enforces permissions.

40. Realtime Namespace

Suggested:

/trading
/support
/system

Auth during socket handshake.

Room joins are server-authorized.

Detailed contracts live in 25-REALTIME-EVENTS.md.

41. Pagination

Cursor pagination for:

trades;

orders;

payouts;

audit logs;

security events;

support messages;

notifications;

admin queues.

Avoid deep offset pagination on very large tables.

42. Filtering

Admin list APIs should support consistent filters:

status
from
to
userId
accountId
asset
network
symbol
category
priority

Saved filters are UI/user preference, not business truth.

43. Concurrency Contracts

If resource version is exposed, mutation can include:

If-Match: "<version>"

or explicit version field.

Critical financial routes still use server transaction locks even with optimistic versioning.

44. Security Contract Rules

Never expose:

password hash;

2FA secret;

provider secret;

database IDs if not intended;

KYC object-store raw credentials;

internal payout provider transfer details to trader;

full security-event metadata to unauthorized support.

45. API Acceptance Criteria

Every mutation maps to a use case.

No unrestricted generic admin table-update route.

Financial mutations are idempotent.

Trader/admin/support namespaces are authorization-separated.

Decimal values are string-safe.

Error codes are stable.

Realtime joins are server-authorized.

Payout wallet remains immutable.

Fraud APIs present signals, not automatic guilt.