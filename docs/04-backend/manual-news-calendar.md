# Admin weekly UTC news calendar

MANUAL-NEWS-001 replaces the active Forex Factory source with Admin publication. This describes local source and isolated test behavior; deployment and independent review remain separate gates.

## Policy and authority

Weeks run Monday 00:00 UTC to the next Monday exclusively. An authorized Admin enters exact UTC event timestamps, reviews `[T−3 minutes,T+3 minutes)` previews and confirms publication with existing password/TOTP reauthentication. A second approver is not required. Drafts never affect trading. Missing publication, including a published empty schedule, permits otherwise eligible funded trading without missing-schedule alerts. Database or authority corruption is an error, never a successful empty calendar.

Every published HIGH event affects all funded accounts/instruments. Evaluations remain news-exempt. Orders are fenced at the database boundary; existing pending entries are cancelled and positions target genuine-price closure through the existing Engine news-onset service. Financial settlement, original-principal static drawdown, billing, payout, KYC and Friday close remain unchanged. Competition calculations and relevance stay on their existing path using the manual event source. Purchased historical provider labels are not rewritten.

## Persistence and concurrent publication

[Migration 0044](../../packages/database/src/migrations/0044_manual_admin_news.sql) adds `manual_news_control`, `manual_news_weeks`, `manual_news_publications` and `manual_news_audit`. Draft versions increase monotonically. Publication compares both the expected version and SHA-256 of the exact canonical reviewed week, then commits immutable publication evidence, existing `economic_events`/`economic_event_revisions`, and its `MANUAL_ADMIN` sync-run provenance atomically. Concurrent edits/publishers conflict rather than overwrite. Identical current event payloads keep their revision; returning old payloads opens a new interval.

The [calendar service](../../packages/database/src/operations/manual-news-calendar.ts) locks the week then the exclusive calendar fence. It never locks financial accounts. Exposure writers retain account-first then shared-calendar ordering, so execution either commits before publication and is recoverable or sees the published restriction. The existing RC1 obligation functions preserve already-due original windows through changes, cancellation, downgrade, restart or cutover. A first-discovered fully elapsed event is retained as audit evidence without retroactive liquidation. Cross-week blackout portions are enforced even when the adjacent week is unpublished.

External events, revisions, sync runs and authority evidence remain historical and immutable. Future external windows stop governing funded entries; verified obligations already due at cutover and existing locked restrictions remain binding. New external writes are rejected, including those from an old Worker process. Worker startup has no calendar poller, regardless of `FOREX_FACTORY_FEED_URL`.

## Admin API and interface

All paths below have prefix `/api/v1/admin/news-calendar`. Reads require `NEWS_CALENDAR_READ`; writes require `NEWS_CALENDAR_MANAGE`. Existing SUPER_ADMIN permission behavior is preserved. No new permissions are granted automatically. Use existing governance to grant the appropriate scope.

| Method/path                   | Behavior                                                           |
| ----------------------------- | ------------------------------------------------------------------ |
| `GET /?offset=0`              | 52-week pages of drafts/publication versions                       |
| `GET /upcoming`               | Next 100 published events, including current blackout windows      |
| `POST /draft`                 | Create/update a versioned week, requiring an audit reason          |
| `GET /:week/review`           | Exact UTC events/windows and canonical content hash                |
| `POST /:week/publish`         | Confirm version/hash with a consumed `NEWS_CALENDAR_PUBLISH` proof |
| `GET /:week/history?offset=0` | Immutable draft/publication evidence, 100 entries per page         |

`:week` is an encoded canonical Monday ISO timestamp with millisecond precision and `Z`. Events require unique UUIDs, a title, currency, impact, status and exact UTC timestamp within that week. Up to 250 identities are retained per week, including cancellation tombstones. Omitting a previously published identity creates an explicit cancellation. An identity cannot be reassigned to another week or overwrite historical external evidence. A cross-week reschedule uses cancellation of the original identity and a new event in the target week, each reviewed and published.

The Admin [page](../../apps/admin/src/routes/news-calendar-route.tsx) uses existing components and API transport. It shows saved drafts, published versions, correction history, exact UTC previews and upcoming published events. Publishing requires saving the draft, reviewing its exact snapshot and explicit confirmation. Stale/lost-response retries refresh the authoritative week before another attempt. No real schedule data is seeded or imported automatically.

## Validation and limitations

Tests cover UTC boundaries, missing/empty weeks, global fencing, late/elapsed publication, cancellation/downgrade, version/publication races, populated cutover provenance, RC1 missed-window recovery, pending cancellation, genuine-price position close and restart/lost-response reconciliation. Historical Forex Factory tests run explicitly against migration 0043 and do not count as manual-authority proof.

The full mandatory CI selections retain their original filters and add the manual tests: 2,183 units and 1,121 integrations are expected. F09's three previously omitted integration suites are not silently imported or represented as covered. Reports and independent review instructions are in the external task evidence directory, `/home/prime24/manual-news-001-evidence`.

Browser QA uses synthetic API responses to inspect rendering and interaction, not live authentication or production data. PostgreSQL tests use factory-created disposable `_test_vitest_*` databases. No ordinary database or production migration is part of implementation. Corrections cannot reverse executions that actually occurred; the original recovery and settlement pipelines remain authoritative.

Recovery targets at early supersession or cutover are frozen as actual position/order IDs under the exclusive calendar fence, without financial parent locks. Post-correction/cutover entries therefore do not inherit an old event's recovery obligation, including equal-clock events and small application/database clock differences. Late fills linked to captured old pending orders remain due. Continuous equivalent revisions share the earliest operational identity; withdrawal and reintroduction form a new interval. Historical 0043 planner tests install test-only compatibility functions with the original window-end targeting semantics; actual 0043-to-0044 upgrade tests use the unmodified baseline schema.
