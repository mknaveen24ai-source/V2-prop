01 — Product Requirements

> [!IMPORTANT]
> ## CANONICAL PRODUCT RESET — SUPERSEDED NOTICE
> **Status: CORE SPECIFICATION WITH CANONICAL PRODUCT RESET ADDITIONS**
> Sections 3 (Challenge Products), 4 (Challenge Risk Rules), 5 (Challenge Consistency Rule), 7 (Challenge Trading Restrictions), 8 (Scalping Restriction), 9 (News Trading Restriction), 11 (Challenge Reset / Retry), 13 (Funded Account Creation), 14 (Funded Risk Rules), 16 (Non-Scaling Funded Reset), and 19 (Scaling Funded Program) describe the legacy pre-reset product architecture.
>
> **Authoritative Canonical Authority:**
> - **[44-PIPZORA-LABS-PRODUCT-CONTRACT.md](file:///home/prime24/prop firm/docs/44-PIPZORA-LABS-PRODUCT-CONTRACT.md):** 24 Challenge Models, $5K and $10K sizes, universal pricing ($10 / $15), universal trailing drawdown, and Universal Pipzora Funded standard.
> - **[45-CHALLENGE-RISK-QUALIFICATION-CONTRACT.md](file:///home/prime24/prop firm/docs/45-CHALLENGE-RISK-QUALIFICATION-CONTRACT.md):** Closed-balance trailing daily loss, fully trailing overall drawdown, equity breach, model gates, and qualification auto-close.
> - **[46-INVENTORY-AVAILABILITY-CONTRACT.md](file:///home/prime24/prop firm/docs/46-INVENTORY-AVAILABILITY-CONTRACT.md):** Model/size inventory windows and real availability.
> - **[47-BUNDLE-CHECKOUT-ORDER-CONTRACT.md](file:///home/prime24/prop firm/docs/47-BUNDLE-CHECKOUT-ORDER-CONTRACT.md):** Build Your Bundle and 1:N multi-account fulfillment.
> - **[48-ADMIN-PRODUCT-CONFIGURATION-CONTRACT.md](file:///home/prime24/prop firm/docs/48-ADMIN-PRODUCT-CONFIGURATION-CONTRACT.md):** Mutable admin rules and audit history.
> - **[49-PRODUCT-RESET-MIGRATION-IMPACT-MAP.md](file:///home/prime24/prop firm/docs/49-PRODUCT-RESET-MIGRATION-IMPACT-MAP.md):** Complete migration blueprint and resolved canonical business policies.

Project: PropFirm V2
Document: 01-PRODUCT-REQUIREMENTS.md
Status: Product baseline for V2 implementation (Amended by Canonical Product Reset Docs 44–49)
Source of truth: Canonical Docs 44–49 for Challenge/Funded/Inventory/Bundle/Admin Rules + this document for baseline platform architecture.
Important: V1 is not a source of truth and must not be copied or inferred from unless explicitly requested.

1. Product Definition

PropFirm V2 is a prop-trading platform with:

Public marketing website.

Trader portal.

Separate super-admin portal.

Separate support-agent workspace.

Real-time trading terminal.

1-Step, 2-Step and 3-Step challenge products.

Funded accounts with optional scaling.

Crypto challenge payments and crypto payouts.

Manual KYC.

Competitions.

Affiliate/referral system.

Coupons/promotions.

Certificates.

Public transparency metrics.

Auditable financial, risk and administrative actions.

The system must prioritize financial/data integrity, deterministic trading/risk rules, security, auditable administration, modularity, scalability, replaceable providers and a clear trader experience.

2. Product Roles

2.1 Trader

A trader may register/login, purchase challenges, trade challenge/funded/competition accounts, view analytics, complete KYC, request payouts, participate in competitions, use affiliate or coupon codes where applicable, download certificates, contact support and manage settings/security.

2.2 SUPER_ADMIN

There is exactly one administrator account at launch: the platform owner.

The SUPER_ADMIN has full access to users, accounts, trades/orders, challenges, risk, KYC, payments, payouts, finance, competitions, affiliates, coupons, certificates, transparency, support oversight, system settings, balance adjustments, scaling approvals and audit logs.

No additional admin-role hierarchy is required at launch.

2.3 Support Agent & RBAC

Support agents are separate from admin users and operate strictly within the dedicated support application (`apps/support`).

Support agents have distinct, fine-grained RBAC permissions tailored exclusively to customer support operations.

Support agents NEVER receive access to the Admin Portal (`apps/admin`) or privileged administrative capabilities (such as manual balance adjustments, system configuration, direct database mutations, or payout approvals).

3. Challenge Products

3.1 Supported Challenge Types

Only:

1-Step

2-Step

3-Step

Instant Funding is not included.

3.2 Account Sizes and Base Pricing

Size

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

Base Challenge Price = $1 per $1,000 account size

The same base price applies to 1-Step, 2-Step and 3-Step challenges.

3.3 Profit Targets

1-Step

Phase

Target

Phase 1

15%

2-Step

Phase

Target

Phase 1

7.5%

Phase 2

7.5%

3-Step

Phase

Target

Phase 1

6%

Phase 2

6%

Phase 3

6%

4. Challenge Risk Rules

4.1 Daily Loss

Daily loss limit: 2%.

At daily reset:
Daily Reference = max(EOD Balance, EOD Equity)

Daily Loss Floor
= Daily Reference - (Daily Reference × 2%)

Breach if:
LIVE EQUITY <= Daily Loss Floor

Rules:

On Day 1 of account creation/activation (prior to the first 00:00 broker server reset):
Daily Reference = Initial Starting Balance.
Daily Floor = Starting Balance × 0.98.
This remains until the first broker-server 00:00; afterward at each 00:00 reset use Daily Reference = max(EOD Balance, EOD Equity).

Breach is inclusive.

Floating loss can trigger the breach.

Broker server clock is authoritative.

Canonical implementation rule:

Daily accounting and consistency boundaries use the same broker/MT5 server calendar day beginning at 00:00 broker/server time. `broker_trading_day` is not the UTC date, user-timezone date, API-server local date, browser date or a fixed UTC-offset date.

Admin balance adjustments affect live balance/equity immediately but do not rewrite a previously captured daily reference; the next reset captures the new state.

DST behavior follows broker-server time.

4.2 Maximum Drawdown

Challenge max drawdown: 4% trailing.

The trailing reference is the highest recorded BALANCE.

Highest Balance = running balance high-water mark

Trailing Floor
= Highest Balance - (Highest Balance × 4%)

Breach if:
LIVE EQUITY <= Trailing Floor

Rules:

Floor rises on new balance highs.

Floor never moves backward.

It does not stop at starting balance.

Floating loss can breach the account.

Breach is inclusive.

5. Challenge Consistency Rule

Threshold: 20%.

Consistency %
= Highest Profitable Day Profit / Total Net Profit × 100

Compliant when:

Consistency % <= 20%

Equivalent:

Required Total Profit
= Highest Profitable Day Profit / 0.20

Rules & Non-Breach Semantics:

The Consistency Rule is strictly a Phase Completion Gate, NOT a live breach rule.

An account is NEVER breached or failed simply for having Consistency % > 20% during trading.

If the profit target is reached but Consistency % remains above 20%, the trader continues trading and distributing profits across subsequent trading days until Consistency % <= 20% is satisfied, provided no daily loss or max drawdown breach occurs within the 30-day phase deadline.

Recommended default: a “day” is the MT5/broker-server trading day.

6. Challenge Duration and Progression

6.1 Duration

Each phase lasts 30 days.

Phase 1 starts when the challenge account is created/activated.

Later phases start only after prior-phase admin approval and activation.

No minimum trading days.

No separate inactivity rule.

If the phase reaches 30 days without completion, it automatically fails.

Funded accounts have no expiry.

6.2 Phase Completion

Before admin review, the system verifies:

profit target reached,

20% consistency satisfied,

daily-loss rule satisfied,

max-drawdown rule satisfied,

no disqualifying active violation,

within 30-day deadline,

account state valid.

Then:

ACTIVE
→ PENDING_ADMIN_REVIEW

Admin reviews automated compliance plus suspicious behavior, news violations, copy trading, hedging, EA/bot usage, scalping, identity/account history where relevant, prior warnings, technical incidents, support disputes and internal notes.

Admin decision:

APPROVE

HOLD

REJECT

There is no automatic phase progression.

7. Challenge Trading Restrictions

These restrictions apply to challenge accounts only unless a funded-specific rule is later introduced.

Weekend holding: allowed.

Overnight holding: allowed.

EAs/bots: not allowed.

Copy trading: not allowed.

Hedging: not allowed.

SL: optional.

TP: optional.

7.1 Maximum Open Positions

Maximum simultaneously open positions per account: 10.

Pending orders are unlimited.

Pending orders count only after execution/open.

No platform max-lot restriction is currently defined.

Recommended default: hard-reject any execution that would create an 11th open position. Log the attempt, but do not enter an invalid 11-position state.

8. Scalping Restriction

A trade is scalping when:

Holding time < 5 minutes

A trade held for exactly 5:00 minutes or more is non-scalping.

Restriction is profit-based:

Scalping Profit %
= Profit from scalping trades / Total Net Profit × 100

Enforcement & Dilution Gate:

Scalping is evaluated when profit target is reached (Phase Completion Review) and during EOD accounting.

If profit target is reached but Scalping Profit % > 20%, the account is NOT failed. The trader receives a warning/notification and keeps the phase active, continuing to trade until the ratio is diluted to <= 20% before phase advancement can be approved.

There is NO scalping-only account breach or failure.

realized P&L only,

include fees/commissions in net P&L,

evaluate percentage only when total net profit is positive,

no divide-by-zero breach when net profit is zero/negative,

use authoritative execution timestamps.

9. News Trading Restriction

9.1 Applicable Events

Only high-impact news events are restricted.

9.2 Restricted Window

5 minutes before
through
5 minutes after

9.3 Prohibited Activity

During the window:

opening trades,

manual closing,

modifying SL/TP,

placing pending orders,

cancelling pending orders,

pending-order execution.

If a pre-existing SL/TP executes during the restricted window:

execution still occurs,

it counts as a news violation.

Enforcement:

1st violation → WARNING
2nd violation → BREACH / FAILED

9.4 News Source and Mapping

Primary source: external economic-calendar/news API.

Admin may add/remove/correct events; manual changes require before/after values, reason, admin and timestamp.

For a high-impact currency event:

Forex pairs containing that currency are affected.

Related metals/indices use an admin-maintained mapping.

10. Breach Handling

For qualifying challenge or funded risk breaches:

BREACH DETECTED
→ reject new orders
→ cancel pending orders
→ close all open positions
→ mark account FAILED
→ notify trader
→ persist breach
→ create admin/audit records

Requirements:

real-time,

engine-side,

browser-independent,

concurrency-safe,

idempotent,

duplicate liquidation/failure prevented.

Failed challenge accounts remain visible read-only with status, history, breach reason, challenge details, reset option where allowed and buy-new-challenge option.

11. Challenge Reset / Retry

After challenge failure, trader may buy a new challenge or purchase a reset.

Paid reset restarts the same failed phase.

If breached while overall P&L is negative/in loss:

Reset price = normal base challenge price

If breached while overall P&L is positive:

Failed Phase

Reset Price

Phase 1

10× base price

Phase 2

20× base price

Phase 3

30× base price

Admin free reset/retry is limited to gifts, giveaways, promotions or verified technical/platform compensation and must be audited.

12. Markets and Leverage

Supported:

Forex — 1:30

Metals — 1:10

Indices — 1:10

Crypto instruments are not included for now.

Symbol specifications should come from the connected MT5/broker/provider where available: symbol, bid/ask, digits, spread, tick size/value, contract size, sessions, margin, swap and commission-related data.

Admin allowlist/denylist determines tradable provider symbols.

13. Funded Account Creation

After final challenge approval and KYC approval, trader receives the same nominal account size as the passed challenge.

Before funded trading starts, trader permanently chooses:

13.1 Non-Scaling Funded

No scaling.

100% trader / 0% firm payout split.

Funded reset available after breach.

13.2 Scaling Funded

Scaling enabled from the start.

50% trader / 50% firm until final scaling level.

No funded reset.

The mode cannot be changed later.

14. Funded Risk Rules

FUNDED HAS NO DAILY LOSS LIMIT AT LAUNCH.

Funded accounts do not inherit challenge trading restrictions:
- No daily loss limit
- No 10-open-position limit
- No scalping restriction
- No news-trading restriction
- No EA/bot restriction
- No copy-trading restriction
- No hedging restriction
- No consistency rule
- No 30-day phase deadline

Canonical funded risk rule:

2% STATIC MAX DRAWDOWN

For a non-scaling funded account:

Static DD Floor
= Original Funded Starting Balance × 98%

Breach if:
LIVE EQUITY <= Static DD Floor

Rules:

static,

does not trail,

does not reset after payouts,

breach inclusive,

floating loss can breach,

no expiry.

15. Admin Funded Balance Adjustments

SUPER_ADMIN may apply positive or negative balance adjustments.

Adjustments do not move the funded drawdown reference.

Example:

Original start = $100K
Static floor = $98K
Current account = $103K
Admin adjustment = -$5K
Result = $98K
→ BREACH

Every adjustment must record amount, direction, reason, before/after, admin, timestamp and related reference if any.

16. Non-Scaling Funded Reset

Available only for Non-Scaling Funded accounts.

A funded reset:

does not resume from breach point,

restarts the funded account from the beginning,

preserves non-scaling mode.

Reset price:

1.5% of funded account size

Scaled funded accounts have no reset option.

17. Non-Scaling Funded Payout Baseline

Only profit above funded principal is payoutable.

Payout Baseline = Original Funded Starting Balance

Example:

Start = $100K
Balance <= $100K → no payout
Balance = $104K → max gross payoutable profit = $4K

After payouts, the original baseline remains unchanged.

18. Non-Scaling Funded Payout Rules

Payout anytime once eligible.

No cooldown.

Minimum payout: $50.

Full or partial payout allowed.

Trader split: 100%.

Firm pays crypto/network fee.

No open positions.

No pending orders.

Password re-entry required.

One active payout request per funded account.

Manual admin review only.

BTC or USDT.

Trader enters wallet each request.

19. Scaling Funded Program

19.1 Scaling Depth

Each approved scale doubles the account.

Maximum: 5 doublings.

Scaling may exceed $512K.

Example:

$128K
→ $256K
→ $512K
→ $1.024M
→ $2.048M
→ $4.096M

Challenge purchase sizes remain capped at the normal ladder; this expansion applies only to funded scaling.

19.2 Scaling Baseline

After each approved scale:

New scaled size = new protected payout baseline

The static 2% funded drawdown reference uses the current funded level’s starting baseline and does not trail during that level.

19.3 Qualifying Payout Cycle

At each scaling level:

Scaling +2% target uses EQUITY.

When Equity reaches/crosses Baseline × 1.02:
→ Cancel all pending orders
→ Market-close all open positions
→ Lock trading immediately (no further trading allowed)
→ Settle the account
→ Remove any overshoot through an explicit ledger adjustment
→ Process exactly 2% qualifying gross profit (qualifying payout request becomes available)

Qualifying gross payout is exactly 2% of current scaled baseline.

If the final trade overshoots the target, only exactly 2% is included.

First qualifying payout

Baseline = $100K
Final balance = $102.6K
Payout target = $2K
Extra $600 = removed via ledger adjustment
Account returns to $100K baseline
Counter = 1/2

Second qualifying payout

After second successful 2% payout:

Counter = 2/2
→ account stays locked
→ enters scaling review

19.4 Scaling Review

Admin chooses:

APPROVE

Admin clicks Scale Account
→ account doubles
→ new baseline starts
→ counter resets to 0/2

HOLD

Account remains locked pending review.

REJECT

Admin chooses:

BREACH / FAIL funded account, or

CONTINUE at current funded size.

If CONTINUE:

current size unchanged,

current drawdown baseline unchanged,

payout progress resets to 0/2,

trader must complete two new 2% cycles.

19.5 Scaling Payout Split

Before the final scaling level:

50% trader / 50% firm

At final scaled size after the 5th approved doubling:

90% trader / 10% firm

Recommended final-level default:

no further scaling,

keep the +2% lock-and-payout cycle,

each qualifying gross payout remains exactly 2% of final baseline,

split becomes 90/10,

after successful payout account returns to the final baseline for the next +2% cycle.

20. Payout Request Flow

20.1 Eligibility

Open positions = 0
AND
Pending orders = 0

Otherwise payout submission is blocked.

20.2 Wallet Entry

For every payout:

Select BTC or USDT.

Select network where applicable.

Enter wallet address.

Enter Confirm Wallet Address.

Both must match.

Show final confirmation screen.

Show irreversible-transfer warning.

Require password re-entry.

Submit.

After submission:

asset immutable,

network immutable,

wallet immutable,

trader cannot edit,

admin cannot edit.

Trader is responsible for submitted destination details.

20.3 Payout State Machine

REQUESTED
→ UNDER_REVIEW
→ APPROVED
→ PROCESSING
→ PAID

Alternate terminal outcomes:

REJECTED

CANCELLED

Invalid state jumps are blocked and every transition is audited.

20.4 Active Request Limit

Only one active payout request per funded account.

Trader cannot submit another while previous request is REQUESTED, UNDER_REVIEW, APPROVED or PROCESSING.

New request becomes available after PAID, REJECTED or CANCELLED.

Trader cannot cancel a submitted payout request.

20.5 Admin Amount Reduction

Admin may approve exact amount, reduce it or reject it.

Admin may not increase the requested amount.

If reduced:

Requested = $1,000
Approved = $800
Forfeited = $200

The forfeited difference:

cannot be requested later,

is removed from trading balance,

creates a ledger/audit record.

20.6 Rejected Payout Treatment

On rejection, admin chooses:

KEEP

Profit remains in the account and may be requested later.

FORFEIT

All or part of the rejected amount is forfeited and deducted from balance.

Reason is mandatory.

20.7 Expiry and Visibility

Pending payout requests do not auto-expire.

They remain pending until admin acts.

Trader sees payout history and status.

Do not show blockchain TXID/hash to the trader.

Internal transaction references may be stored for reconciliation.

No separate downloadable payout transaction receipt.

21. Certificates

Certificate number format:
CERT-00000001
CERT-00000002
...

Launch public certificate verification:
DISABLED

Do NOT add:
- public verification page
- public verification API
- public_hash
- verification QR

Certificates are downloadable only from authenticated trader/admin portals.

Certificate Types and Triggers:
1. Challenge Passed: Final Challenge phase SUPER_ADMIN APPROVE → CHALLENGE_PASSED certificate
2. Funded Trader: KYC APPROVED + Funded Account ACTIVE → FUNDED_TRADER certificate
3. Payout: Payout PAID → PAYOUT certificate
4. Competition Achievement: Finalized eligible REAL Competition achievement → COMPETITION_ACHIEVEMENT certificate

Certificate Administration:
- Regenerate: reason required, audit required, NO fresh password/TOTP.
- Revoke: reason required, confirmation required, fresh Admin password, fresh TOTP, audit required.

Certificate retention duration:
TBD (preserved as unresolved).

22. Challenge Payments

Challenge payment is crypto only:

BTC

USDT

A paid challenge account is created only after provider status = CONFIRMED.

Do not hardcode blockchain confirmation counts; provider adapter owns confirmation/finality, expiry and provider transaction status.

22.0 Incoming PaymentProvider

Selected incoming PaymentProvider: Plisio.

Production Plisio shop/credentials/high-risk merchant approval: PENDING owner confirmation.

Plisio hosted invoices collect paid Challenge purchases only. Product Reset removes paid Challenge
and Funded reset purchases. Plisio is not the outgoing PayoutProvider and no withdrawal/refund flow
is implied.

Enable only business-approved currency/network identifiers confirmed by the Plisio shop and current
supported-currencies API. See `PLISIO-INTEGRATION.md` for the provider-specific contract.

22.1 Underpayment / Overpayment

Mismatch goes to manual admin review.

Do not auto-refund, auto-credit or auto-fail.

22.2 Refunds

Refunds are case-by-case admin decisions with reason and audit trail.

22.3 Recommended Network Design

Use provider/admin-configurable crypto-network allowlists; do not hardcode one USDT network into domain logic.

23. Coupons / Promotions

Coupons are separate from affiliate codes.

A purchase may use:

Coupon
OR
Affiliate code

Never both.

Admin-configurable coupon fields:

percentage discount,

fixed discount,

active/inactive,

expiry,

usage limit,

minimum purchase amount,

eligible challenge models,

eligible account sizes,

one-time or reusable per user.

Percentage coupons have no maximum monetary discount cap.

Coupons may reduce the challenge price to $0.

Recommended $0 checkout default:

Validate coupon
→ create order
→ consume coupon usage
→ mark order FREE/COMPLETED
→ create challenge account immediately

No crypto payment required.

24. Affiliate / Referral Program

Full affiliate system at launch.

Attribution is code-based per purchase.

No cookie/link ownership model.

Same user may use different affiliate codes on different purchases.

No code = no attribution.

Repeat purchases may earn commissions.

Self-referral allowed.

Affiliate codes unique platform-wide.

System-generated and custom affiliate-chosen codes supported.

24.1 Tiers

Tier count window:
LIFETIME qualifying confirmed Affiliate purchases.

Qualifying Lifetime Purchases → Commission Rate:
- 1–50 qualifying lifetime purchases → 10%
- 51–200 qualifying lifetime purchases → 15%
- 201–500 qualifying lifetime purchases → 25%
- 501+ qualifying lifetime purchases → 35%

Admin Affiliate rate override:
FULL REPLACEMENT RATE.
Example:
tier = 15%
override = 22%
effective = 22% (NOT 15% + 22%).

Historical commission rate is snapshotted at time of commission recognition.

Commission recognition:
Payment CONFIRMED + Challenge successfully created.

Refund commission uses immutable compensating reversal.

Unresolved Affiliate Items (preserved as TBD):
- Does a refunded purchase reduce lifetime Affiliate tier count? (TBD)
- Recovery treatment when Affiliate commission was already PAID before source purchase refund? (TBD)

24.2 Fraud Prevention & Verification

Admin backend tracks and logs referral IP addresses, device fingerprints, and KYC identity on every attributed purchase.

Admin verifies referral patterns before approving affiliate payouts to prevent artificial tier manipulation or abuse.

24.3 Affiliate Payouts

BTC/USDT.

Threshold admin-configurable.

Manual admin review and send.

No auto-payout.

Affiliate payouts remain separate from funded trader payouts.

25. KYC

After final Challenge phase approval, or after a Competition is finalized with a REAL cash-prize
entitlement:

KYC_REQUIRED
→ SUBMITTED
→ UNDER_REVIEW
→ APPROVED / REJECTED / RESUBMISSION_REQUIRED

Funded activation is blocked until KYC = APPROVED.

Collect:

government ID,

selfie,

proof of address,

DOB,

residential address,

country,

phone.

Manual in-platform KYC is the permanent KYC architecture. Only `SUPER_ADMIN` performs review.
No external KYC verification provider is in current or future product scope unless this Product
Requirements document is explicitly changed by a new user/product decision. For the current
product, external KYC verification-provider support is forbidden.

`StorageProvider` remains required for private government-ID, selfie and proof-of-address objects;
it is not a KYC verification provider. PostgreSQL stores encrypted structured PII, document
metadata and private storage references, never raw file bytes or permanent public/signed URLs.

26. Competitions

Competitions are free-entry only.

Each competition gets an isolated competition account and must not affect challenge/funded P&L, drawdown or payout eligibility.

Admin-configurable per competition:

starting balance,

ranking method,

eligibility,

daily/max drawdown,

drawdown type,

fixed schedule or participant-threshold start,

registration window,

max participants,

violation/disqualification policy,

leaderboard visibility,

prize placements,

reward packages.

Rewards may include cash, free challenges, certificates/badges or combinations.

Real cash Competition prize lifecycle:
Competition FINALIZED
→ REAL participant/winner
→ prize entitlement
→ KYC REQUIRED
→ KYC APPROVED
→ COMPETITION_PRIZE payout
→ PayoutProvider
→ PAID

No real cash payout before KYC approval.

TEST / DEMO / SIMULATION:
never receive real cash prizes.

Non-cash rewards do not automatically require KYC unless their own competition rule requires it.

Real ranking uses real trades.

Test/demo/simulation participants are allowed only when clearly labeled non-real and excluded from real prizes.

27. Trader Portal

Routes:

Dashboard

Trading Terminal

Accounts

Challenge Progress

Analytics

Trade History / Journal (embedded inside Trader Portal)

Competitions

KYC

Payouts

Certificates

Support

Settings

Trade History / Journal is embedded directly inside the Trader Portal (no standalone external journal application/page).

Notifications use the top-right bell rather than a dedicated page.

Global header:

account selector,

Balance,

Equity,

P&L,

Daily Loss,

Max Loss,

Profit Target,

feed status,

notification bell,

profile.

Mobile navigation:

Terminal

Dashboard

Analytics

Trades

More

More contains Accounts, Challenge Progress, Competitions, KYC, Payouts, Certificates, Support and Settings.

27.1 Trading Terminal

Include watchlist, chart, Market/Limit/Stop, Buy/Sell, lot size, optional SL/TP, estimated risk/profit, margin info, positions, pending orders, history, account events, modify SL/TP, partial close, close and close all.

27.2 Dashboard

Include account status, balance/equity/floating P&L, challenge progress, drawdowns, profit target, time remaining, today metrics, mini equity chart, analytics snapshot, recent trades and payout status.

27.3 Analytics

Include performance summary, equity/balance curve, daily P&L heatmap, day details, calendar summary, drawdown, symbol/session/day/time performance, long vs short, risk analytics, duration, streaks and consistency.

28. Notifications

In-app bell supports unread badge, dropdown, mark read/all and deep links.

Email important events:

registration/verification,

challenge purchase/payment,

review/pass/fail,

KYC,

payout status/paid,

password/security/suspicious login,

important platform notices.

29. Admin Portal

Routes:

/admin/login

Dashboard

Command Center

Users

Accounts

Trades

Risk

Challenges

KYC

Payments

Payouts

Finance

Competitions

Analytics

Support

Certificates

Transparency

Audit Logs

System

Settings

Admin security:

separate admin login,

mandatory 2FA,

rate limiting,

session expiry,

IP/device logging,

suspicious-login detection,

active sessions,

logout-all,

login audit logs,

generic auth errors.

Sensitive/destructive/financial/system-wide actions require confirmation and a reason. Critical actions may require 2FA re-verification.

Because only one admin exists, second-admin approval is not required at launch.

30. Support Workspace & Multi-Agent Workflow

Dedicated support application (`apps/support`) with separate support-agent login and distinct RBAC permissions.

Support RBAC & Access Isolation:

Support agents have role-based permissions scoped strictly to customer support workflows.

Support agents never receive Admin Portal access and cannot perform financial alterations, balance adjustments, or system-wide configuration changes.

Routes:

Workspace

Tickets

Live Chat

Analytics

Agents

Settings

Workspace includes queues, chat/ticket thread, attachments, internal notes, canned replies, customer/account/challenge/KYC/trade/payment/payout context and deep links.

Multi-Agent Claim & Tier-2 Escalation Workflow:

NEW
→ UNASSIGNED QUEUE
→ CLAIMED BY TIER-1 AGENT
→ IN_PROGRESS (Locked to assigned agent to prevent accidental simultaneous replies)

Agent Actions:
→ RESOLVE (Mark conversation/ticket as resolved)
→ RELEASE / TRANSFER (Return to unassigned queue or transfer to another agent)
→ ESCALATE TO TIER-2 (Escalate complex technical, risk dispute, or financial issues to Tier-2 / Supervisor queue)
→ REOPEN (Automatic transition if customer replies to resolved ticket)

Support claim, release, transfer, reassign, escalate, resolve and reopen.

Categories:

Trading

Challenge

Account

KYC

Payout

Payment

Competition

Technical

General

Priorities:

Low

Normal

High

Urgent

31. Public Landing Page

Order:

Navbar

Hero

Live Transparency

Challenge Plans

How It Works

Platform Preview

Why Choose Us

Trading Conditions

Rules

Payouts

Security / Trust

Real Testimonials

FAQ

CTA

Footer

Do not fabricate testimonials or statistics.

32. Public Transparency

REAL DATA ONLY.

Never publish:
- fake payouts
- fake users
- fake trader count
- fake recent activity
- fake testimonials
- fake reserve coverage
- test/demo/simulation records

Show real platform data for:
- total payouts,
- payouts this month,
- funded traders,
- challenges purchased,
- pass rate,
- funded rate,
- average payout processing time,
- recent payout/activity feed.

Admin correction allowed only for verified data/projection error and must be audited.

Reserve coverage:
formula TBD.
Therefore public numeric reserve coverage remains disabled until Finance/Legal approve exact formula.

33. Registration and Authentication

Registration collects:

first name,

last name,

email,

country,

password,

confirm password,

required Terms acceptance,

required Privacy acceptance,

required Risk Disclosure acceptance,

optional marketing consent.

Flow:

/register
→ /verify-email
→ /login
→ optional /verify-2fa
→ /dashboard

Also support forgot/reset password and security settings.

KYC is not part of registration.

Recommended compliance defaults before production:

require 18+,

admin-configurable country allow/deny list,

legal review of Terms, Privacy, Risk Disclosure and regional availability.

34. Canonical Product States

Recommended challenge states:

PENDING_ACTIVATION
ACTIVE
PENDING_ADMIN_REVIEW
HELD
RESET_PENDING
PASSED
FAILED
EXPIRED

Challenge creation occurs only after confirmed payment or successful zero-dollar order completion. `PAYMENT_PENDING` is therefore not a Challenge state.

Recommended KYC states:

NOT_REQUIRED
REQUIRED
SUBMITTED
UNDER_REVIEW
RESUBMISSION_REQUIRED
APPROVED
REJECTED

Recommended funded states:

PENDING_ACTIVATION
ACTIVE
PAYOUT_LOCKED
SCALING_REVIEW
HELD
FAILED
RESET_PENDING

Payout states:

REQUESTED
UNDER_REVIEW
APPROVED
PROCESSING
PAID
REJECTED
CANCELLED

Recommended payment states:

CREATED
AWAITING_PAYMENT
DETECTED
CONFIRMING
CONFIRMED
MISMATCH_REVIEW
EXPIRED
FAILED
REFUNDED

35. Financial Integrity Requirements

Required:

decimal-safe money calculations,

immutable financial ledger entries,

transactions for multi-record financial operations,

idempotency for payment/payout/reset/scaling actions,

unique provider references where applicable,

state-transition validation,

audit logs for admin financial actions,

before/after values,

reason codes,

reconciliation jobs,

no silent balance mutation.

Admin balance changes, payout forfeitures and scaling resets must use explicit ledger/adjustment operations rather than direct database-number edits.

36. Trading / Risk Integrity Requirements

The engine must:

process valid market ticks in real time,

keep hot trade/risk state in memory,

avoid PostgreSQL queries per tick,

detect threshold crossings rather than equality,

use authoritative bid/ask semantics,

run breach actions idempotently,

reject invalid state transitions,

reconcile durable state after restart.

Browser clients are presentation-only for authoritative risk.

The browser must never decide breach, pass, payout eligibility, position limit, consistency compliance or scaling eligibility.

37. Recommended Defaults for Remaining Gaps

The user delegated unresolved product gaps to best-practice defaults. Use these unless later changed explicitly.

$0 coupon checkout: immediately create the challenge after server-side validation; manual review only when separately flagged.

11th open position: hard-block the execution and log the attempt rather than permitting an invalid state.

Consistency day: use MT5/broker-server day.

Crypto networks: provider/admin-configurable allowlist; no domain hardcoding.

Affiliate commission recognition: earned after payment CONFIRMED + challenge account CREATED; reverse on refund/reversal.

Final scaling level: preserve the +2% lock-and-payout cycle, no further scaling, apply 90/10 split.

Payout forfeiture: record as a dedicated ledger event, never silently delete money.

Manual corrections: require before, after, reason, actor and timestamp.

Compliance launch gate: 18+, country allow/deny configuration and legal review before production availability.

38. Explicit Non-Goals at Launch

Unless later introduced:

no Instant Funding,

no crypto trading instruments,

no public certificate verification (no public verification page, API, public_hash, or QR),

no user notification preference center at launch,

no TrustedDevice at launch (FUTURE),

no payout TXID display to trader,

no downloadable payout transaction receipt,

no trader cancellation of payout after submission,

no reset for scaling-funded accounts,

no automatic challenge progression,

no automatic funded scaling approval,

no automatic payouts,

no external KYC verification provider,

no Kubernetes/Kafka/Elasticsearch/premature microservices requirement.

39. Implementation Rule

If implementation conflicts with this document:

stop,

identify the conflict,

do not invent a business rule,

update the requirement/specification first,

then implement.

Specialized documents may add detail but must not silently contradict this baseline.

Follow-up specifications include:

04-BUSINESS-RULES.md

07-AUTH-SECURITY.md

09-TRADING-ENGINE.md

10-RISK-ENGINE.md

11-CHALLENGE-RULES.md

12-PAYMENTS-PAYOUTS.md

13-KYC-COMPLIANCE.md

14-ADMIN-PORTAL.md

15-SUPPORT-WORKSPACE.md

25-REALTIME-EVENTS.md

26-DATA-INTEGRITY.md

27-LEDGER-FINANCIAL-MODEL.md

28-MARKET-DATA.md

29-COMPETITIONS.md

30-NOTIFICATIONS.md

31-PROVIDER-INTEGRATIONS.md

40. Product-Requirements Completion

This baseline is ready for the next specification layer because the product now has explicit challenge products, challenge risk formulas, phase progression, trading restrictions, funded-vs-challenge separation, funded scaling flow, payout rules, reset behavior, payment/KYC flow, admin authority, support boundaries and audit/data-integrity expectations.

## Multi-account checkout and capacity

Launch checkout supports 1–10 accounts of one Challenge product. `platform_limits` is the runtime
authority for active Challenge and Funded caps; both default to 10 and Admin may configure only 1–10.
One paid checkout owns one Payment/provider invoice; a zero-dollar checkout owns no Payment. Landing
copy is "Buy up to 10 accounts in one checkout." Authenticated quantity and totals use server authority.
