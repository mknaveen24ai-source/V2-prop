# Funded account rules

**Status:** universal funded activation, static-risk enforcement and recovery, inactivity processing, and payout workflows are implemented in source. Production operation and complete financial integration gates were not verified for DOCS-001.

## Universal account contract

New passed current evaluations use `UNIVERSAL` mode after approved KYC and an authorized activation. Capacity is checked against durable platform limits; do not assume activation is guaranteed because a challenge passed. Historical `NON_SCALING` and `SCALING` modes retain their commercial payout compatibility paths. A legacy scaling target is a payout eligibility trigger; it is not a funded risk or account-passing rule. Every mode uses the same permanent original-principal static loss floor.

| Rule                                                      | Universal funded snapshot                       |
| --------------------------------------------------------- | ----------------------------------------------- |
| Daily loss                                                | None                                            |
| Maximum loss                                              | 2% static from original funded starting balance |
| Profit target / evaluation consistency / maximum duration | None                                            |
| Minimum trading days                                      | Zero                                            |
| EA/bots                                                   | Disallowed by snapshot policy                   |
| Overnight / weekend holding                               | Allowed by snapshot policy                      |
| Paid resets                                               | Disallowed                                      |
| Inactivity                                                | 30 days without a fully closed trade            |
| Minimum eligible and requested gross payout               | 2% of authoritative original funded size        |
| Payout timing                                             | Activation-anchored 7-day cycles                |
| Trader split                                              | 50%, 60%, 70%, 80%, 90%, then 100%              |

These permission settings are policy metadata; enforcement against all external trading behaviors is not proven by their presence.

Hedging across your own accounts, hedging or opposite trading with other users, and copying between different people's accounts are banned (D-07, D-40). Linked identities share one $2M funded-capital cap (D-18). Detection holds the payout for manual review; see [fraud detection](../09-security/fraud-detection.md).

## Risk authority

Static floor = `original funded starting balance × 0.98`. A $5,000 account therefore has a $4,900 static floor. The floor never moves after profits, payouts, admin adjustments, scaling, or UTC rollover. Breach occurs at or below this floor. There is no funded daily drawdown, trailing rule, profit target, or evaluation consistency rule.

Historical purchased snapshots, daily-risk rows, and breach evidence remain immutable. The Phase 2 adoption audit records the superseded rules and old drawdown state before reconciling active mutable static state against original funded principal. Accounts with inconsistent original-principal authority are quarantined. Historical daily settings no longer create funded daily breaches or require daily-loss recovery evidence; UTC physical write and exposure fencing remains authoritative.

The Engine uses live executable equity with inclusive breach checks. Funded terminal risk has durable claim, liquidation settlement and finalization/recovery code. Finalization checks balance proof, zero positions and zero working orders before marking failure. Existence of this code is not production recovery evidence.

## Inactivity and payout behavior

Activation starts an inactivity deadline. A fully closed funded position refreshes `last_closed_trade_at` and the 30-day deadline; partial closes alone do not refresh this path. The Worker durably claims `BREACH_PROCESSING` with `FUNDED_INACTIVITY` evidence. The Engine cancels every working order and liquidates positions using genuine executable prices. Closed markets or unavailable prices keep the account restricted for retry. Finalization requires PostgreSQL proof of zero active orders, zero open/closing positions, released margin, settled balance/equity, and matching execution, settlement-event and balance-journal evidence. A liquidation does not refresh the inactivity deadline.

Payout tier and clock are computed per funded account from its PAID payout count. For activation time `A` and count `n`, next eligibility time is `A + (n + 1) × 7 days`. It is not seven days from the actual last transfer date. Gross eligible profit is positive settled balance minus original starting balance.

Approved KYC, ACTIVE funded status, flat positions/orders, no active payout, password re-entry, minimum amount and eligible-profit limits also apply. Both eligible gross profit and requested gross amount must reach `funded_accounts.original_funded_size × 0.02`. For $5K/$10K/$25K/$50K/$100K/$200K accounts, minimums are $100/$200/$500/$1,000/$2,000/$4,000. The first $100 gross payout on a $5K account yields $50 trader net and $50 firm share. The sixth and every later payout use 100% trader share. Only PAID payouts advance tiers; requests, approvals, cancellations and rejections do not. Payout submission locks funding and active trading. See [payout processing](../07-commerce/payout-processing.md).

## Sources and validation

Read [snapshot/static-risk policy](../../apps/api/src/modules/funded/domain/funded-static-risk-policy.ts), [universal funded service](../../apps/api/src/modules/funded/infrastructure/drizzle-universal-funded-service.ts), [funded risk persistence](../../apps/engine/src/modules/risk/infrastructure/drizzle-funded-static-risk-persistence.ts), [inactivity Worker](../../apps/worker/src/funded-inactivity.ts), and [payout policy](../../apps/api/src/modules/payouts/domain/payout-policy.ts).

Executed P0-BR-002 checks are in the [implementation report](../10-reference/p0-br-002-implementation-report.md). Related: [evaluation rules](evaluation-rules.md), [historical notes](../10-reference/historical-design-notes.md).

## MANUAL-NEWS-001 global operational blackout

All existing and future development funded accounts and instruments observe Admin-published HIGH-impact events and speeches with an exact UTC start T. The UTC blackout is `[T−3 minutes,T+3 minutes)`: the start is included and the end excluded. Overlapping/touching windows act as one continuous restriction; separate windows keep their actual gap.

No new market entry, pending placement or pending activation is allowed. At onset, durable entry restrictions precede cancellation of every working entry and initiation of all open-position closes. Risk-reducing manual closes, cancellations and authorized liquidations remain permitted. There are no news strikes, warnings or disciplinary breaches. The permanent 2% original-principal static floor remains enforced.

Automatic closures use genuine executable market prices with normal spread, commission, fees and net P&L settlement. Polling, liquidity and settlement latency mean an exact fill at T−3 is not guaranteed. Missing/stale quotes, market closure, execution rejection or incomplete reconciliation retain the account entry lock beyond T+3 until safe completion. PostgreSQL records original windows, attempts and actual execution evidence; restart retries do not duplicate settlement.

The manually published Admin weekly schedule is the only active calendar authority. Missing weekly publication allows otherwise eligible funded trading and creates no missing-schedule alert. Database or publication-authority failures fail closed. External feed freshness is irrelevant. An authorized Admin can draft, review exact UTC windows and publish alone with scoped reauthentication; corrections and cancellations are audited. Event times are entered explicitly. See [manual calendar operations](../04-backend/manual-news-calendar.md).

A verified schedule withdrawn before its blackout starts creates no obligation at the withdrawn time. Once a known blackout begins, later rescheduling, cancellation or metadata changes cannot erase required pending-order cancellation or position-close recovery, even if the Engine missed the entire window. The replacement schedule is enforced independently. A fully elapsed event first verified afterward is recorded as a late-discovery incident and creates no retrospective liquidation. This distinction uses durable verified publication intervals, not the current event hash.
