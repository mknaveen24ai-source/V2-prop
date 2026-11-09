# Financial and trading glossary

Terms describe repository behavior; they do not establish a broker/legal definition. Rolling-model terms are defined under "Rolling model terms" below and in the [rolling model policy](../01-product/rolling-model-policy.md).

| Term                        | Meaning                                                                                  |
| --------------------------- | ---------------------------------------------------------------------------------------- |
| Simulated account           | Virtual trading state; starting balance is not deposited customer principal              |
| Balance                     | Durable settled account amount                                                           |
| Equity                      | Balance plus authoritative floating P&L, subject to available executable quotes          |
| Floating P&L                | Marked open-position result; BUY uses bid, SELL uses ask                                 |
| Net realized P&L            | Settled execution result after the implemented cost allocation                           |
| Daily reference             | Verified equity at 00:00 UTC used for that day's loss floor (rolling rule version 4)     |
| Trailing balance high water | Highest committed closed balance in the phase, used for the evaluation maximum floor     |
| Static funded baseline      | Original funded starting balance (98% floor), or an approved historical scaling baseline |
| Inclusive breach            | Touching a floor (`<=`) breaches; the rule is not strictly “below”                       |
| Consistency                 | Highest profitable day / total net realized profit × 100; decision uses purchased limit  |
| Flat state                  | No open positions and no working orders; completion also checks settled equity           |
| Working order               | ACCEPTED, PENDING or TRIGGERED in relevant exposure/completion queries                   |
| Accepted command            | Persisted intent; not necessarily a fill                                                 |
| Position                    | Exposure with initial and remaining/open volume                                          |
| Trade history item          | One CLOSED position with aggregated execution evidence                                   |
| Execution close reason      | Immutable business provenance, separate from execution classification                    |
| Rule version                | Captured purchased policy identity; current catalog changes cannot reinterpret it        |
| Checkout reservation        | Durable stock/capacity allocation created at checkout, not in a provisional cart         |
| CONFIRMED payment           | Durable validated incoming settlement, not a redirect/invoice callback alone             |
| CREATE_UNKNOWN              | Ambiguous invoice creation requiring reconciliation                                      |
| Payout gross/net            | Approved trading-profit deduction versus trader share after configured split             |
| Ledger                      | Durable attributed monetary transaction/entry evidence                                   |
| Idempotency                 | One logical effect for a stable scoped retry key and matching request                    |
| Outbox                      | Event row committed with the state change; consumer delivery can retry                   |
| BREACH_PROCESSING           | Terminal-risk recovery/liquidation underway; does not mean exposure is already closed    |
| PENDING_ADMIN_REVIEW        | Frozen qualification request with trading locked; not passed/funded                      |
| Realtime availability       | Explicit freshness/availability contract, separate from socket connection                |

Definitions are grounded in [trading contracts](../../packages/contracts/src/trading/index.ts), [risk](../../apps/engine/src/modules/risk/), [completion policy](../../apps/api/src/modules/challenges/domain/completion-policy.ts), [payment policy](../../apps/api/src/modules/commerce/domain/payment-policy.ts) and [payout policy](../../apps/api/src/modules/payouts/domain/payout-policy.ts) and the [rolling model policy](../01-product/rolling-model-policy.md).

Related: [evaluation](../01-product/evaluation-rules.md), [funded](../01-product/funded-rules.md), [error codes](error-codes.md).

## Rolling model terms

| Term                      | Meaning                                                                                                                                                                                           |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Week                      | Exactly 604,800 seconds (168 hours), independent of time zone and calendar. One to four weeks (168, 336, 504 or 672 hours) can be bought on any day.                                              |
| Rolling subscription      | Paid coverage that starts at confirmed payment and runs in continuous weeks; advance renewal adds to the expiry, late renewal starts at confirmed activation.                                     |
| Subscription deadline     | The server UTC instant at which paid coverage ends; at or after it new trading stops and positions are liquidated. 240 unpaid hours later the account closes.                                     |
| Inactivity deadline       | First activation (or the last qualifying event) plus 240 hours; qualifying events are an accepted order, a trade opening or a trade closing.                                                      |
| Qualification             | The immediate, immutable record that realized balance and equity met the phase target with consistency and risk checks passed; positions are closed and reconciled before the phase passes.       |
| Daily EOD drawdown        | Evaluation 2% floor = verified equity at 00:00 UTC − 2% of original phase principal, with no intraday ratchet.                                                                                    |
| Trailing maximum drawdown | Evaluation 4% floor = highest committed closed balance − 4% of original phase principal; never locks.                                                                                             |
| Funded static drawdown    | Funded floor fixed at 98% of original principal against equity; no daily or trailing rule and never moved by profit, payout or renewal.                                                           |
| Proceed                   | The authorized Admin action (`PAYOUTS_PROCEED`) that releases the trading hold after a payout request, only when the subscription, nonterminal, risk, liquidation and reconciliation guards pass. |
| Lifetime renewal tier     | One of eight permanent affiliate tiers (Bronze 5% to Ultimate Partner 40%) set by the lifetime count of attributed renewals; an N-week renewal uses one starting tier.                            |
| Held receipt              | A confirmed payment kept as a durable receipt without entitlement (terminal account, unproven invoice or failed eligibility); an Admin can release it for review.                                 |
| Terminal account          | A permanently closed account (unpaid 240 hours past expiry, inactivity, breach); it cannot be renewed or reactivated.                                                                             |

## Operational news terms

- **High-impact news window / red-folder blackout:** UTC `[T−3m,T+3m)` around a verified Forex Factory HIGH-impact scheduled start, including speeches. Applies globally to every funded instrument; evaluations are exempt.
- **Operational news liquidation:** non-punitive cancellation of funded working entries and genuine-price closure of open positions through existing settlement infrastructure. It is not a news strike or disciplinary breach.
- **Verified calendar coverage:** an explicitly complete validated provider window, atomically published with durable synchronization evidence. A verified empty window differs from an unverified empty table. Maximum verification age is 30 minutes inclusive.
- **News reconciliation lock:** durable entry restriction retained until required cancellations/closes, financial settlement and Engine state reload complete, even after the timed blackout expires.
