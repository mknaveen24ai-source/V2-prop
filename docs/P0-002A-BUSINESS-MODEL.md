# P0-002A — One-step business model

Historical v1 policy for sales from migration 0031 until migration 0032.
[P0-004B](P0-004B-AUTO-QUALIFICATION.md) supersedes current qualification: v2 new sales use 40%, equity targets, and automatic review after flat settlement. Purchased v1 keeps its 50% rule. Supersedes obsolete challenge
product and risk values in earlier specifications.

ONE STEP ONLY. New purchases offer exactly six products:

| Account size | Price (USD) |
| --- | ---: |
| $5,000 | $10 |
| $10,000 | $20 |
| $25,000 | $50 |
| $50,000 | $100 |
| $100,000 | $200 |
| $200,000 | $400 |

One evaluation has a 12% profit target, 2% daily DD with an EOD closed-balance/broker-day reference
at 00:00 UTC, 4% TRAILING maximum DD with NO LOCK, and a 50% consistency completion gate.
Funded accounts have 2% daily DD at 00:00 UTC and 2% STATIC maximum DD from the funded starting
balance (approved scaling baseline for historical scaling contracts). No challenge profit target
applies after funding. Existing funded architecture has no ongoing consistency rule.

## Risk and lifecycle

Daily floor = current broker-day EOD closed-balance reference × 0.98. The reference stays fixed
through the day for new contracts; the next 00:00 UTC rollover captures closed balance.
The Engine seeds the first day from starting balance. Historical intraday-reference modes remain.

Challenge overall floor = highest recorded EOD closed balance × 0.96 using the existing Engine
high-water mark. The high-water mark never decreases. The floor keeps rising above starting
balance and the profit target; it never locks or converts to static.

Funded static floor = starting balance × 0.98. Profit and withdrawals do not raise or reset that
reference. Approved scaling changes only the historical scaling baseline under its existing rules.

Live equity at or below either applicable floor breaches inclusively. Risk and liquidation belong
to the Engine and use exact Decimal/numeric(24,8) values. Claims are idempotent; cancellation and
liquidation settle before final failure.

Consistency = best profitable broker day / total net profit × 100. At or below 50% passes; above
50% holds completion while trading remains active. The 12% target passes at equality on realized
net profit. No new formula or automatic review submission is introduced.

New paid order item → one challenge → one phase → one attempt → one trading account. Bundles
may purchase multiple independent one-step accounts. No later evaluation accounts are created.
The existing 30-day first-closed-trade clock and unrelated trading restrictions remain.

## Historical safety

Historical models, phase rows, public IDs, purchase snapshots, trades, and risk evidence remain
readable and auditable. New sales use a separate `PIPZORA_ONE_STEP` model. Historical accounts still
resolve their immutable purchased rule row by `model_rule_version_id`; normalization must not change that row. Do not
reinterpret old purchases, including paid orders still awaiting provisioning. Generic multi-phase
storage and historical lifecycle support remain for existing contracts only.

## Administration and inventory

Core one-step business rules are fixed; the legacy mutable-rule endpoint must reject publication
for this model. Historical definitions are shown as archived. Inventory windows support all six
sizes and require an explicit allocation; migration does not fabricate stock or alter old
reservations. Old checkouts keep their purchased snapshot and may settle under that contract.

Challenge Review API/UI and automatic qualification → review queue are deferred.
