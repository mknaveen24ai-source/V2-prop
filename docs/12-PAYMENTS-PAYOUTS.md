12 — Payments & Payouts

> [!IMPORTANT]
> ## CANONICAL PRODUCT RESET — PAYMENTS & PAYOUTS UPDATE
> **Status: COMMERCE & PAYOUT BASELINE WITH CANONICAL PRODUCT RESET OVERRIDES**
> Payment structures in this document (single-product orders, legacy linear pricing, paid challenge/funded resets, non-scaling 100/0 vs scaling 50/50 payout modes, and legacy refund workflows) are amended by the Pipzora Labs product reset. All challenge purchases are final; no refund workflow exists in the target product runtime.
>
> **Authoritative Canonical Authority:**
> - **[44-PIPZORA-LABS-PRODUCT-CONTRACT.md](file:///home/prime24/prop firm/docs/44-PIPZORA-LABS-PRODUCT-CONTRACT.md):** Defines universal challenge pricing ($10 for 5K, $15 for 10K across all 24 models), no paid resets, no activation fees, global no-refund invariant (`INVARIANT-PRC-05`), and the Universal Pipzora Funded weekly tiered payout split (70% &rarr; 80% &rarr; 90% &rarr; 100%).
> - **[46-INVENTORY-AVAILABILITY-CONTRACT.md](file:///home/prime24/prop firm/docs/46-INVENTORY-AVAILABILITY-CONTRACT.md):** Defines real inventory windows and the late payment manual review policy (no refunds).
> - **[47-BUNDLE-CHECKOUT-ORDER-CONTRACT.md](file:///home/prime24/prop firm/docs/47-BUNDLE-CHECKOUT-ORDER-CONTRACT.md):** Defines "Build Your Bundle" multi-account checkout (up to 10 accounts per order), atomic inventory reservation, 1:N order fulfillment, and payment idempotency.
> - **[49-PRODUCT-RESET-MIGRATION-IMPACT-MAP.md](file:///home/prime24/prop firm/docs/49-PRODUCT-RESET-MIGRATION-IMPACT-MAP.md):** Documents exact commerce, order, refund deprecation, and payout engine migration deltas.

Project: PropFirm V2
Challenge Payment Assets: BTC / USDT
Payout Assets: BTC / USDT
Network Selection: Provider/Admin-configurable allowlist
Outgoing Payout Authority: Manual SUPER_ADMIN approval
Provider Boundaries: PaymentProvider (incoming), PayoutProvider (outgoing)
Incoming PaymentProvider: Plisio — SELECTED (production shop/credentials/approval PENDING)
Outgoing PayoutProvider: separately selected — not Plisio
Incoming Integration Spec: `PLISIO-INTEGRATION.md`
Financial Authority: 27-LEDGER-FINANCIAL-MODEL.md
Business Authority: Docs 44 & 47 (Product Reset) → 01-PRODUCT-REQUIREMENTS.md → 04-BUSINESS-RULES.md → this document
Core Rules: PMT-*, PAY-*, PAY-NS-*, SCALE-*, AFF-*

1. Purpose

This document defines the operational specification for:

Challenge payments
Challenge reset payments
Funded reset payments
$0 coupon orders
Payment confirmation
Underpayment / overpayment
Refunds
Non-scaling Funded payouts
Scaling qualifying payouts
Affiliate payouts
Competition cash-prize payouts where enabled
Wallet / network handling
Provider send operations
Ledger effects
Reconciliation
Failure recovery
Security
Admin operations
Trader UX
Testing

The system must always keep separate:

Incoming payment
Outgoing payout
Simulated trading Balance
Real company cash movement
Ledger/accounting evidence
Provider transfer state

2. Core Financial Principle

Never treat:

Provider API response
Frontend status
Redis cache
Webhook arrival
Trading Balance

as the only financial truth.

Durable truth requires:

PostgreSQL state
+
ledger / financial evidence
+
provider reference
+
idempotency
+
audit where privileged

3. Decimal Rule

All authoritative:

money
amounts
fees
discounts
commissions
profit
payouts

must use decimal-safe arithmetic.

Do not use binary floating-point math.

4. Money API Serialization

Money values should be serialized as strings.

Example:

{
  "amount": "1250.00",
  "asset": "USDT"
}

5. Incoming vs Outgoing Providers

Incoming:

PaymentProvider
→ PlisioPaymentProvider (SELECTED)
→ Plisio hosted-invoice/operations APIs
→ Production shop/credentials/high-risk approval: PENDING

Outgoing:

PayoutProvider
→ separately selected — not Plisio

A vendor may implement both, but domain interfaces remain conceptually separate.
Do not conflate the incoming and outgoing provider merely because both use crypto.

6. Provider Normalization

The domain must not hardcode:

provider webhook JSON
provider-specific status values
one fixed confirmation count
one fixed USDT network
provider-specific transaction semantics

Providers normalize into platform states.

Plisio-specific types must not appear in domain code. Raw Plisio payloads stop
at the `PlisioPaymentProvider` adapter boundary.

6A. Plisio API

Integration uses the current Plisio create-invoice, operations, transaction-details, currencies,
and documented JSON callback contracts. See `PLISIO-INTEGRATION.md`.

7. Provider Finality

Confirmation/finality is:

provider
+
asset
+
network

dependent.

There is no universal confirmation count.

Rule:

PMT-003

8. Supported Incoming Assets

Launch Challenge/reset payments:

BTC
USDT

9. Supported Outgoing Assets

Launch payout rail:

BTC
USDT

10. Crypto Is Not a Trading Instrument

Crypto payment/payout support does not enable crypto trading instruments.

Trading markets remain defined elsewhere.

11. Network Configuration

Allowed networks are:

provider-supported
+
Admin-configured
+
enabled

12. No Hardcoded USDT Network

Do not hardcode:

TRC20
ERC20
BEP20

as universally required.

Exact available network is configuration/provider dependent.

13. Asset/Network Pair Validation

Validate pair server-side.

Examples:

BTC + configured Bitcoin network
USDT + configured supported network

An unsupported pair is rejected.

14. Network Configuration Snapshot

Financial order/request should snapshot:

asset
network
provider route
pricing/fee context where relevant
configuration version

so later Admin changes do not rewrite history.

15. Challenge Payment State Machine

Canonical:

CREATED
→ AWAITING_PAYMENT
→ DETECTED
→ CONFIRMING
→ CONFIRMED

Alternatives:

MISMATCH_REVIEW
EXPIRED
FAILED
REFUNDED

16. CREATED

Payment record exists but no active provider instructions may yet be established.

The application first inserts the local Payment with its unique `idempotency_key`, then calls the
provider, then persists the returned reference/network/expected asset quantity and advances to
AWAITING_PAYMENT. Provider-derived fields are therefore nullable in CREATED.

17. AWAITING_PAYMENT

Provider/payment destination has been created and Trader may send funds.

18. DETECTED

Provider has observed payment but it is not final enough for Challenge creation.

19. CONFIRMING

Provider is waiting for its configured finality requirement.

20. CONFIRMED

Provider-normalized payment is final enough for platform acceptance.

Only this state may trigger paid Challenge/reset fulfillment.

Rule:

PMT-002

21. MISMATCH_REVIEW

Received amount differs from expected amount or another payment inconsistency requires manual review.

22. EXPIRED

Provider-defined payment window expired.

23. FAILED

Payment/provider operation reached a terminal failure state.

24. REFUNDED

A confirmed/received financial amount has been refunded through explicit provider/ledger workflow.

25. Paid Challenge Creation

Canonical:

Payment CONFIRMED
→ ChallengeCheckout and all N child ChallengeOrders complete
→ N Challenges are created exactly once

Do not create Challenge at:

DETECTED
CONFIRMING

26. Challenge Fulfillment Transaction

Recommended:

BEGIN
→ lock User, Payment, ChallengeCheckout and child ChallengeOrders in stable ID order
→ verify CONFIRMED
→ verify stored child count, owner, product and unit economics against the checkout
→ verify not already fulfilled
→ create all N Challenge lineages
→ create all N Phase 1 attempts/accounts
→ create ledger/accounting effects
→ affiliate commission if applicable
→ outbox
→ COMMIT

27. Fulfillment Idempotency

Repeated:

provider webhook
worker retry
manual reconciliation

must produce exactly the checkout quantity of Challenges with no duplicates.

28. Challenge Price

Challenge price is determined by Product/Challenge rules before payment creation.

Payment module does not recalculate product economics from provider amount.

29. Price Snapshot

Order should snapshot:

model
size
base price
discount source
final amount
asset
network
createdAt

30. Coupon vs Affiliate

A Challenge purchase uses:

COUPON
OR
AFFILIATE CODE

not both.

31. $0 Coupon

If valid coupon produces:

final amount = $0

then:

validate coupon
→ consume usage atomically
→ complete FREE order
→ create Challenge immediately

No blockchain payment exists.

Rule:

PMT-007

32. Free Order Must Not Fake Payment

Do not create:

Payment CONFIRMED

with a fake blockchain transaction.

Use explicit:

FREE
COMPLETED

order semantics.

33. Free Order Idempotency

Duplicate checkout cannot consume coupon twice or create two Challenges.

34. Challenge Reset Payment

Paid Challenge reset uses the same incoming crypto rail.

Fulfillment target:

Challenge Reset Order

not new unrelated Challenge purchase.

`CHALLENGE_RESET` never attaches to purchase `challenge_orders`. Migration 0016 supplies the
dedicated `challenge_reset_orders` parent and explicit `payments.challenge_reset_order_id` relation.
Current Payment purposes are exactly CHALLENGE_PURCHASE, CHALLENGE_RESET and FUNDED_RESET, with
exactly one matching owner and at most one normal Payment per Challenge Reset Order.

35. Reset Payment Confirmation

Reset is created only after:

Payment CONFIRMED

36. Funded Reset Payment

Only eligible:

NON_SCALING

Funded account may purchase reset after breach.

Price:

1.5% of account size

37. Scaling Funded Reset Payment

Not allowed.

Do not create a payment request for a SCALING funded reset.

38. Payment Destination

Incoming provider may return:

asset
network
address
amount
expiry
memo/tag where network requires

Display exactly the normalized provider instructions.

39. Incoming Address Safety

Do not let frontend invent or modify provider payment address.

40. Payment Expiry

Provider defines authoritative expiry.

UI displays it.

Do not calculate a conflicting browser expiry.

41. Payment Amount

Product USD price and provider crypto quantity are separate authorities. Challenge purchase price
is `challenge_orders.final_amount` in USD; Funded reset price is `funded_resets.reset_price` in USD.
`payments.expected_asset_quantity` is the provider-normalized expected BTC/USDT quantity and may be
NULL in CREATED before provider instructions exist. `payments.received_asset_quantity` is the
provider-normalized effective received BTC/USDT quantity and remains NULL until detection.

Do not use ambiguous physical `expected_amount`/`received_amount` columns or silently alter the
provider quantity after instructions are issued.

42. Price Change After Payment Created

Future catalog/price changes do not rewrite an already-created payment request.

43. Underpayment

If normalized amount received is below expected:

→ MISMATCH_REVIEW

No automatic Challenge.

No automatic refund.

44. Overpayment

If normalized amount received is above expected:

→ MISMATCH_REVIEW

No automatic credit/refund.

45. Exact Match

Use provider-normalized amount and asset precision rules.

Do not compare binary floating-point.

46. Multiple Incoming Transfers

If provider associates multiple transfers with one payment, adapter must normalize the effective received amount/state.

Domain should not invent aggregation semantics without provider contract.

47. Mismatch Admin Queue

Admin sees:

Payment ID
Order
Trader
Expected Amount
Received Amount
Difference
Asset
Network
Provider
Provider Reference
Created At
Detected At
Confirmation State
Challenge Fulfillment State
Fraud / Support context

48. Mismatch Filters

Useful:

Underpayment
Overpayment
Age
Asset
Network
Provider
Has Challenge
No Challenge
User
Amount Range

49. Mismatch Decision

Admin may resolve only through explicitly supported workflows.

Do not provide:

status = CONFIRMED

generic editor.

50. Refund Policy

Refund is:

case-by-case
SUPER_ADMIN
audited
provider-safe
idempotent

Rule:

PMT-006

51. Refund Reason Categories

Recommended:

DUPLICATE
TECHNICAL_ERROR
WRONG_PURCHASE
COMPENSATION
OTHER

52. Refund Does Not Delete Payment

Original payment remains historical.

Refund adds:

refund operation
provider transfer/reference
ledger effect
audit

53. Refund Amount

Must be explicitly validated.

Do not exceed legitimate refundable amount.

54. Partial Refund

If partial refund is supported by provider/product, define explicitly.

Do not assume support merely because provider API allows it.

55. Refund Idempotency

Repeated retry must not send twice.

56. Refund Provider Uncertainty

If refund send outcome is unknown:

do not blindly retry
→ reconcile provider

57. Affiliate Commission Recognition

Commission is earned only after:

Payment CONFIRMED
AND
Challenge CREATED

Rule:

AFF-012

58. Affiliate Commission Snapshot

Store:

affiliate
code
order
attributed purchase count
tier / override
rate
commission basis
commission amount
earnedAt

59. Affiliate Commission Basis

Use:

actual final paid Challenge amount

according to Business Rules.

60. Affiliate Refund Reversal

Refund/reversal of attributed purchase:

→ explicit commission reversal

Do not delete commission history.

61. Payment Reconciliation

Compare:

provider events
provider current state
platform Payment state
ChallengeOrder state
Challenge fulfillment
affiliate commission
ledger

62. Payment Reconciliation Cases

Detect:

provider CONFIRMED but DB stale
CONFIRMED but Challenge missing
Challenge exists without valid payment/free-order basis
duplicate provider reference
duplicate Challenge fulfillment
REFUNDED provider transfer but DB stale
commission missing
commission duplicated

63. Payment Webhook

Provider webhook flow:

receive
→ authenticate signature/token
→ dedupe provider event
→ normalize
→ persist raw-safe reference/evidence
→ transition Payment if valid
→ outbox

64. Webhook Authentication

Never trust unauthenticated provider callback.

For Plisio:

Callback endpoint: POST /api/v1/webhooks/payments/plisio?json=true
Signature field: verify_hash
Verification: HMAC-SHA1 over JSON.stringify of the unmodified object after removing verify_hash,
using the server-only PLISIO_API_KEY and an exact-length constant-time comparison

Required flow:

receive bounded raw body
→ parse the unmodified JSON object
→ remove verify_hash and verify HMAC-SHA1 before normalization
→ reject (HTTP 4xx) if invalid — no further processing
→ validate schema
→ require ipn_type=invoice
→ dedupe by verified callback fingerprint (durable)
→ normalize
→ apply state transition transactionally

Invalid Plisio callback must never mutate Payment, create Challenge, or create
Affiliate commission.

65. Webhook Replay

Use:

event ID
signature
timestamp/replay protection where provider supports

Duplicate Plisio callback delivery must not produce duplicate financial effects.
Deduplication must be durable (database unique constraint), not only in-memory.

66. Raw Webhook Storage

If raw webhook payload is retained:

redact secrets
encrypt/protect if sensitive
define retention

Do not log it blindly.

67. Payment Provider Polling

If provider requires polling:

bounded worker polling

Plisio reconciliation runs in `PaymentReconciliationWorker` through the authenticated internal API.

No browser-driven authoritative polling logic.

68. Poll + Webhook Race

Both paths must converge idempotently.

69. Payout Types

Platform payout rail supports distinct business types:

FUNDED_NON_SCALING
FUNDED_SCALING
AFFILIATE
COMPETITION_PRIZE

COMPETITION_PRIZE is included because the Competition specification now defines real cash prizes using the payout rail. Its eligibility remains separate from Funded payouts.

Day 13 physical owner-supported `payout_requests` types are exactly FUNDED_NON_SCALING and
FUNDED_SCALING. Affiliate and Competition Prize remain product/shared-rail types, but their rows are
deferred until strong owner parents exist. No generic payout source UUID is permitted.

For a Scaling cycle, the database allows historical REJECTED/CANCELLED requests followed by a new
qualifying request. A partial unique index enforces one active-or-PAID request per cycle; it is not
an unconditional `UNIQUE(scaling_cycle_id)`.

70. Shared Rail, Separate Eligibility

Never reuse one generic:

canWithdraw()

for all payout types.

Each payout source has its own eligibility.

71. Funded Non-Scaling Profit Split

Trader = 100%
Firm   = 0%

Rule:

PAY-NS-001

72. Non-Scaling Payout Baseline

Permanent:

Original Funded Starting Balance

Rule:

PAY-NS-002

73. Baseline Never Resets After Payout

A payout does not move:

original payout baseline
static drawdown baseline

74. Non-Scaling Eligible Profit

Conceptually:

Payoutable Profit
=
max(
  0,
  settled eligible profit above original principal
)

Exact ledger calculation is owned by Ledger Financial Model.

75. Realized/Settled Only

Normal payout cannot withdraw:

floating unrealized P&L

76. Non-Scaling Minimum

Minimum request:

$50

Rule:

PAY-NS-004

77. No Payout Cooldown

No payout cooldown is currently defined.

Do not invent:

7 days
14 days
30 days

Rule:

PAY-NS-005

78. Full or Partial Request

Trader may request:

full
or
partial

eligible amount.

79. Non-Scaling Eligibility

Required:

Funded account ACTIVE
KYC APPROVED
eligible realized profit >= $50
open positions = 0
pending orders = 0
no active payout request
amount <= eligible amount
password re-entry valid
destination confirmation valid

80. Flat Account Requirement

Before request:

open positions = 0
pending orders = 0

81. Flat Account Concurrency

Eligibility check and payout creation must prevent:

order opens simultaneously
while payout request is being created

Use account-level transactional/Engine coordination.

82. Payout Lock

Once payout request is accepted, funded account should enter the appropriate payout lock/state defined by Funded lifecycle until terminal processing rule permits trading.

Exact lock duration/state must remain synchronized with Funded/Engine docs.

83. Eligibility Snapshot

At request creation persist:

account
mode
baseline
Balance
Equity
eligible profit
requested amount
open positions count
pending count
KYC state
rule/config version
createdAt

84. Server Calculates Maximum

Browser may display estimate.

Server calculates authoritative:

max payoutable amount

85. Payout Destination Inputs

Every request includes:

asset
network
wallet
confirmWallet

plus final confirmation/password re-entry.

86. Password Re-Entry

Trader must re-enter password immediately before submission.

Rule:

PAY-005

This is not Admin re-auth.

87. Password Re-Entry Verification

Use Auth service.

Do not expose password to PayoutProvider.

Do not log it.

88. Wallet Confirmation

Require:

wallet == confirmWallet

after appropriate safe normalization rules.

89. Wallet Validation

Validate:

non-empty
asset/network format where reliably supported
network allowlist
length/character constraints

Do not claim wallet ownership verification unless a real mechanism exists.

90. Wallet Responsibility

Trader is responsible for submitted destination.

UI must show irreversible warning.

91. Payout Destination Immutability

After submission:

asset
network
wallet

are immutable.

Rule:

PAY-007

92. Immutability Applies to Admin

SUPER_ADMIN cannot edit submitted destination either.

93. Wrong Destination

If destination is wrong:

REJECT or CANCEL
→ create new request later

Never edit existing request.

94. Wallet Hash

Store a privacy-preserving normalized wallet fingerprint/HMAC where appropriate for:

fraud correlation
duplicate analysis

while retaining encrypted/secured actual destination required for payout.

95. Shared Wallet Signal

Same wallet across unrelated users:

→ fraud review signal

not automatic rejection.

96. Payout State Machine

Canonical:

REQUESTED
→ UNDER_REVIEW
→ APPROVED
→ PROCESSING
→ PAID

Terminal alternatives:

REJECTED
CANCELLED

97. REQUESTED

Trader successfully submitted a valid payout request.

98. UNDER_REVIEW

SUPER_ADMIN is reviewing payout.

99. APPROVED

Admin approved an exact or reduced amount.

No provider transfer should be assumed complete.

100. PROCESSING

Approved payout is in provider send/reconciliation phase.

101. PAID

Provider transfer is considered accepted/final according to normalized payout-provider policy.

102. REJECTED

Admin rejects request with configured profit treatment.

103. CANCELLED

Admin/system administrative terminal cancellation.

104. No Trader Cancellation

Trader cannot cancel submitted request.

Rule:

PAY-011

105. No Auto-Expiry

Payout request has no automatic expiry.

Rule:

PAY-013

106. One Active Payout

One active request per funded account.

Active:

REQUESTED
UNDER_REVIEW
APPROVED
PROCESSING

Rule:

PAY-009

107. Database Enforcement

Use:

partial unique index
+
transaction

for one active payout.

108. Payout Request Idempotency

Use:

Idempotency-Key

for request creation.

109. Same Key Same Payload

Returns same logical result.

110. Same Key Different Payload

Reject:

IDEMPOTENCY_CONFLICT

111. Parallel Request

Two simultaneous payout requests for same account:

one wins
one fails/reuses existing

never two active.

112. Admin Payout Queue

SUPER_ADMIN should have operational queues:

New
Under Review
Approved
Processing
SLA At Risk
Provider Issue
Fraud Review
Paid
Rejected
Cancelled

113. Admin Payout Filters

Useful:

Status
Payout Type
Funded Mode
Asset
Network
Amount Range
Age
SLA State
KYC
Fraud Flag
Shared Wallet
Account Size
Scaling Level
Scaling Cycle
User
Country
Provider
Has Support Dispute

114. Admin Payout Table

Columns:

Payout ID
User
Account
Type
Mode
Requested
Approved
Asset
Network
Status
Age
SLA
KYC
Fraud Flag
Created At

115. Admin Payout Detail

Show:

User
Funded Account
Mode
Baseline
Balance / Equity
Eligibility Snapshot
Requested Amount
Current Eligible Amount
Open Positions / Pending
KYC
Destination
Wallet Fraud Signals
Prior Payouts
Scaling Context
Support Disputes
Provider State
Ledger Preview
Audit

116. Review Uses Snapshot + Current State

Admin should see both:

request-time eligibility
current relevant state

Do not hide changes after request.

117. Start Review

Named action:

REQUESTED
→ UNDER_REVIEW

idempotent/state-safe.

118. Approve Exact

approvedAmount = requestedAmount
forfeitedAmount = 0

119. Approve Reduced

Admin may reduce.

Never increase.

Rule:

PAY-014

120. Reduced Amount

approved < requested
forfeited = requested - approved

Reason required.

121. Reduction Forfeiture

Difference is removed through explicit ledger event:

PAYOUT_FORFEITURE

Rule:

PAY-015

122. Forfeited Amount Cannot Be Requested Later

Reduction permanently forfeits that amount according to current rule.

123. No Silent Balance Edit

Do not:

balance = balance - forfeiture

without ledger transaction/evidence.

124. Approve Validation

Admin cannot approve:

> requested
> valid eligible amount where eligibility limits still apply
negative amount
unsupported asset/network

125. Reject KEEP

Admin rejects request.

Profit remains in account.

May be requested later if eligible.

126. Reject FORFEIT

Admin rejects and chooses:

FORFEIT

all/authorized amount according to current workflow.

Ledger required.

127. Reject Partial Forfeit

If partial forfeiture is supported by current domain workflow:

explicit amount
<= request/eligible amount

must be recorded.

If not implemented, do not invent partial support.

128. Forfeiture and Risk

A forfeiture reduces account financial state.

If resulting Equity reaches funded static drawdown floor:

normal funded breach rule applies

129. Reject Reason

Required.

Separate:

internal reason
customer-safe reason

if fraud/security details must be protected.

130. Cancel

SUPER_ADMIN administrative terminal state.

Possible reasons:

wrong immutable destination
duplicate/request correction
provider technical cancellation
other authorized reason

131. Cancellation Financial Effect

Cancellation alone does not automatically forfeit profit.

Any forfeiture must be explicit.

132. Processing

After approval:

APPROVED
→ PROCESSING

before/while provider send operation is controlled.

133. Provider Send Is Critical

Requires:

SUPER_ADMIN
valid payout state
fresh Admin re-auth where defined
confirmation
reason
Idempotency-Key
durable send operation
audit

134. Durable Provider Operation

Before network call, persist:

payout ID
provider
destination snapshot
amount
asset/network
idempotency key
operation state

135. Never Send Before Durable Record

If database cannot commit provider operation:

DO NOT SEND

136. PayoutProvider Interface

Conceptual:

createTransfer()
getTransfer()
cancelTransfer() if safely supported
handleWebhook()
getHealth()

137. Provider Transfer Request

Contains only required:

asset
network
destination
amount
provider idempotency/reference

138. Provider Secrets

Never expose:

API key
signing secret
wallet private key
custody secret

to browser/logs.

139. Provider Send Outcomes

Normalize:

ACCEPTED
PENDING
CONFIRMED/FINAL
FAILED
UNKNOWN

or equivalent internal provider state.

140. Unknown Provider Outcome

If timeout occurs after request may have reached provider:

state = UNKNOWN/PENDING
→ reconcile

Do not blindly send again.

141. Provider Idempotency

Use provider idempotency key when supported.

Still maintain platform-side exactly-once guard.

142. Provider Webhook

Authenticate and dedupe.

May advance provider operation but must obey payout state machine.

143. Provider Polling

Fallback reconciliation may poll provider.

No browser authority.

144. Mark PAID

Only when normalized provider policy considers transfer final/accepted as defined by selected provider.

145. PAID Transaction

Recommended:

BEGIN
→ lock Payout
→ verify provider transfer final
→ verify not already PAID
→ finalize ledger
→ mark PAID
→ update scaling counter if applicable
→ create certificate event
→ outbox notification
→ COMMIT

146. Paid Idempotency

Repeated webhook/reconciliation cannot:

debit twice
increment scaling count twice
generate duplicate certificate
notify twice

147. Firm Pays Network Fee

Trader approved amount is not reduced by provider/network fee.

Rule:

PAY-017

148. Network Fee Ledger

Record actual network/provider fee separately when available.

The actual asset quantity and fee quantity/asset are persisted on
`payout_provider_transfers`. `payout_requests` has no unit-ambiguous `network_fee_amount`.

149. Provider Fee Unknown

Do not fabricate fee.

Store:

unknown / pending reconciliation

until provider evidence exists.

150. Trader Payout History

Show:

Payout ID
Request Date
Requested Amount
Approved/Paid Amount
Asset
Network
Masked Wallet
Status
Paid Date
Certificate

151. No Trader TXID

Do not show blockchain TXID/hash.

Rule:

PAY-018

152. No Downloadable Transaction Receipt

No payout transaction receipt at launch.

Payout certificate is separate.

153. Payout Certificate

Every PAID Funded payout creates payout certificate.

Rule:

PAY-019

154. Certificate Generation

Asynchronous:

PAID
→ outbox
→ certificate worker

Email/certificate failure does not roll back payout.

155. Payout SLA

Admin-configurable.

Examples may be:

24h
48h
72h

but no hardcoded value.

Rule:

PAY-020

156. SLA Clock

Recommended primary metric:

REQUESTED → PAID

Additional:

REQUESTED → first review
APPROVED → PAID

157. SLA Is Operational

SLA does not automatically approve/reject payout.

158. SLA At Risk

Admin UI may calculate:

remaining SLA
overdue

from real configured target.

159. Public Average Payout Time

If shown publicly, calculate from real completed payouts.

No fake numbers.

160. Non-Scaling Example

Funded baseline:

$100,000

Settled Balance:

$103,000

Eligible profit:

$3,000

Trader requests:

$1,500

After paid, the original payout/DD baseline remains:

$100,000

The account continues according to Funded/Ledger semantics.

161. Non-Scaling Full Payout Example

Baseline:

100,000

Eligible settled profit:

2,500

Request:

2,500

Split:

Trader 2,500
Firm 0

162. Scaling Target Authority

Scaling target is based on:

LIVE EQUITY

Rule:

SCALE-003

Not settled Balance.

163. Scaling Target Formula

TargetEquity
=
Current Approved Baseline × 1.02

Rule:

SCALE-004

164. Scaling Crossing

When live Equity reaches/crosses target:

claim target operation exactly once

165. Scaling Lock Sequence

At target:

lock new trading
cancel all pending orders
market-close all open positions
settle
calculate exact qualifying gross
remove overshoot explicitly
create/process qualifying payout

166. Scaling Pending Orders

All pending orders cancel.

167. Scaling Open Positions

All open positions market-close using normal execution semantics.

168. Normal Execution Costs Still Apply

Forced close uses normal:

bid/ask
spread
slippage
commission
swap

unless a higher-authority rule explicitly says otherwise.

169. Scaling Gross Qualifying Amount

Current locked business amount:

2% of current approved baseline

Rule:

SCALE-010

170. No Arbitrary Scaling Payout Amount

Trader cannot choose scaling qualifying gross.

171. Pre-Final Scaling Split

Before final level:

Trader = 50%
Firm   = 50%

of exact qualifying gross.

172. Final-Level Scaling Split

At final level:

Trader = 90%
Firm   = 10%

173. Scaling Example — $100K Pre-Final

Baseline:

$100,000

Target Equity:

$102,000

Gross qualifying profit:

$2,000

Split:

Trader = $1,000
Firm   = $1,000

174. Scaling Overshoot

If settled/canonical cycle result is above exact +2% qualifying amount:

overshoot
→ explicit SCALING_OVERSHOOT_RESET

Never silently overwrite Balance.

Rule:

SCALE-011

175. Overshoot Example

Baseline:

100,000

Canonical settled amount used by scaling settlement:

102,600

Exact gross:

2,000

Overshoot:

600

Ledger:

qualifying gross removal = 2,000
SCALING_OVERSHOOT_RESET = 600

Result:

100,000

176. Scaling Paid Counter

Only when qualifying payout reaches:

PAID

increment:

0/2 → 1/2
1/2 → 2/2

Rule:

SCALE-014

177. Second PAID Payout

2/2
→ SCALING_REVIEW

178. Scaling Payout Failure

If provider transfer fails/unknown:

do not increment counter

179. Scaling Payout Retry

Retry/reconcile provider operation idempotently.

Do not create a second qualifying cycle.

180. Scaling Target Operation Identity

Persist unique:

funded account
scaling generation
cycle
target operation

181. Scaling Double-Claim

Two ticks/processes at target:

one target claim
one forced settlement
one qualifying payout

182. Scaling Settlement TBD — Critical Edge Case

Current authoritative rules lock all of the following:

target trigger = live Equity >= baseline × 1.02
forced market close
normal execution semantics
exact qualifying gross = 2% baseline
overshoot removed explicitly

However, the current documentation does not fully define what to do if:

Equity crosses +2%
→ forced market close
→ spread/slippage/commission/swap
→ settled Balance ends below baseline + 2%

Example:

Baseline          100,000
Trigger Equity    102,010
After forced close 101,970

Do not invent:

synthetic +30 credit
firm top-up
reduced qualifying gross
automatic retry of cycle
negative overshoot

until Product/Business Rules explicitly define the settlement-shortfall policy.

Codex/AI must stop and surface this edge case if implementation reaches it.

183. Scaling Overshoot vs Shortfall

Overshoot handling is locked.

Shortfall handling is not yet locked.

Do not treat them as symmetric.

184. Affiliate Payout Eligibility

Requires:

available commission >= Admin-configured threshold
valid payout destination
manual Admin review

185. Affiliate Payout Threshold

Admin-configurable.

Rule:

AFF-016

186. Affiliate Payout Assets

BTC
USDT

Rule:

AFF-017

187. Affiliate Payout Review

Manual SUPER_ADMIN.

No auto-send.

Rule:

AFF-018

188. Affiliate Payout Business Source

Affiliate payout draws from:

available earned affiliate commission

not Funded trading profit.

189. Affiliate Payout Active-Request Policy

If one-active-request behavior is desired for affiliate payouts, enforce explicitly in affiliate domain.

Do not assume Funded partial unique index automatically applies.

190. Affiliate Destination

Use same destination safety:

asset
network
wallet
confirmation
immutability after submission

unless Affiliate spec intentionally differs.

191. Affiliate Refund Race

If commission is reversed while payout is under review:

recalculate available commission
block invalid approval

Do not pay unavailable commission.

192. Competition Prize Payout

Real cash Competition prize lifecycle:
Competition FINALIZED
→ REAL participant/winner
→ prize entitlement
→ KYC REQUIRED
→ KYC APPROVED
→ COMPETITION_PRIZE payout
→ PayoutProvider
→ PAID

Strict Rule: No real cash payout before KYC approval (KYC status must be APPROVED).

TEST / DEMO / SIMULATION participants never receive real cash prizes.

Non-cash rewards (e.g. badges, certificates, free challenges) do not automatically require KYC unless their own competition rules require it.

193. Competition Prize Is Not Funded Payout

Do not require:

Funded account
Funded original baseline
$50 non-scaling minimum
flat Funded account

unless Competition rules explicitly add them.

194. Competition Prize Amount

Comes from:

finalized Competition PrizeAward

Trader cannot choose amount.

195. Competition Prize Destination

Use:

BTC/USDT
configured network
wallet confirmation
immutable after submission

if cash reward uses crypto payout rail.

196. Competition Prize Admin Review

Real-money send remains SUPER_ADMIN controlled.

197. Test/Demo Competition Participants

TEST
DEMO
SIMULATION

cannot receive real payout.

198. Generic Payout Record

Recommended common fields:

id
displayId
userId
type
sourceId
status
requestedAmount
approvedAmount
paidAmount
forfeitedAmount
asset
network
walletEncrypted
walletFingerprint
provider
providerTransferId
requestedAt
reviewedAt
approvedAt
processingAt
paidAt
rejectedAt
cancelledAt
version

Exact schema belongs in Database Design.

199. Source Reference

Every payout must link to source:

Funded Account
Affiliate balance/account
Competition PrizeAward

200. Payout Type Invariant

Source type must match payout type.

Do not link:

AFFILIATE payout
→ FundedAccount source

201. Wallet Encryption

Actual destination should be protected at rest according to security/database design.

202. Wallet Fingerprint

Use HMAC/approved fingerprint for cross-user matching.

Do not rely on plain unsalted hash for low-entropy/predictable forms.

203. Wallet Display

Trader/Admin/Support receive different DTOs.

204. Trader Wallet Display

Show full wallet during final submission confirmation.

After submission/history, mask as appropriate.

205. Support Wallet Display

Masked only by default.

206. Admin Wallet Display

Full destination only where operationally required for review/send.

Access protected.

207. Provider Destination Snapshot

Provider send must use immutable stored destination from payout.

Never accept new destination from Admin request body.

208. Payout Ledger Events

Potential canonical events include:

PAYOUT_RESERVATION
PAYOUT_DEBIT
PAYOUT_FORFEITURE
SCALING_QUALIFYING_PROFIT_REMOVAL
SCALING_FIRM_SHARE
SCALING_OVERSHOOT_RESET
NETWORK_FEE
AFFILIATE_PAYOUT_DEBIT
COMPETITION_PRIZE_PAYOUT
REFUND

Exact ledger names must align with 27-LEDGER-FINANCIAL-MODEL.md.

209. Ledger Is Append-Oriented

Never mutate old ledger entries to "fix" payout.

Use:

reversal
compensating entry
correction

210. Reservation Model

`payout_requests.reserved_gross_amount` provides durable USD reservation capacity and defaults to
zero. Exact request-versus-approval reservation timing is intentionally deferred to the payout
domain workflow lock. A reservation is not a settled ledger debit.

Do not double-debit at request + paid.

211. Debit Timing

Exact ledger debit/reservation timing must be consistent across:

request
approval
processing
paid
rejection/cancel

Use Ledger Financial Model as authority.

212. Provider Fee vs Trader Amount

Firm-paid fee is separate from Trader approved amount.

213. Company Cash vs Simulated Balance

A Funded/Challenge trading account balance is not automatically company bank/crypto cash.

Payout creates real-company cash movement.

Finance reporting must separate them.

214. Payout Reconciliation

Compare:

Payout state
Provider operation
Provider actual transfer
Ledger
Funded/Affiliate/Prize source
Certificate
Scaling counter
Notification

215. Payout Reconciliation Cases

Detect:

APPROVED but no operation
PROCESSING but provider unknown too long
provider transfer exists but DB stale
PAID without provider evidence
duplicate provider transfer
duplicate debit
PAID without certificate event
PAID without notification
scaling PAID but counter missing
counter increment without PAID
wrong destination snapshot

216. Reconciliation Must Not Blindly Resend

If provider state uncertain:

query provider
match by platform/provider idempotency reference

217. Admin Reconciliation Dashboard

Show:

Provider
Payout
Platform State
Provider State
Amount
Asset
Network
Age
Last Attempt
Mismatch
Suggested Safe Action

218. Reconciliation Filters

Unknown
Platform Behind Provider
Provider Missing
Possible Duplicate
Ledger Mismatch
Scaling Counter Mismatch
Certificate Missing
Oldest
Provider
Asset
Network

219. Safe Reconciliation Actions

Examples:

Refresh Provider State
Retry Safe Poll
Mark Reconciled from Verified Provider Evidence
Requeue Certificate
Requeue Notification
Open Incident

220. Dangerous Reconciliation Action

Do not offer:

Send Again

without proving no prior transfer exists.

221. Payment/Payout Audit

SUPER_ADMIN financial actions must audit:

actor
action
target
before
after
reason
timestamp
correlation ID
session/IP context where appropriate

222. Audited Actions

At minimum:

mismatch resolution
refund
payout review
approval
reduction
rejection
forfeiture
cancel
provider send
manual paid reconciliation
affiliate payout review
competition prize send

223. No Audit Deletion

Financial audit is append-only.

224. RBAC — Trader

Trader may:

create eligible own payout request
read own payouts
read own payment orders
submit payment destination selection where supported

225. RBAC — Trader Cannot

approve payout
edit submitted wallet
cancel submitted payout
mark paid
refund payment
resolve mismatch
send provider transfer

226. RBAC — SUPER_ADMIN

May:

review mismatch
refund
review payout
approve/reduce/reject/cancel
send provider payout
reconcile

subject to re-auth/state/audit.

227. RBAC — Support

May read permission-safe:

payment status
expected/received amount
payout status
requested/approved amount
asset/network
masked wallet
SLA
safe reasons

228. Support Cannot

refund
approve payout
reject payout
reduce payout
cancel payout
send provider transfer
edit wallet
mark paid

229. Admin Fresh Re-Auth

Critical real-money actions follow Auth/RBAC scoped re-auth rules.

Examples:

PAYOUT_PROVIDER_SEND
REFUND

230. Trader Password Re-Entry vs Admin Re-Auth

Trader payout password check and Admin password+TOTP re-auth are separate controls.

231. CSRF

Cookie-authenticated financial mutations require CSRF/origin protection.

232. Rate Limits

Apply to:

payment creation
payment status endpoint
payout eligibility
payout request
password re-entry
Admin transitions
provider callbacks

with suitable policies.

233. Anti-Automation

Financial endpoints should combine:

auth
RBAC
rate limits
idempotency
state validation

234. No Client Amount Authority

Client may submit requested amount for partial non-scaling payout.

Server validates.

For scaling/affiliate prize system-fixed amounts, server owns amount.

235. No Client Status Authority

Never accept:

status=PAID
status=CONFIRMED

from browser.

236. No Client Provider Reference Authority

Provider transaction/reference comes from provider/authorized Admin workflow, not Trader request.

237. Payment API — Create Challenge Payment

Recommended:

POST /challenge-orders
POST /challenge-orders/:id/payment

or equivalent contract.

238. Payment API — Status

GET /payments/:id

ownership checked.

239. Payment API Response

Trader-safe:

status
expected amount
received amount if useful
asset
network
payment instructions
provider-authoritative expiry
createdAt
confirmedAt
next action

240. Payout Eligibility API

GET /funded-accounts/:id/payout-eligibility

Returns server-calculated eligibility.

241. Payout Request API

POST /funded-accounts/:id/payouts

Requires:

Idempotency-Key
amount
asset
network
wallet
confirmWallet
password

Password should be handled through secure request schema/redaction.

242. Payout List API

GET /payouts
GET /payouts/:id

own only.

243. No Trader Payout PATCH

Do not expose generic:

PATCH /payouts/:id

244. Admin Payment APIs

Named actions:

GET  /admin/payments
GET  /admin/payments/:id
POST /admin/payments/:id/resolve-mismatch
POST /admin/payments/:id/refund
POST /admin/payments/:id/reconcile

245. Admin Payout APIs

GET  /admin/payouts
GET  /admin/payouts/:id
POST /admin/payouts/:id/start-review
POST /admin/payouts/:id/approve
POST /admin/payouts/:id/reject
POST /admin/payouts/:id/cancel
POST /admin/payouts/:id/send
POST /admin/payouts/:id/reconcile

246. Approve Payload

Recommended:

{
  "approvedAmount": "1000.00",
  "reason": "Approved after review"
}

Server validates no increase.

247. Reject Payload

Conceptual:

{
  "profitTreatment": "KEEP",
  "forfeitAmount": "0",
  "reason": "..."
}

Only include fields supported by final API contract.

248. Provider Send API

Admin request body must not include editable:

wallet
network
asset

Send uses immutable payout snapshot.

249. Payout Status Realtime

Potential events:

payout.requested
payout.under_review
payout.approved
payout.processing
payout.paid
payout.rejected
payout.cancelled

Exact names follow Realtime Events.

250. Realtime Is Presentation

Socket event does not create financial state.

251. Notifications

Meaningful payout states may send:

in-app
email

according to Notification policy.

252. Payment Notifications

Possible:

payment detected
payment confirmed
mismatch review
refund

Do not spam every provider poll.

253. Paid Notification

Only after PAID.

Do not say:

paid

at APPROVED/PROCESSING.

254. Reduced Payout Notification

Communicate actual:

requested
approved

and customer-safe reason where appropriate.

255. Fraud Privacy

Notifications must not expose:

shared wallet users
fraud graph
internal score

256. Payment UI — Challenge Checkout

Recommended steps:

Select Challenge
Review Price
Coupon OR Affiliate
Choose BTC/USDT
Choose supported network
Create Payment
Display address/amount/expiry
Track provider status
Confirm Challenge creation

257. Checkout Copy

Clearly distinguish:

Payment detected
Confirming
Confirmed
Manual review required
Expired
Failed

258. QR Code

May show payment address QR if safely generated from authoritative provider instructions.

259. Copy Address

Allow copy.

Show asset/network prominently to reduce wrong-network transfers.

260. Payment Warning

Clearly warn:

send only selected asset on selected network

without inventing provider behavior.

261. Checkout Mismatch UI

Show:

Payment requires review
Expected
Received
Status
Support option

Do not promise refund.

262. Payout UI — Eligibility

Show:

Eligible / Not Eligible
Available Amount
Minimum
Open Positions
Pending Orders
KYC
Active Payout

263. Payout Request Stepper

Recommended:

1. Amount
2. Asset
3. Network
4. Wallet
5. Confirm Wallet
6. Review
7. Password Re-entry
8. Submit

264. Irreversible Warning

Before submit:

The payout destination cannot be edited after submission.

265. Payout Review Screen

Show:

Requested Amount
Asset
Network
Wallet
Account
Warning

266. Payout Success Screen

Show:

Payout ID
REQUESTED
Amount
Asset
Network
Masked Wallet
Submitted At
SLA wording if configured

267. Trader Cannot See Admin Internal Notes

Only customer-safe reason/status.

268. Scaling Payout UX

Scaling payout amount is system-calculated.

Trader should not see arbitrary amount input for qualifying cycle.

269. Scaling Target UI

After +2% Equity target:

Trading locked
Positions settlement state
Qualifying gross
Trader share
Firm share
Payout state
Cycle count

only from authoritative server state.

270. Affiliate Payout UX

Show:

Available Commission
Threshold
Requested/Eligible Amount
Destination
Status
History

according to Affiliate rules.

271. Competition Prize UX

Show:

Competition
Final Placement
Prize Amount
Eligibility/Compliance
Destination
Payout Status

if cash prize.

272. Provider Health

Admin System Health should show:

PaymentProvider
PayoutProvider
last success
error rate
latency
webhook status
reconciliation backlog

273. Provider Health Is Not Payment Truth

Provider health green does not mean every transaction is correct.

274. Worker Queues

Recommended:

payment-reconciliation
payment-fulfillment
refund
payout-send
payout-reconciliation
certificate
notification
affiliate-reversal

275. Queue Priorities

Real-money payout/refund reconciliation should not be starved by low-priority background work.

276. Retry Backoff

Bounded exponential backoff + jitter for retryable provider operations.

277. Do Not Retry Permanent Error

Examples:

invalid destination format
unsupported network
provider permanent rejection

surface for review.

278. Circuit Breaker

Provider adapter may use circuit breaker for repeated provider failure.

Do not hide UNKNOWN financial operations.

279. Payment Failure Safety

If PaymentProvider unavailable:

new payment creation may fail/degrade safely
existing confirmed Challenge not rolled back
reconciliation retries

280. Payout Failure Safety

If PayoutProvider unavailable:

do not mark PAID
preserve durable payout state
preserve immutable destination
retry/reconcile
show Admin provider issue

281. Database Failure Safety

If DB unavailable before outgoing send operation is durable:

do not send

282. Worker Crash Before Provider Send

Durable operation remains pending and can retry.

283. Worker Crash After Provider Send

On restart:

reconcile provider using idempotency/reference

before retrying transfer.

284. Webhook Arrives Before API Response

Provider callback may advance durable operation safely.

Admin UI reads final state.

285. Duplicate Provider Webhook

No duplicate effect.

286. Outbox Failure

If business transaction committed with outbox:

worker retries notification/downstream

financial state remains valid.

287. Certificate Failure

PAID remains PAID.

Retry certificate asynchronously.

288. Notification Failure

Financial state remains valid.

Retry notification asynchronously.

289. Metrics — Payments

Recommended:

payments_created_total
payments_confirmed_total
payments_mismatch_total
payments_refunded_total
payment_confirmation_duration_seconds
payment_webhook_duplicates_total
payment_reconciliation_mismatches

290. Metrics — Payouts

payout_requests_total
payout_approved_total
payout_rejected_total
payout_cancelled_total
payout_paid_total
payout_request_to_paid_seconds
payout_approval_to_paid_seconds
payout_provider_send_failures_total
payout_provider_unknown_total
payout_reconciliation_mismatches

291. Metrics — Scaling

scaling_target_claims_total
scaling_qualifying_payouts_total
scaling_payouts_paid_total
scaling_overshoot_resets_total
scaling_counter_mismatches

292. Metric Labels

Safe low-cardinality:

type
status
asset
network
provider
funded mode

Avoid:

userId
wallet
payoutId
txHash

293. Structured Logs

Log:

paymentId
payoutId
orderId
provider
state
operationId
correlationId
idempotencyKey hash/reference

294. Log Redaction

Never log:

password
JWT
refresh token
wallet private key
provider secret
full webhook secret
full sensitive wallet when unnecessary

295. Alerts

Alert on:

PayoutProvider outage
PaymentProvider outage
unknown provider operations
possible duplicate send
PAID without provider evidence
large reconciliation backlog
confirmed payment without Challenge
Challenge without valid payment
scaling counter mismatch
high mismatch/refund spike

296. Incident Severity

Possible duplicate real-money send:

high/critical incident

Freeze risky retries and reconcile.

297. Data Integrity — Payment

Invariants:

one payment fulfillment per order
one Challenge per paid/free order lineage
CONFIRMED required for paid fulfillment
provider event idempotent
refund cannot exceed allowed amount

298. Data Integrity — Payout

one active Funded payout per account
approved <= requested
paid <= approved
destination immutable
provider send idempotent
PAID requires provider evidence

299. Data Integrity — Scaling

one target claim per cycle
one forced settlement
one qualifying payout per cycle
counter increments only after PAID
overshoot explicit

300. Testing — Challenge Payment

Must include:

create payment
DETECTED not fulfilled
CONFIRMING not fulfilled
CONFIRMED fulfilled
duplicate CONFIRMED webhook
parallel webhook + poll
payment expiry
provider failure

301. Testing — $0 Coupon

valid free coupon
atomic usage
no blockchain payment
Challenge created
duplicate request
last coupon-use concurrency

302. Testing — Mismatch

underpayment
overpayment
exact amount
manual review
no auto-refund
no auto-Challenge

303. Testing — Refund

valid refund
duplicate retry
provider timeout before send
provider timeout after possible send
reconciliation
commission reversal

304. Testing — Non-Scaling Eligibility

profit < $50
exact $50
above $50
open position
pending order
active payout
KYC not approved
inactive account
partial amount
full amount
amount > eligible

305. Testing — Flat Account Race

payout request
vs simultaneous order

must not create invalid payout/trade state.

306. Testing — Destination

wallet mismatch
unsupported network
submit
post-submit Trader edit denied
post-submit Admin edit denied
wrong wallet → cancel/reject + new request

307. Testing — One Active Payout

parallel requests
different idempotency keys
same account

one active.

308. Testing — Admin Review

start review
approve exact
approve reduced
increase rejected
reject KEEP
reject FORFEIT
cancel
double action
stale state

309. Testing — Forfeiture

ledger entry
amount removed
cannot request later
risk re-evaluated
exact static floor breach

310. Testing — Provider Send

valid re-auth
missing re-auth
idempotency
provider success
provider retryable error
provider permanent error
timeout unknown
crash after call
duplicate webhook

311. Testing — PAID

provider final
mark once
ledger once
notification once
certificate once

312. Testing — Network Fee

Trader gets full approved amount
firm fee separate
provider fee unavailable
later reconciliation

313. Testing — Scaling Trigger

Equity below target
exact target
overshoot target
two ticks crossing
restart at/above target

314. Testing — Scaling Forced Settlement

pending orders cancelled
open positions market-closed
normal spread/slippage/commission
account lock
duplicate target claim
crash mid-close
restart

315. Testing — Scaling Split

pre-final 50/50
final 90/10
exact 2% gross
overshoot removal

316. Testing — Scaling Counter

REQUESTED does not increment
APPROVED does not increment
PROCESSING does not increment
PAID increments once
duplicate PAID does not increment twice
2/2 → scaling review

317. Testing — Scaling Shortfall TBD

Create an explicit pending/expected-failure test specification for:

Equity crosses +2%
forced close settles below +2%

Do not implement an arbitrary expected financial result until Product resolves the rule.

318. Testing — Affiliate

confirmed + Challenge created earns commission
refund reverses
threshold
manual payout
destination
provider send

319. Testing — Competition Prize

REAL winner
TEST winner rejected
COMPLETED required
DQ rejected
PrizeAward amount authoritative
cash payout idempotent

320. Testing — Reconciliation

Deliberately produce:

CONFIRMED payment with missing Challenge
Challenge without payment/free order
PROCESSING payout with provider success
PAID payout with no provider evidence
duplicate provider operation
scaling PAID with missing counter

system must detect.

321. Testing — RBAC

Trader refund denied
Trader payout approve denied
Support approve denied
Support refund denied
SUPER_ADMIN allowed
critical send requires re-auth

322. Testing — Security

CSRF
rate limits
IDOR
wallet tampering
mass-assignment status
provider webhook signature
replay
secret redaction

323. Testing — Load

Test bursts:

many Challenge payments
provider webhook burst
many payout requests
Admin queue
PayoutProvider latency
reconciliation backlog
scaling target burst

324. Acceptance Criteria — Challenge Payments

Complete when:

BTC/USDT payment works through provider abstraction;

networks are configured, not hardcoded;

only CONFIRMED fulfills paid Challenge;

free coupon needs no fake payment;

mismatch review works;

duplicate provider events are safe;

refunds are explicit/audited.

325. Acceptance Criteria — Non-Scaling Payout

Complete when:

baseline is original Funded starting balance;

split is 100/0;

minimum is $50;

full/partial requests work;

no cooldown is invented;

open/pending must be zero;

password re-entry works;

destination becomes immutable;

one active request is enforced.

326. Acceptance Criteria — Admin Payout

Complete when SUPER_ADMIN can:

filter queue;

inspect eligibility/fraud/KYC/provider state;

approve exact;

reduce but never increase;

reject KEEP/FORFEIT;

cancel;

send through provider safely;

reconcile unknown operations;

audit decisions.

327. Acceptance Criteria — Provider Safety

Complete when:

outgoing operation is durable before send;

idempotency is platform + provider backed;

timeout-after-send becomes UNKNOWN/reconcile;

no blind resend;

PAID requires provider evidence;

provider secrets never reach browser.

328. Acceptance Criteria — Scaling

Complete when:

target uses live Equity;

target is baseline × 1.02;

pending orders cancel;

open positions market-close;

trading locks;

exact 2% qualifying gross is used;

pre-final split is 50/50;

final split is 90/10;

overshoot uses explicit ledger adjustment;

counter increments only after PAID;

unresolved shortfall case is not invented.

329. Acceptance Criteria — Affiliate

Complete when:

earned commission follows confirmed payment + Challenge created;

refund reverses commission;

threshold is configurable;

BTC/USDT payout works;

manual Admin review/send;

no automatic payout.

330. Acceptance Criteria — Competition Prize

Complete when:

payout source is finalized PrizeAward;

REAL participant only;

no Funded eligibility rules are accidentally applied;

payout uses secure provider rail;

no test/demo real-money send.

331. Acceptance Criteria — Trader UX

Complete when:

payment state is truthful;

payout eligibility is server-calculated;

amount/network/wallet review is clear;

immutable destination warning is explicit;

Trader cannot cancel;

history shows real status;

no TXID;

certificate appears after PAID.

332. Acceptance Criteria — Support

Complete when Support can:

see safe payment/payout status;

see mismatch/SLA/customer-safe reason;

see masked wallet;

link related Support ticket;

escalate;

never approve/refund/send/edit destination.

333. Acceptance Criteria — Reconciliation

Complete when:

incoming/provider drift is detectable;

outgoing/provider drift is detectable;

ledger drift is detectable;

duplicate send is detectable;

scaling counter drift is detectable;

repair actions are idempotent/audited.

334. Explicit Non-Goals

Do not introduce without Product approval:

automatic payouts
Trader payout cancellation
editable payout destination after submission
Trader-facing TXID
downloadable payout receipt
fixed hardcoded blockchain confirmation count
fixed hardcoded USDT network
crypto trading instruments
payout cooldown
network fee deducted from Trader approved amount
automatic mismatch refund
automatic overpayment credit
automatic Affiliate payout
generic Admin money/status editor

335. Explicit TBD Items

Locked:

Incoming PaymentProvider: Plisio — SELECTED

Still unresolved/configurable:

exact PayoutProvider
exact Plisio currency/network allowlist after shop/API/staging validation
Plisio production shop/credentials/high-risk approval (PENDING)
provider-specific network/finality behavior not yet production-validated
provider-specific payout finality definition
exact payout reservation/debit timing if Ledger doc has not locked it
affiliate one-active-payout policy if not already defined
competition cash-prize KYC/compliance policy by jurisdiction
scaling settlement SHORTFALL after Equity trigger + forced close

336. AI / Codex Financial Rules

AI must never invent:

blockchain confirmation count
USDT network
payout cooldown
auto-payout
editable wallet
scaling shortfall top-up
silent overshoot
new fee
new percentage split

337. AI Provider Rule

Do not implement directly against one provider SDK inside domain.

Use:

PaymentProvider
PayoutProvider

338. AI Money Rule

Never implement a money correction with:

UPDATE balance = ...

when an explicit ledger/correction transaction is required.

339. AI Unknown-Transfer Rule

If a provider timeout creates uncertainty:

STOP duplicate send
persist uncertainty
reconcile

340. Final Payment/Payout Principle

Incoming money:

Order
→ Provider Payment
→ CONFIRMED
→ idempotent fulfillment
→ ledger/evidence

Outgoing money:

Authoritative Eligibility
→ immutable destination
→ password/review controls
→ durable payout
→ SUPER_ADMIN approval
→ durable provider operation
→ provider evidence
→ PAID
→ ledger / certificate / notification

Never:

frontend says paid
→ update database

Never:

provider timeout
→ blindly send again

Never:

Admin wants different wallet
→ edit submitted request

The payments/payouts subsystem must be:

decimal-safe
idempotent
provider-normalized
auditable
reconcilable
state-machine driven
failure-safe

When a financial edge case is not defined, especially the current Scaling Equity-trigger settlement shortfall case:

do not invent money
resolve the business rule first
then implement

## Checkout payment cardinality

A positive-total checkout has exactly one Payment/provider invoice; a zero-dollar completed checkout
has zero Payments. A partial unique index rejects a second Challenge-purchase Payment. Terminal
unsuccessful provider state ends the checkout and retry requires a new checkout. Payout concurrency
remains one active request per FundedAccount, not per User. Challenge-purchase Payment authority is
checkout-only; the legacy order relation exists only while 0013 performs its one-time historical
backfill and is absent from the final schema.

## Day 19 payout policy implementation

Pure domain/application policies now enforce named payout transitions, one active request per
FundedAccount, ACTIVE non-scaling Funded state, APPROVED KYC, no open positions or pending orders,
password/destination confirmation, and the exact `$50.00000000` minimum. Non-scaling payout split is
100% Trader/0% Firm with no cooldown; original starting-balance and static drawdown baselines are
returned unchanged. Destination asset/network/normalized wallet become immutable at submission.
Exact/reduced approval and explicit KEEP/FORFEIT rejection emit Decimal-safe future-ledger effects;
no provider transfer, ledger phase, client qualifying amount, or Scaling formula duplication is
implemented.

Every approval, rejection and cancellation application command requires a nonblank SUPER_ADMIN
identity and internal reason before mutation. Reduced approval, rejection and cancellation also
require a separate customer-safe explanation. Amount, state, treatment and reason validation finish
before the application crosses one atomic persistence boundary carrying immutable review identity,
Admin, decision, requested/eligible/approved/forfeited evidence, timestamp, expected status and
explicit financial effects. No payout provider send occurs at this boundary.
