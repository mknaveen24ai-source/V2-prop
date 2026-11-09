# Service boundaries

**Status:** implemented source boundaries, enforced in part by import tests, updated for PV-ROLLING-MODEL-002 (2026-11-09, HEAD `bbac167` plus the uncommitted Phase 10 working tree, re-checked against source after Phase 10). The rolling model adds **no new microservice**: ownership moved into existing API, Engine, Worker and database authority modules. These are not a claim that every authorization path has been audited.

| Decision                                                                           | Authority                                                                                                                 |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Order acceptance, fills, positions, executable prices, live equity and liquidation | Engine plus transactional PostgreSQL persistence                                                                          |
| Human sessions, ownership, Admin/Support permissions and browser CSRF              | API security and authentication modules                                                                                   |
| Checkout, inventory reservations, confirmed-payment fulfillment                    | API commerce persistence                                                                                                  |
| Subscription intervals, expiry, renewal and receipts (R01)                         | API rolling billing plus `operations/subscription-authority.ts`                                                           |
| Account lifecycle row, holds, expiry, inactivity and terminality (R02-R05)         | `operations/account-lifecycle-authority.ts` and the API account-lifecycle service; the Engine alone executes closes (R06) |
| Database owner generation (PREPARING, FROZEN, LIVE) and boot/readiness gate        | `operations/authority-generation.ts`, API `AuthorityBootGate`/guard, Worker and Engine gates                              |
| Challenge qualification/review and funded activation                               | API challenge/funded policy and persistence; Funded activation only through a paid Funded subscription                    |
| Payout request/approval/paid settlement, Proceed (R10)                             | Authorized API payout workflow; Proceed is a separate guarded Admin action                                                |
| Affiliate attribution, tiers, commission ledger and withdrawals                    | API affiliate modules; Admin-configured discounts (D10) and category policy (D18)                                         |
| Event claiming/retry/scheduled tasks, lifecycle sweep invocation                   | Worker (calls the internal API lifecycle sweep) or the specific Engine lifecycle consumer                                 |
| Exact financial text and action feedback                                           | API/realtime values rendered by frontend                                                                                  |
| Chart coordinates                                                                  | Display-only numeric adaptation                                                                                           |
| Public marketing claims                                                            | Reviewed static content; no trading authority                                                                             |

## Contracts and communication

Browser mutations reach the API first. Trader ownership resolves a public account ID to a durable owned account before private Engine HTTP commands. Internal requests use the configured service secret and reject browser origins at their internal boundaries.

Outbox rows are written with the state mutation that makes the event valid. Consumers claim only supported event types, use leases/retries and mark publication only after the effect. Challenge completion events are triggers; the API rereads current durable account/rule/exposure facts.

API modules can share supported contracts and domain utilities without importing another application's internal source. The repository integration harness composes built artifacts deliberately; that does not authorize production app-to-app source imports.

## Rolling model ownership (R01-R10)

| ADR | Owner in the current tree                                                                                                                               |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| R01 | One canonical subscription expiry in the billing schema; no writable copy on trading accounts                                                           |
| R02 | One lifecycle row per evaluation journey or funded account; subscription and trading inactivity are independent                                         |
| R03 | Lifecycle restrictions are independent hold rows; `status`/`lock_reason` are guarded projections; risk holds stay separate                              |
| R04 | Terminality and liquidation completion are different axes; a terminal account can stay recoverable for reduction-only close                             |
| R05 | Database time after locks and durable accepted activity decide deadlines; event delivery never reopens an account                                       |
| R06 | The API owns commercial, qualification and Proceed decisions; the Engine alone executes closes; the Worker only invokes the service-authenticated sweep |
| R07 | Transactional outbox is at-least-once; unique operation keys give idempotency; no Redis-only duty                                                       |
| R08 | UTC EOD-equity daily floor and committed closed-balance trailing maximum; separate static Funded 98% floor                                              |
| R09 | Qualification snapshot is immutable; final pass needs settled flat proof                                                                                |
| R10 | An approved payout obligation belongs to finance even if trading closes; settlement and Proceed have different guards                                   |

Source: [spec section 6](../engineering/PV-ROLLING-MODEL-002-IMPLEMENTATION-SPEC.md). The lifecycle composition is in `apps/api/src/app.module.ts`, `apps/worker/src/main.ts` and `apps/engine/src/main.ts`; the calendar billing worker, the funded-only inactivity worker and the payment-driven expiry hook are no longer registered (Phase 9 and Phase 10 U3; the Worker `funded-inactivity.ts` and the calendar billing service are deleted in the working tree).

## Invariants and limits

Keep historical purchased rules intact. Never compute risk, eligibility, money or P&L in a browser or AI response. Preserve account/child lock order, version guards and idempotent replay. Do not infer a transactional guarantee for all consumers from one module's `SKIP LOCKED` query.

Source: [boundary tests](../../tests/boundaries/import-boundaries.test.ts), [trading service](../../apps/api/src/modules/trading/application/trading.service.ts), [internal auth primitive](../../packages/shared/src/auth/internal-service-auth.ts), [completion Worker](../../apps/worker/src/challenge-completion-worker.ts), and [database transaction utilities](../../packages/database/src/).

Validate selected controller, persistence and worker boundaries with relevant tests; DOCS-001 ran documentation checks only. Related: [security](../09-security/security-architecture.md), [data flow](data-flow.md).
