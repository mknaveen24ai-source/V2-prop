# Incident and backup/recovery runbooks

**Status:** procedures grounded in available state/workflows; they were not exercised in production by DOCS-001. Use only the actual approved operator topology and preserve durable evidence.

## Feed or Engine unavailable

Check Engine live/ready and provider/requested-symbol freshness independently. Capture instance/version/phase and safe timestamps. New commands must remain fail-closed; do not synthesize quotes, weaken stale thresholds or overwrite balances to resume trading.

If an operational halt is needed, use the existing authorized break-glass new-order halt workflow with required actor/reason/security gates. It blocks new intent; it is not liquidation or deletion. Restore provider/reconciliation readiness and inspect durable accepted/triggered intent and exposure before reopening.

## Stuck breach or account lifecycle

Read risk_breaches, account/attempt state, working orders, positions and immutable execution lineage. Retain breach operation IDs and quote/settlement evidence. Use supported recovery paths; do not mark FAILED merely to hide BREACH_PROCESSING exposure.

Lifecycle consumer failures require checking event type, owner/lease, hydration and persistent lock reason. Unpublished event does not justify manually acknowledging unrelated events or unlocking a terminal account.

## Payment or Worker incident

For CREATE_UNKNOWN, query the existing provider/payment identity through reconciliation before another invoice attempt. For late confirmed money, inspect expired reservation and manual inventory-review state; do not silently oversell.

For jobs, inspect unpublished age, locked owner/time, attempts and safe error codes. Confirm internal API auth/reachability and intended consumer. Avoid new token-email keys while old encrypted jobs remain unreadable.

## Backup and isolated restore

Before a separately authorized schema/release action, identify database/environment, private KYC storage, encryption-key versions, accepted source SHA and recovery owner. Back up PostgreSQL with a restricted destination and verified tooling. Use service-name credentials rather than putting passwords in commands:

```bash
PGSERVICE=<approved-service-name> pg_dump --format=custom --file=<private-backup-path>
pg_restore --list <private-backup-path>
```

These placeholders require operator configuration; no such service or backup is claimed to exist. Listing an archive verifies readability, not a successful restore. Protect backups as sensitive financial/identity data and retain keys needed to decrypt stored fields and pending jobs.

Restore into an isolated target only under explicit authorization, then validate schema/journal, account balances/executions, ledger/payout/payment identities, purchased rules, private document checksums, leases and idempotency before any traffic cutover. Do not replay already paid transfers or provision duplicate accounts. Record measured recovery point/time and restore checks; no RPO/RTO is invented.

## Evidence and sources

Record incident timeline, environment/SHA, safe IDs, authoritative before/after state, commands, validation and unresolved risk. Read [risk/recovery source](../../apps/engine/src/modules/risk/), [payment operations](../../apps/api/src/modules/commerce/application/), [Worker](../../apps/worker/src/), [governance](../../apps/api/src/modules/admin-governance/) and [protected routing guide](../../deploy/SAME-ORIGIN-API.md).

No restart, halt, payment, restore, DNS or hosting action was performed in DOCS-001. Related: [monitoring](monitoring.md), [data protection](../09-security/data-protection.md).

## MANUAL-NEWS-001 publication authority or liquidation incomplete

1. Distinguish an intentionally missing publication from a database/control failure. Missing weeks permit otherwise eligible funded trading and require no missing-schedule alert. Inspect `manual_news_control`, `manual_news_weeks`, `manual_news_publications` and immutable audit evidence when the authority itself fails. Do not restore Forex Factory polling or stamp freshness.
2. Enter verified exact UTC event times through Admin `/news-calendar`. An authorized Admin can save, review and confirm publication without another approver. Use corrections/cancellations with an audit reason and fresh scoped reauthentication. Stale versions conflict; refresh and review the exact schedule again.
3. Inspect restrictions, pending-order cancellation intents, position-close attempts, actual execution timestamps/prices and normal balance evidence. Database, quote/session, ownership and physical UTC fences stay binding. Unfinished recovery stays entry-locked beyond T+3; later corrections cannot erase already-due obligations.
4. Distinguish a withdrawal before onset, a known missed onset and a fully elapsed event first published afterward. The last is audit-only. Correlate publication/run identities, `discovered_at`, `superseded_at`, original window and publication order. Due external obligations at cutover remain binding; future external events are historical.
5. Restore the underlying dependency and let stable retries/restart reconcile terminal orders, flat positions and Engine state. Never fabricate prices or times, force-complete an unresolved restriction, or bypass independent static-floor/billing/session gates. Record actual timing without promising exact T−3 settlement.
