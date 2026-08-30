27 — Ledger & Financial Model

Project: PropFirm V2
Status: Canonical financial-effects and settlement specification
Ledger Type at Launch: Immutable transaction/subledger, not yet a full statutory general ledger
Money Arithmetic: Decimal.js + PostgreSQL NUMERIC + string API values
Primary Principle: No settled account balance or financial obligation changes without a traceable financial source
Authority: 01-PRODUCT-REQUIREMENTS.md → 04-BUSINESS-RULES.md → this document → specialized payment/trading implementations
Related Docs: 05-DATABASE-DESIGN.md, 09-TRADING-ENGINE.md, 10-RISK-ENGINE.md, 12-PAYMENTS-PAYOUTS.md, 29-COMPETITIONS.md, 31-PROVIDER-INTEGRATIONS.md

1. Purpose

This document defines how PropFirm V2 records, settles, reconciles and corrects financial effects.

It covers:

Trading-account settled Balance
Realized trade P&L
Challenge purchases
Challenge resets
Funded resets
Admin balance adjustments
Non-scaling payouts
Scaling payout cycles
Scaling firm share
Scaling overshoot reset
Payout reductions/forfeitures
Affiliate commissions
Affiliate payouts
Competition cash prizes
Refunds
Provider/network fees
Financial reservations
Corrections/reversals
Reconciliation
Idempotency
Financial evidence
Operational finance read models

It deliberately does not invent:

full statutory chart of accounts
tax treatment
IFRS/GAAP recognition timing
crypto treasury valuation method
reserve-accounting policy
legal accounting classifications

Those require Finance/Accounting/Legal approval.

2. Core Principle

The ledger records immutable financial effects.

A settled financial value must never change without a traceable source.

Forbidden:

UPDATE trading_account SET balance = 102000

with no corresponding financial event.

Required:

source event
→ financial transaction
→ ledger entries
→ balance projection update
→ audit/outbox where required

3. Ledger vs Balance

Balance is a derived settled state.

Ledger entries explain why it changed.

Conceptually:

Opening Balance
+ Credits
- Debits
=
Expected Settled Balance

The stored Balance may exist for efficient trading/runtime use, but it must reconcile to authoritative financial effects.

4. Ledger vs Equity

Equity is not the ledger.

Conceptually:

Equity
=
Settled Balance
+
Floating P&L

Floating P&L changes on market ticks.

It is not appended to the durable ledger every tick.

5. Ledger vs Audit

Ledger answers:

What financial effect happened?

Audit answers:

Who/what caused the privileged action and why?

A single operation may create both.

6. Ledger vs Provider State

A provider transfer record answers:

What happened at the external payment/payout provider?

It is not a substitute for ledger state.

7. Ledger vs Company Cash

Challenge/Funded trading balances are simulated trading-capital state.

They are not automatically equivalent to:

company bank balance
custody-wallet balance
real cash reserve
statutory liability

Real-money payment/payout movements must be represented separately.

8. Money Types

Use:

Decimal.js
PostgreSQL NUMERIC
API decimal strings

Never binary floating-point as financial authority.

9. Currency Separation

Day 6 launch trading-account balances are denominated only in:

USD

Crypto payments/payouts may use:

BTC
USDT

Do not mix:

USD amount
BTC quantity
USDT quantity

inside one ambiguous amount field.

BTC and USDT payment/payout assets must not be persisted as trading-account currency.

9A. Day 6 Trading Numeric Contract

All authoritative Day 6 trading numerics use PostgreSQL numeric(24,8), cross the TypeScript boundary as decimal strings and use Decimal.js when arithmetic is implemented. FLOAT, REAL and DOUBLE are not authoritative trading storage.

Trading-account checks are starting_balance > 0, used_margin_snapshot >= 0, rule_snapshot_version >= 1 and version >= 0. Balance, equity_snapshot, floating_pnl_snapshot and realized_pnl_snapshot remain signed so loss/negative trading state is representable.

Order checks are requested_volume > 0; MARKET requested_price absent; LIMIT/STOP requested_price present and > 0; optional stop_loss/take_profit > 0; version >= 0.

Position checks are initial_volume > 0; open_volume >= 0 and <= initial_volume; entry_price > 0; optional stop_loss/take_profit > 0; version >= 0; CLOSED requires open_volume = 0 and closed_at present.

Execution checks are volume > 0; execution_price > 0; optional base execution price and raw/effective bid/ask > 0; spread_markup_points >= 0. Slippage points, commission, swap, gross realized P&L and net realized P&L remain signed.

10. Financial Amount Model

Recommended explicit fields where cross-asset context exists:

amount
currency
assetQuantity?
asset?
network?
fxRate?
fxRateSource?
fxRateTimestamp?

Only populate conversion fields when an approved conversion policy actually exists.

11. No Implicit Crypto FX

Do not assume:

1 USDT = 1 USD

as a statutory/accounting rule unless Finance approves the treatment.

Operational checkout may price in one asset using provider quote, but accounting valuation remains separate policy.

12. Rounding

Every monetary operation must define:

internal precision
display precision
provider precision
rounding mode

Do not let frontend formatting determine settlement amount.

13. Rounding Authority

Recommended:

domain/provider-specific decimal calculation
→ final settlement amount
→ persist exact decimal

14. No Float Equality

Never use:

amount === 0.1 + 0.2

for financial validation.

15. Financial Transaction

A logical financial operation should have a durable transaction record.

Recommended concept:

FinancialTransaction

16. FinancialTransaction Fields

Conceptual:

id
transactionType
sourceType
sourceId
status
idempotencyKey
occurredAt
postedAt
actorType
actorId?
correlationId
metadata
createdAt

17. Transaction vs Entry

One financial transaction may produce one or more ledger entries.

Example:

Scaling qualifying cycle
→ remove qualifying gross
→ allocate trader share
→ allocate firm share
→ remove overshoot
→ record network fee later

18. Transaction Atomicity

All ledger entries belonging to one committed internal settlement should post atomically with the related business state where practical.

19. Entry Immutability

Committed ledger entry must not be:

updated
deleted
retyped
re-pointed to another source

under ordinary application behavior.

20. Ledger Entry Fields

Baseline:

LedgerEntryId
FinancialTransactionId
AccountScope
AccountId
EntryType
Direction
Amount
Currency
SourceType
SourceId
IdempotencyKey
CreatedAt
Metadata

Recommended additions:

EffectiveAt
BalanceBefore?
BalanceAfter?
CorrectionOfEntryId?
RuleVersion?
ActorType?
ActorId?

21. Direction

Canonical:

CREDIT
DEBIT

22. Positive Amount Convention

Recommended:

Amount > 0
Direction describes sign

Avoid negative amount plus DEBIT/CREDIT ambiguity.

23. Account Scope

A ledger entry must identify what financial scope it affects.

Recommended scopes:

TRADING_ACCOUNT
PLATFORM_REVENUE_TRACKING
AFFILIATE_ACCOUNT
PAYOUT_ACCOUNT
COMPETITION_PRIZE
PROVIDER_FEE
REFUND

Only introduce scopes actually required by implementation.

24. TradingAccount Ledger Scope

Used for settled trading-capital changes:

realized P&L
admin adjustment
payout debit
payout forfeiture
scaling reset/adjustment

25. Affiliate Financial Scope

Affiliate earned/available commission must not be stored as Funded TradingAccount Balance.

Use separate affiliate financial scope/projection.

26. Competition Prize Scope

Competition cash reward is a real reward obligation/payout source.

It is not competition simulated trading Balance.

27. Entry Type Registry

Entry types must be centrally defined and documented.

No free-form string typed by Admin.

28. Baseline Entry Types

Existing baseline types:

CHALLENGE_PURCHASE
CHALLENGE_RESET
FUNDED_RESET
TRADE_REALIZED_PNL
ADMIN_BALANCE_ADJUSTMENT
PAYOUT_DEBIT
PAYOUT_FORFEITURE
PAYOUT_FEE
AFFILIATE_COMMISSION
AFFILIATE_PAYOUT
REFUND
SCALING_ADJUSTMENT

29. Recommended Narrower Scaling Types

To improve evidence, prefer explicit types over one overloaded SCALING_ADJUSTMENT where implementation supports them:

SCALING_QUALIFYING_PROFIT_REMOVAL
SCALING_TRADER_SHARE
SCALING_FIRM_SHARE
SCALING_OVERSHOOT_RESET
SCALING_CORRECTION

If these replace the old generic type, update contracts/docs consistently.

30. Recommended Correction Types

LEDGER_REVERSAL
LEDGER_CORRECTION
TRADE_CORRECTION
ADMIN_ADJUSTMENT_REVERSAL
AFFILIATE_COMMISSION_REVERSAL
REFUND_REVERSAL

Only add narrowly defined types with documented meaning.

31. Recommended Competition Types

COMPETITION_PRIZE_AWARD
COMPETITION_PRIZE_PAYOUT

The exact internal accounting direction depends on scope.

32. No Generic OTHER

Avoid broad:

OTHER
MISC
MANUAL

financial entry types.

If a real case exists, define it.

33. Source Type

Each entry points to a business source such as:

TRADE_EXECUTION
CHALLENGE_ORDER
RESET_ORDER
ADMIN_ADJUSTMENT
PAYOUT
SCALING_CYCLE
AFFILIATE_ATTRIBUTION
AFFILIATE_PAYOUT
REFUND
COMPETITION_PRIZE_AWARD
CORRECTION

34. Source ID

Must reference stable durable entity/operation.

Do not use only human-readable description.

35. Idempotency Key

Financial source action has a stable key.

Duplicate processing must not create duplicate entries.

36. Entry Uniqueness

Recommended database uniqueness can include:

sourceType
sourceId
entryType
logicalLeg

or a deterministic entry idempotency key.

Exact index design belongs in Database Design.

37. Financial Operation Identity

One operation such as:

Payout PAID

must have one durable financial transaction identity.

38. Same Key Same Payload

Retry:

same key
same operation

returns/reuses same financial result.

39. Same Key Different Payload

Reject as:

IDEMPOTENCY_CONFLICT

Do not mutate original financial result.

40. Transaction Status

Recommended:

PENDING
POSTED
REVERSED
FAILED

Only if needed.

A POSTED transaction's entries are immutable.

41. Avoid Half-Posted Transactions

Do not persist:

entry 1

then fail before:

entry 2

for one logical internal settlement.

Use DB transaction.

42. Trading Balance

Trading-account Balance derives from settled financial effects.

Primary sources include:

initialization
realized trade P&L
commissions/swap at their canonical settlement points
admin balance adjustments
payout debits
forfeitures
scaling adjustments
trade corrections

43. Starting Balance

Account initialization should be a traceable domain event.

Whether initial simulated capital appears as a formal ledger entry is an implementation/accounting choice.

If Balance reconstruction requires it, use an explicit initial-balance entry.

44. Recommended Initial Balance Entry

Possible:

TRADING_ACCOUNT_OPENING_BALANCE

for deterministic reconstruction.

This is recommended engineering design, not a confirmed accounting revenue event.

45. Floating P&L

No durable ledger entry per tick.

Engine maintains it in memory.

46. Realized Trade P&L

On close/partial close:

calculate authoritative realized net P&L
append TRADE_REALIZED_PNL
update Balance
retain execution source

47. Realized P&L Net Basis

Trade settlement must reflect the canonical net P&L formula from Trading Engine.

Do not independently recalculate with a different formula in Ledger service.

48. Partial Close

Each partial close produces its own settled realized effect or a deterministic aggregate linked to execution.

Do not wait until position is fully closed if Balance is supposed to change on partial realization.

49. Full Close

Final execution settles remaining realized P&L.

50. Commission

Commission timing depends on provider/trading configuration.

Ledger must record the canonical settled effect exactly once.

Do not assume always open, always close, or round-turn unless Trading/Provider docs define it.

51. Swap

Swap uses explicit immutable financial event types:
- `SWAP_CHARGE` (debits balance for financing cost)
- `SWAP_CREDIT` (credits balance for positive carry)

Rules:
- Directly modifies Account Balance.
- Contributes to net realized trading P&L.
- Appears in trade settlement, account reconciliation, and dispute evidence.
- Never silently overwrite balance.

52. Trading Costs

Represented via explicit immutable entries:
- `COMMISSION_CHARGE`
- `SWAP_CHARGE` / `SWAP_CREDIT`
- `TRADE_REALIZED_PNL`

The chosen approach must be consistent and reconcile exactly.

53. Trade P&L Source Evidence

Ledger entry should reference:

position
execution(s)
symbol
realized gross P&L
commission
swap
net P&L

or immutable source data enabling reconstruction.

54. No Ledger Calculation from Browser

Browser-supplied P&L is ignored as authority.

55. Trade Correction

Verified technical trade correction must not edit original trade ledger entry.

Use explicit correction/compensation.

56. Trade Correction Example

Original:

TRADE_REALIZED_PNL CREDIT 500

Correct result should have been:

450

Correction:

TRADE_CORRECTION DEBIT 50

linked to original entry/execution.

57. Challenge Purchase

Challenge purchase must remain traceable to:

ChallengeOrder
Payment
coupon/affiliate attribution
final paid amount

58. Purchase Financial Meaning

The operational ledger may record:

CHALLENGE_PURCHASE

but exact statutory revenue-recognition timing remains TBD.

Do not label it recognized revenue in accounting reports unless Finance approves.

59. $0 Coupon Challenge

A free order still has:

order
coupon redemption
Challenge creation
source/audit

60. $0 Monetary Ledger

A zero-amount financial entry may be omitted if traceability exists through order/redemption records.

Do not create fake $0 blockchain payment.

61. Challenge Reset

Paid reset has explicit:

ChallengeReset
ResetOrder
Payment

source chain.

62. Funded Reset

Paid NON_SCALING funded reset has explicit source.

Do not overwrite old failed funded lifecycle.

63. Reset Revenue

Reset payment may be included in operational revenue reporting.

Statutory recognition timing remains Finance/accounting TBD.

64. Admin Balance Adjustment

Canonical type:

ADMIN_BALANCE_ADJUSTMENT

65. Admin Adjustment Required Fields

direction
amount
balanceBefore
balanceAfter
reason
SUPER_ADMIN
source/reference
timestamp
idempotency
audit

66. No Direct Balance Setter

Admin API must not expose:

setBalance(123456)

67. Credit Adjustment

CREDIT amount

increases settled Balance.

68. Debit Adjustment

DEBIT amount

reduces settled Balance.

69. Adjustment and Risk

After Balance adjustment:

Equity recalculated
risk reevaluated

70. Funded DD Reference

Admin Balance adjustment does not move funded static DD reference.

71. Challenge Daily Reference

Already-captured challenge DailyReference is not retroactively rewritten by Admin adjustment.

72. Adjustment and Highest Balance

Unusual Challenge adjustment interaction with HighestBalance remains an explicit unresolved business-policy edge if specialized docs do not define it.

Do not guess.

73. Adjustment Audit

Ledger and Admin audit both reference same operation.

74. Adjustment Reversal

If adjustment was erroneous:

append compensating opposite entry

Do not delete original.

75. Payout Categories

Financial payout sources are distinct:

FUNDED_NON_SCALING
FUNDED_SCALING
AFFILIATE
COMPETITION_PRIZE

76. Payout Rail vs Ledger Source

Shared crypto provider rail does not mean shared financial eligibility/source.

Each payout type links to its own source.

77. Non-Scaling Payout Baseline

Canonical:

Original Funded Starting Balance

The baseline remains fixed after normal payouts.

78. Payoutable Profit

Only settled eligible profit above baseline can be paid.

Floating profit is not payoutable.

79. Payout Reservation Problem

The system must avoid:

double spending payoutable profit

between request/approval/provider send.

80. Reservation Model

The existing baseline recommends:

reserve/lock approved amount
→ commit one final debit at a clearly defined point

Exact reservation model must be consistent.

81. Durable Reservation Capacity

The current foundation persists payout reservation capacity on:

`payout_requests.reserved_gross_amount`

There is no separate `payout_reservations` table. Reservation is not a settled ledger debit, and
the exact timing remains intentionally unresolved. Future payout-domain implementation must first
decide whether reservation is established at REQUESTED, APPROVED, or another canonically locked
point, then update `reserved_gross_amount` transactionally at that selected point.

82. Reservation Is Not Ledger Debit

Unless the final design explicitly models encumbrances in ledger, a reservation should not reduce settled Balance twice.

83. Available Payoutable Amount

Conceptually:

Eligible Settled Profit
-
Active Reserved Payout Amount
=
Available Payoutable Amount

84. Request-Time Reservation

Possible model:

REQUESTED
→ reserve requested amount

This prevents parallel withdrawals but may over-reserve before Admin reduction.

85. Approval-Time Reservation

Alternative:

REQUESTED no balance reservation
→ APPROVED reserve approved amount

Requires account trading lock/other controls to keep eligibility stable.

86. Exact Reservation Timing

Must be synchronized with Funded/Payout state semantics.

If not already locked, implement one coherent model and document it before coding.

87. No Double Debit

Forbidden sequence:

APPROVED → debit Balance
PAID → debit Balance again

88. Final Payout Debit Timing

The canonical single debit point must be explicitly chosen.

Recommended operational approach:

reserve while pending
→ final settled debit once provider transfer is committed/final enough

But if Finance/Payments doc chooses another exact point, that wins.

89. Provider Failure After Reservation

If payout is rejected/cancelled before real send:

release reservation

with no settled debit unless forfeiture applies.

90. Provider Unknown State

If transfer may have been sent:

keep reservation/processing lock
reconcile provider

Do not release and allow a second withdrawal blindly.

91. Payout Debit

Canonical type:

PAYOUT_DEBIT

for actual settled reduction due to approved payout.

92. Payout Debit Amount

Must equal the canonical amount removed from Trader trading/financial source.

Network fee is separate.

93. Reduced Payout

Example:

requested 1000
approved 800
forfeited 200

Financial effects:

PAYOUT_DEBIT       800
PAYOUT_FORFEITURE  200

subject to the chosen debit posting time.

94. Payout Forfeiture

Canonical:

PAYOUT_FORFEITURE

removes value from payoutable/trading balance according to business rule.

95. Forfeiture Is Not Firm Payout

Do not label forfeited amount as Trader payout.

96. Forfeiture Cannot Be Requested Later

Once posted validly, forfeited profit is removed according to Business Rules.

97. Rejected Payout KEEP

No forfeiture effect.

Reserved amount is released.

Profit remains available if still eligible.

98. Rejected Payout FORFEIT

Post explicit:

PAYOUT_FORFEITURE

for authorized amount.

99. Partial Forfeit

Only if payout domain explicitly supports it.

Do not invent it.

100. Forfeiture Can Affect Risk

After debit/forfeiture settlement:

Balance changes
Equity changes
risk reevaluates

A Funded static DD breach may result.

101. Payout Network Fee

Firm pays network/provider fee.

Canonical type:

PAYOUT_FEE

or narrower provider-fee type.

102. Network Fee Separate from Trader Amount

Trader approved payout must not be reduced by network fee.

103. Fee Scope

Fee should be recorded in a company/provider-cost scope, not as a Trader trading-balance debit unless accounting design explicitly says otherwise.

104. Fee Unknown at Send

Provider may report exact fee later.

Do not fabricate it.

105. Fee Reconciliation

When actual fee becomes available:

append/complete provider-fee financial effect

according to immutable transaction design.

106. Scaling Financial Model

Scaling uses:

Current Approved Baseline
Target Equity = Baseline × 1.02

107. Scaling Trigger vs Ledger

Target trigger is based on live Equity.

Ledger does not post target reach merely because Equity crossed.

108. Scaling Forced Settlement

After target claim:

lock trading
cancel pending
market-close positions
settle all resulting trade P&L/costs

Only settled effects can then be represented in ledger.

109. Scaling Qualifying Gross

Canonical gross:

2% of current approved baseline

110. Scaling Pre-Final Split

Trader 50%
Firm   50%

111. Scaling Final-Level Split

Trader 90%
Firm   10%

112. Scaling Financial Objective

After a completed qualifying cycle, the trading-account baseline is restored according to the locked scaling model.

Every removal must be explicit.

113. Scaling Qualifying Profit Removal

Recommended explicit entry:

SCALING_QUALIFYING_PROFIT_REMOVAL

for the exact 2% gross removed from trading Balance.

114. Trader Scaling Share

Recommended:

SCALING_TRADER_SHARE

in payout/financial source projection.

115. Firm Scaling Share

Recommended:

SCALING_FIRM_SHARE

for operational firm-share reporting.

This is not automatically statutory recognized revenue.

116. Scaling Overshoot

If settled cycle result is above:

baseline + exact 2%

the extra amount is removed explicitly.

117. Overshoot Type

Canonical recommended type:

SCALING_OVERSHOOT_RESET

118. Overshoot Is Not Trader Payout

Do not classify overshoot reset as:

PAYOUT_DEBIT

or Trader share.

119. Overshoot Example

Baseline                  100,000
Settled Balance           102,600
Qualifying Gross            2,000
Overshoot                     600

Financial result:

remove qualifying gross   2,000
remove overshoot            600
final baseline           100,000

Every removal has explicit source cycle.

120. Scaling Cycle Identity

All scaling financial entries link to:

FundedAccount
ScalingGeneration
ScalingLevel
ScalingCycle
TargetOperation
QualifyingPayout

where applicable.

121. Scaling Entry Idempotency

One cycle must not post:

qualifying removal twice
firm share twice
overshoot twice
Trader share twice

122. Scaling PAID Counter

Only qualifying payout reaching:

PAID

increments the 0/2 counter.

Ledger posting and scaling state transition must remain consistent.

123. Scaling Counter Reconciliation

Detect:

PAID payout but counter not incremented
counter incremented without PAID
duplicate increment

124. Scaling Shortfall — Unresolved

Locked rules say:

trigger when live Equity >= baseline ×1.02
force-close positions
settle
qualifying gross = exact 2% baseline

But current product docs do not fully define what to do if execution costs cause:

settled Balance < baseline + exact 2%

125. Scaling Shortfall Example

Baseline            100,000
Trigger Equity      102,010
Settled Balance     101,970
Exact 2% Gross        2,000
Settled Profit        1,970
Shortfall                30

126. Do Not Invent Shortfall Treatment

Forbidden until Product resolves:

synthetic $30 credit
firm top-up
smaller qualifying gross
negative overshoot
automatic next-cycle continuation
silent Balance overwrite

127. Scaling Shortfall Ledger Rule

The ledger must not create money to force mathematical completion.

Stop implementation and resolve authoritative Product/Business rule.

128. Scaling Baseline Change

Approved scaling review:

NewBaseline = CurrentBaseline × 2

This is an account/risk configuration transition.

It is not necessarily a cash/ledger entry by itself.

129. Simulated Capital Increase

Doubling simulated funded account size does not imply company cash deposit of the same amount.

Do not record a real-cash asset merely because simulated TradingAccount baseline doubled.

130. Affiliate Commission

Canonical type:

AFFILIATE_COMMISSION

131. Commission Recognition Trigger

Business entitlement becomes earned when:

Payment CONFIRMED
AND
Challenge CREATED

132. Commission Snapshot

Store:

affiliate
purchase
code
tier
override if any
rate
basis amount
commission amount
earnedAt

133. Commission Basis

Use actual final paid Challenge amount.

134. Affiliate Tier Change

Future tier changes do not rewrite historical commission.

Historical rate is snapshotted.

135. Affiliate Override Change

Does not retroactively rewrite old earned commission unless explicit correction.

136. Commission Projection

Maintain:

earned
reversed
paid
available

as derived/transaction-backed values.

137. Available Affiliate Commission

Conceptually:

Earned
- Reversals
- Paid/Reserved Payouts
=
Available

138. Affiliate Refund Reversal

Refund of attributed Challenge:

append AFFILIATE_COMMISSION_REVERSAL

or compensating opposite effect.

Do not delete original commission.

139. Negative Affiliate Availability

If refund occurs after commission payout and platform policy allows a negative affiliate balance:

explicit negative/recovery model required

Current policy is not fully defined.

Do not invent debt collection.

140. Affiliate Payout

Canonical:

AFFILIATE_PAYOUT

manual SUPER_ADMIN controlled.

141. Affiliate Payout Does Not Touch Funded Balance

Separate scope.

142. Affiliate Payout Reservation

Use a separate reservation/availability mechanism if one-active payout or pending payout reserves commission.

Do not double spend affiliate commission.

143. Affiliate Payout Fee

If firm pays network fee, record separately.

Do not reduce affiliate approved amount unless Business Rules change.

144. Challenge Refund

Canonical:

REFUND

linked to:

Payment
ChallengeOrder
Challenge
Affiliate commission chain if attributed

145. Refund Does Not Delete Purchase

Original purchase remains historical.

146. Refund Amount

Cannot exceed authorized refundable amount.

147. Refund Financial Chain

Example:

CHALLENGE_PURCHASE
→ AFFILIATE_COMMISSION
→ REFUND
→ AFFILIATE_COMMISSION_REVERSAL

All linked to source chain.

148. Refund Provider Fee

If refund incurs provider/network cost, record separately if available.

Do not hide it inside refund amount.

149. Overpayment/Underpayment

MISMATCH_REVIEW is a payment operational state.

Do not automatically create:

revenue
refund
credit

until Admin resolution is explicit.

150. Overpayment Held Value

Exact accounting treatment of unmatched incoming amount is Finance/Payment-policy dependent.

Do not classify it as recognized revenue automatically.

151. Competition Cash Prize

Competition account Balance is simulated.

Cash prize is a separate real reward obligation.

152. Prize Award

Final competition ranking may create:

PrizeAward

153. Prize Award Ledger/Financial Record

Recommended operational type:

COMPETITION_PRIZE_AWARD

for obligation/projection.

Whether this is a ledger entry or dedicated reward record depends on final accounting design.

154. Prize Payout

When real crypto payout is made:

COMPETITION_PRIZE_PAYOUT

or generic payout with:

type = COMPETITION_PRIZE

155. Test Participants

TEST
DEMO
SIMULATION

must never create real prize financial obligation.

156. Competition Prize Fee

Firm-paid provider/network fee recorded separately.

157. Certificates

Certificate creation has no financial effect by itself.

158. Coupons

Coupon discount is order/pricing evidence.

A discount is not automatically a ledger debit.

159. Coupon Reporting

Operational reporting may calculate:

Base Price
- Discount
= Final Paid Amount

160. Coupon $0

No fake revenue/payment.

161. Provider Payment Asset Quantity

Incoming crypto record keeps:

asset quantity
asset
network
provider reference

separate from USD product amount.

162. Provider Payout Asset Quantity

Outgoing provider transfer may have:

requested USD-equivalent obligation
actual BTC/USDT quantity
network fee quantity

Do not collapse without approved conversion model.

163. FX Rate Evidence

If provider performs conversion, preserve:

quoted rate
source/provider
timestamp
asset quantity
fiat amount

when available.

164. FX Accounting Policy

Exact crypto FX gain/loss treatment is TBD.

165. Transactional Outbox

Critical financial transaction should commit:

financial state
+
outbox event

atomically where asynchronous side effects follow.

166. Example — Payout PAID

BEGIN
→ lock Payout
→ verify provider finality
→ post final payout financial effects once
→ mark PAID
→ update scaling counter if applicable
→ outbox certificate/notification
→ COMMIT

167. Notification Failure

Does not roll back posted financial transaction.

168. Certificate Failure

Does not roll back payout.

169. Provider Uncertainty

Provider state may be:

UNKNOWN
PENDING

while ledger posting waits for safe finality.

170. No Blind Double Send

If outbound transfer outcome uncertain:

reconcile provider

before retry.

171. Payout Reservation During Unknown

Keep funds reserved/locked until safe resolution.

172. Provider Finality vs Ledger Posting

Exact point that an outbound provider transfer becomes safe to post as final payout debit must be defined by PayoutProvider normalization.

173. Incoming Confirmation vs Revenue

Payment CONFIRMED enables Challenge fulfillment.

It does not by itself define statutory revenue-recognition policy.

174. Real Cash Event Record

Provider operations should store:

provider
providerTransferId
asset
network
quantity
fee
status
timestamps

175. Provider Event Idempotency

Duplicate webhook cannot duplicate ledger effect.

176. Financial Transaction vs Webhook

Do not make one ledger transaction per provider webhook.

Multiple webhook updates may belong to one logical financial operation.

177. Financial Event Ordering

Durable source state controls posting.

Do not rely on webhook arrival order.

178. Late Provider Event

A stale earlier state arriving after final state must not reverse ledger unless explicit reversal/refund event exists.

179. Financial Corrections

Never UPDATE committed ledger amount/type to fix history.

180. Compensating Entry

Correction includes:

correction reason
original entry reference
actor
timestamp
source operation

181. Reversal

A reversal neutralizes an original effect.

It does not erase it.

182. Corrected Entry Chain

Recommended:

Original Entry
→ Reversal / Correction
→ Corrected Financial Transaction

183. Correction Metadata

Store:

correctionType
originalEntryId
originalTransactionId
reason
evidenceReference
approvedBy
createdAt

184. Admin Correction

Requires:

SUPER_ADMIN
explicit named workflow
reason
confirmation
fresh re-auth where critical
audit

185. No Generic Ledger Editor

Admin cannot directly:

edit amount
change direction
change source
delete entry

186. System Correction

Automated reconciliation repair may post a correction only when a formally defined deterministic repair rule exists.

Otherwise:

open incident
require Admin decision

187. Reconciliation Principle

For every financial scope:

Opening
+ Credits
- Debits
=
Expected

Compare with stored projection.

188. Trading Balance Reconciliation

Compare:

opening balance
trade P&L
admin adjustments
payout effects
forfeitures
scaling adjustments
corrections

against stored Balance.

189. Payout Reconciliation

Compare:

Payout state
reservation
ledger debit
provider transfer
provider fee
certificate
scaling counter

190. Affiliate Reconciliation

Compare:

attributed purchases
earned commissions
refund reversals
affiliate payouts
available commission

191. Refund Reconciliation

Compare:

original payment
provider refund
REFUND effect
affiliate reversal
challenge/account handling

192. Competition Prize Reconciliation

Compare:

final prize award
participant type
payout
provider transfer
ledger/financial record
certificate if applicable

193. Reconciliation Mismatch

Mismatch creates:

reconciliation issue / incident

No silent correction.

194. Reconciliation Issue Fields

Recommended:

id
scopeType
scopeId
expected
actual
difference
detectedAt
severity
status
sourceReferences
resolution
resolvedAt
resolvedBy

195. Reconciliation States

Recommended:

OPEN
INVESTIGATING
RESOLVED
FALSE_POSITIVE

196. Reconciliation Severity

Possible:

LOW
MEDIUM
HIGH
CRITICAL

Potential duplicate real-money payout is CRITICAL.

197. Auto-Rebuild Projection

If ledger is correct and only cached/stored projection is wrong:

rebuild projection

from immutable source.

198. Do Not "Fix" Ledger to Match Projection

Ledger/source is authority.

Projection mismatch does not justify changing ledger.

199. Balance Checksum

Optional:

lastLedgerEntryId / sequence
ledgerVersion

on balance projection helps detect drift.

200. Ledger Sequence

Per financial scope, a monotonic sequence may improve deterministic reconstruction.

201. Sequence Atomicity

Sequence allocated transactionally.

Never:

MAX(sequence)+1

202. Entry Ordering

Use:

scope sequence

for reconstruction rather than timestamp alone.

203. Timestamp

Timestamps remain important evidence but simultaneous entries can share timestamp.

204. Effective Time

EffectiveAt may represent business-effective settlement time.

CreatedAt represents persistence time.

Use only if semantics are clearly defined.

205. Historical Backfill

If migration imports historical V1/V2 data, backfill must preserve:

source
original timestamps
migration marker
reconciliation

Do not fabricate original ledger events without evidence.

206. V1 Isolation

PropFirm V2 must not automatically import/reuse V1 financial state unless explicitly approved migration work is requested.

207. Database Transaction Boundaries

Critical financial use cases use PostgreSQL transactions.

208. Row Locks

Use row locks/advisory concurrency as appropriate around:

payout
affiliate available commission
balance adjustment
refund
scaling cycle
financial transaction idempotency

209. Redis Lock Is Not Enough

Redis alone cannot protect durable financial invariant.

210. Deadlock Handling

Use consistent lock ordering and bounded transaction retry.

211. Lock Ordering

Recommended consistent order:

business aggregate
→ financial source
→ financial transaction
→ ledger/projection

Exact DB design may refine this.

212. Long Provider Calls

Never hold a database transaction open while waiting for blockchain/provider network call.

213. Outgoing Transfer Pattern

DB transaction creates durable provider operation
→ COMMIT
→ worker calls provider
→ next DB transaction records normalized result

214. Incoming Webhook Pattern

verify webhook
→ dedupe
→ normalize
→ DB transaction
→ update source
→ post financial effect if transition requires
→ outbox

215. Financial Transaction Isolation

Use sufficient isolation/locking to prevent:

double payout
double refund
double commission
double scaling adjustment

216. Balance Projection

Recommended:

trading_accounts.balance

remains a fast projection used by Engine/API.

217. Balance Update Same Transaction

When a trading-account ledger effect posts:

append entry
+
update Balance

in the same DB transaction where PostgreSQL owns settlement.

218. Engine Settlement

Trading Engine may calculate settlement hot path but durable close transaction must commit execution + ledger/balance coherently.

218A. Day 6 Execution Evidence Immutability

trade_executions is append-only. Normal application behavior must never update or delete historical executions; corrections create new records.

Day 6 adds no PostgreSQL immutability trigger or privilege/grant model. Physical enforcement is deferred until dedicated migration/runtime database roles are introduced, while persistence/API surfaces must expose no execution update/delete operation.

provider and provider_reference remain nullable. Day 6 adds no provider-reference uniqueness because no concrete trading-provider guarantee is selected; a future guarantee requires a new migration.

219. Engine Failure After Calculation

If DB transaction fails:

do not treat financial settlement as durable

retry/reconcile idempotently.

220. Engine Failure After Commit

On restart:

read durable execution/ledger

do not post again.

221. Partial Close Concurrency

Two close commands cannot realize the same position quantity twice.

Ledger relies on execution/position locking/idempotency.

222. Commission Idempotency

Commission effect cannot post twice for one execution leg.

223. Swap Idempotency

Swap accrual/settlement must have a stable period/source key.

224. Broker-Day Aggregates

Consistency daily P&L aggregates are derived from realized trade facts.

They are not separate money.

`challenge_daily_profit.realized_net_pnl` contains only realized trading P&L after applicable trading costs. It excludes non-trading balance mutations, including deposits, credits, refunds, reset funding and manual balance adjustments. Executions and later ledger/account-adjustment records remain the authoritative evidence. Future explicit execution corrections may rebuild the projection; Day 7 does not decide unrelated ledger-correction behavior.

225. Scalping Aggregate

Scalping realized profit aggregate is analytical/risk projection.

It must reconcile to realized trade facts but is not a separate ledger balance.

226. Risk Floors

Daily floor/trailing/static DD references are risk state.

They are not ledger entries.

227. Challenge Target

Profit target is business/risk calculation.

Not a financial obligation entry.

228. Scaling Target

Live Equity target is risk/business state.

Not a ledger entry until settlement creates financial effects.

229. Funded Baseline

Funded baseline is risk/payout reference.

Changing baseline at approved scaling does not itself prove a real-cash movement.

230. Pending Orders

No ledger effect on placement/cancellation unless provider/accounting design introduces a real fee.

231. Open Position

Opening position does not normally create realized P&L ledger entry.

Margin is reserved runtime/accounting state, not settled Balance debit.

232. Margin

Margin is not a ledger debit.

233. Unrealized P&L

Not ledger.

234. Realized P&L

Ledger.

235. Payout Eligibility

Eligibility is derived from:

funded state
baseline
settled Balance
reservations
open/pending
KYC

It is not itself ledger.

236. Financial Read Models

Admin/Trader UI may use projections:

current balance
available payoutable profit
affiliate available commission
total paid payouts
firm scaling share
refund totals
fees

All projections must be reconstructible or clearly analytical.

237. Trader Ledger Exposure

Trader does not need raw internal ledger table.

Expose customer-safe financial history.

238. Trader Financial History

May show:

realized P&L
balance adjustments visible to customer
payout debits
forfeitures
scaling settlements

with appropriate explanations.

239. Internal Entry IDs

Internal IDs need not be shown to Trader.

Use public transaction/reference IDs where helpful.

240. Admin Ledger Page

Recommended:

Ledger Search
Financial Transactions
Trading Account Ledger
Payout Ledger
Affiliate Ledger
Refunds
Scaling Adjustments
Fees
Reconciliation
Corrections

241. Admin Ledger Filters

Useful:

Date
Scope
Entry Type
Direction
Currency
Amount Range
Source Type
Source ID
User
Trading Account
Payout
Provider
Correction
Reconciliation Status

242. Admin Ledger Columns

Time
Entry ID
Transaction ID
Scope
Account
Type
Direction
Amount
Currency
Source
Balance Before
Balance After
Correction
Actor

243. Ledger Drill-Down

Selecting entry should show:

financial transaction
source entity
related entries
balance before/after
provider reference where relevant
audit event
correction chain
reconciliation issues

244. Financial Transaction View

Show all legs together.

245. Payout Financial View

Show:

reservation
approved amount
forfeiture
payout debit
network fee
provider state
certificate

246. Scaling Financial View

Show:

baseline
target
settled Balance
qualifying gross
Trader share
Firm share
overshoot
payout
cycle count

247. Affiliate Financial View

Show:

purchase attribution
rate snapshot
earned
reversal
payout
available balance

248. Refund Financial View

Show:

original payment
refund amount
provider reference
affiliate reversal
Admin reason

249. Reconciliation Dashboard

KPIs:

Open Issues
Critical Issues
Balance Drift
Provider Drift
Payout Drift
Affiliate Drift
Oldest Open
Resolved Today

250. Reconciliation Filters

Scope
Severity
Status
Age
Provider
Amount Difference
Entry Type
User

251. Finance Analytics

Operational Finance dashboard may show:

Gross Challenge Sales
Coupon Discounts
Net Challenge Sales
Challenge Reset Revenue
Funded Reset Revenue
Affiliate Commission Expense
Refunds
Scaling Gross Qualifying Profit
Trader Scaling Share
Firm Scaling Share
Payout Network Fees
Competition Reward Cost
Estimated Provider Costs

These are operational/business metrics.

252. Revenue Label Warning

Do not label a metric:

Recognized Revenue

unless Finance/accounting recognition policy exists.

253. Contribution Metrics

Business Model may calculate:

Net Challenge Revenue
Contribution Margin
LTV

as management analytics.

They are not statutory ledger automatically.

254. Reserve Coverage

Public reserve-coverage formula remains Finance/Legal TBD.

No ledger model should invent:

reserve numerator
eligible payout liability denominator

255. Real Reserve Data

If reserve coverage is later implemented, real custody/bank/wallet balances need their own verified source.

Do not derive reserve solely from simulated trading balances.

256. Double-Entry Accounting

Launch model is not yet a complete general ledger.

257. Future General Ledger

A future full GL may include:

Chart of Accounts
Journal Entries
Debits/Credits across accounts
Trial Balance
Revenue Recognition
Expense Recognition
Assets/Liabilities
Crypto Treasury
Tax
Period Close

258. Do Not Fake Double Entry

Do not create arbitrary "cash/revenue" counterpart accounts just to make current subledger look like an accounting system.

259. Migration to Full GL

If later required:

retain immutable subledger
map each business transaction to GL journal
do not rewrite historical source facts

260. Accounting Policy Version

Future finance policy should be versioned/effective-dated.

261. Tax

TBD.

Do not calculate:

GST
VAT
income tax
withholding

unless legal/accounting requirements define it.

262. Crypto Valuation

TBD.

Do not invent end-of-day crypto valuation.

263. Stablecoin Treatment

TBD.

Do not assume accounting parity solely because asset is USDT.

264. Revenue Recognition

TBD.

Challenge payment collection and Challenge delivery are operational facts.

When revenue is recognized is accounting policy.

265. Refund Accounting

Operational refund effect is explicit.

Statutory revenue reversal treatment is Finance policy.

266. Affiliate Commission Accounting

Operational commission liability/expense tracking is explicit.

Statutory expense recognition is Finance policy.

267. Scaling Firm Share Accounting

Operational firm share is explicit.

Statutory revenue/income classification is TBD.

268. Competition Reward Accounting

Operational reward cost is explicit.

Statutory classification is TBD.

269. Payout Liability Accounting

Exact liability recognition timing is TBD.

Do not infer it from payout status alone for statutory purposes.

270. Data Integrity Invariants

Critical:

posted entry immutable
amount > 0
direction explicit
currency explicit
source exists
idempotency unique
projection reconciles
no duplicate payout debit
no duplicate refund
no duplicate scaling adjustment
no duplicate affiliate commission

271. Balance Invariant

For every TradingAccount:

stored Balance
=
opening
+
ledger credits
-
ledger debits

within the defined entry set.

272. No Orphan Entry

Every entry must link to:

financial transaction
source
account/scope

273. No Orphan Financial Transaction

Every posted transaction has at least one valid financial effect or an explicit zero-effect reason if modeled.

274. Currency Invariant

Do not sum:

USD + BTC

without conversion.

275. Payout Invariant

approvedAmount <= requestedAmount
paidAmount <= approvedAmount

276. Destination Immutability

Ledger/provider operation references the immutable payout destination snapshot.

277. Forfeiture Invariant

Forfeiture amount cannot exceed valid removable amount.

278. Scaling Invariant

One cycle:

one qualifying gross
one overshoot adjustment
one qualifying payout

279. Affiliate Invariant

One attributed fulfilled purchase cannot earn commission twice.

280. Refund Invariant

Refund reversal cannot reverse affiliate commission more than originally earned without an explicit negative-balance policy.

281. Competition Invariant

Non-real participant cannot generate real prize payout.

282. Audit Invariant

Privileged financial mutation must have audit record.

283. Transactional Outbox Invariant

Important side-effect notifications/events are derived from committed state.

284. No Financial Truth in Redis

Redis can cache:

read models
reservation hints
queue state

but durable financial truth is PostgreSQL/provider evidence.

285. No Financial Truth in Frontend

Browser is never source of:

Balance
paid state
commission earned
payout finality
refund finality

286. Backup

Financial ledger tables require robust backups and PITR where available.

287. Restore Testing

Restore must verify:

ledger
financial transactions
balance projections
payouts
provider operations
audit

reconcile.

288. Migration Safety

Financial schema migrations use:

expand
backfill
verify
contract

rather than risky rewrite.

289. Ledger Backfill

Any backfill must be:

idempotent
source-evidence based
reconciled
audited/migration-tagged

290. Financial Retention

Financial ledger retention is long-lived and subject to legal/accounting requirements.

Exact legal duration is TBD.

291. No Cascade Delete

User deletion must not cascade-delete required financial history.

292. Anonymization

Where legally permitted, personal identifiers may be anonymized while ledger source integrity remains.

293. Security — RBAC

Trader:

read own customer-safe financial history

Support:

permission-safe financial context

SUPER_ADMIN:

read operational ledger
perform named financial actions

294. Support Cannot Correct Ledger

Support may investigate/escalate only.

295. Admin Cannot Edit Ledger

SUPER_ADMIN uses explicit correction workflows.

296. Secret Data

Ledger metadata must not store:

password
JWT
refresh secret
wallet private key
provider API secret
TOTP secret

297. Wallet Data

Do not place full payout wallet in generic ledger metadata if payout source record already holds it securely.

Use reference/fingerprint where needed.

298. KYC Data

No KYC documents/PII in ledger metadata.

299. Metadata Size

Ledger metadata must be bounded and schema-controlled.

300. API Financial Read

Recommended Admin endpoints:

GET /admin/ledger
GET /admin/ledger/transactions/:id
GET /admin/ledger/accounts/:accountId
GET /admin/reconciliation

Exact routes follow API Contracts.

301. No Generic Ledger Write API

Forbidden:

POST /admin/ledger-entry
PATCH /admin/ledger/:id
DELETE /admin/ledger/:id

302. Named Write Use Cases

Financial effects arise from:

trade settlement
balance adjustment
payout
refund
scaling cycle
affiliate commission
affiliate payout
competition prize
correction

303. Pagination

Admin ledger uses cursor pagination.

304. Sorting

Recommended:

scopeSequence DESC

or stable:

createdAt DESC, id DESC

305. Export

Financial export may be useful.

If implemented:

permission
filters
field allowlist
audit
large export job

306. Export Is Not GL

CSV export of subledger does not make it statutory accounting.

307. Observability Metrics

Recommended:

ledger_entries_posted_total
financial_transactions_posted_total
financial_idempotency_conflicts_total
financial_reconciliation_issues_open
financial_reconciliation_mismatch_amount
financial_corrections_total
payout_reserved_gross_amount
payout_ledger_post_failures_total
affiliate_ledger_mismatches_total
scaling_ledger_mismatches_total

308. Metric Labels

Low-cardinality:

entryType
scope
currency
transactionType
status
severity

Do not label metrics by:

userId
wallet
payoutId

309. Logging

Structured logs:

financialTransactionId
entryId
scope
sourceType
sourceId
operation
result
correlationId

310. Logging Amounts

Amounts may be logged in restricted operational logs if required, but avoid unnecessary financial/PII exposure.

311. Financial Alerting

Alert on:

balance reconciliation mismatch
duplicate payout suspicion
PAID without ledger debit
ledger debit without valid payout
refund/provider mismatch
affiliate negative inconsistency
scaling counter mismatch
scaling overshoot mismatch
financial posting failure

312. Critical Alert

Possible duplicate real-money payout or refund:

CRITICAL

313. Reconciliation Schedule

Use:

continuous/event-driven checks
+
periodic full reconciliation

where practical.

Exact cadence is operational configuration.

314. End-of-Day Reporting

Operational EOD snapshots may be generated.

Do not equate them to statutory financial close unless Finance defines process.

315. Finance Runbook

Reconciliation incident should support:

identify source
freeze unsafe retries
compare provider
compare ledger
compare projection
determine correct source truth
post explicit correction if authorized
document resolution

316. Testing — Money

Test:

decimal precision
large amounts
small amounts
rounding
currency separation
invalid negative amount
zero rules

317. Testing — Realized P&L

profit
loss
zero
partial close
full close
commission
swap
duplicate execution

318. Testing — Balance Projection

Post known entry sequence and verify exact Balance.

319. Testing — Admin Adjustment

credit
debit
before/after
idempotency
risk re-evaluation
reversal

320. Testing — Payout Reservation

reserve
parallel second payout
release on reject KEEP
forfeit
provider unknown
final debit once

321. Testing — No Double Debit

Explicitly test:

APPROVED
PROCESSING
PAID
duplicate PAID

only one debit.

322. Testing — Payout Reduction

requested 1000
approved 800
forfeiture 200

reconciles.

323. Testing — Rejected KEEP

No financial debit/forfeiture after reservation release.

324. Testing — Rejected FORFEIT

Exactly one forfeiture.

325. Testing — Network Fee

Trader payout amount unchanged.

Fee separate.

326. Testing — Scaling

exact +2%
overshoot
pre-final 50/50
final 90/10
duplicate target claim
duplicate PAID
counter

327. Testing — Scaling Overshoot

Verify explicit:

SCALING_OVERSHOOT_RESET

not silent Balance set.

328. Testing — Scaling Shortfall

Create explicit unresolved test case:

Equity crosses +2%
forced close settles below +2%

Do not assert an invented financial result until Product decision exists.

329. Testing — Affiliate

earned commission
tier snapshot
override snapshot
refund reversal
payout
duplicate payment fulfillment

330. Testing — Affiliate Refund After Payout

Mark as policy-dependent if negative availability/recovery is unresolved.

331. Testing — Refund

full refund
duplicate webhook
provider unknown
affiliate reversal

332. Testing — Competition Prize

REAL winner payout
TEST participant blocked
duplicate prize fulfillment
network fee

333. Testing — Corrections

original entry preserved
reversal/compensation
reason
actor
audit
reconciliation fixed

334. Testing — Idempotency

For every financial source:

same key same payload
same key different payload
parallel duplicate
retry after crash

335. Testing — Concurrency

two payout requests
two refund workers
two scaling claims
two affiliate fulfillment workers
balance adjustment double click

336. Testing — Crash Before Commit

No partial financial effect.

337. Testing — Crash After Commit

Retry finds existing transaction and does not duplicate.

338. Testing — Provider Timeout

No blind second payout/refund.

339. Testing — Reconciliation

Deliberately corrupt:

stored Balance
payout projection
affiliate available amount
scaling counter

and verify detection.

340. Testing — Immutable Ledger

Attempt:

UPDATE
DELETE

through application must fail/not exist.

341. Testing — RBAC

Trader ledger write denied
Support correction denied
SUPER_ADMIN named adjustment allowed
generic Admin ledger edit absent

342. Testing — Restore

Restore DB backup and run financial reconciliation.

343. Acceptance Criteria — Core Ledger

Complete when:

all posted entries are immutable;

decimal-safe money is used;

each entry has source/idempotency;

Balance can be reconstructed;

floating P&L is not posted per tick;

no generic ledger editor exists.

344. Acceptance Criteria — Trading

Complete when:

realized trade P&L posts once;

partial closes settle correctly;

commission/swap settle consistently;

execution source is traceable;

Balance updates atomically.

345. Acceptance Criteria — Payout

Complete when:

payout reservation prevents double spending;

exactly one final debit occurs;

reductions create explicit forfeiture;

KEEP releases reservation;

FORFEIT posts explicit effect;

network fee is separate;

provider unknown state cannot cause blind resend.

346. Acceptance Criteria — Scaling

Complete when:

live Equity trigger is not itself a ledger post;

forced-close settlement posts trade effects;

exact 2% qualifying gross is explicit;

Trader/Firm split is explicit;

overshoot is explicit;

PAID counter reconciles;

unresolved shortfall is not fabricated.

347. Acceptance Criteria — Affiliate

Complete when:

commission earned only after confirmed payment + Challenge creation;

rate is snapshotted;

refund reversal is compensating;

affiliate payout is separate from Funded;

available commission reconciles.

348. Acceptance Criteria — Competition

Complete when:

competition trading Balance remains simulated;

real PrizeAward is separate;

non-real participants cannot generate real payout;

prize payout/provider fee are traceable.

349. Acceptance Criteria — Refund

Complete when:

refund preserves original payment;

provider refund is idempotent;

ledger effect posts once;

affiliate reversal links to same source chain;

mismatch cannot silently auto-refund.

350. Acceptance Criteria — Correction

Complete when:

original entry never changes;

correction is explicit;

actor/reason/evidence are stored;

balance projection reconciles afterward.

351. Acceptance Criteria — Reconciliation

Complete when:

TradingAccount Balance reconciles;

payout/provider/ledger reconciles;

affiliate commission reconciles;

scaling financial state reconciles;

refund reconciles;

mismatches become incidents, not silent edits.

352. Acceptance Criteria — Security

Complete when:

no role can raw-edit ledger;

Support cannot perform financial mutations;

Admin uses named workflows;

provider secrets are absent;

KYC/PII is absent from metadata;

critical financial actions are audited/re-authenticated as required.

353. Explicit Non-Goals at Launch

Do not introduce without Finance/Product approval:

full statutory general ledger
chart of accounts
tax engine
GST/VAT engine
crypto treasury accounting
automatic FX gain/loss accounting
reserve-accounting model
double-entry journal generation
period close
balance sheet
income statement
cash-flow statement

354. Explicit Deferred Accounting Decisions

Preserved from the original baseline:

full double-entry chart of accounts
exact recognition timing for firm revenue
tax accounting
crypto FX valuation
realized fee/swap accounting details
reserve accounting definition

355. Additional Explicit TBDs

Also unresolved unless another authoritative doc finalizes them:

exact request-versus-approval timing for setting/releasing `payout_requests.reserved_gross_amount`;
the durable field exists in Day 13, but reservation is not a settled ledger debit
affiliate negative-balance treatment after refund of already-paid commission
accounting treatment of incoming overpayment held in mismatch review
statutory treatment of scaling firm share
competition-prize expense recognition timing
crypto provider-fee valuation
financial retention duration
scaling Equity-trigger settlement shortfall

356. AI / Codex Rule — No Balance Rewrite

Never solve a financial problem with:

UPDATE balance = desiredValue

unless the operation is a projection rebuild from authoritative immutable entries.

357. AI / Codex Rule — No Invented Counterparties

Do not invent:

cash account
revenue account
liability account
tax account

for a fake double-entry system.

358. AI / Codex Rule — No Silent Correction

Never edit/delete original financial history.

Use compensating transaction.

359. AI / Codex Rule — No Duplicate Settlement

Every source action must be idempotent.

360. AI / Codex Rule — Provider Uncertainty

If external transfer may have succeeded:

freeze duplicate send
reconcile provider

361. AI / Codex Rule — Currency Separation

Never sum USD/BTC/USDT without an explicit approved conversion.

362. AI / Codex Rule — Scaling Shortfall

Do not create synthetic money if forced close settles below exact +2%.

Escalate the unresolved business rule.

363. Final Financial Principle

The safe internal financial path is:

Authoritative Business Event
→ Durable FinancialTransaction
→ Immutable Ledger Entries
→ Atomic Balance/Projection Update
→ Outbox
→ Reconciliation

The safe external-money path is:

Durable Provider Operation
→ External Provider
→ Provider Evidence
→ Idempotent Financial Settlement
→ Reconciliation

Never:

frontend amount
→ direct balance update

Never:

provider timeout
→ blindly send again

Never:

wrong ledger amount
→ edit history

PropFirm V2 must preserve:

traceability
immutability
decimal safety
idempotency
reconciliation
separation of simulated capital from real cash

And until Finance/Accounting approves the deferred policies, this document remains an operational immutable financial-effects ledger, not a full statutory general ledger.
