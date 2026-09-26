36 — Affiliates

Project: PropFirm V2
Status: Canonical Affiliate attribution, tier, commission and payout specification
Attribution: Per-purchase code
Cookie Ownership: None
Self-Referral: Allowed
Tier Window: Lifetime qualifying confirmed Affiliate purchases
Admin Override: Full replacement commission rate for future recognition while active
Outgoing Rail: Separate PayoutProvider
Authority: 01-PRODUCT-REQUIREMENTS.md → 04-BUSINESS-RULES.md → this document → implementation

1. Purpose

Affiliate capability rewards a code owner for qualifying Challenge purchases attributed to that code.

Core rules:

per-purchase attribution
no code = no commission
no cookie/permanent owner model
repeat purchases allowed
self-referral allowed
rate snapshotted at recognition
refund reversal is compensating
Affiliate payout separate from Funded account

2. Affiliate Profile

Recommended concepts:

Affiliate internal ID;

owner user ID;

status;

generated/custom codes;

qualifying lifetime count;

current tier;

optional Admin override rate;

earned/reversed/available/paid projections;

payout state.

3. Affiliate Code

Codes may be:

SYSTEM_GENERATED
CUSTOM

Rules:

unique platform-wide;

normalized case-insensitively;

custom availability validated atomically;

ownership explicit;

no duplicate normalized code.

4. Attribution

A Challenge order may contain one valid:

affiliateCode

No code:

→ no Affiliate attribution
→ no Affiliate commission

Do not infer attribution from:

cookies;

old purchases;

referrer history;

same device;

same email;

affiliate link ownership.

5. Coupon Mutual Exclusion

One Challenge purchase may use:

COUPON
OR
AFFILIATE CODE

never both.

Canonical error remains aligned with Error/API contracts.

6. Self-Referral

Self-referral is allowed.

Do not reject solely because:

buyerUserId == affiliateOwnerUserId

Self-referral may contribute to fraud signals only when other evidence/rules justify review.

It is not itself a violation.

7. Qualifying Purchase

A purchase qualifies for Affiliate commission only after:

Payment CONFIRMED
+
Challenge successfully created

No commission at:

checkout created;

payment DETECTED;

payment CONFIRMING;

mismatch review;

expired payment.

8. Tier Count Window — Locked

Affiliate tier count is based on:

LIFETIME qualifying confirmed Affiliate purchases

There is no monthly/annual reset at launch.

9. Current Locked Tiers

1–50 qualifying purchases     → 10%
51–200                        → 15%
201–500                       → 25%
501+                          → 35%

This replaces all older tier ranges.

10. Boundary Tests

Mandatory:

1
50
51
200
201
500
501

Expected:

1   → 10%
50  → 10%
51  → 15%
200 → 15%
201 → 25%
500 → 25%
501 → 35%

11. Purchase Count Zero

Before the first qualifying purchase:

qualifyingPurchaseCount = 0

No earned commission exists.

UI may describe next tier as 10%, but do not fabricate an earned commission.

12. Commission Basis

Use:

actual final paid Challenge amount

after coupon/affiliate mutual exclusion has already been enforced.

Use Decimal.

13. Rate Snapshot

At commission recognition persist:

qualifying purchase count at recognition;

tier;

tier rate;

Admin override if active;

effective applied rate;

basis amount;

commission amount;

rule/config version;

recognition timestamp.

Historical commissions never change because tier later changes.

14. Admin Override — Locked

SUPER_ADMIN may configure an Affiliate-specific override.

The override is a:

FULL REPLACEMENT RATE

not an additive delta.

Example:

tier rate = 15%
Admin override = 22%

effective future commission rate = 22%

Not:

15% + 22%

and not:

15% + 7%

unless Product Rules change.

15. Override Effective Timing

Recommended launch semantics:

effective on qualifying commissions recognized after override becomes active

It does not retroactively rewrite historical earned commission.

16. Override Audit

Create/update/remove override requires:

reason;

actor;

timestamp;

before;

after;

audit.

Use critical Admin re-auth only if Auth/RBAC classifies the action as critical financial configuration.

Do not invent additional Admin roles.

17. Commission History

Prefer immutable recognition records.

Suggested lifecycle concepts:

EARNED
AVAILABLE
PAID
REVERSED

Persistence may use immutable financial entries + projections rather than freeform mutable status.

18. Refund Reversal

If a qualifying attributed Challenge purchase is refunded:

append compensating Affiliate commission reversal

Do not delete original commission.

Reversal must be idempotent.

19. Refund Effect on Tier Count — Intentionally TBD

User/Product decision remains unresolved:

Does a refunded/reversed purchase reduce lifetime qualifyingPurchaseCount
and potentially lower future tier?

Until resolved:

do not invent decrement behavior;

do not invent permanent-tier behavior;

preserve source purchase/refund/reversal evidence;

expose the unresolved rule in implementation planning.

Commission reversal itself is still required.

20. Refund After Affiliate Commission Already Paid — TBD

If underlying purchase is refunded after commission has already been paid, exact recovery/negative-balance policy remains unresolved.

Do not invent:

automatic crypto clawback;

debit from Funded TradingAccount;

hidden future deduction;

debt collection.

21. Affiliate Balance Projection

Recommended read model:

earned
reversed
reserved
paid
available
lifetimeQualifyingPurchases
currentTier
tierRate
overrideRate
effectiveRate

Derived values must reconcile with immutable source entries.

22. Affiliate Payout

Affiliate payout uses:

BTC
USDT

through the separate outgoing:

PayoutProvider

Do not route outgoing Affiliate payout through incoming Plisio PaymentProvider by assumption.

23. Threshold

Affiliate payout minimum threshold remains Admin-configurable unless another canonical doc locks a value.

24. Manual Review

Affiliate payouts are manual SUPER_ADMIN reviewed/sent at launch.

No automatic payout.

25. Provider Safety

Affiliate outbound payout must follow:

immutable destination after submission;

provider operation identity;

idempotency;

UNKNOWN outcome reconciliation;

no blind resend.

26. Funded Separation

Affiliate payout must never debit:

Funded TradingAccount Balance
Challenge TradingAccount Balance

It belongs to Affiliate financial scope.

27. Database — Affiliate Profile

Recommended:

id
user_id
status
qualifying_purchase_count_projection
override_rate nullable
override_effective_at nullable
created_at
updated_at

Projection must remain reconcilable.

28. Database — Affiliate Code

Recommended:

id
affiliate_id
code_normalized
code_display
status
created_at
updated_at

Constraint:

UNIQUE(code_normalized)

29. Database — Attribution

Recommended:

id
purchase_id
affiliate_id
affiliate_code_id
created_at

Constraint:

one Affiliate attribution per purchase

Coupon-attributed purchase cannot also have Affiliate attribution.

30. Database — Commission

Recommended:

id
affiliate_id
purchase_id
attribution_id
source_payment_id
source_challenge_id
qualifying_count_snapshot
tier_snapshot
tier_rate
override_rate_snapshot nullable
applied_rate
commission_basis
amount
currency
recognized_at
created_at

Uniqueness:

one recognized commission per qualifying attribution

31. Database — Reversal

Prefer separate immutable:

AFFILIATE_COMMISSION_REVERSAL

or equivalent compensating entry referencing original commission.

31A. Day 17 Physical Implementation

Migration `0012_commerce-promotions-foundation` implements `affiliate_profiles`, `affiliate_codes`,
`affiliate_attributions` and the `affiliate_commissions` persistence foundation. Codes use trim plus
uppercase normalization with global normalized uniqueness. Attribution is immutable per Challenge
order, preserves the code used, permits self-referral and does not alter order pricing.

Day 17 checkout does not increment `qualifying_purchase_count_projection`, insert a commission,
snapshot a rate, post ledger entries or emit a commission-earned event. Recognition remains deferred
until Payment is `CONFIRMED` and Challenge creation has succeeded. Refund effect on lifetime tier
count and recovery of an already-paid commission remain the unresolved TBD items stated above.

32. Tier Recognition Transaction

Conceptual:

BEGIN
→ lock Affiliate tier/count state
→ verify qualifying purchase not already credited
→ determine lifetime qualifying count
→ map tier
→ apply replacement override if active
→ snapshot effective rate
→ calculate Decimal commission
→ insert commission
→ update projection
→ outbox
→ COMMIT

33. Tier Concurrency

Race tests required around:

50 → 51
200 → 201
500 → 501

No duplicate count/commission.

34. Trader/Affiliate API

Recommended:

GET  /api/v1/affiliate
GET  /api/v1/affiliate/codes
POST /api/v1/affiliate/codes
GET  /api/v1/affiliate/commissions
GET  /api/v1/affiliate/payouts
POST /api/v1/affiliate/payouts

Exact API naming follows canonical API Contracts.

35. Admin API

Recommended:

GET   /api/v1/admin/affiliates
GET   /api/v1/admin/affiliates/:affiliateId
POST  /api/v1/admin/affiliates/:affiliateId/rate-override
DELETE /api/v1/admin/affiliates/:affiliateId/rate-override
GET   /api/v1/admin/affiliate-commissions
GET   /api/v1/admin/affiliate-payouts

Avoid generic PATCH for critical financial configuration when named commands are clearer.

36. Rate Override Request

Example:

{
  "ratePercent": "22.0000",
  "reason": "Approved strategic affiliate agreement"
}

This replaces tier rate for future qualifying recognition while active.

37. Error Codes

Existing:

AFFILIATE_CODE_NOT_FOUND
AFFILIATE_CODE_UNAVAILABLE
COUPON_AFFILIATE_MUTUALLY_EXCLUSIVE

Potential additions only if adopted by API:

AFFILIATE_NOT_ACTIVE
AFFILIATE_OVERRIDE_INVALID
AFFILIATE_PAYOUT_NOT_ELIGIBLE
AFFILIATE_PAYOUT_ALREADY_ACTIVE

38. Admin Portal

Show:

Affiliate identity;

code(s);

lifetime qualifying count;

current tier;

tier rate;

override rate;

effective rate;

override history;

commission history;

reversals;

payouts;

fraud signals;

audit.

No direct historical commission editor.

39. Trader UI

Show:

code;

custom-code availability;

current tier;

next threshold;

lifetime qualifying count;

tier rate;

active override if Product allows disclosure;

earned;

available;

paid;

commission history;

payout status.

40. Support Visibility

Support may see safe:

Affiliate status;

code;

current tier;

current effective rate where permitted;

recent commission/payout status.

Support cannot:

override rate;

edit commission;

approve Affiliate payout;

rewrite attribution.

41. Fraud Signals

Potential signals:

shared payout wallet;

unusual multi-account relationships;

device/account correlation;

abnormal code-use pattern.

Signals are not proof.

Self-referral alone is not fraud.

42. Events

Potential:

affiliate.code-created
affiliate.attributed
affiliate.commission-earned
affiliate.commission-reversed
affiliate.tier-changed
affiliate.override-set
affiliate.override-removed
affiliate.payout-requested
affiliate.payout-paid

43. Notifications

Potential:

commission earned;

tier changed;

payout status.

No notification preference center at launch unless Notifications doc explicitly defines one.

44. Idempotency

Critical:

one attribution per purchase;

one commission per qualifying attribution;

one reversal per source refund;

one active payout according to Affiliate payout model;

provider send exactly once/reconciled.

45. Reconciliation

Compare:

confirmed qualifying purchases;

attributions;

commissions;

reversals;

qualifying count projection;

balance projection;

payouts;

ledger effects.

Do not silently repair money.

46. Observability

Track low-cardinality:

qualifying purchases;

tier distribution;

commissions earned/reversed;

override changes;

payout states;

reconciliation mismatches;

code conflicts.

Do not label metrics with user/Affiliate IDs.

47. Tests — Attribution

Must include:

no code → no commission;

valid code;

coupon+Affiliate conflict;

repeat purchase allowed;

self-referral allowed.

48. Tests — Code

Must include:

generated code;

custom code;

case-insensitive uniqueness;

concurrent custom-code collision.

49. Tests — Tier

Must include exactly:

1, 50, 51, 200, 201, 500, 501

and lifetime accumulation across separate purchases.

50. Tests — Override

Must include:

tier 15% + override 22% → applied 22%;

not 37%;

no retroactive historical rewrite;

remove override → later recognition uses current tier rate;

audit created.

51. Tests — Refund

Must include:

one compensating reversal;

duplicate refund event does not double reverse;

tier-count effect stays pending/TODO until policy is resolved;

paid-commission recovery stays pending/TODO until policy resolved.

52. Launch Acceptance Criteria

Complete when:

tier window is lifetime;

tiers are 1–50 / 51–200 / 201–500 / 501+;

Admin override is full replacement rate;

historical rate snapshots immutable;

self-referral allowed;

commission only after confirmed payment + Challenge creation;

refund reversal compensating;

refund impact on lifetime count remains explicit TBD;

payout uses separate outgoing PayoutProvider;

all stale old tier ranges are removed from linked docs/tests.

## Multi-account attribution

Quantity N creates N child orders and N immutable AffiliateAttributions atomically. Replay duplicates
none. Each child may later qualify as one purchase, so a bundle may later create N commissions; paid
commission recognition remains future work.
