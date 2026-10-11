# Service boundaries

**Status:** implemented source boundaries, enforced in part by import tests. These are not a claim that every authorization path has been audited.

| Decision                                                                           | Authority                                        |
| ---------------------------------------------------------------------------------- | ------------------------------------------------ |
| Order acceptance, fills, positions, executable prices, live equity and liquidation | Engine plus transactional PostgreSQL persistence |
| Human sessions, ownership, Admin/Support permissions and browser CSRF              | API security and authentication modules          |
| Checkout, inventory reservations, confirmed-payment fulfillment                    | API commerce persistence                         |
| Challenge qualification/review and funded activation                               | API challenge/funded policy and persistence      |
| Payout request/approval/paid settlement                                            | Authorized API payout workflow                   |
| Event claiming/retry/scheduled tasks                                               | Worker or the specific Engine lifecycle consumer |
| Exact financial text and action feedback                                           | API/realtime values rendered by frontend         |
| Chart coordinates                                                                  | Display-only numeric adaptation                  |
| Public marketing claims                                                            | Reviewed static content; no trading authority    |

## Contracts and communication

Browser mutations reach the API first. Trader ownership resolves a public account ID to a durable owned account before private Engine HTTP commands. Internal requests use the configured service secret and reject browser origins at their internal boundaries.

Outbox rows are written with the state mutation that makes the event valid. Consumers claim only supported event types, use leases/retries and mark publication only after the effect. Challenge completion events are triggers; the API rereads current durable account/rule/exposure facts.

API modules can share supported contracts and domain utilities without importing another application's internal source. The repository integration harness composes built artifacts deliberately; that does not authorize production app-to-app source imports.

## Invariants and limits

Keep historical purchased rules intact. Never compute risk, eligibility, money or P&L in a browser or AI response. Preserve account/child lock order, version guards and idempotent replay. Do not infer a transactional guarantee for all consumers from one module's `SKIP LOCKED` query.

Source: [boundary tests](../../tests/boundaries/import-boundaries.test.ts), [trading service](../../apps/api/src/modules/trading/application/trading.service.ts), [internal auth primitive](../../packages/shared/src/auth/internal-service-auth.ts), [completion Worker](../../apps/worker/src/challenge-completion-worker.ts), and [database transaction utilities](../../packages/database/src/).

Validate selected controller, persistence and worker boundaries with relevant tests; DOCS-001 ran documentation checks only. Related: [security](../09-security/security-architecture.md), [data flow](data-flow.md).
