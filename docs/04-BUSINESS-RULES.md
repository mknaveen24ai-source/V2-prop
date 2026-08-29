PropFirm V2 — Business Model

Document: BUSINESS-MODEL.md
Status: Business-model baseline
Purpose: Define how PropFirm V2 makes money, how customer value is delivered, how major revenue/cost flows work, and how the challenge/funded/scaling model fits together financially.

1. Business Model Summary

PropFirm V2 is a proprietary trading evaluation platform built around three core customer journeys:

Trader
→ Buys Challenge
→ Passes Evaluation
→ Completes KYC
→ Chooses Funded Mode
→ Trades Funded Account
→ Requests Payouts

The platform earns revenue primarily through:

1. Challenge purchase fees
2. Challenge reset fees
3. Non-scaling funded reset fees
4. Scaling-funded profit share
5. Other future platform services only if explicitly added later

The platform does not rely on:

instant funding products,

crypto trading instruments,

paid competitions at launch,

mandatory third-party KYC fees passed to traders,

automatic payout deductions for network fees,

hidden trader charges.

2. Customer Segments

Primary customer:

Retail / aspiring prop trader

The product is designed for traders who want:

low-cost challenge entry,

clearly defined evaluation rules,

real-time challenge tracking,

transparent drawdown logic,

funded access after passing,

multiple account-size options,

choice between high payout share or long-term scaling.

Secondary participants:

Affiliates
Competition participants
Support users

Affiliates help acquire customers.

Competitions help engagement and acquisition.

3. Core Value Proposition

PropFirm V2 offers:

extremely low-cost challenge pricing,

1-Step, 2-Step and 3-Step challenge choices,

account sizes from $1K to $512K,

no minimum trading days,

weekend holding allowed,

overnight holding allowed,

clear real-time risk limits,

dedicated trader terminal,

detailed analytics,

manual challenge review for compliance,

funded mode choice,

crypto payouts,

scaling up to five doublings,

public transparency metrics,

dedicated support system.

4. Challenge Product Ladder

Supported account sizes:

Challenge Size

Base Price

$1K

$1

$2K

$2

$4K

$4

$8K

$8

$16K

$16

$32K

$32

$64K

$64

$128K

$128

$256K

$256

$512K

$512

Pricing formula:

Challenge Price
= $1 per $1,000 account size

This pricing applies to:

1-Step
2-Step
3-Step

5. Challenge Revenue

For a normal challenge purchase:

Challenge Revenue
= Final Paid Challenge Price

Example:

$128K challenge
Base price = $128

No coupon
→ Customer pays $128

If coupon applies:

Gross Base Price
- Coupon Discount
= Final Paid Price

Example:

$128 challenge
50% coupon
→ customer pays $64

A 100% coupon may reduce:

Final Price = $0

That purchase generates no challenge-payment revenue.

6. Coupon Economics

Coupons may be:

Percentage
Fixed amount

Admin controls:

challenge models,

account sizes,

minimum purchase,

expiry,

usage limit,

per-user reuse.

A challenge purchase can use:

Coupon
OR
Affiliate Code

Never both.

This prevents one purchase from simultaneously creating:

discount cost
+
affiliate commission cost

unless this rule is deliberately changed later.

7. Affiliate Acquisition Model

Affiliate attribution is per purchase.

Example:

Purchase 1 → uses CODE-A → Affiliate A credited
Purchase 2 → uses CODE-B → Affiliate B credited
Purchase 3 → no code → no affiliate commission

There is no permanent affiliate ownership of a trader.

Self-referral is allowed.

8. Affiliate Commission Tiers

Commission is based on attributed challenge-account purchases.

Attributed Purchases

Commission

1–30

10%

31–100

15%

101–250

25%

251+

35%

Admin may set an individual commission override.

Commission becomes earned only when:

Payment = CONFIRMED
AND
Challenge Account = CREATED

If purchase is refunded/reversed:

Related commission is reversed

9. Affiliate Revenue Formula

For an affiliate-attributed paid challenge:

Affiliate Commission
= Eligible Challenge Purchase Amount
× Applicable Commission Rate

Recommended accounting basis:

Use the actual final paid challenge amount

not the undiscounted catalog price.

Because coupon and affiliate cannot be combined, this avoids coupon/affiliate overlap at launch.

Example:

Challenge price = $128
Affiliate rate = 15%

Affiliate commission = $19.20
Platform gross after affiliate commission = $108.80

before infrastructure, support, payment-provider and other operating costs.

10. Challenge Reset Revenue

Failed challenge accounts may purchase a reset.

Reset restarts the same failed phase.

If overall P&L is negative or non-positive:

Reset Price
= Normal Base Challenge Price

If overall P&L is positive:

Phase 1 → 10× Base Price
Phase 2 → 20× Base Price
Phase 3 → 30× Base Price

Example:

$64K challenge
Base price = $64

Positive-P&L Phase 1 reset
→ $640

Positive-P&L Phase 2 reset
→ $1,280

Positive-P&L Phase 3 reset
→ $1,920

11. Free Challenge Reset

SUPER_ADMIN may issue a free reset only for:

gifts,

giveaways,

promotions,

verified technical/platform-error compensation.

Free resets generate:

$0 reset revenue

and require audit.

12. Challenge Funnel

Business funnel:

Visitor
→ Registered User
→ Challenge Buyer
→ Active Challenge
→ Phase Pass
→ Final Pass
→ KYC Approved
→ Funded Account
→ Funded Payout

Recommended business KPIs:

Landing conversion rate
Registration conversion
Challenge purchase conversion
Payment confirmation rate
Challenge pass rate
Funded conversion rate
KYC approval rate
First funded payout rate
Repeat challenge purchase rate
Reset purchase rate
Affiliate-attributed revenue

13. Funded Account Entry

After:

Final Challenge Approval
+
KYC Approval

the trader receives a funded account of the same nominal size as the passed challenge.

Before funded trading begins, trader permanently selects:

NON-SCALING FUNDED
OR
SCALING FUNDED

14. Non-Scaling Funded Business Model

Non-Scaling Funded:

No scaling
Trader payout split = 100%
Firm payout split = 0%

The platform does not earn a direct share of the trader's eligible funded payouts in this mode.

Primary platform revenue related to this user is therefore:

Original challenge purchase
+
Possible challenge resets
+
Possible funded reset after breach

15. Non-Scaling Funded Reset Revenue

Only Non-Scaling Funded accounts may reset after a funded breach.

Reset price:

1.5% of account size

Examples:

Funded Size

Reset Price

$1K

$15

$10K

$150

$100K

$1,500

$512K

$7,680

Formula:

Funded Reset Revenue
= Funded Account Size × 1.5%

Scaling Funded accounts have no reset.

16. Non-Scaling Payout Economics

Only realized profit above the original funded baseline is payoutable.

Example:

Original funded baseline = $100,000
Current balance = $105,000

Maximum payoutable profit = $5,000

Trader split:

100% trader
0% firm

If trader withdraws $3,000:

Balance after payout = $102,000
Original payout baseline remains = $100,000

17. Scaling Funded Business Model

Scaling mode is the platform's main profit-share model.

Before final scale:

Trader = 50%
Firm = 50%

At final scaled size after five approved doublings:

Trader = 90%
Firm = 10%

Scaling Funded has:

No funded reset

18. Scaling Cycle

At each scaling level:

Scaling +2% target uses EQUITY.

When Equity reaches/crosses Baseline × 1.02:
→ Cancel all pending orders
→ Market-close all open positions
→ Lock trading immediately
→ Settle the account
→ Remove any overshoot through an explicit ledger adjustment
→ Process exact 2% gross qualifying profit
→ Qualifying payout completed

Two qualifying payouts are required before next scaling review.

19. Scaling Profit Split Economics

Recommended accounting interpretation:

Gross Qualifying Profit
= 2% of current scaling baseline

Before final scale:

Trader receives 50% of gross qualifying profit
Firm receives 50%

Example:

Scaling baseline = $100,000
2% qualifying gross profit = $2,000

Trader share = $1,000
Firm share = $1,000

20. Final Scaling-Level Economics

After the fifth approved doubling:

Trader split = 90%
Firm split = 10%

Example:

Final baseline = $4,096,000
2% qualifying gross profit = $81,920

Trader share = $73,728
Firm share = $8,192

before network/provider operating fees.

21. Scaling Overshoot

If final trade overshoots +2%:

Example:

Baseline = $100,000
Target balance = $102,000
Final balance = $102,600

Only:

$2,000

is the gross qualifying payout amount.

The extra:

$600

is removed/reset and does not carry into the next cycle.

The account returns to:

$100,000 baseline

after cycle accounting.

22. Scaling Growth Path

Maximum:

5 doublings

Example from $128K:

$128K
→ $256K
→ $512K
→ $1.024M
→ $2.048M
→ $4.096M

Challenge purchases remain capped at $512K.

Only funded scaling can exceed that ladder.

23. Scaling Review

After two paid qualifying cycles:

SCALING REVIEW

Admin may:

APPROVE
HOLD
REJECT — CONTINUE
REJECT — BREACH

No automatic scaling.

This protects the platform from automatically increasing exposure without review.

24. Payout Cost Model

Funded payouts use:

BTC
USDT

The firm pays:

network/provider fee

Trader approved payout is not reduced by the fee.

Therefore payout operational cost:

Payout Cost
=
Trader payout
+
Network/provider fee

Firm share in scaling mode must be tracked separately.

25. Challenge Payment Model

Challenge payments:

BTC
USDT

Paid challenge activates only after provider reports:

CONFIRMED

Underpayment/overpayment:

manual admin review

No automatic refund logic.

26. Refund Economics

Refunds are case-by-case.

Possible reasons:

duplicate payment,

technical error,

wrong purchase,

compensation,

other admin-approved reason.

Refund reduces realized challenge revenue and may require:

Affiliate commission reversal

27. Competitions

Competitions are:

Free entry

Therefore they are not direct purchase revenue.

Their business purpose is primarily:

acquisition,

engagement,

retention,

community,

promotional rewards,

conversion into challenge buyers.

28. Competition Reward Cost

Admin-configurable rewards may include:

Cash
Free challenge
Certificate/badge
Combination

Cash prizes are direct business cost.

Free challenge rewards create an opportunity cost rather than direct payment revenue.

Test/demo participants are excluded from real prizes.

29. Certificates

Certificates are currently included as product value.

Types:

Challenge Passed,

Funded Trader,

Payout,

Competition Achievement.

No certificate sales model is currently defined.

Therefore:

Certificate Revenue = $0

at launch.

30. KYC Economics

Current KYC is manual in-platform.

No third-party KYC provider is required at launch.

Primary KYC cost:

admin review time,

storage,

support,

compliance operations.

If a third-party provider is added later, provider verification cost becomes part of funded-customer acquisition cost.

31. Support Cost

Support cost drivers:

ticket volume,

trade disputes,

payout questions,

KYC questions,

payment mismatches,

technical issues.

Recommended KPI:

Support Cost per Active Trader
Support Tickets per 100 Challenge Purchases
Average Resolution Time

32. Infrastructure Cost Drivers

Primary infrastructure cost categories:

Application hosting
Trading Engine compute
PostgreSQL
Redis
Object storage
Bandwidth
Market-data/MT5 bridge hosting
Payment provider
Email provider
Economic calendar provider
Monitoring/logging
Backups

The architecture should remain efficient enough to avoid premature Kubernetes/Kafka/Elasticsearch costs.

33. Cost of Fraud / Abuse

Potential losses include:

duplicate identities,

multi-account abuse,

shared payout-wallet abuse,

unauthorized copy trading,

challenge-rule circumvention,

payment manipulation,

affiliate abuse.

Fraud Center uses:

IP signals,

device ID,

wallet reuse,

KYC duplicate signals,

suspicious login patterns,

account links.

Signals lead to admin review, not automatic guilt.

34. Account Allocation Risk

Admin can configure:

Maximum Active Accounts
Maximum Funded Accounts
Maximum Total Funded Allocation

This allows the firm to control total nominal exposure per trader.

35. Risk-Control Economics

Challenge risk:

Daily loss = 2%
Max drawdown = 4% trailing

Funded:

2% static max drawdown

The business purpose of risk limits is to cap simulated/funded program exposure and force predictable account termination before losses grow beyond the configured tolerance.

36. Public Transparency as Business Strategy

Public metrics:

total payouts,

payouts this month,

funded traders,

challenges purchased,

pass rate,

funded rate,

average payout processing time,

reserve coverage,

recent payout/activity feed.

Business purpose:

Trust
Conversion
Retention
Brand differentiation

Only real data may be shown.

37. Pricing Strategy

Current strategy is deliberately low entry pricing.

Formula:

$1 per $1,000

This favors:

low purchase friction,

high-volume acquisition,

repeat purchases,

affiliate growth,

reset revenue,

funded conversion.

It also means infrastructure/payment costs must be monitored carefully on very small challenge prices.

38. Important Small-Payment Risk

A $1 challenge purchase can be disproportionately affected by:

crypto network cost,

provider minimums,

payment-processing overhead,

support cost,

affiliate commission.

This is a major unit-economics risk.

Recommended business review before production:

For each account size:
Final price
- payment/provider cost
- affiliate commission
- support allocation
- infrastructure allocation
- refund/fraud allowance
= contribution margin

39. Revenue Streams — Launch

Confirmed launch revenue streams:

1. Challenge purchase fees
2. Paid challenge reset fees
3. Non-scaling funded reset fees
4. Scaling funded firm profit share

40. Non-Revenue / Growth Features

Free competitions
Certificates
Public transparency
Analytics
Support
Affiliate dashboard

These increase acquisition, conversion, engagement or trust rather than directly charging the trader.

41. Recommended Revenue Dashboard

SUPER_ADMIN Finance/Analytics should show:

Gross Challenge Sales
Coupon Discounts
Net Challenge Sales

Affiliate Commission Expense
Refunds
Challenge Reset Revenue
Funded Reset Revenue

Scaling Gross Qualifying Profit
Trader Scaling Payout Share
Firm Scaling Share

Payout Network Fees

Competition Reward Cost

Estimated Provider Costs
Estimated Infrastructure Costs

Net Contribution

42. Recommended Unit Economics

Per challenge order:

Net Challenge Revenue
=
Final Paid Amount
- Affiliate Commission
- Payment Cost
- Refund Allowance
- Fraud Loss Allowance
- Allocated Support Cost

Per funded scaling cycle:

Firm Scaling Contribution
=
Firm Profit Share
- Network Fee
- Allocated Infrastructure/Support Cost

43. Recommended Cohort Metrics

Track cohorts by:

Challenge Model
Account Size
Acquisition Source
Affiliate Code
Country
Purchase Month
Funded Mode

Metrics:

purchase conversion,

reset rate,

pass rate,

funded conversion,

payout rate,

total payouts,

lifetime challenge revenue,

lifetime reset revenue,

affiliate cost,

support cost,

firm scaling share.

44. Customer Lifetime Value

Recommended conceptual formula:

LTV
=
Challenge Purchase Revenue
+ Challenge Reset Revenue
+ Funded Reset Revenue
+ Scaling Firm Share
- Affiliate Commission
- Refunds
- Payout/Network Costs
- Support/Infrastructure Allocation

Do not hardcode one LTV value before real data exists.

45. Customer Acquisition Cost

CAC sources may include:

Affiliate commissions
Advertising
Promotions
Free challenges
Competition rewards
Content/creator partnerships

At launch, affiliate commissions are a directly measurable CAC component.

46. Gross Margin

Recommended:

Gross Margin
=
Relevant Revenue
- Direct Variable Costs

Variable costs may include:

affiliate commission,

payment-provider cost,

payout network fees,

KYC provider later,

competition cash rewards,

direct market/provider usage fees.

Infrastructure may be partly fixed/partly variable.

47. Reserve Coverage

Public transparency includes reserve coverage.

This metric must be defined precisely before production.

Recommended principle:

Reserve Coverage
=
Verified Liquid/Available Firm Reserve
÷
Defined Eligible Payout Liability

The exact numerator/denominator must be approved by finance/legal before publication.

Never fabricate reserve coverage.

48. Business Risk Register

Major risks:

Unsustainable low pricing
Payment/provider minimum fees
High affiliate expense
High reset abuse
Fraud/multi-accounting
Large scaling payout obligations
Market-data/provider outage
Compliance restrictions
Crypto payout mistakes
Operational support load
Incorrect risk-engine logic

49. Risk Mitigations

Admin allocation caps
2%/4% challenge risk
2% funded static DD
Manual phase review
Manual KYC
Manual payout review
Scaling review
Fraud Center
Immutable payout wallet
Audit/ledger
Provider reconciliation
Emergency trading controls
Backups/PITR

50. Business Model Flywheel

Low-Cost Challenge
→ More Traders
→ More Affiliate Activity
→ More Challenge Purchases
→ More Qualified Traders
→ More Funded Accounts
→ More Payout Proof / Transparency
→ Higher Trust
→ More New Traders

Scaling program adds:

Strong Trader
→ Repeated +2% Cycles
→ Trader Payout
→ Firm Profit Share
→ Larger Account
→ Continued Engagement

51. What Is Not Yet Defined

Do not invent final values for:

exact payment provider fees,

exact supported USDT networks,

exact infrastructure monthly cost,

exact reserve requirement,

exact marketing budget,

exact support payroll,

exact refund percentage,

exact fraud-loss assumption,

exact CAC target,

exact LTV target,

exact net-margin target.

These require real operational/provider data.

52. Recommended Pre-Launch Financial Validation

Before public launch, build a financial model with scenarios:

Conservative
Base
Aggressive

Inputs:

monthly challenge purchases,

average account size,

coupon rate,

affiliate share,

pass rate,

reset rate,

funded conversion,

funded-mode mix,

scaling success rate,

payout amounts,

network/provider fees,

infrastructure,

support,

fraud/refunds.

Outputs:

revenue,

direct cost,

gross margin,

cash requirement,

payout liability,

reserve coverage,

runway.

53. Business Model Acceptance Criteria

The business model is coherent when:

every revenue source maps to a product rule;

non-scaling 100% payout share is financially acknowledged;

scaling 50/50 and final 90/10 are modeled correctly;

challenge/reset pricing is explicit;

affiliate commission is treated as acquisition cost;

free coupons/competitions are treated as promotional cost;

payout fees are firm-paid;

fraud/refunds are included in economics;

reserve coverage uses real data;

small-ticket challenge economics are validated before production.