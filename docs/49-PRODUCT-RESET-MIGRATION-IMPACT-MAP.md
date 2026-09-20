# 49 — Product Reset Repository Migration Impact Map

**Document Version:** 2.0.0
**Status:** CANONICAL MIGRATION BLUEPRINT
**Implementation Status:** REQUIRED MIGRATION (Read-only analysis; no code modified in this phase)
**Target:** Engineering, CTO, and Antigravity Implementation Agents
**Authority:** Companion to Canonical Docs 44, 45, 46, 47, and 48.

---

## 1. Executive Summary

This document provides a comprehensive technical reconnaissance of the Pipzora V2 repository (`c31725e7c0fbdb3cd0fa62bf269c24ac93b262dc`), analyzing the gap between the current implementation and the canonical Pipzora Labs product system.

### Key Architectural Deltas
1. **Challenge Catalogue:** Current system hardcodes 3 generic step types (`ONE_STEP`, `TWO_STEP`, `THREE_STEP`) and 10 account sizes ($1K–$512K). The canonical system requires **exactly 24 models** with **$5K and $10K** options ($10 / $15 pricing).
2. **Order Architecture:** Current database enforces a 1:1 relationship between `challenge_orders` and `challenges`, with checkout locked to a single product ID. The canonical system requires a **1:N Order to Order Items** model for "Build Your Bundle" (up to 10 accounts per order).
3. **Inventory Subsystem:** Current system has no dynamic inventory engine. The canonical system requires real-time model + size allocation windows with atomic reservations.
4. **Risk & Progression Engine:** Current Engine evaluates scalping (< 5 min), broker-timezone daily resets, and static 20% consistency gates. The canonical system requires UTC daily resets, intraday closed-balance HWM, fully trailing EOD HWM, no scalping restrictions, model-specific green-day/profitable-day gates, and custom rules (Precision score matrix, Axis risk per idea).
5. **Universal Pipzora Funded:** Current codebase implements dual funded modes (Scaling vs. Non-Scaling) with paid funded resets. The canonical system requires a single Universal Funded Account with a 2% static loss floor ($4,900 / $9,800), zero daily loss, weekly tiered payout splits (70/80/90/100), and no paid resets.
6. **Rule Mutability:** Current system enforces immutable purchase snapshots. The canonical system requires mutable rules with audit history and active-account impact.

---

## 2. Comprehensive Repository Impact Matrix

| Domain & Feature Area | Current Implementation Contract | Canonical Target Contract | Files / Modules Affected | DB Change? | Migration? | Engine? | API? | Web? | Admin? | Test? | Risk | Dependencies |
| :--- | :--- | :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **1. Product Definitions & DB Catalogue** | 3 generic types (`ONE_STEP`, `TWO_STEP`, `THREE_STEP`); 10 sizes ($1K–$512K); linear price ($1/1K); hardcoded targets | Exactly 24 models; $5K and $10K sizes; universal price ($10/$15); model-specific rules | `packages/database/src/schema/challenges/challenge-products.ts`<br>`packages/database/src/schema/challenges/challenges.ts`<br>`apps/api/src/modules/challenges/domain/challenge-domain.ts` | **YES** | **YES** | **YES** | **YES** | **YES** | **YES** | **YES** | High | Database migrations; schema update |
| **2. Challenge Catalogue API & Read Surfaces** | Serves 3 products with hardcoded 30-day duration, 15%/7.5%/6% targets, 2% daily loss, 4% max DD | Serves 24 models with accurate steps, targets, daily loss, overall trailing loss, green days, consistency, and duration | `apps/api/src/modules/commerce/presentation/commerce-api.controller.ts`<br>`apps/api/src/modules/commerce/application/commerce-api-use-cases.ts`<br>`apps/api/src/modules/commerce/infrastructure/drizzle-commerce-read-persistence.ts` | **NO** | **NO** | **NO** | **YES** | **YES** | **NO** | **YES** | Med | Domain model refactor |
| **3. Pricing & Order Creation** | Computes price as `$1 * (size / 1000)`; supports paid reset pricing; checkout takes single `challengeProductId` | Universal: 5K=$10, 10K=$15; no paid resets; checkout accepts array of items (up to 10) | `apps/api/src/modules/commerce/domain/commerce-domain.ts`<br>`apps/api/src/modules/commerce/application/create-challenge-order.ts`<br>`packages/database/src/schema/commerce/challenge-checkouts.ts`<br>`packages/database/src/schema/commerce/challenge-orders.ts` | **YES** | **YES** | **NO** | **YES** | **YES** | **YES** | **YES** | High | Checkout schema redesign; BTCPay invoice grouping |
| **4. Multi-Item Bundle Checkout** | Single product per checkout; quantity 1..10 must be identical product; 1 checkout = 1 order | "Build Your Bundle" allows mixed models, mixed sizes, same model multiple qty; up to 10 total accounts | `packages/database/src/schema/commerce/challenge-checkouts.ts`<br>`apps/api/src/modules/commerce/presentation/commerce-api.schemas.ts`<br>`apps/api/src/modules/web/src/routes/challenge-checkout-route.tsx` | **YES** | **YES** | **NO** | **YES** | **YES** | **NO** | **YES** | High | Cart state; atomic checkout transaction |
| **5. Inventory & Sales Windows** | No inventory subsystem; unlimited sales assumed | Sales windows per model+size; allocated, sold, reserved, remaining; atomic 10-min reservation; real stock badging | *(NEW MODULE)* `packages/database/src/schema/commerce/challenge-inventory.ts`<br>`apps/api/src/modules/commerce/application/inventory-service.ts`<br>`apps/admin/src/routes/inventory-route.tsx` | **YES** | **YES** | **NO** | **YES** | **YES** | **YES** | **YES** | High | New inventory tables; reservation reaper job |
| **6. Order Fulfillment & Idempotency** | Fulfills $Q$ copies of identical product; unique constraint `challenges.challengeOrderId` | Fulfills 1:N heterogeneous items; each item creates distinct challenge, trading account, and phase | `apps/api/src/modules/commerce/application/fulfill-paid-challenge-order.ts`<br>`apps/api/src/modules/commerce/infrastructure/drizzle-commerce-persistence.ts`<br>`packages/database/src/schema/challenges/challenges.ts` | **YES** | **YES** | **NO** | **YES** | **NO** | **YES** | **YES** | High | Remove `unique` on `challenges.challenge_order_id` or add `challenge_order_items` |
| **7. Evaluation Risk: Daily Loss** | Broker calendar timezone; daily reference = `max(EOD Balance, EOD Equity)`; broker 00:00 reset | 00:00:00 UTC reset; daily reference = highest INTRADAY CLOSED BALANCE; floating profit ignored; live equity breach | `apps/engine/src/modules/risk/domain/challenge-risk.ts`<br>`apps/engine/src/modules/risk/infrastructure/drizzle-challenge-risk-persistence.ts`<br>`apps/engine/src/modules/risk/infrastructure/configured-broker-calendar.ts` | **YES** | **YES** | **YES** | **YES** | **YES** | **NO** | **YES** | High | Engine tick evaluation; UTC daily reset worker |
| **8. Evaluation Risk: Overall Trailing DD** | Trailing high-water mark raised on balance ticks; legacy docs reference static variants | Fully trailing from highest EOD closed balance; does not lock at start; live equity breach; Formula B dynamic % of HWM | `apps/engine/src/modules/risk/domain/challenge-risk.ts`<br>`apps/engine/src/modules/risk/infrastructure/drizzle-challenge-risk-persistence.ts` | **YES** | **YES** | **YES** | **NO** | **YES** | **NO** | **YES** | High | HWM update logic; Formula B implementation |
| **9. Settled Metrics & Green Days** | Aggregates daily P&L by broker trading day; enforces <5 min scalping ratio (&le;20%) | UTC trading day; removes scalping limit; calculates green days (&ge;+0.30%, &ge;+0.25%), profitable weeks (&ge;+0.75%) | `apps/engine/src/modules/challenge-rules/infrastructure/drizzle-settled-execution-metrics.ts`<br>`apps/engine/src/modules/challenge-rules/domain/challenge-progress.ts` | **YES** | **YES** | **YES** | **YES** | **YES** | **NO** | **YES** | Med | Metric aggregation query refactor |
| **10. Phase Completion & Auto-Close** | Checks target reached, 20% consistency, 20% scalping limit; moves to `PENDING_ADMIN_REVIEW` | Checks closed-balance target, consistency, min days, green/profitable days, model rules; auto-closes positions on pass | `apps/api/src/modules/challenges/domain/completion-policy.ts`<br>`apps/api/src/modules/challenges/application/challenge-use-cases.ts`<br>`apps/engine/src/modules/orders/application/position-liquidation.ts` | **NO** | **NO** | **YES** | **YES** | **YES** | **YES** | **YES** | Med | Completion policy rewrite |
| **11. Model-Specific Rule Engines** | No support for custom scoring or idea risk aggregation | Implements Precision 100/100 Pipzora Score and Axis combined trading idea risk (&le;1%) | `apps/engine/src/modules/challenge-rules/domain/`<br>`apps/engine/src/modules/risk/domain/live-position-risk.ts` | **YES** | **YES** | **YES** | **YES** | **YES** | **YES** | **YES** | High | Position grouping by symbol+direction; planned risk |
| **12. News Restrictions** | 5 minutes before to 5 minutes after; 1st warning, 2nd breach | 3 minutes before to 3 minutes after; 1st Strike 1, 2nd Breach; platform auto-close capability | `apps/engine/src/modules/challenge-rules/domain/news-restriction.ts`<br>`packages/database/src/schema/risk/news-rule-events.ts` | **NO** | **NO** | **YES** | **YES** | **YES** | **NO** | **YES** | Med | Time window change; news feed integration |
| **13. Universal Pipzora Funded** | Scaling mode (50/50 split) vs Non-Scaling mode (100/0 split); paid funded resets | Universal Funded: 2% static loss ($4,900 / $9,800), zero daily loss, weekly 70/80/90/100 split, no paid resets | `packages/database/src/schema/funded/funded-accounts.ts`<br>`apps/api/src/modules/funded/domain/`<br>`apps/api/src/modules/payouts/domain/payout-policy.ts`<br>`apps/engine/src/modules/risk/domain/funded-risk.ts` | **YES** | **YES** | **YES** | **YES** | **YES** | **YES** | **YES** | High | Remove mode selection; implement tiered weekly split |
| **14. KYC Compliance Gating** | KYC cases tied to `source_challenge_id`; required before funded creation | KYC required before funded activation; verified at user identity level | `packages/database/src/schema/compliance/kyc-cases.ts`<br>`apps/api/src/modules/compliance/application/kyc-service.ts`<br>`apps/api/src/modules/funded/infrastructure/drizzle-funded-persistence.ts` | **YES** | **YES** | **NO** | **YES** | **YES** | **YES** | **YES** | Med | Gating refactor from challenge-level to trader-level |
| **15. Platform Funded Capacity Gating** | Enforces max 10 active challenges and 10 active funded accounts in `platform_limits` table | Blocks new challenge checkout if trader currently holds max funded accounts (default 10) | `packages/database/src/schema/system/platform-limits.ts`<br>`apps/api/src/modules/commerce/application/create-challenge-order.ts` | **NO** | **NO** | **NO** | **YES** | **YES** | **YES** | **YES** | Low | Pre-checkout validation logic |
| **16. Mutable Admin Rules & Auditing** | Rule snapshot immutable per account for life; audit logs general admin mutations | Admin rules mutable; changes impact active accounts; comprehensive audit history per rule change | `packages/database/src/schema/admin/rule-audit-history.ts`<br>`apps/api/src/modules/admin/application/rule-mutation-service.ts`<br>`apps/admin/src/routes/product-config-route.tsx` | **YES** | **YES** | **YES** | **YES** | **NO** | **YES** | **YES** | High | Dynamic rule engine; audit ledger table |
| **17. Trader Web UI** | 3-card catalog; $1K-$512K selector; single product checkout; static/trailing text | 24-model catalogue (1-Step, 2-Step, 3-Step); $5K/$10K toggle; Build Your Bundle; real inventory badging | `apps/web/src/routes/challenge-catalog-route.tsx`<br>`apps/web/src/routes/challenge-checkout-route.tsx`<br>`apps/web/src/lib/public-api.ts` | **NO** | **NO** | **NO** | **NO** | **YES** | **NO** | **YES** | High | Comprehensive frontend redesign |
| **18. Admin Portal UI** | View orders, traders, payment reviews; no product config or inventory management | Dedicated Challenge Inventory Dashboard, Product Config Editor, Rule Audit Ledger, Multi-Item Order Detail | `apps/admin/src/routes/`<br>`apps/admin/src/components/admin-shell.tsx`<br>`apps/admin/src/lib/admin-api.ts` | **NO** | **NO** | **NO** | **NO** | **NO** | **YES** | **YES** | High | New admin views and API integrations |

---

## 3. Detailed File-by-File Impact Reconnaissance

### 3.1 Database & Migrations (`packages/database`)
- **`packages/database/src/schema/challenges/challenge-products.ts`:**
  Current CHECK constraint restricts `challenge_type` to `('ONE_STEP', 'TWO_STEP', 'THREE_STEP')`. Must expand to support the 24 canonical model identifiers or separate `model_name` from step structure. `account_size` must be restricted to `5000.00000000` and `10000.00000000`. `base_price` must reflect `$10` and `$15`.
- **`packages/database/src/schema/challenges/challenges.ts`:**
  `challenge_order_id` has a `.unique()` constraint, enforcing a strict 1:1 relationship between orders and challenges. For multi-account bundles, this constraint must be removed, or a dedicated `challenge_order_items` junction table must be introduced.
- **`packages/database/src/schema/commerce/challenge-checkouts.ts`:**
  Currently stores a single `challenge_product_id` and single snapshot. Must be refactored into a master-detail structure (`challenge_checkouts` + `challenge_checkout_items`) to allow mixed models and sizes in one bundle checkout.
- **`packages/database/src/schema/commerce/challenge-orders.ts`:**
  Currently stores a single `challenge_product_id`. Must be refactored to support multiple order items.
- **`packages/database/src/schema/commerce/challenge-reset-orders.ts`:**
  **Marked for deprecation.** Paid challenge resets are eliminated.
- **`packages/database/src/schema/commerce/refunds.ts`:**
  **LEGACY IMPLEMENTATION ARTIFACT.** The target product runtime enforces a global NO-REFUND invariant across all challenge purchases. Existing database tables (`refunds`), payment statuses (`REFUNDED`), and related refund permissions/services are legacy historical implementation artifacts and must NOT be interpreted as target runtime functionality. Implementation cleanup is deferred to a later controlled engineering block.
- **`packages/database/src/schema/funded/funded-accounts.ts`:**
  `mode` column (`'NON_SCALING' | 'SCALING'`) and `PENDING_MODE_SELECTION` status must be deprecated in favor of the Universal Pipzora Funded specification.
- **`packages/database/src/schema/funded/scaling-*.ts`:**
  All scaling tables (`scaling_cycles`, `scaling_generations`, `scaling_progress`, `scaling_reviews`, `scaling_target_operations`) become legacy/dormant under the universal funded standard.

### 3.2 Trading & Risk Engine (`apps/engine`)
- **`apps/engine/src/modules/risk/domain/challenge-risk.ts`:**
  Update daily loss and max drawdown evaluation logic. Daily loss floor must trail intraday closed balance and reset at 00:00:00 UTC. Trailing max drawdown must trail highest EOD closed balance without locking at start balance.
- **`apps/engine/src/modules/risk/infrastructure/configured-broker-calendar.ts`:**
  Refactor or replace with UTC calendar boundaries for all evaluation daily loss resets and trading-day derivations.
- **`apps/engine/src/modules/challenge-rules/domain/challenge-progress.ts`:**
  Remove hardcoded `CHALLENGE_PERCENTAGE_LIMIT = "20"`. Remove scalping classification (`SCALPING_HOLDING_PERIOD_MS`). Implement model-specific consistency percentages (15%, 20%, 25%, 30%, 35%) and profit targets.
- **`apps/engine/src/modules/challenge-rules/domain/news-restriction.ts`:**
  Update news window duration from 5 minutes to 3 minutes before and after. Implement strike ladder (Strike 1 warning, Strike 2 breach). The repository currently defines generic schema (`economic_events`) and domain ports, but has no live calendar feed or synchronization pipeline. TARGET: Forex Factory High Impact calendar synchronization; CURRENT IMPLEMENTATION: not yet migrated/implemented.
- **`apps/engine/src/modules/challenge-rules/infrastructure/drizzle-settled-execution-metrics.ts`:**
  Remove scalping aggregate persistence. Add green-day tracking (&ge; +0.30%, &ge; +0.25%) and profitable week tracking (&ge; +0.75%).

### 3.3 Backend API (`apps/api`)
- **`apps/api/src/modules/commerce/application/create-challenge-order.ts`:**
  Refactor from single product order creation to multi-item bundle creation. Implement atomic inventory reservation and active funded account limit pre-check.
- **`apps/api/src/modules/commerce/application/fulfill-paid-challenge-order.ts`:**
  Refactor fulfillment loop to iterate over all items in the order, generating distinct challenge and trading account entities.
- **`apps/api/src/modules/challenges/domain/completion-policy.ts`:**
  Rewrite completion policy to remove scalping checks and add verifications for minimum trading days, green days, profitable weeks, and model-specific rules.
- **`apps/api/src/modules/payouts/domain/payout-policy.ts`:**
  Replace 100/0 non-scaling policy with the canonical tiered split progression (70% &rarr; 80% &rarr; 90% &rarr; 100%) tracked per funded account instance.

### 3.4 Trader Web Portal (`apps/web`)
- **`apps/web/src/routes/challenge-catalog-route.tsx`:**
  Replace current 3-card catalog with the 24-model catalogue organized into 1-Step, 2-Step, and 3-Step groupings. Provide $5K and $10K account size toggles. Remove all static drawdown references.
- **`apps/web/src/routes/challenge-checkout-route.tsx`:**
  Build "Build Your Bundle" cart and checkout UI, displaying multi-item summaries, line totals, real inventory badges, and the 10-minute reservation countdown.
- **`apps/web/src/lib/public-api.ts`:**
  Update DTOs for challenge products, order items, and checkout requests.

### 3.5 Admin Portal (`apps/admin`)
- **`apps/admin/src/routes/`:**
  Create new administrative screens for **Challenge Inventory** (`/admin/inventory`) and **Product Configuration** (`/admin/products`), and update Order Detail (`/admin/orders/:id`) to display multi-item fulfillment breakdowns.

---

## 4. Resolved Canonical Business Policies

All 9 previously discovered implementation-blocking business decisions have been officially resolved by CTO/Product Leadership. There are **0 open business decisions remaining**.

### 1. Trailing Drawdown Floor Distance Formula: RESOLVED (Formula B)
- **Formula B (Dynamic % of HWM) is Canonical:**
  - **Daily Loss Floor:** $\text{Daily Closed HWM} \times (1 - \text{configured daily-loss \%})$.
    - Daily HWM = highest **INTRADAY CLOSED BALANCE** during current UTC trading day (resets 00:00:00 UTC). Floating profit does not raise HWM.
    - Example: HWM $10,400, Daily loss 2%, Floor = $\$10,400 \times 0.98 = \$10,192.00$. Live equity $\le \$10,192.00$: Breach.
  - **Overall Trailing Floor:** $\text{Overall EOD Closed HWM} \times (1 - \text{configured overall-loss \%})$.
    - Overall HWM = highest **EOD CLOSED BALANCE** achieved. Fully trailing; **NEVER locks at initial account balance**.
    - Example: Record EOD closed balance $11,000, Overall loss 5%, Floor = $\$11,000 \times 0.95 = \$10,450.00$. Live equity $\le \$10,450.00$: Breach.

### 2. Weekly Payout Calendar Schedule: RESOLVED (Rolling 7-Day Cycle)
- **Rolling 7-Day Cycle per Funded Account:**
  - Anchored strictly to each funded account's individual **ACTIVATION TIMESTAMP**.
  - First eligible payout: 7 days after funded activation (subject to standard eligibility requirements).
  - Subsequent cycles: every 7 days for that funded account instance.
  - There is no firm-wide common weekly payout day.
  - Payout split progression (70% $\rightarrow$ 80% $\rightarrow$ 90% $\rightarrow$ 100%) is tracked per funded account instance.

### 3. Pipzora Precision: "Average Planned Risk" Formula: RESOLVED
- **Formula & Measurement:**
  - Planned risk is determined from entry/exposure to configured stop-loss relative to **INITIAL PHASE BALANCE**:
    $$\text{Planned Risk \%} = \frac{\text{Maximum Planned Loss at Configured Stop-Loss}}{\text{Initial Phase Balance}} \times 100$$
  - For combined trading ideas, calculate the combined planned loss.
  - Average Planned Risk is the arithmetic average of planned-risk percentages across qualifying trading ideas in that Precision evaluation.
  - **Mandatory Stop-Loss:** A trading idea opened WITHOUT a valid configured stop-loss does NOT satisfy the planned-risk scoring condition (0 / 15 points awarded). Because Precision requires an exact 100 / 100 score, every idea must have a valid stop-loss to qualify. Realized P&L is never reinterpreted as planned risk.

### 4. Pipzora Axis: Combined Trading Idea Boundary: RESOLVED
- **Definition:** Multiple positions belong to ONE trading idea when they share the **SAME SYMBOL** and **SAME DIRECTION**.
- **Boundary:** The trading idea remains active continuously until ALL positions for that symbol + direction are fully closed (net exposure becomes ZERO).
- **Subsequent Trades:** A later new position opened in that symbol + direction starts a brand-new trading idea.
- **Risk Limit:** Combined planned risk across all positions in the active trading idea must not exceed the configured **1%** limit.

### 5. Authoritative High-Impact News Provider & Symbol Mapping: RESOLVED
- **Authoritative Provider:** **FOREX FACTORY**.
- **Restricted Scope:** Restricted strictly to events where **EVENT IMPACT = HIGH** (Red Folder events in Forex Factory UI; not to be confused with red-colored actual economic data figures).
- **Server-Side Authority:** The Pipzora platform fetches and synchronizes Forex Factory calendar data server-side via structured export/feed formats and periodic automated refreshes. The browser is never the news authority.
- **Symbol Applicability:** Backend/admin configuration provides authoritative mapping from event/currency to affected instruments. Speculative frontend mappings are prohibited.
- **Implementation Status:**
  - *TARGET:* Forex Factory High Impact calendar synchronization.
  - *CURRENT IMPLEMENTATION:* Not yet migrated/implemented (requires scheduled ingestion worker).

### 6. Overlapping Sales Window Precedence: RESOLVED
- **Admin Configuration Choice:** Supported modes are **ADDITIVE** or **EXCLUSIVE**.
  - **ADDITIVE:** Capacity from all active windows for that model + size contributes together to the available inventory pool.
  - **EXCLUSIVE:** Only one window controls availability. The administrator must explicitly establish a precedence / priority ranking. If ambiguous, the configuration is rejected or held invalid until admin resolves priority. No silent tie-breaking.

### 7. Late Payment Confirmation After Reservation Expiry: RESOLVED
- **Policy: OPERATIONAL MANUAL REVIEW:**
  - If cryptocurrency payment confirms after the 10-minute reservation timer has expired and inventory was released, the platform must NOT automatically fulfill, auto-consume replacement units, oversell, duplicate fulfill, reverse payment, or refund.
  - The order enters an explicit operational **`MANUAL_REVIEW`** state for administrative inspection and resolution.
  - **Permitted Outcomes:** (1) Manual discretionary fulfillment if valid inventory is explicitly allocated by admin; or (2) Keep manual review pending if inventory cannot currently be allocated.
  - **Strict No-Refund Invariant:** ALL challenge purchases are final. There is NO refund outcome (no automatic refunds, no manual refunds, no BTCPay refund API, no blockchain reversals, no wallet/promo credits).
  - Provider webhook processing remains strictly idempotent (no duplicate review cases, no duplicate challenges, no duplicate inventory consumption).

### 8. Live Rule Mutation Transition Semantics on Active Accounts: RESOLVED
- **Policy: IMMEDIATELY EFFECTIVE:**
  - Administrative rule modifications affecting active accounts take effect immediately upon publish/commit. No next-day delay, no future-only restriction.
  - Authoritative `effective_timestamp` recorded. Past trade history is NOT rewritten.
  - Current live account state is evaluated immediately under the newly effective rule. If an active account's current state violates the new limit, normal risk evaluation may breach the account immediately.
  - Full audit logging required: admin ID, old value, new value, affected scope, effective timestamp, reason, config/rule version.

### 9. Green Day / Qualifying Week Percentage Basis: RESOLVED
- **Basis: INITIAL PHASE BALANCE:**
  - Percentage-based requirements (+0.30% Green Day, +0.25% Qualifying Profitable Day, +0.75% Qualifying Week) use the **INITIAL PHASE BALANCE** as the denominator.
  - Required daily net profit: $\text{Initial Phase Balance} \times \text{Configured Percentage}$ ($15 on 5K, $30 on 10K for +0.30%).
  - Measured on **NET CLOSED P&L** after commissions, swaps, financing, and fees.
  - Daily starting balance, current HWM, equity high, or floating profit are NOT used as the denominator.
  - Qualifying week aggregates applicable net closed P&L for the defined week relative to initial phase balance.

---

## 5. Summary of Open Business Decisions

**OPEN BUSINESS DECISIONS REMAINING: 0**
All product, risk, inventory, checkout, news, and admin transition policies have been formally decided and locked. Implementation teams can proceed directly with architectural and execution planning without blocking on business specifications.
