12 — Payments & Payouts

Challenge payment: BTC / USDT
Payout: BTC / USDT
Network support: provider/admin configurable
All outgoing payouts: manual SUPER_ADMIN approval

1. Provider Boundary

Domain does not hardcode:

blockchain confirmation count;

raw provider status;

one fixed USDT network;

provider webhook JSON.

PaymentProvider normalizes these.

2. Challenge Payment Lifecycle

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

3. Challenge Creation

Only:

Payment = CONFIRMED

creates paid challenge.

Transaction is idempotent.

Free $0 coupon order bypasses crypto payment and creates challenge after coupon/order commit.

4. Payment Expiry

Provider-defined expiry exposed through adapter.

UI displays authoritative expiry.

Do not calculate a conflicting local expiry.

5. Underpayment / Overpayment

Normalized received amount differs from expected:

→ MISMATCH_REVIEW

Admin sees:

expected;

received;

asset;

network;

provider reference;

timestamps.

No automatic refund/credit/fail.

6. Refund

Admin case-by-case.

Reason categories:

DUPLICATE
TECHNICAL_ERROR
WRONG_PURCHASE
COMPENSATION
OTHER

Refund financial effect uses explicit ledger/provider operation.

7. Payout Types

FUNDED
AFFILIATE

Share rail/provider implementation, but keep business eligibility separate.

8. Non-Scaling Payout Eligibility

realized eligible profit > 0
eligible amount >= $50
open positions = 0
pending orders = 0
no active payout request
account active

Maximum gross:

max(0, payoutable realized profit above original baseline)

9. Non-Scaling Baseline

Original funded starting balance forever.

Payout does not reset baseline.

Static DD floor also does not reset after payout.

10. Scaling Payout Eligibility

Only at current level +2% target.

At target:

account locked
exact gross payout = 2% baseline

No arbitrary amount.

11. Scaling Split Semantics

To keep accounting coherent:

Gross qualifying profit removed from account = 2% of baseline

Then split that gross amount:

Before final level:

Trader receives 50%
Firm share 50%

At final level:

Trader receives 90%
Firm share 10%

The account returns to baseline after gross qualifying profit + overshoot adjustments are removed.

This is the recommended interpretation of the previously locked "exact 2% qualifying payout" and payout split.

Example $100K pre-final:

gross qualifying profit = $2,000
trader payout = $1,000
firm share = $1,000
account returns to $100K

This avoids paying more cash than the account generated.

12. Scaling Overshoot

Example:

baseline 100,000
balance at target event 102,600
gross qualifying amount 2,000
overshoot 600

Ledger:

remove 2,000 gross qualifying profit
remove 600 SCALING_OVERSHOOT_RESET

Result:

100,000

Do not carry $600.

13. Payout Request Destination

Every request:

asset;

network;

wallet;

confirm wallet;

final summary;

irreversible warning;

password re-entry.

After submission immutable.

14. Payout Wallet Responsibility

Trader is responsible for submitted destination.

Admin does not edit it.

Wrong destination:

reject/cancel request
→ create new request later

15. Shared Wallet Fraud Signal

If wallet hash appears across unrelated users:

→ fraud signal/case

This alone does not auto-reject.

Admin may consider it during manual review.

16. Payout State Machine

REQUESTED
→ UNDER_REVIEW
→ APPROVED
→ PROCESSING
→ PAID

Terminal:

REJECTED
CANCELLED

No trader cancel.

No auto-expiry.

17. One Active Request

Enforce with transaction + partial unique index.

Active:

REQUESTED
UNDER_REVIEW
APPROVED
PROCESSING

18. Admin Review Checklist

Admin sees:

user;

funded account;

mode;

baseline;

current balance/equity;

requested amount;

eligibility snapshot;

positions/orders = 0;

prior payouts;

wallet/network;

fraud signals;

KYC status;

account warnings/incidents;

support disputes;

payout SLA age.

19. Approve Exact

approved = requested
forfeited = 0

20. Approve Reduced

approved < requested
forfeited = requested - approved

Reason required.

Forfeited amount:

removed from account;

cannot be requested later;

ledger entry;

audit.

21. Reject KEEP

Request ends REJECTED.

Profit remains in account.

May be requested later if eligible.

22. Reject FORFEIT

Admin selects all/part amount.

Forfeited part:

deducted;

ledger;

audit.

If resulting funded equity reaches static DD floor:

normal funded breach rule applies

because forfeiture is a negative account adjustment.

23. Cancel

Admin-only administrative terminal state.

Use for:

wrong immutable destination;

duplicate request;

provider/technical cancellation;

other reason.

Cancellation itself does not imply forfeiture unless separate explicit financial action is selected.

24. Processing

After approval and before provider send/confirmation:

PROCESSING

Provider operation must have idempotency key/reference.

Never send twice after retry.

25. Paid

When provider transfer is accepted/final according to payout provider policy:

PAID

Transaction:

mark payout paid;

financial ledger finalization;

scaling counter if applicable;

outbox;

payout certificate event.

26. Network Fee

Firm pays.

Trader approved amount is not reduced by fee.

Record fee separately in firm financial ledger/reconciliation.

27. Trader History

Show:

payout ID;

request date;

approved/paid amount;

asset;

network;

wallet masked as appropriate;

status;

paid date.

Do not show blockchain TXID/hash.

28. Payout Certificate

Every PAID payout.

Asynchronous generation.

Separate from receipt.

No transaction receipt download.

29. Payout SLA

Admin-configurable target:

e.g. 24h/48h/72h.

Store config value, not label-only.

Metrics:

request → paid duration
request → first admin review
approval → paid

Public transparency average processing time must use real completed payouts.

30. Affiliate Commission Recognition

Commission earned only:

challenge payment confirmed
AND challenge created

Snapshot:

affiliate;

order;

rate;

amount.

Refund/reversal creates commission reversal.

31. Affiliate Payout

Eligibility:

available commission >= admin-configured threshold;

no conflicting active affiliate payout if policy uses one-at-a-time;

BTC/USDT destination confirmation;

manual admin review.

No auto-send.

32. Reconciliation

Payment reconciliation:

provider events vs DB status;

duplicate provider reference;

confirmed-but-no-challenge;

challenge-without-valid-payment.

Payout reconciliation:

APPROVED/PROCESSING without provider transfer;

provider transfer exists but state stale;

duplicate send attempts;

PAID without certificate event;

scaling payout paid but counter not incremented.

33. Idempotency

Required:

provider webhook;

payment confirmation;

challenge creation;

refund;

payout request;

admin payout transition;

provider send;

paid mark;

affiliate commission credit/reversal.

34. Failure Safety

If provider unavailable:

do not mark payout PAID;

keep durable status;

retry bounded/background;

show admin provider error;

preserve immutable destination.

If DB unavailable:

do not send payout if durable send/idempotency record cannot be safely committed.

35. Acceptance Tests

paid challenge only after confirmed;

free coupon no payment;

under/over mismatch;

duplicate webhook;

non-scaling min $50;

baseline remains after payout;

scaling exact 2%;

50/50 and 90/10;

overshoot reset;

immutable destination;

one active request;

reduction forfeiture;

reject KEEP;

reject FORFEIT;

shared wallet fraud flag;

duplicate provider send prevention;

PAID certificate event.