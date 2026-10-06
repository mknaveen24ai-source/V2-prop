Project: PropFirm V2
Status: Canonical coupon eligibility, validation, consumption and administration specification
Scope: Challenge purchase discounts
Coupon + Affiliate: Mutually exclusive on one purchase
Supported Types: PERCENTAGE, FIXED
Authority: 01-PRODUCT-REQUIREMENTS.md → 04-BUSINESS-RULES.md → this document → implementation

1. Purpose

Coupons allow SUPER_ADMIN to configure promotional Challenge purchase discounts without changing the underlying Challenge product base price.

Coupons affect:

checkout final amount
Challenge purchase revenue
promotion reporting

They do not alter:

Challenge account size;

profit targets;

risk rules;

Funded rules;

trading conditions.

2. Launch Scope

Supported:

PERCENTAGE
FIXED

One coupon per purchase.

Coupon and Affiliate code cannot be combined.

3. Coupon Entity

A Coupon should have:

internal ID;

code;

normalized code;

type;

discount value;

active state;

validity/expiry;

global usage limit;

reuse policy;

minimum amount;

applicable Challenge models;

applicable account sizes;

usage projection/counter;

created/updated metadata;

Admin audit history.

4. Coupon Code

Requirements:

platform-unique under normalized comparison;

recommended case-insensitive;

trimmed/canonicalized;

user input never controls SQL identifier/query structure.

Recommended:

SUMMER100
welcome25
WELCOME25

normalize according to one policy so duplicate variants cannot exist.

5. Coupon Types

Percentage

PERCENTAGE

Example:

base = 100
discount = 25%
final = 75

Fixed

FIXED

Example:

base = 100
discount = 30
final = 70

6. Percentage Formula

Conceptual:

DiscountAmount = BaseAmount × DiscountRate
FinalAmount = max(BaseAmount - DiscountAmount, 0)

Use Decimal.

7. Fixed Formula

Conceptual:

FinalAmount = max(BaseAmount - FixedDiscountAmount, 0)

Never negative.

8. Zero-Dollar Coupon

A valid coupon may produce:

FinalAmount = 0

Then:

validate coupon
→ consume usage atomically
→ ChallengeOrder COMPLETED
→ create Challenge immediately

No Plisio invoice.

No fake Payment CONFIRMED.

No fake blockchain transaction.

9. Product Base Price

Coupon never mutates the stored Challenge base price.

Order snapshots:

base price
coupon identity
coupon type
discount value snapshot
discount amount
final amount

10. Applicability — Challenge Model

Admin may restrict to:

ONE STEP ONLY (historical types remain readable)

or a configured subset.

No Instant model.

11. Applicability — Account Size

Admin may restrict to specific supported sizes:

1k
2k
4k
8k
16k
32k
64k
128k
256k
512k

or all.

12. Minimum Amount

Coupon may require configured:

minimum order/base amount

Exact interpretation must be consistent across API/Business Rules.

Recommended:

minimum applies to pre-discount Challenge base price

If another current canonical doc defines differently, that doc wins and this section must be aligned.

13. Active State

Inactive coupon rejects validation/consumption.

14. Expiry

Coupon may have:

no expiry if explicitly allowed;

expiry timestamp.

Server time is authoritative.

Client display time is not eligibility truth.

15. Global Usage Limit

Optional configured maximum redemption count.

Race-sensitive.

If limit is 100:

101st successful consumption must not occur

even under concurrency.

16. Usage Projection

Maintain an explicit usage count/projection that can be reconciled against immutable redemption records.

Do not rely only on a mutable counter without redemption history.

17. Reuse Policy

Launch configurable:

ONE_TIME_PER_USER
REUSABLE

subject to:

active state;

expiry;

global limit;

applicability;

minimum amount.

18. One-Time Per User

For:

ONE_TIME_PER_USER

same user cannot successfully consume same coupon more than once.

Validation may say unavailable/already used before order creation.

Database constraint/transaction must enforce final truth.

19. Reusable

For:

REUSABLE

same user may use again while other conditions remain valid.

20. Coupon + Affiliate Mutual Exclusion

A purchase accepts:

couponCode
OR
affiliateCode

never both.

No commission attribution is created for a coupon-discounted order unless Product Rules change.

21. Validation Is Read-Only

Validation endpoint:

POST /api/v1/checkout/coupon/validate

or existing canonical route.

Validation does not consume.

It returns a preview based on current state.

22. Validation Response

Recommended:

{
  "data": {
    "valid": true,
    "code": "SUMMER100",
    "baseAmount": "100.00",
    "discountAmount": "100.00",
    "finalAmount": "0.00"
  }
}

This is still not the consumption.

23. Consumption

Coupon consumption occurs atomically with Challenge order creation.

Conceptual:

BEGIN
→ lock/load Coupon
→ revalidate active/expiry/applicability/minimum
→ verify reuse
→ verify usage limit
→ create redemption
→ increment usage projection
→ create ChallengeOrder price snapshot
→ if final > 0 retain CREATED order for a later Payment-start flow
→ if final = 0 complete order as COMPLETED + create Challenge
→ outbox
→ COMMIT

24. No Trust in Prior Validation

Do not trust a validation response from 10 seconds ago.

Order creation revalidates.

25. Concurrency — Last Usage

If one use remains and two checkouts race:

exactly one may consume

The other receives usage-exceeded/unavailable behavior.

26. Database — Coupons

Recommended:

id
code_normalized
code_display
type
percentage_rate nullable
fixed_amount nullable
active
starts_at nullable
expires_at nullable
minimum_amount nullable
global_usage_limit nullable
reuse_policy
usage_count_projection
created_by
created_at
updated_at

27. Database — Applicability

Recommended normalized relation(s):

coupon_models
coupon_account_sizes

or equivalent constrained structure.

Avoid opaque unvalidated JSON if these fields are queried/enforced frequently.

28. Database — Redemptions

Recommended:

id
coupon_id
user_id
challenge_order_id
base_amount
discount_amount
final_amount
rule_snapshot
created_at

Critical:

one redemption per order;

one-time-per-user constraint/policy;

immutable financial snapshot.

29A. Day 17 Physical Implementation

Migration `0012_commerce-promotions-foundation` implements `coupons`,
`coupon_challenge_types`, `coupon_account_sizes` and `coupon_redemptions`. Applicability rows are
always explicit. Coupon lookup/locking, validation, order insertion, immutable redemption,
usage/version increment and outbox append occur in one PostgreSQL transaction.

Paid Coupon orders begin in `CREATED`. A zero-dollar Coupon order is `COMPLETED`, creates no Payment,
and reuses Day 14 Challenge creation in the same transaction. Its Challenge/risk bootstrap failure
rolls back the order, redemption, Coupon usage and all related outbox facts.

29. Coupon Correction

Do not edit historical redemption amounts because Coupon config changes.

Future orders use current config.

Historical orders keep snapshot.

30. Admin Creation

SUPER_ADMIN may create Coupon.

Required:

code;

type/value;

applicability;

reuse policy;

active state;

usage/expiry constraints.

Audit required.

31. Admin Update

SUPER_ADMIN may update future-use configuration.

Existing redemptions remain unchanged.

Audit:

before;

after;

actor;

reason when financially meaningful;

timestamp.

32. Admin Disable

Setting:

active = false

blocks new consumption.

Does not invalidate historical orders.

33. Admin Delete

Prefer no hard-delete for Coupon with redemption history.

Use inactive/archive status.

Unused draft Coupon deletion may be allowed according to persistence policy.

34. Trader Exposure

Checkout may expose:

input field;

validation result;

discount;

final amount;

safe error.

Do not expose:

global usage counts if Product does not want them;

internal Admin notes;

owner/creator details.

35. Support Visibility

Support may see:

coupon code applied;

base amount;

discount;

final order amount;

validation/redemption status.

Support cannot:

create;

edit;

increase usage limit;

consume manually for a user;

override historical order amount.

36. Admin Portal

Admin Coupon area should support:

list/search;

active/inactive;

type/value;

usage;

expiry;

applicability;

reuse policy;

redemption drilldown;

audit;

performance/discount reporting.

37. API — Trader/Checkout

Canonical existing direction:

POST /api/v1/checkout/coupon/validate
POST /api/v1/challenge-orders

Order request carries coupon code.

38. API — Admin

Recommended:

GET  /api/v1/admin/coupons
POST /api/v1/admin/coupons
GET  /api/v1/admin/coupons/:couponId
PATCH /api/v1/admin/coupons/:couponId
POST /api/v1/admin/coupons/:couponId/disable
GET  /api/v1/admin/coupons/:couponId/redemptions

Use named commands instead of generic patch where action semantics benefit from audit clarity.

39. Canonical Errors

Use existing Error Handling codes:

COUPON_INVALID
COUPON_EXPIRED
COUPON_INACTIVE
COUPON_NOT_APPLICABLE
COUPON_MINIMUM_NOT_MET
COUPON_USAGE_EXCEEDED
COUPON_ALREADY_USED
COUPON_AFFILIATE_MUTUALLY_EXCLUSIVE

Align API's older CHECKOUT_PROMOTION_CONFLICT wording to the canonical registry or explicitly define alias/deprecation; do not maintain two competing public codes silently.

40. Idempotency

Challenge order idempotency must prevent:

double Coupon redemption;

double usage increment;

duplicate free Challenge;

duplicate paid order.

41. Reconciliation

Periodically/recovery:

count redemptions;

compare usage projection;

verify one-time-user rules;

verify order snapshots;

detect free order without valid redemption;

detect redemption without order.

Do not silently repair financial history.

42. Observability

Track low-cardinality:

validation attempts;

validation failures by reason;

redemptions;

free checkouts;

discount amount aggregates;

usage-limit conflicts;

concurrent redemption conflicts.

Do not label metrics with Coupon code.

43. Security

validate/normalize input;

rate-limit validation endpoint;

prevent code enumeration where unnecessary;

server recalculates price;

no client-authoritative final amount;

no SQL concatenation;

Admin actions authenticated/audited.

44. Testing — Types

Test:

Percentage;

Fixed;

fixed clamp at zero;

percentage at 100% if configured;

zero final amount.

45. Testing — Applicability

Test:

valid model;

wrong model;

valid size;

wrong size;

minimum amount;

active/inactive;

before/after expiry.

46. Testing — Reuse

Test:

one-time first use;

one-time second use rejected;

reusable repeated use;

global limit.

47. Testing — Concurrency

Test:

two requests for final usage;

duplicate order idempotency key;

one-time-per-user parallel checkouts;

no count > limit.

48. Testing — Affiliate Conflict

Test:

coupon only accepted;

Affiliate only accepted;

both rejected;

no Affiliate commission for coupon purchase.

49. Testing — Free Order

Test:

100%/large fixed coupon
→ final 0
→ one redemption
→ COMPLETED zero-dollar order
→ no Plisio invoice
→ one Challenge

50. Acceptance Criteria

Complete when:

only PERCENTAGE and FIXED exist at launch;

model/size/minimum/usage/expiry/active/reuse are enforced;

one Coupon per purchase;

Coupon + Affiliate impossible;

validation does not consume;

consumption is atomic;

final amount clamps at zero;

zero-dollar order never fakes blockchain payment;

last-use races are safe;

historical redemption snapshot is immutable;

API/Error/DB/Testing/Admin docs are aligned.

## Multi-account coupon use

Reusable coupons support 1–10, create N redemptions, and increment global usage by N atomically.
One-time-per-user requires quantity 1. Decimal pricing is per unit then multiplied for totals. A
zero-dollar bundle creates no Payment and commits every child/bootstrap/outbox fact or nothing.
