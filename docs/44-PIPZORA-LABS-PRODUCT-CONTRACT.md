# 44 — Pipzora Labs Canonical Product Contract

**Document Version:** 2.0.0
**Status:** CANONICAL TARGET CONTRACT (Authoritative Product Baseline)
**Implementation Status:** REQUIRED MIGRATION (Current repository code differs and requires implementation)
**Authority:** Supersedes legacy product catalogues, legacy pricing models, legacy 10 account sizes, and all legacy static evaluation variants in `01-PRODUCT-REQUIREMENTS.md`, `04-BUSINESS-RULES.md`, and `11-CHALLENGE-RULES.md`.

---

## 1. Executive Summary & Architectural Reset

Pipzora Labs operates a reset proprietary trading product system consisting of **exactly 24 canonical challenge models**. The previous challenge catalogue, generic 3-model structures, 10 account sizes ($1,000–$512,000), static evaluation products, and paid challenge reset orders are **fully deprecated and superseded**.

### 1.1 Core Architectural Principles
1. **Exactly 24 Challenge Models:** 8 × 1-Step models, 8 × 2-Step models, and 8 × 3-Step models.
2. **Account Sizes are Options Within Models:** Every model supports only **$5,000** and **$10,000** account sizes. These are account size options within each model, **not** separate challenge models (there are 24 models, not 48).
3. **Universal Pricing:**
   - **$5,000 Evaluation Account:** **$10**
   - **$10,000 Evaluation Account:** **$15**
   - Pricing is universal across all 24 models regardless of step count, target percentage, daily loss limit, or model difficulty.
4. **Universal Trailing Drawdown (No Static Evaluation):** **All 24 challenge models use trailing drawdown exclusively.** There are zero static evaluation products, zero static variants, and zero customer-facing drawdown selectors.
5. **No Paid Resets / No Activation Fees:** There is no paid reset product. A failed evaluation account requires purchasing a new challenge. There are no funded activation fees.
6. **Universal Pipzora Funded Account:** Passing any of the 24 challenge models qualifies the trader for a standardized **Pipzora Funded Account** ($5K or $10K). Funded risk is governed by a **2% Static Maximum Loss** rule with zero daily loss and a weekly tiered payout split progression (70% &rarr; 80% &rarr; 90% &rarr; 100%).

---

## 2. Target Contract vs. Current Implementation Status

| Dimension | Canonical Target Contract (Doc 44) | Current Implementation Status (`apps/**`, `packages/**`) | Migration Requirement |
| :--- | :--- | :--- | :--- |
| **Model Count** | Exactly 24 distinct models across 1-Step, 2-Step, and 3-Step | 3 generic enum values (`ONE_STEP`, `TWO_STEP`, `THREE_STEP`) | New product catalogue table and model identifiers |
| **Account Sizes** | $5,000 and $10,000 only | 10 legacy tiers ($1K, $2K, $4K, ..., $512K) in schema checks | Update schema checks and seed data |
| **Evaluation Pricing** | Universal: $10 (5K) / $15 (10K) | Legacy linear formula ($1 per $1,000) | Update pricing engine and seed records |
| **Evaluation Drawdown** | Trailing Drawdown ONLY on all 24 models | Trailing in Engine, but legacy docs reference static options | Purge all static evaluation concepts |
| **Resets** | No paid resets; fail requires new purchase | `challenge_reset_orders` schema, API routes, and DB tables | Deprecate reset order tables/routes |
| **Funded Standard** | Universal Pipzora Funded: 2% static loss, 70/80/90/100 weekly | Scaling mode (50/50) vs Non-Scaling mode (100/0) | Standardize funded engine to tiered weekly model |
| **EA / Bots** | Allowed during evaluation; disallowed in Funded | Disallowed across both in legacy specs | Align engine/rule enforcement |

---

## 3. Account Sizes and Universal Pricing

Every challenge model offers exactly two account size options:

```
+-------------------------------------------------------------+
|                      ACCOUNT SIZE OPTIONS                   |
+------------------------------+------------------------------+
|       $5,000 Account         |       $10,000 Account        |
|         Price: $10           |          Price: $15          |
+------------------------------+------------------------------+
```

### 3.1 Pricing Invariants
- **INVARIANT-PRC-01:** Base evaluation price is determined solely by nominal account size ($10 for $5K; $15 for $10K).
- **INVARIANT-PRC-02:** Base evaluation price does not vary by step count, model difficulty, daily loss allowance, maximum drawdown allowance, or consistency requirement.
- **INVARIANT-PRC-03:** Zero funded activation fee upon evaluation qualification.
- **INVARIANT-PRC-04:** Zero paid reset fee. A breached evaluation account terminates permanently; retrying requires a new challenge purchase.
- **INVARIANT-PRC-05 (Global No-Refund Policy):** **ALL CHALLENGE PURCHASES ARE FINAL.** Pipzora V2 enforces a strict, global no-refund policy across all products. The target platform provides NO automatic refunds, NO manual refunds, NO BTCPay refund workflows, NO pull payments refund API, NO partial refunds, NO excess-payment refunds, and NO blockchain refund transactions. No refund workflow exists in the target product runtime. Support disputes or payment discrepancies do not reverse challenge accounts, funded accounts, trading history, risk history, payment fulfillment, or affiliate recognition.

---

## 4. Canonical Challenge Models Catalogue (24 Models)

The catalogue is grouped into three customer-facing categories: **1-STEP**, **2-STEP**, and **3-STEP**. The legacy labels ("Speed Series", "Structure Series", "Progression Series") are not used as primary customer-facing architecture.

### 4.1 1-Step Models (8 Models)

All 1-step models evaluate a single phase. Qualification completes the challenge and advances to Pipzora Funded.

| # | Model Name | Profit Target | Daily Loss | Overall Loss | Drawdown Type | Consistency Gate | Min Trading Days | Profitable / Green Days | Max Duration |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **01** | **PIPZORA PULSE** | 15% | 2% | 4% | Trailing | 20% | None | None | 30 days |
| **02** | **PIPZORA STRIKE** | 8% | 2% | 4% | Trailing | 20% | 7 days | 4 Profitable Days | 30 days |
| **03** | **PIPZORA VECTOR** | 8% | 2.5% | 5% | Trailing | 25% | 20 days | 12 Green Days (&ge; +0.30%) | 45 days |
| **04** | **PIPZORA APEX** | 12% | 2.5% | 5% | Trailing | 25% | 7 days | 4 Profitable Days | 30 days |
| **05** | **PIPZORA FLUX** | 8% | 3% | 6% | Trailing | 30% | None | 10 Green Days (&ge; +0.30%) | 45 days |
| **06** | **PIPZORA SURGE** | 10% | 3% | 6% | Trailing | 15% | 8 days | 5 Profitable Days | 30 days |
| **07** | **PIPZORA IGNITE** | 8% | 2.5% | 5% | Trailing | 25% | None | 3 Profitable Weeks (&ge; +0.75%) | 35 days |
| **08** | **PIPZORA PRECISION** | 7% | 2% | 5% | Trailing | Pipzora Score | 8 days | 5 Profitable Days | None (Open) |

#### Pipzora Precision (08) Scoring Matrix
Pipzora Precision qualification requires an aggregate score of **100 / 100 points**:
- **Reach 7% Net Closed Profit:** 40 points
- **Best Day Net Profit &le; 20% of Total Profit:** 20 points
- **Average Planned Risk &le; 0.75%:** 15 points
- **Accumulate &ge; 8 Trading Days:** 10 points
- **Accumulate &ge; 5 Profitable Days:** 10 points
- **No Single Day Worse Than -1.50%:** 5 points
- *Total Required for Qualification:* **100 points**
*(Note: Maximum duration is open / not defined. Do not invent a deadline).*

##### Pipzora Precision Planned Risk Rules (Canonical Resolution):
- **Measurement:** Planned risk is determined from entry/exposure to the configured stop-loss relative to the **INITIAL PHASE BALANCE**:
  $$\text{Planned Risk \%} = \frac{\text{Maximum Planned Loss at Configured Stop-Loss}}{\text{Initial Phase Balance}} \times 100$$
- **Combined Ideas:** Where multiple positions form one combined trading idea, calculate the combined planned loss for that idea.
- **Average Planned Risk:** Arithmetic average of planned-risk percentages across qualifying trading ideas in that Precision evaluation.
- **Mandatory Stop-Loss Condition:** A trading idea opened **WITHOUT** a valid configured stop-loss does **NOT** satisfy the planned-risk scoring condition. The 15 points for "Average Planned Risk &le; 0.75%" are unavailable while the evaluation fails to meet this requirement. Because Precision requires an exact 100 / 100 score, a valid configured stop-loss on every trading idea is mandatory for qualification. Realized P&L is never reinterpreted as planned risk.

---

### 4.2 2-Step Models (8 Models)

All 2-step models evaluate Phase 1 and Phase 2 sequentially.

| # | Model Name | Phase 1 Target | Phase 2 Target | Daily Loss | Overall Loss | Drawdown Type | Consistency Gate | Min Trading Days | Profitable / Green Days | Max Duration (per phase) | Model-Specific Constraints |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **09** | **PIPZORA DELTA** | 7.5% | 7.5% | 2% | 4% | Trailing | 20% | None | None | 30 days | Standard symmetric target |
| **10** | **PIPZORA NEXUS** | 10% | 6% | 3% | 6% | Trailing | 35% | 5 days / phase | 3 Profitable / phase | 30 days | Dynamic front-loaded target |
| **11** | **PIPZORA PIVOT** | 8% | 6% | 2.5% | 5% | Trailing | 30% | 5 days / phase | None | 30 days | Balanced swing structure |
| **12** | **PIPZORA VERTEX** | 12% | 8% | 2% | 5% | Trailing | 20% | 8 days / phase | 5 Profitable / phase | 45 days | Extended duration window |
| **13** | **PIPZORA PRIME** | 12% | 4% | 2.5% | 5% | Trailing | 25% | 5 days / phase | None | 30 days | Aggressive Phase 1, light Phase 2 |
| **14** | **PIPZORA MATRIX** | 7% | 5% | 2% | 4% | Trailing | 25% | None | 5 Profitable / phase (&ge; +0.25%) | 30 days | Qualifying profitable day threshold |
| **15** | **PIPZORA AXIS** | 9% | 5% | 3% | 6% | Trailing | 30% | 5 days / phase | None | 30 days | Max Planned Risk / Idea &le; 1% |
| **16** | **PIPZORA MOMENTUM** | 6% | 6% | 2% | 5% | Trailing | 20% | 7 days / phase | 4 Profitable / phase | 30 days | Low target, tight daily loss |

#### Pipzora Axis (15) Trading Idea Boundary (Canonical Resolution)
- **Grouping:** Multiple positions form a single **Combined Trading Idea** when they share the **SAME SYMBOL** and the **SAME DIRECTION** (e.g., two EURUSD BUY positions).
- **Lifecycle & Boundary:** The trading idea remains active continuously until **ALL** positions belonging to that symbol + direction are fully closed. Once net exposure for that symbol + direction reaches **ZERO**, the trading idea concludes.
- **Subsequent Trades:** A later new position opened in that same symbol + direction starts a brand-new trading idea.
- **Risk Cap:** The cumulative planned risk across all positions comprising the active trading idea must not exceed **1%** of initial account balance.

---

### 4.3 3-Step Models (8 Models)

All 3-step models evaluate Phase 1, Phase 2, and Phase 3 sequentially.

| # | Model Name | Phase 1 Target | Phase 2 Target | Phase 3 Target | Daily Loss | Overall Loss | Drawdown Type | Consistency Gate | Min Days (per phase) | Journey Min | Profitable Days | Max Duration (per phase) |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **17** | **PIPZORA ASCEND** | 6% | 6% | 6% | 2% | 4% | Trailing | 20% | None | None | None | 30 days |
| **18** | **PIPZORA CASCADE** | 7% | 5% | 4% | 3% | 6% | Trailing | 30% | 4 days | None | 3 Profitable | 30 days |
| **19** | **PIPZORA HORIZON** | 6% | 5% | 4% | 2.5% | 5% | Trailing | 25% | 5 days | 15 days total | None | 30 days |
| **20** | **PIPZORA ODYSSEY** | 8% | 6% | 5% | 2% | 4% | Trailing | 20% | 7 days | 21 days total | 5 Profitable | 45 days |
| **21** | **PIPZORA TRIAD** | 5% | 5% | 5% | 3% | 6% | Trailing | 30% | 4 days | None | None | 30 days |
| **22** | **PIPZORA SUMMIT** | 8% | 5% | 3% | 2.5% | 5% | Trailing | 25% | 5 days | None | None | 30 days |
| **23** | **PIPZORA CONTINUUM** | 9% | 6% | 3% | 2.5% | 5% | Trailing | 25% | 5 days | None | None | 30 days |
| **24** | **PIPZORA LADDER** | 7% | 7% | 7% | 2.5% | 5% | Trailing | 25% | 5 days | None | 3 Profitable | 30 days |

---

## 5. Universal Evaluation Trading Permissions & Restrictions

The following trading permissions apply uniformly across all 24 challenge evaluation models:

### 5.1 Permitted Trading Styles
- **Manual Trading:** Allowed.
- **Scalping:** **Allowed.** (There is no scalping profit cap, no dilution requirement, and no minimum holding time restriction).
- **Swing Trading:** Allowed.
- **Expert Advisors (EAs) / Trading Bots:** **Allowed during Evaluation.**
- **Copy Trading:** Allowed (subject to infrastructure anti-abuse and latency arbitrage prohibitions).
- **Position Count:** **No fixed limit on simultaneously open positions.**
- **Holding:** Overnight holding is allowed; weekend holding is allowed.

### 5.2 Universal News Trading Restriction
- **Authoritative Economic-Calendar Source:** **FOREX FACTORY**.
  - **Scope:** Restricted strictly to events where **EVENT IMPACT = HIGH** (commonly designated by Red Folder icons in the Forex Factory UI; not to be confused with a red-colored actual economic release result).
  - **Server-Side Authority:** The Pipzora platform synchronizes Forex Factory calendar data server-side using structured export/feed formats and periodic automated refreshes. The trader's browser/frontend is never the news authority.
  - **Instrument Applicability:** Authoritative backend/admin configuration maps Forex Factory events/currencies to affected tradable symbols. Speculative frontend mappings are prohibited.
  - **Status:** *TARGET:* Forex Factory High Impact calendar synchronization. *CURRENT IMPLEMENTATION:* Not yet migrated/implemented.
- **Universal Restricted Window:** **3 minutes before** through **3 minutes after** the scheduled event.
- **Rule:** No new positions may be opened on affected symbols; pre-existing positions on affected symbols must be closed prior to window inception.
- **Enforcement:**
  - **1st Violation:** NEWS STRIKE 1 (Formal audit warning recorded).
  - **2nd Violation:** ACCOUNT BREACH (Immediate account failure).
- **Auto-Close:** The platform may automatically liquidate affected positions at the start of the restricted window.

### 5.3 Prohibited Trading Behaviors
The following activities result in immediate account termination and forfeiture:
1. Account sharing / credential sharing.
2. Account renting / account management services.
3. Third-party challenge passing services.
4. Latency arbitrage / tick manipulation.
5. Stale-feed or feed-delay exploitation.
6. Platform or software glitch exploitation.
7. Manipulative coordinated hedging across multiple accounts.
8. Infrastructure or API abuse.

---

## 6. Universal Pipzora Funded Standard

Passing **any** of the 24 evaluation models qualifies the trader for a standardized **Pipzora Funded Account**. There are no model-specific funded accounts and no mode selections (the legacy "Scaling" vs. "Non-Scaling" fork is eliminated).

```
                     +---------------------------------------+
                     |         PASSED EVALUATION             |
                     |       (Any of the 24 Models)          |
                     +-------------------+-------------------+
                                         |
                                         v
                     +---------------------------------------+
                     |           KYC VERIFICATION            |
                     |       (Must be APPROVED)              |
                     +-------------------+-------------------+
                                         |
                                         v
                     +---------------------------------------+
                     |         PIPZORA FUNDED ACCOUNT        |
                     |           $5,000 or $10,000           |
                     +---------------------------------------+
                     | Risk: 2% Static Max Loss              |
                     | Daily Loss: NONE                      |
                     | Target: NONE | Duration: NONE         |
                     | Payouts: Weekly (70% -> 100%)         |
                     | EAs / Bots: NOT ALLOWED               |
                     +---------------------------------------+
```

### 6.1 Funded Risk Specification
- **Funded Maximum Loss:** **2% STATIC MAXIMUM LOSS**.
- **Funded Daily Loss:** **NONE.**
- **Funded Trailing Loss:** **NONE.**
- **Breach Floors:**
  - **$5,000 Funded Account:** Permanent static breach floor = **$4,900.00**
  - **$10,000 Funded Account:** Permanent static breach floor = **$9,800.00**
- **Breach Trigger:** Real-time **EQUITY** touching or crossing below the permanent breach floor triggers immediate account failure.
- **Durable Baseline:** Payout withdrawals do **not** lower the breach floor. The starting principal ($5,000 or $10,000) is non-withdrawable.

### 6.2 Funded Payout Progression
Payout progression is tracked **per funded account instance**:

| Payout Number | Trader Profit Split | Pipzora Firm Split |
| :---: | :---: | :---: |
| **Payout 1** | **70%** | 30% |
| **Payout 2** | **80%** | 20% |
| **Payout 3** | **90%** | 10% |
| **Payout 4** | **100%** | 0% |
| **Payout 5+** | **100%** | 0% |

- **Payout Frequency (Canonical Resolution):** **Rolling 7-day cycle per funded account**, anchored to the funded account's **ACTIVATION TIMESTAMP**.
  - **First Payout:** Eligible 7 days after funded account activation, subject to meeting all standard payout criteria.
  - **Subsequent Cycles:** Eligible every 7 days from the preceding cycle for that specific funded account.
  - **No Common Calendar Day:** There is no firm-wide common weekly payout day.
- **Minimum Payout:** **$50.00.**
- **Maximum Payout Cap:** **NONE.**
- **Safety Buffer Requirement:** **NONE.** (Any eligible realized profit above starting capital may be withdrawn, subject to minimum payout and applicable split).

### 6.3 Funded Trading Rules & Limits
- **KYC Requirement:** Identity submission and approval are mandatory **before** funded account activation.
- **Funded Account Cap:** Default **10 active funded accounts per verified trader** (admin configurable).
- **Purchase Block at Cap:** If a trader currently holds the maximum allowed active funded accounts, they are **blocked** from purchasing new challenges.
- **Funded Activation Pending:** If a trader passes an evaluation while at maximum funded capacity, the passed account transitions to `FUNDED_ACTIVATION_PENDING` until capacity opens.
- **Funded EA / Bots:** **NOT ALLOWED.**
- **Funded Copy Trading:** Allowed, subject to anti-abuse rules.
- **Funded Inactivity:** 30 consecutive calendar days without a closed trade results in account closure.
- **Funded News Restriction:** Same ±3 minute restriction (1st strike = warning; 2nd strike = breach).

---

## 7. Canonical Document Cross-References

Detailed technical specifications for related domains are defined in dedicated companion contracts:
- [45-CHALLENGE-RISK-QUALIFICATION-CONTRACT.md](file:///home/prime24/prop firm/docs/45-CHALLENGE-RISK-QUALIFICATION-CONTRACT.md): Closed-balance daily loss, fully trailing drawdown, equity breach, consistency formula, and scoring.
- [46-INVENTORY-AVAILABILITY-CONTRACT.md](file:///home/prime24/prop firm/docs/46-INVENTORY-AVAILABILITY-CONTRACT.md): Model and size inventory, sales windows, atomic reservations, and real availability indicators.
- [47-BUNDLE-CHECKOUT-ORDER-CONTRACT.md](file:///home/prime24/prop firm/docs/47-BUNDLE-CHECKOUT-ORDER-CONTRACT.md): Build Your Bundle, atomic multi-item cart reservation, 1:N order fulfillment, and payment idempotency.
- [48-ADMIN-PRODUCT-CONFIGURATION-CONTRACT.md](file:///home/prime24/prop firm/docs/48-ADMIN-PRODUCT-CONFIGURATION-CONTRACT.md): Mutable admin rules, live account impact, comprehensive rule audit history, and configuration scopes.
- [49-PRODUCT-RESET-MIGRATION-IMPACT-MAP.md](file:///home/prime24/prop firm/docs/49-PRODUCT-RESET-MIGRATION-IMPACT-MAP.md): Repository reconnaissance, file-by-file impact, and resolved canonical business policies.
