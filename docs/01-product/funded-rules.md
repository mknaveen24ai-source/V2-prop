# Funded account rules

**Status:** universal funded activation, static-risk enforcement and recovery, inactivity processing, and payout workflows are implemented in source. Production operation and complete financial integration gates were not verified for DOCS-001.

## Universal account contract

New passed current evaluations use `UNIVERSAL` mode after approved KYC and an authorized activation. Capacity is checked against durable platform limits; do not assume activation is guaranteed because a challenge passed. Historical `NON_SCALING` and `SCALING` modes remain separate compatibility paths.

| Rule                                                      | Universal funded snapshot                       |
| --------------------------------------------------------- | ----------------------------------------------- |
| Daily loss                                                | 2%, closed-balance daily reference, UTC         |
| Maximum loss                                              | 2% static from original funded starting balance |
| Profit target / evaluation consistency / maximum duration | None                                            |
| Minimum trading days                                      | Zero                                            |
| EA/bots                                                   | Disallowed by snapshot policy                   |
| Overnight / weekend holding                               | Allowed by snapshot policy                      |
| Paid resets                                               | Disallowed                                      |
| Inactivity                                                | 30 days without a fully closed trade            |
| Minimum gross payout                                      | $50                                             |
| Payout timing                                             | Activation-anchored 7-day cycles                |
| Trader split                                              | 70%, 80%, 90%, then 100%                        |

These permission settings are policy metadata; enforcement against all external trading behaviors is not proven by their presence.

## Risk authority

Static floor = `original funded starting balance × 0.98`. A $5,000 account therefore has a $4,900 static floor. Payouts do not reduce that baseline. There is no universal funded trailing rule or evaluation profit target.

Daily floor = `captured closed-balance daily reference × 0.98`. “Static daily” means no intraday trailing high water; the daily reference can change at the next UTC day. It does not mean a permanent starting-balance daily floor. Old funded snapshots without the daily rule keep that historical configuration.

The Engine uses live executable equity with inclusive breach checks. Funded terminal risk has durable claim, liquidation settlement and finalization/recovery code. Finalization checks balance proof, zero positions and zero working orders before marking failure. Existence of this code is not production recovery evidence.

## Inactivity and payout behavior

Activation starts an inactivity deadline. A fully closed funded position refreshes `last_closed_trade_at` and the 30-day deadline; partial closes alone do not refresh this path. The Worker records funded inactivity failure and an outbox event. The inactivity Worker does not itself prove positions were liquidated; inspect this boundary before claiming exposure recovery.

Payout tier and clock are computed per funded account from its PAID payout count. For activation time `A` and count `n`, next eligibility time is `A + (n + 1) × 7 days`. It is not seven days from the actual last transfer date. Gross eligible profit is positive settled balance minus original starting balance.

Approved KYC, ACTIVE funded status, flat positions/orders, no active payout, password re-entry, minimum amount and eligible-profit limits also apply. Both eligible gross profit and requested gross amount must reach $50; there is no separate $50 net-transfer minimum in this policy. At the first 70% tier, an eligible $50 gross request snapshots $35 trader net and $15 firm share. Payout submission locks funding and active trading. See [payout processing](../07-commerce/payout-processing.md) for mode selection, exact transitions and monetary settlement.

## Sources and validation

Read [snapshot/static-risk policy](../../apps/api/src/modules/funded/domain/funded-static-risk-policy.ts), [universal funded service](../../apps/api/src/modules/funded/infrastructure/drizzle-universal-funded-service.ts), [funded risk persistence](../../apps/engine/src/modules/risk/infrastructure/drizzle-funded-static-risk-persistence.ts), [inactivity Worker](../../apps/worker/src/funded-inactivity.ts), and [payout policy](../../apps/api/src/modules/payouts/domain/payout-policy.ts).

Funded and universal payout PostgreSQL tests exist; DOCS-001 did not run them. Related: [evaluation rules](evaluation-rules.md), [historical notes](../10-reference/historical-design-notes.md).
