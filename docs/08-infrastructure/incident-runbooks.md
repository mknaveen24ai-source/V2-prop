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

## NEWS-RULES-001 calendar unavailable or liquidation incomplete

1. Confirm PostgreSQL `calendar_authority` verification, `last_verified_at`, coverage, `last_run_id` and safe error code against database UTC time. Freshness is inclusive at 30 minutes, unavailable immediately if never verified, and invalid if verification is future-dated. Inspect synchronization evidence and the configured approved endpoint; never log credentials or scrape a substitute provider.
2. For invalid/missing HIGH-event timestamps or incomplete/empty responses, require a complete explicit coverage envelope. Do not invent a schedule or mark an HTTP 200 as verification. Restore the approved feed and allow a successful ownership transaction to restore authority; do not manually stamp freshness.
3. For active or late-discovered windows, inspect account restrictions, pending-entry cancellation intents, close attempts and genuine execution/settlement evidence. Check market session, quote freshness, account ownership and physical UTC day fences. The entry lock remains during unfinished work, including after T+3; stale calendar alone does not authorize automatic closes.
4. Restore the underlying quote/session/database authority and let retries/restart recover stable commands. Compare provider/actual execution timestamps, remaining volume, balance journal and margin evidence. Never fabricate a fill, reuse a key for a different volume, bypass a risk fence or force-clear an outstanding restriction. A fully elapsed event first discovered afterward is incident evidence, not a retroactive trade.
5. Verify flat durable positions/orders, reconciled Engine state and no remaining news work before entry resumes. Independent funded static-floor breaches follow the existing breach runbook. Historical evaluation strikes and purchase snapshots remain immutable. Record genuine incident and recovery timing; do not promise exact T−3 settlement.

For reschedule/cancellation incidents, correlate `publication_run_id`, verified sync run/`finished_at`, revision `discovered_at`, `superseded_at`, original window and `publication_order`. Distinguish withdrawal before onset from a known missed onset and from genuinely elapsed first discovery. Inspect original working-order timestamps and opening-execution/order linkage, including partially or fully closed positions. A current future/cancelled event does not prove old work is complete. Preserve LOCKED restrictions and retry/error evidence when terminality, genuine prices or Engine reconciliation cannot be established; never force completion from the current hash.
