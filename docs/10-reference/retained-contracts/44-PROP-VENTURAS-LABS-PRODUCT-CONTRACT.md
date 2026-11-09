# 44 — Prop Venturas product contract

> 2026-11-08: Historical implementation evidence: business policy and runtime claims below describe the recorded earlier revision. PV-ROLLING-MODEL-002 supersedes current-policy use of calendar billing, 3× fees, 30-day trading inactivity, old payout gates/splits, flatness-before-qualification and evaluation-to-Funded subscription transfer. Historical financial, purchased-rule, migration and test evidence remains unchanged. Current policy: [rolling model policy](../../01-product/rolling-model-policy.md). Specification: [implementation spec](../../engineering/PV-ROLLING-MODEL-002-IMPLEMENTATION-SPEC.md).

> Retained historical contract text. Source and the immutable purchased rule/snapshot govern each account. For current new sales and permissions read [evaluation rules](../../01-product/evaluation-rules.md), [funded rules](../../01-product/funded-rules.md) and [payout policy by mode](../../07-commerce/payout-processing.md). Old proposals or checkpoints below are not current production proof.

Current qualification: [P0-004B](P0-004B-AUTO-QUALIFICATION.md). New One-Step v2 purchases use inclusive 40%; purchased v1 remains 50%. Historical Two/Three-Step rules remain captured. The equity target is evaluated only after authoritative settlement, with no open positions or pending orders.

ONE STEP ONLY. New purchases offer exactly six products:

| Account size | Price (USD) |
| ------------ | ----------: |
| $5,000       |         $10 |
| $10,000      |         $20 |
| $25,000      |         $50 |
| $50,000      |        $100 |
| $100,000     |        $200 |
| $200,000     |        $400 |

One evaluation has a 12% profit target, 2% daily DD with an EOD closed-balance/broker-day reference
at 00:00 UTC, 4% TRAILING maximum DD with NO LOCK, and a 40% consistency completion gate for new v2 sales.
Funded accounts have 2% daily DD at 00:00 UTC and 2% STATIC maximum DD from the funded starting
balance (approved scaling baseline for historical scaling contracts). No challenge profit target
applies after funding. Existing funded architecture has no ongoing consistency rule.

Historical models, phase rows, public IDs, purchase snapshots, trades, and risk evidence remain
readable and auditable. New sales use a separate `PROP_VENTURAS_ONE_STEP` model. Historical accounts still
resolve their original model's active rule row; normalization must not change that row. Do not
reinterpret old purchases, including paid orders still awaiting provisioning. Generic multi-phase
storage and historical lifecycle support remain for existing contracts only.

## 5. Universal Evaluation Trading Permissions & Restrictions

The following trading permissions apply uniformly across the current one-step evaluation:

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
  - **Server-Side Authority:** The Prop Venturas platform synchronizes Forex Factory calendar data server-side using structured export/feed formats and periodic automated refreshes. The trader's browser/frontend is never the news authority.
  - **Instrument Applicability:** Authoritative backend/admin configuration maps Forex Factory events/currencies to affected tradable symbols. Speculative frontend mappings are prohibited.
  - **Status:** _TARGET:_ Forex Factory High Impact calendar synchronization. _CURRENT IMPLEMENTATION:_ Not yet migrated/implemented.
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

## 6. Universal Prop Venturas Funded Standard

Passing the **one-step evaluation** qualifies the trader for a standardized **Prop Venturas Funded Account**. There are no model-specific funded accounts and no mode selections (the legacy "Scaling" vs. "Non-Scaling" fork is eliminated).

```
                     +---------------------------------------+
                     |         PASSED EVALUATION             |
                     |       (One-step evaluation)          |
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
                     |     PROP VENTURAS FUNDED ACCOUNT      |
                     |           Approved six account sizes           |
                     +---------------------------------------+
                     | Risk: 2% Static Max Loss              |
                     | Daily Loss: 2% at 00:00 UTC                      |
                     | Target: NONE | Duration: NONE         |
                     | Payouts: Weekly (70% -> 100%)         |
                     | EAs / Bots: NOT ALLOWED               |
                     +---------------------------------------+
```

### 6.1 Funded Risk Specification

- **Funded Maximum Loss:** **2% STATIC MAXIMUM LOSS**.
- **Funded Daily Loss:** **2%**, EOD closed-balance reference at **00:00 UTC**. Historical funded snapshots retain their original daily-rule configuration.
- **Funded Trailing Loss:** **NONE.**
- **Breach Floors:**
  - **$5,000 Funded Account:** Permanent static breach floor = **$4,900.00**
  - **$10,000 Funded Account:** Permanent static breach floor = **$9,800.00**
  - **$25,000 / $50,000 / $100,000 / $200,000:** static floors = **$24,500 / $49,000 / $98,000 / $196,000**.
- **Breach Trigger:** Real-time **EQUITY** touching or crossing below the permanent breach floor triggers immediate account failure.
- **Durable Baseline:** Payout withdrawals do **not** lower the breach floor. The starting principal (Approved six account sizes) is non-withdrawable.

### 6.2 Funded Payout Progression

Payout progression is tracked **per funded account instance**:

| Payout Number | Trader Profit Split | Prop Venturas Firm Split |
| :-----------: | :-----------------: | :----------------------: |
| **Payout 1**  |       **70%**       |           30%            |
| **Payout 2**  |       **80%**       |           20%            |
| **Payout 3**  |       **90%**       |           10%            |
| **Payout 4**  |      **100%**       |            0%            |
| **Payout 5+** |      **100%**       |            0%            |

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

- [45-CHALLENGE-RISK-QUALIFICATION-CONTRACT.md](../../05-trading-engine/risk-management.md): Closed-balance daily loss, fully trailing drawdown, equity breach, consistency formula, and scoring.
- [46-INVENTORY-AVAILABILITY-CONTRACT.md](../../07-commerce/product-catalog.md): Model and size inventory, sales windows, atomic reservations, and real availability indicators.
- [47-BUNDLE-CHECKOUT-ORDER-CONTRACT.md](../../07-commerce/order-fulfillment.md): Build Your Bundle, atomic multi-item cart reservation, 1:N order fulfillment, and payment idempotency.
- [48-ADMIN-PRODUCT-CONFIGURATION-CONTRACT.md](../../07-commerce/product-catalog.md): Mutable admin rules, live account impact, comprehensive rule audit history, and configuration scopes.
- [49-PRODUCT-RESET-MIGRATION-IMPACT-MAP.md](../changelog.md): Repository reconnaissance, file-by-file impact, and resolved canonical business policies.
