# 46 — Challenge Inventory & Availability Contract

Current new-sale authority: [P0-002A](P0-002A-BUSINESS-MODEL.md). Historical-only examples do not define purchasable products.

**Document Version:** 2.0.0
**Status:** CANONICAL TARGET CONTRACT (Authoritative Inventory Baseline)
**Implementation Status:** REQUIRED MIGRATION (The repository currently has no dynamic inventory engine)
**Authority:** Defines the new inventory and availability subsystem, removing legacy global caps, series limits, and drawdown-type dimensions.

---

## 1. System Mission & Architectural Shift

The Pipzora Labs inventory management subsystem governs the real-time availability, allocation, reservation, and sale of challenge evaluation accounts across the current one-step model.

### 1.1 Legacy Deletions & Canonical Refactoring
1. **Removal of Global Caps:** There is no platform-wide global challenge sales cap.
2. **Removal of Series Caps:** Caps per legacy "Series" are obsolete.
3. **Removal of Drawdown-Type Dimension:** Because the current one-step evaluation uses trailing drawdown, the `drawdown_type` inventory dimension (Static vs. Trailing) is **fully eliminated**.
4. **Primary Inventory Granularity:** Inventory is allocated and tracked strictly per:
   $$\text{MODEL} \times \text{ACCOUNT SIZE}$$
   *(One-step 5K, 10K, 25K, 50K, 100K, and 200K inventory lines.)*

---

## 2. Sales Windows & Configuration Entity

Admin manages challenge availability through scheduled or standing **Sales Windows**.

### 2.1 Sales Window Attributes
Each sales window configuration contains:
- `window_id`: Unique identifier (UUID).
- `name`: Human-readable label (e.g., "September Pulse Launch Drop").
- `model_id`: One of the 24 canonical challenge models.
- `account_size`: `$5,000`, `$10,000`, `$25,000`, `$50,000`, `$100,000`, or `$200,000`.
- `mode`: `LIMITED` or `UNLIMITED`.
- `allocated_quantity`: Total units made available (applies when mode is `LIMITED`).
- `start_at`: ISO 8601 UTC timestamp when sales commence.
- `end_at`: Optional ISO 8601 UTC timestamp when sales conclude.
- `reservation_duration_minutes`: Default **10 minutes** (admin configurable).
- `low_stock_threshold_percent`: Default **10%** (admin configurable).
- `status`: Lifecycle state (`SCHEDULED`, `ACTIVE`, `PAUSED`, `ENDED`, `SOLD_OUT`).
- `visibility`: `DISPLAYED` (publicly visible) or `HIDDEN` (unlisted / direct link only).

### 2.2 Inventory State Numbers
For every configured model and size offering, the system maintains authoritative, real-time integer counters:
- **Allocated ($A$):** Total units authorized for sale in the window (for limited windows).
- **Sold ($S$):** Total units whose checkout completed with confirmed, processed payment.
- **Reserved ($R$):** Units currently locked in active, unexpired checkout sessions.
- **Remaining Available ($M$):**
  $$M = A - S - R$$

*Unlimited Windows:* When `mode = UNLIMITED`, $A = \infty$, remaining stock is unlimited, and the model never enters `SOLD_OUT` status.

---

## 3. Strict Scarcity & Customer UI Badging

Pipzora Labs enforces **Strict Scarcity Integrity**. Marketing indicators and badge copy displayed in the trader web application must reflect authoritative backend inventory state. **No fabricated scarcity, artificial countdowns, or fake stock numbers are permitted.**

```
                                  INVENTORY STATE MACHINE

   +------------------+         Start Date Arrives         +------------------+
   |    SCHEDULED     | ─────────────────────────────────> |      ACTIVE      |
   | ("Coming Soon")  |                                    | (Available to buy|
   +------------------+                                    +--------+---------+
                                                                    |
                                     +------------------------------+------------------------------+
                                     |                              |                              |
                                     v                              v                              v
                           +------------------+           +------------------+           +------------------+
                           |     PAUSED       |           |     SOLD OUT     |           |      ENDED       |
                           | ("Temp Offline") |           |  (Remaining = 0) |           | (End date passed)|
                           +------------------+           +------------------+           +------------------+
```

### 3.1 Authoritative Customer Badge States

| UI Badge / Notice | Triggering Inventory Condition | Customer Experience |
| :--- | :--- | :--- |
| **ACCOUNTS AVAILABLE** | Window is `ACTIVE` and `Remaining > LowStockThreshold` | Normal checkout flow enabled |
| **ONLY X LEFT** | Window is `LIMITED` and `Remaining <= LowStockThreshold` (where $X = M$) | Display exact remaining integer $X$ |
| **LIMITED AVAILABILITY** | Window is `LIMITED` with non-zero allocation | Badged indicator of capped drop |
| **SOLD OUT** | Window is `LIMITED` and $M = 0$ ($A - S - R = 0$) | Checkout button disabled; waitlist/notify opt-in |
| **COMING SOON** | Window status is `SCHEDULED` ($t < \text{start\_at}$) | Preview card active; checkout disabled |
| **DROP ENDED** | Window status is `ENDED` ($t > \text{end\_at}$) | Past window archived; sales closed |

---

## 4. Atomic Reservations & Concurrency Control

Inventory allocation must be concurrency-safe, preventing overselling under high concurrent load.

### 4.1 Reservation Lifecycle
1. **Cart Inclusion:** Adding an item to a bundle cart **DOES NOT** reserve inventory.
2. **Checkout Initiation:** Inventory reservation begins strictly when the trader enters the actual checkout session.
3. **Atomic Decrement:** The requested quantity is atomically reserved via transactional database updates:
   $$\text{UPDATE inventory SET reserved = reserved + } Q \text{ WHERE (allocated - sold - reserved) } \ge Q$$
4. **Reservation Timer:** The reservation is held for a duration of `reservation_duration_minutes` (default **10 minutes**).
5. **Expiration / Release:** If payment is not completed prior to timer expiration, a background reaper releases the reservation:
   $$\text{reserved} = \text{reserved} - Q$$
6. **Payment Conversion:** Upon payment confirmation, the reserved unit converts to sold:
   $$\text{reserved} = \text{reserved} - Q, \quad \text{sold} = \text{sold} + Q$$

---

## 5. Implementation Contracts & Admin Policies

### 5.1 Overlapping Sales Windows (Canonical Resolution)
The administrator explicitly configures the overlap behavior when defining or modifying sales windows. Two deterministic modes are supported:

1. **ADDITIVE Mode:**
   - Capacity from all concurrently active windows for that model + size contributes together to the available inventory pool according to the inventory implementation contract.
   - Total available capacity reflects the aggregate sum of remaining units across active additive windows.

2. **EXCLUSIVE Mode:**
   - Only **one** configured window controls availability and checkout.
   - The administrator must explicitly establish an authoritative **precedence / priority ranking** (or designate the controlling window).
   - **No Silent Tie-Breaking:** The system will never silently or arbitrarily pick a winning window. If an overlapping `EXCLUSIVE` configuration is ambiguous (e.g. identical priority levels), the configuration is rejected or held invalid until the administrator explicitly resolves the precedence.
   - **Schema Requirement:** Windows must store explicit fields for `overlap_mode` (`ADDITIVE` | `EXCLUSIVE`) and an integer `priority_rank` where applicable.

---

### 5.2 Late Payment / Post-Expiry Confirmations (Canonical Resolution)
**Canonical Policy: OPERATIONAL MANUAL REVIEW**

When cryptocurrency or external payment confirmation arrives after the checkout reservation timer has expired and the held units have been released back to the general inventory pool:

- **Strict Prohibitions:** The platform must **NOT** automatically:
  - Fulfill challenge accounts into unallocated/depleted inventory.
  - Consume replacement inventory without authorization.
  - Enter an oversold condition.
  - Duplicate account fulfillment.
  - Refund or reverse the payment.
  - Discard the payment or ignore the confirmed transaction.

- **Mandatory Workflow:**
  1. The order and payment transition immediately into an explicit operational **`MANUAL_REVIEW`** state.
  2. The incident is queued in the Admin Command Center with full ledger and payment evidence.
  3. Authorized administration reviews the case. Permitted business outcomes:
     - **Manual Discretionary Fulfillment:** Admin explicitly allocates valid available/discretionary inventory and fulfills the paid challenge order.
     - **Keep Manual Review Pending:** If inventory cannot currently be allocated, the paid case remains in an auditable pending/manual-review state until an authorized inventory resolution is available.
  4. **Strict No-Refund Invariant:** There is NO refund outcome. Pipzora V2 enforces a strict no-refund policy (all challenge purchases are final). The platform does not provide automatic refunds, manual refunds, provider withdrawal/refund workflows, partial refunds, blockchain reversals, wallet credits, promotional credits, or vouchers.

- **Idempotency Invariant:** Payment provider webhook processing remains strictly idempotent. Repeated payment callbacks must never create duplicate review cases, duplicate inventory consumption, duplicate challenge accounts, or financial reversals.

---

## 6. Admin Inventory Command Center

The Admin Portal features a dedicated **Challenge Inventory Dashboard** (`/admin/inventory`) providing:
- Real-time inventory monitors: Allocated, Sold, Reserved, Remaining, Sell-through %, and Revenue.
- **Quick Administrative Actions:**
  - Increase allocation.
  - Decrease allocation (floored at $S + R$ to prevent negative stock).
  - Pause / Resume active windows.
  - End drop early / Extend drop end date.
  - Toggle between Limited and Unlimited modes.
  - Enable / Disable specific models or sizes.
- **Audit Logging:** Every inventory modification generates an immutable audit entry recording admin user ID, timestamp, before/after values, and administrative justification.
