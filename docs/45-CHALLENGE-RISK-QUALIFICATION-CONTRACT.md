# 45 — Challenge Risk & Qualification Contract

**Document Version:** 2.0.0
**Status:** CANONICAL TARGET CONTRACT (Authoritative Risk Baseline)
**Implementation Status:** REQUIRED MIGRATION (Current Risk Engine and Progress Aggregators differ)
**Authority:** Supersedes risk, trading-day, and qualification rules in `01-PRODUCT-REQUIREMENTS.md`, `04-BUSINESS-RULES.md`, `10-RISK-ENGINE.md`, and `11-CHALLENGE-RULES.md`.

---

## 1. Scope & Execution Principles

This contract governs live risk evaluation, trading-day metrics, consistency enforcement, and phase qualification for all **24 Pipzora Labs Challenge Models**.

### 1.1 Core Risk Invariants
- **INVARIANT-RSK-01:** Evaluation risk enforcement executes server-side on every price tick. Client-side displays are purely informative.
- **INVARIANT-RSK-02:** Breach detection is **inclusive** and triggered by **LIVE EQUITY** touching or crossing any applicable floor.
- **INVARIANT-RSK-03:** Floating/unrealized profit never raises risk baselines. Only **closed balance** moves high-water marks.
- **INVARIANT-RSK-04:** Phase qualification requires reaching the profit target in **closed balance** AND satisfying all model-specific qualification rules. Temporary equity reaching target does not qualify a phase.

---

## 2. Evaluation Daily Loss: Closed-Balance Trailing

Every evaluation model enforces **Closed-Balance Trailing Daily Loss**.

### 2.1 Daily Reference High-Water Mark
- **Reset Boundary:** Every calendar day at **00:00:00 UTC**.
- **Daily Reference Basis:** The highest **INTRADAY CLOSED BALANCE** achieved during that UTC trading day.
- **Initial Daily Reference:** At 00:00:00 UTC (or at account activation), `DailyReference` is initialized to the current closed balance.
- **Intraday Upward Movement:** Whenever a closed trade increases the account balance above the current day's `DailyReference`, `DailyReference` immediately ratchets up to this new closed balance.
- **Unrealized Profit Invariant:** Floating/unrealized profit from open trades does **NOT** increase `DailyReference`.
- **Intraday Downward Movement:** `DailyReference` **never** decreases during the trading day, even if subsequent trades close in loss.

### 2.2 Daily Breach Evaluation
- **Breach Condition:** A Daily Loss breach occurs immediately when:
  $$\text{Live Equity} \le \text{Daily Loss Floor}$$
- **Inclusive Threshold:** If live equity touches the floor to the exact decimal, the account is breached.
- **Real-Time Trigger:** Breach is evaluated on live equity in real time. It is **NOT** deferred to end-of-day or balance close.

```
00:00 UTC Reset (Closed Balance = $10,000)
    │
    ├─ Trade 1 closes +$300 ──> Balance = $10,300 ──> DailyReference ratchets to $10,300
    │                                                 DailyFloor ratchets up
    │
    ├─ Trade 2 has +$500 floating profit ───────────> DailyReference remains $10,300 (Floating profit ignored)
    │
    └─ Equity drops to DailyFloor ──────────────────> IMMEDIATE BREACH (Account Failed)
```

---

## 3. Evaluation Overall Drawdown: Fully Trailing

Every evaluation model enforces **Fully Trailing Overall Drawdown**.

### 3.1 Overall Reference High-Water Mark (HWM)
- **Reference Basis:** The highest **END-OF-DAY (EOD) CLOSED BALANCE** recorded across the lifecycle of the phase.
- **Initial Reference:** Initialized to the starting phase balance ($5,000 or $10,000) at phase inception.
- **Ratcheting Boundary:** Evaluated at each 00:00:00 UTC boundary against the closing balance of the completed UTC trading day.
- **Unrealized Profit Invariant:** Floating/unrealized profit does **NOT** advance the overall high-water mark.
- **Fully Trailing Invariant:** The overall drawdown floor continues trailing upward as EOD closed balance grows. It **DOES NOT lock at starting balance**.

### 3.2 Overall Breach Evaluation
- **Breach Condition:** An Overall Drawdown breach occurs immediately when:
  $$\text{Live Equity} \le \text{Overall Trailing Floor}$$
- **Real-Time Trigger:** Evaluated continuously against real-time live equity.

---

## 4. Trailing Drawdown Calculation Formula: Dynamic Percentage of HWM (Canonical Resolution)

Evaluation daily loss and overall drawdown percentage floors are calculated dynamically against the **CURRENT applicable closed-balance high-water mark** (Formula B). The legacy question of fixed-dollar-distance vs. dynamic percentage is officially resolved.

### 4.1 Daily Loss Floor Formula
$$\text{Daily Loss Floor} = \text{Daily Closed-Balance HWM} \times (1 - \text{Configured Daily-Loss Percentage})$$
- **Daily HWM:** Highest **INTRADAY CLOSED BALANCE** achieved during the current UTC trading day (resets at 00:00:00 UTC).
- **Floating Profit Invariant:** Floating/unrealized profit does **NOT** raise the HWM.
- **Reset Schedule:** Daily reference resets at **00:00:00 UTC**.
- **Example Calculation:**
  - Nominal Account Size: $10,000.
  - Configured Daily Loss: 2%.
  - Trades close during the day taking closed balance to an intraday high of $10,400.
  - $\text{Daily Floor} = \$10,400 \times (1 - 0.02) = \$10,400 \times 0.98 = \$10,192.00$.
  - **Breach:** If live equity touches or drops below **$10,192.00** at any point during that day, the account breaches immediately.

### 4.2 Overall Trailing Drawdown Floor Formula
$$\text{Overall Trailing Floor} = \text{Overall EOD Closed-Balance HWM} \times (1 - \text{Configured Overall-Loss Percentage})$$
- **Overall HWM:** Highest **END-OF-DAY (EOD) CLOSED BALANCE** recorded across the phase lifecycle.
- **Fully Trailing Invariant:** The overall drawdown floor continues trailing upward as EOD closed balance grows. It **NEVER locks at initial account balance**.
- **Example Calculation:**
  - Nominal Account Size: $10,000.
  - Configured Overall Loss: 5%.
  - Account achieves a record EOD closed balance of $11,000.
  - $\text{Overall Floor} = \$11,000 \times (1 - 0.05) = \$11,000 \times 0.95 = \$10,450.00$.
  - **Breach:** If live equity touches or drops below **$10,450.00**, the account breaches immediately.

---

## 5. Evaluation Clock & Calendar Definitions

### 5.1 Evaluation Clock Invariant
- **INVARIANT-CLK-01:** Maximum evaluation duration (e.g. 30, 35, 45 days) begins strictly from the timestamp of the **FIRST CLOSED TRADE** on the account, **not** from checkout or purchase time.
- **Multi-Step Phases:** For 2-step and 3-step models, subsequent phases begin their maximum duration clock upon the **first trade of that specific phase**.

### 5.2 Trading Day Definition
- **Trading Day:** A unique **UTC calendar date** (00:00:00 UTC to 23:59:59 UTC) during which at least one trade was **CLOSED**.
- Holding open positions across midnight without closing a trade does **not** register a trading day.

### 5.3 Profitable Day Definition
- **Profitable Day:** A unique UTC calendar date where:
  $$\text{Net Closed Daily P&L} > 0$$
- Net closed daily P&L must be strictly positive after deducting all spreads, commissions, overnight swaps, financing fees, and administrative charges.

### 5.4 Green Day & Qualifying Week Basis (Canonical Resolution)
- **Basis Denominator:** Percentage-based requirements (+0.30% Green Day, +0.25% Qualifying Profitable Day, +0.75% Qualifying Week) use the **INITIAL PHASE BALANCE** as the strict denominator:
  $$\text{Required Daily Profit} = \text{Initial Phase Balance} \times \text{Configured Percentage}$$
  - *Do NOT use:* daily starting balance, current HWM, equity high, or floating profit as the denominator.
- **Net Closed P&L:** Measured strictly on net closed daily P&L after deducting all spreads, commissions, swaps, financing, and fees.
- **Deterministic Targets:**
  - **$5,000 Phase (+0.30% Green Day):** Requires net closed daily profit $\ge \$15.00$.
  - **$10,000 Phase (+0.30% Green Day):** Requires net closed daily profit $\ge \$30.00$.
  - **$10,000 Phase (+0.25% Matrix Qualifying Day):** Requires net closed daily profit $\ge \$25.00$.
  - **$10,000 Phase (+0.75% Ignite Qualifying Week):** Requires aggregate net closed weekly profit $\ge \$75.00$ across the defined week relative to initial phase balance.

---

## 6. Consistency Rule & Phase Qualification

The Consistency Rule is an automated **Phase Completion Gate**, not a live breach rule. An account is never breached merely for having a high consistency ratio during trading.

### 6.1 Canonical Consistency Formula
$$\text{Consistency Ratio} = \frac{\text{Best Profitable Day Net Closed Profit}}{\text{Total Net Phase Closed Profit}}$$

Qualification requires:
$$\text{Consistency Ratio} \le \text{Configured Model Consistency Percentage}$$

*(Model percentages: 15%, 20%, 25%, 30%, 35%).*

### 6.2 Dilution Mechanics
If a trader reaches the closed-balance profit target but the consistency ratio exceeds the allowable percentage (e.g. one outsized day accounts for 40% of total profits when the limit is 20%):
- The account remains **ACTIVE**.
- No automatic phase completion or auto-close occurs.
- The trader must continue trading on subsequent trading days, generating distributed compliant profits until the largest day constitutes &le; the configured percentage of total net phase profit.

---

## 7. Model-Specific Qualification Rules Matrix

In addition to profit target and consistency, each model enforces its specific gates:

| Model # & Name | Target Gate (Closed Balance) | Consistency Gate | Required Trading Days | Required Profitable / Green Days | Duration Cap (From First Trade) | Special Qualification Rules |
| :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| **01 Pulse** | 15% | 20% | None | None | 30 days | Standard single-step rapid |
| **02 Strike** | 8% | 20% | 7 days | 4 Profitable Days | 30 days | Verified day distribution |
| **03 Vector** | 8% | 25% | 20 days | 12 Green Days (&ge; +0.30%) | 45 days | Extended green-day discipline |
| **04 Apex** | 12% | 25% | 7 days | 4 Profitable Days | 30 days | High-target verified pace |
| **05 Flux** | 8% | 30% | None | 10 Green Days (&ge; +0.30%) | 45 days | Pure green-day accumulation |
| **06 Surge** | 10% | 15% | 8 days | 5 Profitable Days | 30 days | Ultra-strict 15% consistency |
| **07 Ignite** | 8% | 25% | None | 3 Profitable Weeks (&ge; +0.75%) | 35 days | Multi-week consistency verification |
| **08 Precision** | 7% (Min) | Score Matrix | 8 days | 5 Profitable Days | Open (None) | **100/100 Pipzora Score** required |
| **09 Delta** | 7.5% / 7.5% | 20% | None | None | 30 days / phase | Balanced 2-step |
| **10 Nexus** | 10% / 6% | 35% | 5 days / phase | 3 Profitable / phase | 30 days / phase | Front-loaded 2-step |
| **11 Pivot** | 8% / 6% | 30% | 5 days / phase | None | 30 days / phase | Swing 2-step |
| **12 Vertex** | 12% / 8% | 20% | 8 days / phase | 5 Profitable / phase | 45 days / phase | Extended 2-step |
| **13 Prime** | 12% / 4% | 25% | 5 days / phase | None | 30 days / phase | Step-down 2-step |
| **14 Matrix** | 7% / 5% | 25% | None | 5 Profitable / phase (&ge; +0.25%) | 30 days / phase | Qualifying day floor |
| **15 Axis** | 9% / 5% | 30% | 5 days / phase | None | 30 days / phase | **Max 1% Planned Risk / Idea** |
| **16 Momentum** | 6% / 6% | 20% | 7 days / phase | 4 Profitable / phase | 30 days / phase | Low target, tight loss |
| **17 Ascend** | 6% / 6% / 6% | 20% | None | None | 30 days / phase | Uniform 3-step |
| **18 Cascade** | 7% / 5% / 4% | 30% | 4 days / phase | 3 Profitable / phase | 30 days / phase | Cascading target 3-step |
| **19 Horizon** | 6% / 5% / 4% | 25% | 5 days / phase | None | 30 days / phase | **15 Trading Days Journey Min** |
| **20 Odyssey** | 8% / 6% / 5% | 20% | 7 days / phase | 5 Profitable / phase | 45 days / phase | **21 Trading Days Journey Min** |
| **21 Triad** | 5% / 5% / 5% | 30% | 4 days / phase | None | 30 days / phase | Low target 3-step |
| **22 Summit** | 8% / 5% / 3% | 25% | 5 days / phase | None | 30 days / phase | Declining target 3-step |
| **23 Continuum** | 9% / 6% / 3% | 25% | 5 days / phase | None | 30 days / phase | High slope 3-step |
| **24 Ladder** | 7% / 7% / 7% | 25% | 5 days / phase | 3 Profitable / phase | 30 days / phase | Structured 3-step |

---

## 8. Phase Completion & Automatic Position Closure

### 8.1 Completion State Evaluation
A phase transitions to `PASSED` if and only if **ALL** of the following conditions are simultaneously true:
1. **Profit Target Reached:** Closed account balance meets or exceeds the required nominal profit target.
2. **Minimum Days Satisfied:** Required minimum trading days have been closed.
3. **Profitable / Green Days Satisfied:** Required count of profitable or green days is met.
4. **Consistency Compliant:** Calculated consistency ratio is &le; the model's threshold.
5. **Special Model Rules Satisfied:** E.g., Axis planned risk compliance, Precision 100/100 score, Horizon/Odyssey minimum journey duration.
6. **No Terminal Breach:** Account has suffered zero daily loss or overall drawdown breaches.
7. **Deadline Compliant:** All trading completed prior to the maximum phase duration deadline.

### 8.2 Automatic Position Liquidation on Phase Qualification
- When all qualification rules and profit targets are verified complete, the platform **may automatically close all open positions and cancel all pending orders** to lock in phase qualification.
- **Incomplete Criteria Safeguard:** If the profit target is reached in closed balance but other qualification rules (e.g. minimum days, consistency, or green days) remain unfulfilled:
  - **NO qualification auto-close occurs.**
  - The trader continues trading until all criteria are satisfied or the account fails/expires.

---

## 9. News Restriction & Leverage Standards

### 9.1 High-Impact News Policy (Canonical Resolution)
- **Authoritative Source:** **FOREX FACTORY**.
- **Scope of Restriction:** Only events where **EVENT IMPACT = HIGH** (commonly designated by Red Folder icons in the Forex Factory UI).
  - *Distinction:* This is determined strictly by the scheduled expected event impact (`HIGH`), **NOT** by a red-colored actual economic data release figure.
- **Server-Side Authority:** Pipzora fetches and synchronizes Forex Factory calendar data server-side via structured exports/feeds with periodic automated refreshes. The trader's browser/frontend is never the news authority.
- **Symbol Applicability:** Backend/admin configuration is authoritative for mapping a Forex Factory event/currency to affected tradable instruments. Speculative frontend mappings are prohibited.
- **Status:** *TARGET:* Forex Factory High Impact calendar synchronization. *CURRENT IMPLEMENTATION:* Not yet migrated/implemented.
- **Universal Window:** **3 minutes before** through **3 minutes after** the scheduled event release timestamp.
- **Restrictions:**
  - No new positions may be opened on affected symbols during the window.
  - Pre-existing positions on affected symbols must be closed prior to the 3-minute window onset.
  - Platform may automatically liquidate affected open positions at window inception.
- **Enforcement Ladder:**
  - **Violation 1:** `NEWS STRIKE 1` recorded as an audit warning.
  - **Violation 2:** `ACCOUNT BREACH` resulting in immediate phase failure.

### 9.2 Default Account Leverage
Default leverage applies to all models and is administrative-configurable:
- **Forex Pairs:** **1:30**
- **Commodities / Metals:** **1:10**
- **Indices:** **1:10**
- *(Cryptocurrency instruments are excluded).*

---

## 10. General Trading Permissions Summary

| Feature | Evaluation Phase | Pipzora Funded Account |
| :--- | :---: | :---: |
| **Manual Trading** | Allowed | Allowed |
| **Scalping (&lt; 5 min)** | **Allowed (No restrictions)** | **Allowed** |
| **Swing Trading** | Allowed | Allowed |
| **EAs / Trading Bots** | **ALLOWED** | **NOT ALLOWED** |
| **Copy Trading** | Allowed (Anti-abuse rules apply) | Allowed (Anti-abuse rules apply) |
| **Max Open Positions** | No fixed limit | No fixed limit |
| **Overnight Holding** | Allowed | Allowed |
| **Weekend Holding** | Allowed | Allowed |
| **News Trading Window** | &plusmn;3 min restriction (Strike 1 &rarr; Breach) | &plusmn;3 min restriction (Strike 1 &rarr; Breach) |
| **Drawdown Type** | Closed-Balance Trailing Daily & EOD Trailing Overall | **2% Static Maximum Loss** |
| **Breach Floor Basis** | Trailing floors on Live Equity | **Static floor ($4,900 / $9,800) on Live Equity** |
