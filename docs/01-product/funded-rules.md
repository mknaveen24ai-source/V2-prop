# Funded account rules

**Status:** current approved policy for the rolling model (PV-ROLLING-MODEL-002), written against HEAD `7a9456b` plus uncommitted Phase 8–10 work on 2026-11-08. Funded risk, paid activation, lifecycle deadlines and rolling payouts are implemented in source; the paid Funded activation and Admin Proceed paths are live only after the cutover reads `LIVE` **[RV]**. Rationale and wording: [rolling model policy](rolling-model-policy.md) (W2, W3, W5 to W8). No production operation, live payment-provider merchant operation or outgoing payout-rail operation is claimed.

## Universal account contract

A Funded account is created only after the final evaluation phase passes review and the trader separately buys a Funded subscription (purpose `FUNDED_ACTIVATION`, priced from the origin plan column per D5). Evaluation prepaid time does not transfer. Approved KYC and platform capacity are checked when the activation is sold and again when payment is confirmed (D17); a payment that arrives without eligibility is held for Admin review, consumes no time and activates nothing. A passed evaluation therefore never guarantees activation. Historical `NON_SCALING` and `SCALING` modes keep their purchased payout compatibility paths; every mode uses the same permanent original-principal static floor. Reactivating an expired Funded account (FD-2) stays blocked.

| Rule                                                      | Universal funded snapshot                                      |
| --------------------------------------------------------- | -------------------------------------------------------------- |
| Daily loss                                                | None                                                           |
| Maximum loss                                              | Static floor at 98% of original funded starting balance        |
| Profit target / evaluation consistency / maximum duration | None                                                           |
| Minimum trading days                                      | Zero                                                           |
| EA/bots                                                   | Disallowed by snapshot policy                                  |
| Overnight / weekend holding                               | Allowed by snapshot policy                                     |
| Paid resets                                               | Disallowed                                                     |
| Subscription                                              | Rolling 168-hour weeks, 1 to 4 weeks, any day; normal fee      |
| Inactivity                                                | 240 continuous hours without a qualifying order or trade event |
| Unpaid after expiry                                       | 240 continuous hours, then permanent closure                   |
| Payout eligibility                                        | Any day; realized balance at least 102% of original principal  |
| Trader split                                              | 60%, 70%, 80%, 90%, then 100% by PAID payout count             |
| Payouts 1 to 5                                            | All eligible realized profit; balance restored to principal    |
| Payout 6 and later                                        | Partial gross of at least 2% of original principal             |

These permission settings are policy metadata; enforcement against all external trading behaviors is not proven by their presence.

Hedging across your own accounts, hedging or opposite trading with other users, and copying between different people's accounts are banned (D-07, D-40). Linked identities share one $2M funded-capital cap (D-18). Detection holds the payout for manual review; see [fraud detection](../09-security/fraud-detection.md).

## Risk authority

Static floor = `original funded starting balance × 0.98`. A $100,000 account therefore has a $98,000 floor, tested against equity; touching the floor breaches. The floor never moves after profit, payout, renewal, hold, admin adjustment or UTC rollover. There is no Funded daily drawdown, trailing rule, profit target or evaluation consistency rule. Source: [`funded-static-risk-policy.ts`](../../apps/api/src/modules/funded/domain/funded-static-risk-policy.ts).

Historical purchased snapshots, daily-risk rows and breach evidence remain immutable. The Phase 2 adoption audit records the superseded rules and old drawdown state before reconciling active mutable static state against original funded principal; accounts with inconsistent original-principal authority are quarantined. The Engine uses live executable equity with inclusive breach checks. Funded terminal risk has durable claim, liquidation settlement and finalization/recovery code. Finalization checks balance proof, zero positions and zero working orders before marking failure. Existence of this code is not production recovery evidence.

## Subscription, expiry and inactivity

Funded trading needs active coverage. At expiry new entries stop, executable entry intents are cancelled and positions are closed at genuine executable prices; renewal does not cancel that liquidation. An account unpaid 240 continuous hours after expiry closes permanently. Separately, 240 continuous hours without an accepted market or pending order, a trade opening or a trade closing (a genuine partial close counts) closes the account permanently; the deadline starts at first activation and continues through expiry, payout processing, freezes, weekends and market closures. System liquidation, login, payment and holding do not reset it. Unused prepaid time is forfeited without refund or credit. Closing uses the durable claim, cancellation and genuine-price liquidation described under Risk authority; a liquidation does not refresh the inactivity deadline. The retired 30-day fully-closed-trade inactivity rule survives only in historical records.

## Payouts and Proceed

Requests are available every day. Eligibility needs an ACTIVE Universal Funded account, approved KYC, no open or closing position (closed manually by the trader), no active payout, password re-entry, and a realized balance of at least 102% of original principal (`102.00000000` in `payout-policy.ts`). The system cancels pending orders when it accepts the request.

- Trader share follows the PAID count: 60%, 70%, 80%, 90%, then 100% for the fifth and every later payout. Rejected and cancelled payouts never count; historical PAID payouts count on adoption (FQ-P2).
- Payouts 1 to 5 settle all eligible realized profit. The gross debit restores the balance exactly to original principal. Example: on a $10,000 account with a $10,500 realized balance, the first payout is $500 gross, $300 to the trader and $200 firm share, leaving $10,000.
- From payout 6 a partial gross request of at least 2% of original principal is allowed ($200, $500, $1,000, $2,000 and $4,000 for $10K, $25K, $50K, $100K and $200K). The remaining balance may fall below 102% but never below original principal, and the 98% floor stays unchanged.
- Accepting a request locks trading while the subscription and inactivity clocks keep running. PAID, REJECTED and CANCELLED do not unlock trading. Only an authorized Admin Proceed (permission `PAYOUTS_PROCEED`, re-authentication, reason and version fences) after the subscription, nonterminal, risk, liquidation and reconciliation guards releases the hold. Permanent closure keeps an already approved payable obligation. An approved payout not covered by the account balance stays PROCESSING with no debit until a reviewed resolution (FQ-P1).

Amounts, destination handling, Admin transitions and the manual transfer evidence workflow are in [payout processing](../07-commerce/payout-processing.md). The outgoing transfer rail is NOT VERIFIED.

## Sources and validation

Read [static-risk policy](../../apps/api/src/modules/funded/domain/funded-static-risk-policy.ts), [universal funded service](../../apps/api/src/modules/funded/infrastructure/drizzle-universal-funded-service.ts), [funded risk persistence](../../apps/engine/src/modules/risk/infrastructure/drizzle-funded-static-risk-persistence.ts), [payout policy](../../apps/api/src/modules/payouts/domain/payout-policy.ts), [Proceed policy](../../apps/api/src/modules/payouts/domain/payout-proceed-policy.ts), [account lifecycle authority](../../packages/database/src/operations/account-lifecycle-authority.ts) and [funded lifecycle authority](../../packages/database/src/operations/funded-lifecycle-authority.ts). The Worker `apps/worker/src/funded-inactivity.ts` (the earlier 30-day inactivity path) was deleted in Phase 10; the lifecycle owner is the only inactivity authority.

Historical evidence in the P0-BR-002 report describes the earlier revision (see its notice). Related: [rolling model policy](rolling-model-policy.md), [evaluation rules](evaluation-rules.md), [historical notes](../10-reference/historical-design-notes.md).

## MANUAL-NEWS-001 global operational blackout

All existing and future development funded accounts and instruments observe Admin-published HIGH-impact events and speeches with an exact UTC start T. The UTC blackout is `[T−3 minutes,T+3 minutes)`: the start is included and the end excluded. Overlapping/touching windows act as one continuous restriction; separate windows keep their actual gap.

No new market entry, pending placement or pending activation is allowed. At onset, durable entry restrictions precede cancellation of every working entry and initiation of all open-position closes. Risk-reducing manual closes, cancellations and authorized liquidations remain permitted. There are no news strikes, warnings or disciplinary breaches. The permanent 2% original-principal static floor remains enforced.

Automatic closures use genuine executable market prices with normal spread, commission, fees and net P&L settlement. Polling, liquidity and settlement latency mean an exact fill at T−3 is not guaranteed. Missing/stale quotes, market closure, execution rejection or incomplete reconciliation retain the account entry lock beyond T+3 until safe completion. PostgreSQL records original windows, attempts and actual execution evidence; restart retries do not duplicate settlement.

The manually published Admin weekly schedule is the only active calendar authority. Missing weekly publication allows otherwise eligible funded trading and creates no missing-schedule alert. Database or publication-authority failures fail closed. External feed freshness is irrelevant. An authorized Admin can draft, review exact UTC windows and publish alone with scoped reauthentication; corrections and cancellations are audited. Event times are entered explicitly. See [manual calendar operations](../04-backend/manual-news-calendar.md).

A verified schedule withdrawn before its blackout starts creates no obligation at the withdrawn time. Once a known blackout begins, later rescheduling, cancellation or metadata changes cannot erase required pending-order cancellation or position-close recovery, even if the Engine missed the entire window. The replacement schedule is enforced independently. A fully elapsed event first verified afterward is recorded as a late-discovery incident and creates no retrospective liquidation. This distinction uses durable verified publication intervals, not the current event hash.
