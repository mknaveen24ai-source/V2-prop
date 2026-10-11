# API overview

**Status:** NestJS 11 modular HTTP API with inspected controllers. Source routes exist; deployment and a current passing API suite were not verified by DOCS-001.

[Bootstrap](../../apps/api/src/main.ts) enables raw-body handling. [Application configuration](../../apps/api/src/application.ts) adds global `/api/v1`, credentialed CORS with explicit origins, trusted-proxy settings and OpenAPI. Swagger UI is available at `/api/v1/docs` outside production; production disables that UI. [AppModule](../../apps/api/src/app.module.ts) is the authoritative module list.

## Selected actual routes

Every path below includes the global prefix. Follow the linked controller for request schemas, permissions and status codes; this is not an exhaustive generated OpenAPI export.

| Surface                 | Routes                                                                                                         | Source                                                                                                                                                                                                |
| ----------------------- | -------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Trader authentication   | `POST /api/v1/auth/register`, `login`, `refresh`, `logout`; verification/reset/session routes                  | [Trader controller](../../apps/api/src/modules/auth/trader/trader-auth.controller.ts)                                                                                                                 |
| Catalog/checkout        | `GET /api/v1/challenge-products`, `POST /api/v1/challenge-orders`, coupon/affiliate validation                 | [Commerce controller](../../apps/api/src/modules/commerce/presentation/commerce-api.controller.ts)                                                                                                    |
| Invoice                 | `POST /api/v1/challenge-checkouts/:checkoutId/payments`, `GET /api/v1/challenge-checkouts/:checkoutId/payment` | [Payment controller](../../apps/api/src/modules/commerce/presentation/payment-api.controller.ts)                                                                                                      |
| Provider callback       | `POST /api/v1/webhooks/payments/plisio`                                                                        | [Plisio controller](../../apps/api/src/modules/commerce/presentation/plisio-callback.controller.ts)                                                                                                   |
| Trading reads/commands  | Account/symbol/snapshot/order/position/history/analytics routes; order place/cancel; position close/protection | [Trading controller](../../apps/api/src/modules/trading/presentation/trading.controller.ts)                                                                                                           |
| Historical candles      | `GET /api/v1/trading/symbols/:symbol/bars`                                                                     | [History controller](../../apps/api/src/modules/trading/presentation/trading-history.controller.ts)                                                                                                   |
| Realtime authentication | `POST /api/v1/realtime/ticket`                                                                                 | [Realtime controller](../../apps/api/src/modules/realtime/presentation/realtime-auth.controller.ts)                                                                                                   |
| Challenge progress      | `GET /api/v1/challenges`, `challenge-phases/:phaseId/progress` and detail routes                               | [Challenge controller](../../apps/api/src/modules/challenges/presentation/challenge-api.controller.ts)                                                                                                |
| Admin review            | `GET /api/v1/admin/challenge-reviews`, detail; `POST .../:attemptId/decision`                                  | [Review controller](../../apps/api/src/modules/challenges/presentation/admin-challenge-review.controller.ts)                                                                                          |
| KYC                     | `GET /api/v1/kyc`, `POST /api/v1/kyc/:caseId/submissions`; separate Admin review/document access               | [KYC controllers](../../apps/api/src/modules/compliance/presentation/)                                                                                                                                |
| Funded / payout         | `GET /api/v1/funded`; Admin activation; `GET /api/v1/payouts/eligibility`; requests and Admin transitions/paid | [Funded controller](../../apps/api/src/modules/funded/presentation/universal-funded-api.controller.ts), [payout controller](../../apps/api/src/modules/payouts/presentation/payout-api.controller.ts) |
| Support                 | Trader `/api/v1/support/tickets`; agent `/api/v1/support-agent` queues/ticket commands                         | [Support controllers](../../apps/api/src/modules/support/presentation/)                                                                                                                               |
| Admin operations        | Accounts, traders, insights, system-health, products, inventory, payments, bundles, governance                 | [API modules](../../apps/api/src/modules/)                                                                                                                                                            |
| Competition             | Trader `/api/v1/competitions`, Admin `/api/v1/admin/competitions`, restricted Support read                     | [Competition controllers](../../apps/api/src/modules/competitions/)                                                                                                                                   |
| Health                  | `GET /api/v1/health/live`, `GET /api/v1/health/ready`                                                          | [Health controller](../../apps/api/src/modules/health/health.controller.ts)                                                                                                                           |

## Request/response rules

Controllers use Zod validation and request IDs. Success envelopes commonly contain `data` and `meta.requestId`; verify exceptions against the selected controller. [ApiErrorFilter](../../apps/api/src/platform/http/api-error.filter.ts) controls public error/status mapping and avoids returning arbitrary internal error text. Decimal financial fields remain strings; integer counts and booleans may be numbers/booleans where contracts specify them.

Mutations require the selected route's CSRF, ownership/permission, reason and retry-key checks. Place/close/protection commands require `Idempotency-Key`; cancellation uses its own durable order-state handling. Do not impose an invented uniform endpoint or retry shape.

Internal completion, payment reconciliation, ticket consumption and free-challenge reward routes use service authentication. They are not public browser escape hatches.

## Validation and limitations

Inspect [contracts](../../packages/contracts/src/), controller HTTP tests and the relevant PostgreSQL suites. Generate OpenAPI from the actual app in a configured nonproduction environment when a complete schema is needed. No speculative endpoints, backend boot or production OpenAPI export were added to this docs task.

Related: [authentication](authentication.md), [authorization](authorization.md), [error reference](../10-reference/error-codes.md).
