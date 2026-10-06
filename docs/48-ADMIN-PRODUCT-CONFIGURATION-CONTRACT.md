# 48 — Admin product configuration

Current qualification: [P0-004B](P0-004B-AUTO-QUALIFICATION.md). New One-Step v2 purchases use inclusive 40%; purchased v1 remains 50%. Historical Two/Three-Step rules remain captured. The equity target is evaluated only after authoritative settlement, with no open positions or pending orders.

Current new-sale authority: [P0-002A](P0-002A-BUSINESS-MODEL.md). Historical-only examples do not define purchasable products.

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

Historical models, phase rows, public IDs, purchase snapshots, trades, and risk evidence remain
readable and auditable. New sales use a separate `PIPZORA_ONE_STEP` model. Historical accounts still
resolve their original model's active rule row; normalization must not change that row. Do not
reinterpret old purchases, including paid orders still awaiting provisioning. Generic multi-phase
storage and historical lifecycle support remain for existing contracts only.

Current one-step core business rules are fixed; rule publication for `PIPZORA_ONE_STEP` is rejected.
Generic mutable-rule infrastructure remains for historical contracts. Normalization never publishes
a new rule into an old model. Any separately authorized legacy mutation retains its audit requirements.

## 3. Comprehensive Rule Audit History

Every administrative adjustment to any product, risk, inventory, or platform rule must be recorded in an immutable audit ledger (`rule_audit_history`).

### 3.1 Audit Record Schema
Each audit record captures:
1. `audit_id`: Unique identifier (UUID).
2. `admin_id`: Authenticated admin user ID who initiated the change.
3. `timestamp`: ISO 8601 UTC timestamp of execution.
4. `target_entity`: Configuration entity altered (e.g. `CHALLENGE_MODEL_01_PULSE`, `GLOBAL_BUNDLE_SETTINGS`, `FUNDED_RISK_POLICY`).
5. `attribute_name`: Specific parameter modified (e.g. `daily_loss_percent`, `max_accounts_per_order`).
6. `old_value`: Serialized previous value.
7. `new_value`: Serialized updated value.
8. `reason`: Mandatory plain-text justification entered by the admin.
9. `effective_timestamp`: Exact moment the rule takes effect in engine evaluation.
10. `affected_scope`: Scope of accounts impacted:
    - `FUTURE_ONLY`: Applies solely to accounts purchased after `effective_timestamp`.
    - `ACTIVE_AND_FUTURE`: Applies to currently active trading accounts and all future accounts.
    - `SPECIFIC_ACCOUNTS`: Applies to a targeted subset of account IDs.
11. `rule_version_id`: Monotonically incremented configuration version identifier.

---

## 5. Platform Configuration Scopes & Default Settings

The Admin Portal configuration center exposes dedicated controls across three primary operational domains:

### 5.1 Bundle Checkout Settings
- `bundle_checkout_enabled`: Boolean (Default: `TRUE`).
- `max_accounts_per_order`: Integer `1..20` (Default: **10**).
- `allow_same_model_multiple_qty`: Boolean (Default: `TRUE`).
- `allow_mixed_models`: Current catalog contains only the one-step model.
- `allow_mixed_account_sizes`: Boolean (Default: `TRUE`).
- `bundle_discount_percent`: Decimal (Default: **0.00%** / None).
- `checkout_reservation_duration_minutes`: Integer `5..60` (Default: **10 minutes**).
- *(Note: Legacy "Allow Mixed Drawdown Types" toggle is completely deleted).*

### 5.2 Universal Pipzora Funded Settings
- `max_active_funded_accounts_per_trader`: Integer `1..50` (Default: **10**).
- `funded_static_max_loss_percent`: Decimal (Default: **2.00%**).
- `funded_min_payout_amount`: Decimal (Default: **$50.00**).
- `funded_payout_schedule`: Enum (Default: **WEEKLY**).
- `funded_inactivity_days`: Integer (Default: **30 days**).
- `funded_ea_allowed`: Boolean (Default: `FALSE` / Locked).

### 5.3 Challenge Inventory Window Settings
- Controls per Model + Size: Start/End dates, Unlimited/Limited mode toggle, Allocated inventory quantity, Low-stock notification threshold (Default: **10%**), and Window Pause/Resume toggles.
