# 48 — Admin Product Configuration & Mutable Rules Contract

**Document Version:** 2.0.0
**Status:** CANONICAL TARGET CONTRACT (Authoritative Admin Configuration Baseline)
**Implementation Status:** REQUIRED MIGRATION (Current codebase enforces immutable purchase-time snapshots)
**Authority:** Overrides the legacy immutable rule snapshot enforcement architecture across `01-PRODUCT-REQUIREMENTS.md`, `04-BUSINESS-RULES.md`, `08-RBAC-PERMISSIONS.md`, and `14-ADMIN-PORTAL.md`.

---

## 1. Major Architectural Paradigm Shift: Admin Rules are Mutable

The previous platform policy—stating that *"purchased accounts remain permanently and immutably pinned to their purchase-time rule version for the lifetime of the account"*—is **officially revoked and superseded**.

### 1.1 Canonical Mutability Principle
- **ADMIN RULES ARE MUTABLE.**
- Authorized administrators (`SUPER_ADMIN`) possess the authority to dynamically adjust:
  - Challenge model configurations (profit targets, minimum days, consistency ratios, duration caps).
  - Live risk limits (daily loss percentages, overall drawdown allowances, leverage caps).
  - Universal Pipzora Funded rules (funded static maximum loss floors, weekly payout parameters).
  - Commercial terms (evaluation pricing, account size options, promotional rules).
  - Macroeconomic news policies (window durations, strike limits).
  - Inventory drops and sales window parameters.
  - Bundle checkout capacity and combination toggles.
- **Impact on Active Accounts:** Administrative modifications **MAY directly affect already-active trading and evaluation accounts** in real time, subject to administrative scope selection.

---

## 2. Purchase Snapshot vs. Live Enforcement

To maintain legal, financial, and evidentiary compliance, the platform distinguishes between **Audit Evidence** and **Live Enforcement**:

```
+--------------------------------------------------------------------------------+
|                         CHALLENGE ACCOUNT RULE CONTEXT                         |
+------------------------------------+-------------------------------------------+
|      HISTORICAL AUDIT EVIDENCE     |          LIVE ENGINE ENFORCEMENT          |
|    (Purchase-Time Rule Snapshot)   |          (Mutable Admin Config)           |
+------------------------------------+-------------------------------------------+
| - Captured at order fulfillment.   | - Evaluated on every tick and EOD reset.  |
| - Stored immutably in DB record.   | - References current active rule version. |
| - Provides customer support proof. | - Updates dynamically when admin mutates. |
| - NOT the live enforcement anchor. | - Governs live breach & pass decisions.   |
+------------------------------------+-------------------------------------------+
```

### 2.1 Audit & Version Invariants
- **INVARIANT-ADM-01 (Purchase Snapshot Retention):** Every challenge account and funded instance permanently retains its original purchase-time snapshot and rule version for historical evidence, dispute resolution, and contractual audit.
- **INVARIANT-ADM-02 (Dynamic Enforcement):** The Trading and Risk Engines evaluate live accounts against the **Active Rule Configuration** designated by the administrator, rather than being permanently bound to the historical snapshot.

---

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

## 4. Live Rule Mutation & Effective-Time Semantics (Canonical Resolution)

Administrative rule modifications affecting active accounts are **IMMEDIATELY EFFECTIVE** upon successful publication and commit by an authorized administrator. The legacy open decision regarding grace periods or delayed effective dates is officially resolved.

### 4.1 Immediate Effective Timing
- **Zero Propagation Delay:** There is no next-day delay, no end-of-day waiting boundary, no future-only restriction, and no immutable purchased-rule enforcement.
- **Authoritative Timestamp:** Every administrative mutation persists an exact `effective_timestamp`.
- **Prospective Forward Authority:** From `effective_timestamp` forward, the newly configured rule is the sole governing authority for all accounts within the affected scope.
- **Historical Non-Retroactivity:** The system does **NOT** rewrite past trade executions, historical closed balances, or past daily snapshots as if the new rule had existed previously.
- **Immediate State Evaluation & Breach:** Active accounts are evaluated against the new rule using their **CURRENT live equity and state**. If an active account's current equity or performance metrics violate the newly effective rule at `effective_timestamp` (e.g. daily loss limit lowered from 3% to 2% when the account is currently floating at -2.2% loss), normal authoritative risk evaluation **breaches the account immediately**.
- **Deliberate & Audited:** This immediate breach behavior is canonical, deliberate, and fully audited.

### 4.2 Comprehensive Audit History Requirement
To preserve historical evidence and protect against arbitrary modifications, every rule change must durably record:
1. `admin_id`: Authenticated identity of the administrator.
2. `timestamp`: Exact UTC execution time.
3. `effective_timestamp`: Exact moment enforcement activated.
4. `target_entity` & `attribute_name`: Exact configuration parameter modified.
5. `old_value` & `new_value`: Serialized before/after states.
6. `affected_scope`: Clear enumeration of affected accounts (`ACTIVE_AND_FUTURE`, `FUTURE_ONLY`, or `SPECIFIC_ACCOUNTS`).
7. `reason`: Plain-text administrative justification.
8. `rule_version_id`: Monotonically incremented version number.

---

## 5. Platform Configuration Scopes & Default Settings

The Admin Portal configuration center exposes dedicated controls across three primary operational domains:

### 5.1 Bundle Checkout Settings
- `bundle_checkout_enabled`: Boolean (Default: `TRUE`).
- `max_accounts_per_order`: Integer `1..20` (Default: **10**).
- `allow_same_model_multiple_qty`: Boolean (Default: `TRUE`).
- `allow_mixed_models`: Boolean (Default: `TRUE`).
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
