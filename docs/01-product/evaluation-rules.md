# Evaluation rules

**Status:** current development policy under P0-BR-002 and BR003: `PROP_VENTURAS_ONE_STEP`, model 25, rule version 3, one phase. The platform is unlaunched. `ONE_STEP` is the only challenge type and `PROP_VENTURAS_ONE_STEP` ("Prop Venturas One-Step") the only model; the database enforces `ONE_STEP` from migration 0058. Migration 0034 applies the 35% consistency policy to existing One-Step development accounts. BR003 changes duration prospectively; historical version 2 retains 30 days. No historical 40%/50% policy branch is maintained.

## Current rule values

| Rule                                                      | New One-Step v3                                                                               |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Profit target                                             | 12%                                                                                           |
| Daily loss allowance                                      | 2% of the daily closed-balance reference                                                      |
| Daily boundary                                            | 00:00 UTC                                                                                     |
| Maximum loss allowance                                    | 4% of the trailing balance high-water reference                                               |
| Trailing lock                                             | None                                                                                          |
| Consistency                                               | At most 35%, inclusive                                                                        |
| Minimum trading/profitable/green days or profitable weeks | All required counts zero                                                                      |
| Duration                                                  | Unlimited (`durationDays = null`); no operational duration deadline                           |
| Evaluation styles                                         | EA/bots, scalping, swing, overnight, weekend and copy trading allowed by captured permissions |
| Fixed open-position cap                                   | None in this model                                                                            |

Permission flags are not proof of a released external bot integration or automatic abuse detection.

"Copy trading" here means copying an outside signal, strategy or EA into your own account (D-40). Mirroring or opposing another Prop Venturas trader's account is not allowed: hedging across your own accounts, hedging or opposite trading with other users, and copying between different people's accounts are banned (D-07). Detection flags these patterns and holds the payout for manual review; it never auto-fails an account. Thresholds and the review flow: [fraud detection](../09-security/fraud-detection.md).

## Drawdown formulas and actual path

For daily reference `D`, the floor is `D × (1 − 0.02)`. Day one initializes from starting balance. Subsequent daily states use closed balance, not `max(balance, equity)`. The persisted source label `EOD_MAX` is legacy terminology; its name does not change the formula.

The trailing reference `H` is the highest captured closed-balance reference. The rollover transaction advances it when the new closed balance exceeds the prior high water. The maximum-loss floor is `H × (1 − 0.04)`; it never locks at starting balance. This is not an intratick equity high-water formula.

Live risk compares executable-side equity to both floors. Equality breaches: `equity <= daily floor` or `equity <= trailing floor`. Stale or unreconciled price evidence suspends risk evaluation rather than certifying an account safe.

Current main performs rollover on live-risk paths using hydrated balance/equity with a constructed midnight timestamp. That is not proof of an independently captured end-of-day record for silent accounts or arbitrary downtime. The unfinished scheduled P2-006 Worker is preserved as [non-executable blocked source](../10-reference/blocked-development/p2-006/README.md); see [risk limitations](../05-trading-engine/risk-management.md).

## Completion and consistency

Required profit is `starting balance × 12 / 100`; target equity is starting balance plus required profit. The API compares durable equity inclusively against target equity. Flat-state settlement also requires equity to equal settled balance.

Consistency is `highest profitable UTC day / total net realized profit × 100`, calculated from settled executions and compared without rounding for the decision. Nonpositive total net profit cannot qualify. A profitable day has positive aggregated net realized profit; losses contribute to total net profit. Current required day counts are zero, but historical models retain their own counts, qualifying thresholds, week rules, and special policies.

The API also requires ACTIVE challenge/phase/attempt/account, no open positions, no orders in working states, no terminal breach, settlement provenance, and applicable special-rule compliance. Above-limit consistency holds qualification while trading remains active. Historical finite deadlines retain their explicit unresolved tie behavior; simultaneous breach ties remain unresolved.

Settlement and final pending-order cancellation enqueue triggers. The Worker calls the internal API, which rereads and locks durable authority. An event never carries a binding eligibility result. Successful qualification creates one frozen review request, locks trading, and enters Admin review; it does not approve funding.

## News and historical differences

NEWS-RULES-001 applies to existing and future development evaluation accounts: high-impact news trading, including speeches, is allowed. Opening, closing, pending execution and holding through news create no news warning, strike, failure, forced closure or qualification disqualification. Other risk, billing, session, quote, margin and account checks remain enforced. Historical purchased news terms and disciplinary evidence remain immutable; they are not current evaluation restrictions. See [risk management](../05-trading-engine/risk-management.md).

One-Step development accounts use inclusive 35% consistency regardless of their previous rule version. The generic phase storage stays in the schema, but only the one-phase `ONE_STEP` type exists. Legacy scalping helpers do not create a new scalping cap for the current model. Evaluation `eaBotsAllowed: true` is separate from the Universal [funded snapshot](funded-rules.md), which captures `eaBotsAllowed: false`.

## Sources and validation

- [Shared rule definition](../../packages/shared/src/challenge-products/index.ts)
- [Current policy migration 0034](../../packages/database/src/migrations/0034_development_business_rules.sql); earlier migrations remain unchanged for checksum integrity.
- [Risk formulas](../../apps/engine/src/modules/risk/domain/challenge-risk.ts) and [rollover persistence](../../apps/engine/src/modules/risk/infrastructure/drizzle-challenge-risk-persistence.ts)
- [Completion policy](../../apps/api/src/modules/challenges/domain/completion-policy.ts), [qualification policy](../../apps/api/src/modules/challenges/domain/challenge-qualification.ts), and [lifecycle persistence](../../apps/api/src/modules/challenges/infrastructure/drizzle-challenge-lifecycle.persistence.ts)

Executed P0-BR-002 validation and limitations are in the [implementation report](../10-reference/p0-br-002-implementation-report.md). Related: [funded rules](funded-rules.md), [current state](../11-roadmap/current-state.md).

## BR003 duration policy

Evaluation Duration: **Unlimited**. No maximum time limit. Keep your weekly subscription active to continue trading. Weekly billing, the Saturday/Sunday UTC renewal window, missed-renewal expiration, payment review, subscription locks and risk breaches still apply. Funded inactivity and payout rules are unchanged.

[Migration 0047](../../packages/database/src/migrations/0047_unlimited_evaluation_duration.sql) creates prospective rule version 3 with null duration and links active weekly products to it. Historical version 2 retains its 30-day rule. Existing evaluation accounts, deadlines, purchased snapshots and UTC daily-risk evidence are unchanged; there is no account conversion or duration override flag. New provisioning and first settlement consume the purchased version-3 null duration directly.

The platform is unlaunched. Old evaluation data may be removed only after positively verifying a disposable development/test database and its exact dependencies; mixed or shared persistent data must be preserved. See the [BR003 handoff](../10-reference/br003-implementation-report.md) for validation and cleanup evidence.
