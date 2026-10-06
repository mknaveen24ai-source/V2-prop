# 45 — Challenge risk and qualification contract

Current qualification: [P0-004B](P0-004B-AUTO-QUALIFICATION.md). New One-Step v2 purchases use inclusive 40%; purchased v1 remains 50%. Historical Two/Three-Step rules remain captured. The equity target is evaluated only after authoritative settlement, with no open positions or pending orders.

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
at 00:00 UTC, 4% TRAILING maximum DD with NO LOCK, and a 40% consistency completion gate for new v2 sales.
Funded accounts have 2% daily DD at 00:00 UTC and 2% STATIC maximum DD from the funded starting
balance (approved scaling baseline for historical scaling contracts). No challenge profit target
applies after funding. Existing funded architecture has no ongoing consistency rule.

See [P0-002A](P0-002A-BUSINESS-MODEL.md) for exact reference, boundary, consistency, and historical safety semantics.

Historical models, phase rows, public IDs, purchase snapshots, trades, and risk evidence remain
readable and auditable. New sales use a separate `PIPZORA_ONE_STEP` model. Historical accounts still
resolve their original model's active rule row; normalization must not change that row. Do not
reinterpret old purchases, including paid orders still awaiting provisioning. Generic multi-phase
storage and historical lifecycle support remain for existing contracts only.

Qualification computes eligibility only in this task. Challenge Review API/UI and automatic review submission remain deferred.
The 30-day duration clock starts at the first closed trade. Existing trading restrictions remain.
Historical specialty qualification infrastructure stays available for old contracts; none is offered in the current catalog.
