# Incident and backup/recovery runbooks

**Status:** procedures grounded in available state/workflows; they were not exercised in production by DOCS-001. Rolling-model incident sections were added 2026-11-09 from source (HEAD `bbac167` plus the uncommitted Phase 10 working tree, re-checked against source after Phase 10) and were not exercised either. Use only the actual approved operator topology and preserve durable evidence.

## Feed or Engine unavailable

Check Engine live/ready and provider/requested-symbol freshness independently. Capture instance/version/phase and safe timestamps. New commands must remain fail-closed; do not synthesize quotes, weaken stale thresholds or overwrite balances to resume trading.

If an operational halt is needed, use the existing authorized break-glass new-order halt workflow with required actor/reason/security gates. It blocks new intent; it is not liquidation or deletion. Restore provider/reconciliation readiness and inspect durable accepted/triggered intent and exposure before reopening.

## Stuck breach or account lifecycle

Read risk_breaches, account/attempt state, working orders, positions and immutable execution lineage. Retain breach operation IDs and quote/settlement evidence. Use supported recovery paths; do not mark FAILED merely to hide BREACH_PROCESSING exposure.

Lifecycle consumer failures require checking event type, owner/lease, hydration and persistent lock reason. Unpublished event does not justify manually acknowledging unrelated events or unlocking a terminal account.

## Rolling model: lifecycle sweep, liquidation and cutover incidents

Operators use [RUNBOOK.md](../../RUNBOOK.md) for container actions and the [operator runbook](rolling-model-operator-runbook.md) for Admin procedures. Never edit lifecycle, subscription or adoption rows, clear terminality, or use Lock/Unlock to bypass a Proceed blocker.

1. **A service never becomes ready after a deploy (owner generation).** API `GET /api/v1/health/ready` answers 503, the API refuses to boot, or the Worker or Engine exits with `AUTHORITY_GENERATION_MISMATCH`. Check the generation state read-only (`lifecycle_authority_state`: PREPARING, FROZEN or LIVE). `PREPARING` or `FROZEN` means the cutover was not completed: follow the [release runbook](rolling-model-release-runbook.md), do not restart in a loop and never write the state by hand. Two processes at different generations must not both serve traffic.
2. **Lifecycle sweep stalled.** Symptom: subscriptions past expiry are not liquidated, no `ACCOUNT_LIFECYCLE_LAG_SECONDS` lines, `ACCOUNT_LIFECYCLE_WORKER_FAILED` in the Worker log, or a stale Worker heartbeat. Check the Worker health, the internal service secret and API reachability (`POST /api/v1/internal/account-lifecycle/sweep` is service-authenticated and rejects a browser Origin). Fix the dependency and let the next 60-second tick run; the sweep is idempotent. Time comes from the database after locks, so a late sweep never gives an account extra trading time retroactively.
3. **Liquidation waiting or stuck.** An intent in `WAITING_EXECUTABLE_MARKET` or `RETRY_REQUIRED` means no genuine executable price or a close failed. Check Engine ready, symbol freshness and market session. Never synthesize a quote or close by editing positions; restore the feed and let the Engine drain the intent. Renewal does not cancel a liquidation that has begun; a trader who renews still waits for the close. Escalate if the intent does not progress after the feed is healthy.
4. **Paid renewal for a terminal or closed account.** The receipt is kept and routed to review with no entitlement and no time. Do not reactivate the account or edit the subscription. Follow the held-receipt procedure; no refund or credit is promised (see [no-refund policy](../07-commerce/no-refund-policy.md)).
5. **Payout accepted but trading stays locked.** Expected: acceptance locks trading and only an authorized Admin Proceed unlocks it. Use the Proceed preview blockers; a subscription that has expired needs the trader's paid Funded renewal first. Quarantined legacy Funded accounts have no supported payout or unlock path (founder decision needed).
6. **IPN or payment-provider trouble.** Use RUNBOOK "Payment provider down". New invoices can be paused with `NOWPAYMENTS_CREATE_ENABLED=false`; IPN intake, retrieval and reconciliation keep running.
7. **Legacy invoice paid after cutover.** The payment goes to manual review (`LEGACY_INVOICE_PAID_AFTER_CUTOVER`), grants nothing, and stays retained evidence (`legacy-billing-retirement.ts:170`).

## Payment or Worker incident

For CREATE_UNKNOWN, query the existing provider/payment identity through reconciliation before another invoice attempt (a `CREATE_UNKNOWN` checkout is never recreated automatically). For late confirmed money, inspect expired reservation and manual inventory-review state; do not silently oversell.

For jobs, inspect unpublished age, locked owner/time, attempts and safe error codes. Confirm internal API auth/reachability and intended consumer. Avoid new token-email keys while old encrypted jobs remain unreadable.

## Backup and isolated restore

Backups are taken by the `backup` compose service (age-encrypted `pg_dump -Fc` plus the KYC file store, D-27 retention) and restored with `scripts/backup/restore.sh` into a disposable, empty database that verifies every table's row count, the money-table checksums and every KYC file. Before any decrypt or database access, `restore.sh` requires the set's off-server signature (D-02): a set that is unsigned, signed by a key not in `scripts/backup/allowed_signers`, or incomplete is refused with exit 5. Restore from the signed remote copy, not from the server's own unsigned copy, and never bypass a refusal. If the newest set is not signed yet, a key holder signs it with `scripts/backup/sign-set.sh` first. Procedure, schedule, retention, key escrow, managed-PostgreSQL point-in-time recovery steps and the D-27 recovery targets (RPO ≤ 5 min database / ≤ 24 h KYC files, RTO ≤ 4 h) are in [backup and restore](backup-restore.md).

Before any separately authorized schema/release action, identify database/environment, KYC storage, encryption-key versions, accepted source SHA and recovery owner, and confirm the newest set exists (`backup.completed` log line, `DATABASE_BACKUP` heartbeat). After any restore, validate before traffic cutover as the document lists, and do not replay already paid transfers or provision duplicate accounts. Protect backups and the offline age identity as sensitive financial and identity data.

## Evidence and sources

Record incident timeline, environment/SHA, safe IDs, authoritative before/after state, commands, validation and unresolved risk. Read [risk/recovery source](../../apps/engine/src/modules/risk/), [payment operations](../../apps/api/src/modules/commerce/application/), [Worker](../../apps/worker/src/), [governance](../../apps/api/src/modules/admin-governance/) and [protected routing guide](../../deploy/SAME-ORIGIN-API.md).

No restart, halt, payment, restore, DNS or hosting action was performed in DOCS-001. Related: [monitoring](monitoring.md), [data protection](../09-security/data-protection.md).

## MANUAL-NEWS-001 publication authority or liquidation incomplete

1. Distinguish an intentionally missing publication from a database/control failure. Missing weeks permit otherwise eligible funded trading and require no missing-schedule alert. Inspect `manual_news_control`, `manual_news_weeks`, `manual_news_publications` and immutable audit evidence when the authority itself fails. Do not restore Forex Factory polling or stamp freshness.
2. Enter verified exact UTC event times through Admin `/news-calendar`. An authorized Admin can save, review and confirm publication without another approver. Use corrections/cancellations with an audit reason and fresh scoped reauthentication. Stale versions conflict; refresh and review the exact schedule again.
3. Inspect restrictions, pending-order cancellation intents, position-close attempts, actual execution timestamps/prices and normal balance evidence. Database, quote/session, ownership and physical UTC fences stay binding. Unfinished recovery stays entry-locked beyond T+3; later corrections cannot erase already-due obligations.
4. Distinguish a withdrawal before onset, a known missed onset and a fully elapsed event first published afterward. The last is audit-only. Correlate publication/run identities, `discovered_at`, `superseded_at`, original window and publication order. Due external obligations at cutover remain binding; future external events are historical.
5. Restore the underlying dependency and let stable retries/restart reconcile terminal orders, flat positions and Engine state. Never fabricate prices or times, force-complete an unresolved restriction, or bypass independent static-floor/billing/session gates. Record actual timing without promising exact T−3 settlement.
