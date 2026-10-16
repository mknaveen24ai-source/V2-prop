# Error codes and failure handling

**Status:** public contract codes plus runtime controller/domain errors exist. This is a selected operational reference, not a fabricated exhaustive list.

[Shared error catalog](../../packages/contracts/src/errors/index.ts), [API filter](../../apps/api/src/platform/http/api-error.filter.ts), [trading contracts](../../packages/contracts/src/trading/index.ts) and selected domain/controller source define exact spelling and response status.

| Code / result                         | Meaning and response                                                            |
| ------------------------------------- | ------------------------------------------------------------------------------- |
| AUTHENTICATION_REQUIRED               | No usable credential; use the normal session/login flow                         |
| AUTH_SURFACE_DENIED                   | Credential is for another security surface                                      |
| ADMIN_PERMISSION_DENIED               | Required Admin permission absent                                                |
| ORIGIN_NOT_ALLOWED                    | Browser mutation origin is not allowed                                          |
| CSRF_VALIDATION_FAILED                | Required cookie/header token validation failed                                  |
| SECURITY_COORDINATION_UNAVAILABLE     | Required security coordination failed; do not bypass Redis controls             |
| TRADING_ACCOUNT_NOT_FOUND             | Selected account unavailable to trader; do not enumerate another user's account |
| IDEMPOTENCY_KEY_REQUIRED              | Selected command needs a valid retry key                                        |
| ENGINE_UNAVAILABLE / FEED_UNAVAILABLE | Execution authority/usable quote unavailable                                    |
| INVALID_ORDER / INVALID_PROTECTION    | Command violates validation or executable protection policy                     |
| STATE_CONFLICT                        | Durable lifecycle/version/request conflict; inspect authority before retry      |
| PLATFORM_LIMITS_UNAVAILABLE           | Capacity policy authority is unavailable; fail closed                           |
| ACCOUNT_CAPACITY_EXCEEDED             | Requested checkout exceeds durable allowed capacity                             |
| PAYMENT_NOT_CONFIRMED                 | Paid fulfillment has no qualifying confirmed payment                            |
| PAYMENT_CALLBACK_INVALID              | Provider callback schema/signature invalid                                      |
| PAYOUT_MINIMUM_NOT_MET                | Payout gross/eligible amount below policy minimum                               |
| PAYOUT_AMOUNT_EXCEEDS_ELIGIBLE        | Request exceeds eligible settled profit                                         |
| KYC_CASE_NOT_AVAILABLE                | Case is not available under trader ownership                                    |
| SERVICE_NOT_READY                     | Readiness failed; process liveness alone is insufficient                        |

Completion ineligibility reasons such as OPEN_POSITIONS_REMAIN, PENDING_ORDERS_REMAIN, CONSISTENCY_NOT_COMPLIANT and PROFIT_TARGET_NOT_REACHED are policy outcomes, not all HTTP failures. UNRESOLVED_DEADLINE_TIE and UNRESOLVED_TERMINAL_BREACH_TIE retain explicit retry/manual-resolution boundaries.

## Handling and validation

Render safe messages and preserve request/correlation IDs. An uncertain monetary/command response must keep its existing retry key; a user retry must not create a second effect. Do not expose raw exception causes, SQL, private URLs, keys or KYC in public responses.

Inspect the actual controller/filter for HTTP mapping; code suffix alone is not a complete API schema. Run error/validation/ownership/security tests for changed boundaries. DOCS-001 verified source references only and did not manufacture a running API response.

Related: [API overview](../04-backend/api-overview.md), [incidents](../08-infrastructure/incident-runbooks.md).

## Funded operational news errors

| Code                        | Meaning                                                                                                          | Recovery                                                                        |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `NEWS_RESTRICTED`           | Global funded HIGH-impact blackout `[T−3m,T+3m)`; HTTP 409 at order ingress; no strike                           | Risk-reducing close/cancel allowed; wait for window and reconciliation          |
| `NEWS_CALENDAR_UNAVAILABLE` | Never verified, failed/unverified, stale (>30 minutes), future-dated or insufficient calendar coverage; HTTP 409 | Operations restores verified complete coverage; no freshness-only liquidation   |
| `NEWS_LIQUIDATION_PENDING`  | Durable funded news work or a known missed-window exposure is unresolved; HTTP 409                               | Retry cancellation/real-price closure and rehydrate; account stays entry locked |

Evaluations bypass these news restrictions. Ordinary risk/billing/session/quote errors remain independent. The API's safe Engine error allowlist and terminal messages preserve non-punitive semantics.
