27 — Ledger & Financial Model

1. Principle

The ledger records immutable financial effects.

Account balance must never change without traceable source.

2. Money

Use:

Decimal.js,

PostgreSQL NUMERIC,

string API values.

Currency currently expected primarily USD-denominated trading balances; crypto transfer asset amounts remain separate provider/payment values.

Do not mix USD ledger amount with BTC/USDT quantity without explicit fields/conversion.

3. Ledger Entry

Fields:

LedgerEntryId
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

Direction:

CREDIT
DEBIT

4. Entry Types

Baseline:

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

May add narrowly defined types with docs.

5. Trading Balance

Trading account balance derives from settled financial effects, especially realized trade P&L and explicit adjustments.

Floating P&L is not a committed ledger entry every tick.

Equity:

Balance + Floating P&L

6. Realized Trade P&L

On execution close:

calculate realized net P&L,

append TRADE_REALIZED_PNL,

update account balance in same settlement transaction,

retain execution source.

7. Challenge Purchase

Challenge purchase financial/order ledger should record purchase amount as applicable.

A $0 coupon still has order/redemption history; monetary ledger entry may be zero or omitted according to accounting design, but challenge creation remains traceable.

8. Reset

Challenge/Funded reset payment has explicit purchase/reset source.

Do not overwrite original account history.

9. Admin Balance Adjustment

ADMIN_BALANCE_ADJUSTMENT

Fields:

credit/debit,

amount,

before,

after,

reason,

admin,

reference.

Adjustment does not alter funded DD reference.

10. Non-Scaling Payout

Only profit above baseline.

On approved/paid payout, record payout debit according to chosen accounting transition.

Avoid double-debit between APPROVED and PAID.

Recommended: reserve/lock approved amount in payout state, then commit final debit at a single clearly defined point. Exact reservation model must be implemented consistently.

11. Scaling Payout

Gross qualifying payout:

2% of current baseline

Apply trader/firm split:

Before final:

50/50

Final:

90/10

The firm's share/retained amount and baseline reset must be represented explicitly, not as unexplained balance overwrite.

Use SCALING_ADJUSTMENT for overshoot/reset effects with source cycle.

12. Overshoot

Example:

baseline 100000
balance 102600
qualifying gross 2000
overshoot 600

Overshoot is removed/reset.

Record explicit adjustment sourced to scaling cycle.

Do not call it a trader payout.

13. Payout Reduction

Example:

requested 1000
approved 800
forfeited 200

Ledger:

payout debit/settlement for approved amount,

PAYOUT_FORFEITURE for 200.

The forfeited value is removed from trading balance and cannot be requested later.

14. Rejected Payout

KEEP:

no forfeiture ledger effect.

FORFEIT:

explicit PAYOUT_FORFEITURE all/part.

15. Network Fee

Firm pays crypto/network fee.

Track:

PAYOUT_FEE

separately from trader split so trader approved amount is not reduced by fee.

16. Affiliate Commission

On earning:

AFFILIATE_COMMISSION

Historical commission rate snapshot.

Refund/reversal creates compensating reversal financial record rather than deleting original.

Exact double-entry accounting accounts are TBD; this V2 baseline is an immutable transaction ledger, not yet a full general ledger.

17. Affiliate Payout

Record:

AFFILIATE_PAYOUT

manual admin controlled.

Do not mix with funded account balance.

18. Refund

Record REFUND tied to payment/order.

If refund reverses affiliate commission, both effects reference same source chain.

19. Reconciliation

For every financial scope:

opening balance
+ credits
- debits
= expected settled balance

Compare against stored account balance.

Mismatch creates reconciliation incident; no silent correction.

20. Corrections

Never UPDATE committed ledger amount/type to fix history.

Use compensating entry with:

correction reason,

original entry reference,

admin/system actor.

21. Idempotency

Financial source action has stable key.

Duplicate request/provider event must not append duplicate entry.

22. Audit vs Ledger

Ledger answers:

What financial effect happened?

Audit answers:

Who/what caused the administrative action and why?

Both may reference same operation.

23. Deferred Accounting Decisions

TBD:

full double-entry chart of accounts,

exact recognition timing for firm revenue,

tax accounting,

crypto FX valuation,

realized fee/swap accounting details,

reserve accounting definition.

Do not invent accounting policy without explicit business/accounting approval.