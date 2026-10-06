# 47 — Bundle Checkout & Order Fulfillment Contract

Current new-sale authority: [P0-002A](P0-002A-BUSINESS-MODEL.md). Historical-only examples do not define purchasable products.

**Document Version:** 2.0.0
**Status:** CANONICAL TARGET CONTRACT (Authoritative Checkout & Order Baseline)
**Implementation Status:** REQUIRED MIGRATION (Current system assumes single-product checkouts with 1:1 order-to-challenge mapping)
**Authority:** Governs "Build Your Bundle" multi-account checkout, atomic multi-item inventory reservations, 1:N order fulfillment, and payment idempotency.

---

## 1. Executive Summary & Core Paradigm

Pipzora Labs provides a flexible **"Build Your Bundle"** checkout architecture allowing traders to purchase up to **10 challenge evaluation accounts in a single transaction**.

### 1.1 Key Principles
1. **Single Checkout, Unified Payment:** A trader can combine any permitted mix of the current one-step model and sizes into one cart, producing one checkout session and one payment invoice.
2. **Atomic All-or-Nothing Reservation:** Checkout reserves all requested items across all inventory lines simultaneously. If any line has insufficient inventory, zero units are reserved.
3. **1 Order &rarr; $N$ Independent Fulfillment Items:** One paid order creates $N$ distinct, independent challenge accounts. Accounts never share risk, drawdown, phase progress, or breach state.
4. **Trailing Only (No Mixed Drawdowns):** Because all evaluation products are trailing drawdown, legacy concepts of "mixed drawdown types" or "drawdown selectors" are **completely eliminated**.

---

## 2. Bundle Capacity & Configuration

Traders can assemble custom challenge bundles subject to platform boundaries:

```
+--------------------------------------------------------------------------------+
|                        "BUILD YOUR BUNDLE" CART (SAMPLE)                       |
+----+----------------------+--------------+----------+------------+-------------+
| #  | Model Name           | Account Size | Quantity | Unit Price | Line Total  |
+----+----------------------+--------------+----------+------------+-------------+
| 01 | Pipzora One-Step        | $10,000      | 3        | $20.00     | $60.00      |
| 02 | Pipzora One-Step        | $5,000       | 2        | $10.00     | $20.00      |
| 03 | Pipzora One-Step       | $10,000      | 3        | $20.00     | $60.00      |
| 04 | Pipzora One-Step       | $5,000       | 2        | $10.00     | $20.00      |
+----+----------------------+--------------+----------+------------+-------------+
|    | TOTAL ACCOUNTS: 10   |              |          | DUE:       | $160.00 USD |
+----+----------------------+--------------+----------+------------+-------------+
```

### 2.1 Capacity Rules & Invariants
- **INVARIANT-BND-01 (Order Cap):** The default maximum accounts per order is **10 challenge accounts**. This is independently admin-configurable from the funded account cap.
- **INVARIANT-BND-02 (Permitted Combinations):** A bundle may contain:
  - One-step evaluations only; multiple account sizes may be combined.
  - Multiple copies of the same model.
  - Mixed account sizes (any of the six approved account sizes in the same order).
  - Identical account sizes repeated across different models.
- **INVARIANT-BND-03 (Pricing Formula):** Total price is strictly linear by default:
  $$\text{Order Total} = \sum_{i=1}^{n} (\text{Unit Price}_i \times \text{Quantity}_i)$$
  *(Where Unit Price = $10 for $5K; $20 for $10K; see P0-002A for all six prices. No active default bundle discount).*

---

## 3. Cart vs. Checkout Reservation Lifecycle

```
[ TRADER BROWSES CATALOGUE ]
              │
              ▼
[ ADDS ITEMS TO BUNDLE CART ] ────────> NO INVENTORY RESERVATION (Cart is local / soft)
              │
              ▼
[ CLICKS "PROCEED TO CHECKOUT" ]
              │
              ▼
[ INITIATE CHECKOUT TRANSACTION ]
              │
    ┌─────────┴─────────┐
    ▼                   ▼
[ INSUFFICIENT ]     [ ALL ITEMS AVAILABLE ]
    │                   │
    ▼                   ▼
Rollback & Return    Atomically reserve all items
Specific Shortage    Start 10-minute countdown timer
No items held        Generate Plisio invoice
                        │
             ┌──────────┴──────────┐
             ▼                     ▼
      [ TIMER EXPIRES ]     [ PAYMENT CONFIRMS ]
             │                     │
             ▼                     ▼
      Reap reservation      Convert Reserved -> Sold
      Release back to pool  Fulfill N Challenge Accounts
```

### 3.1 Cart Invariant
Adding challenge accounts to a bundle cart **DOES NOT** place a hold or reservation on inventory. Reservations begin strictly upon entering checkout.

### 3.2 Atomic Multi-Item Reservation
When checkout begins, the API executes an atomic database transaction across all items:
- If **every line** has $M \ge Q$, all items are reserved, the session status transitions to `AWAITING_PAYMENT`, and the 10-minute timer begins.
- If **even one line** has insufficient inventory:
  - **Zero units are reserved.**
  - The transaction aborts.
  - The API returns an error identifying the insufficient model, requested quantity, and currently available units.
  - No partial reservations are ever created.

### 3.3 Post-Expiry Payment Confirmations (Manual Review)
If cryptocurrency confirmation arrives after the 10-minute reservation timer has expired and the reserved inventory was released back to the pool:
- The platform executes the canonical **`MANUAL_REVIEW`** operational policy (see Doc 46).
- The system must **NOT** automatically fulfill challenge accounts into unallocated stock, auto-consume replacement units, oversell, duplicate fulfill, reverse payment, or refund.
- The order/payment enters `MANUAL_REVIEW` for authorized administrative resolution:
  1. **Manual Discretionary Fulfillment:** Admin explicitly allocates valid available/discretionary inventory and fulfills the paid challenge order.
  2. **Keep Manual Review Pending:** If inventory cannot currently be allocated, the case remains in an auditable pending/manual-review state until an authorized inventory resolution is available.
- **Strict No-Refund Invariant:** There is NO refund outcome. All challenge purchases are final; no automatic or manual refund workflows exist.
- Webhook idempotency ensures repeated provider callbacks do not spawn duplicate review cases, duplicate inventory consumption, duplicate challenges, or financial reversals.

---

## 4. Order & Fulfillment Data Model

The repository's legacy single-product checkout model is replaced with a **1:N Order to Order Items** architecture:

```
                           +------------------------+
                           |     challenge_orders   |
                           |  id: PZ-ORD-10293      |
                           |  user_id: <trader-uuid>|
                           |  total_amount: $130.00 |
                           |  status: COMPLETED     |
                           +-----------+------------+
                                       |
                   ┌───────────────────┼───────────────────┐
                   │ (1:N)             │ (1:N)             │ (1:N)
                   ▼                   ▼                   ▼
        +--------------------++--------------------++--------------------+
        |challenge_order_item||challenge_order_item||challenge_order_item|
        |item_index: 01      ||item_index: 02      ||item_index: ...    |
        |model: PULSE        ||model: DELTA        ||model: ASCEND      |
        |size: $10,000       ||size: $5,000        ||size: $10,000      |
        |status: FULFILLED   ||status: FULFILLED   ||status: FULFILLED  |
        +---------+----------++---------+----------++---------+----------+
                  │                     │                     │
                  ▼                     ▼                     ▼
        +--------------------++--------------------++--------------------+
        |     challenges     ||     challenges     ||     challenges     |
        | id: PZ-CH-9001     || id: PZ-CH-9002     || id: PZ-CH-9003    |
        | status: ACTIVE     || status: ACTIVE     || status: ACTIVE    |
        +--------------------++--------------------++--------------------+
```

### 4.1 Independent Account Fulfillment Invariants
- **INVARIANT-FUL-01:** Each order item generates an entirely distinct challenge record (`challenges`), a distinct trading account (`trading_accounts`), and an initial phase record (`challenge_phases`).
- **INVARIANT-FUL-02 (Lifecycle Independence):** Challenge accounts purchased in the same bundle operate completely independently:
  - Breaching Account #1 has zero impact on Account #2.
  - Advancing Phase 1 on Account #1 has zero impact on Account #2.
  - Daily loss, overall trailing drawdown, consistency, and trading day counts are calculated strictly within each individual account boundary.
- **INVARIANT-FUL-03 (Payment Idempotency):** The fulfillment handler is strictly idempotent. Repeated verified callbacks or reconciliation observations verify existing fulfilled items and **never create duplicate challenge accounts or double-deduct inventory**.

---

## 5. Active Funded Account Limit Gating

Bundle checkout enforces platform risk limits at checkout entry:

### 5.1 Pre-Checkout Gating Rule
- The platform enforces a default cap of **10 active funded accounts per verified trader** (admin configurable).
- **Checkout Block:** If a trader **currently** holds 10 active funded accounts:
  - They **CANNOT** purchase any new challenge accounts.
  - Initiating checkout or bundle checkout is blocked at the API gateway with an explicit error: `MAX_ACTIVE_FUNDED_ACCOUNTS_REACHED`.
- **Under-Limit Eligibility:** If a trader currently holds fewer than the maximum (e.g. 8 active funded accounts), they are permitted to purchase challenge accounts, including a bundle that would theoretically exceed 10 if all passed.
- **Deferred Overflow Handling (`FUNDED_ACTIVATION_PENDING`):** If multiple previously purchased evaluation accounts subsequently qualify such that funded capacity is exhausted, passed evaluations are **never discarded**. They transition to `FUNDED_ACTIVATION_PENDING` until existing funded accounts are closed or the limit is raised.

---

## 6. Admin Multi-Item Order Management

The Admin Portal order inspection view (`/admin/orders/:id`) exposes:
- Primary Order ID, public reference, trader user ID, and payment timestamp.
- Total order payment amount, transaction hash, and payment provider status.
- **Detailed Item Breakdown:**
  - Table of all order items with model name, step count, nominal account size, and unit price.
  - Direct links to each generated Challenge Account ID and Trading Account ID.
  - Independent status badges for each account (e.g., Active, Passed, Breached).
