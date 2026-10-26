# Database and migrations

**Status:** PostgreSQL with Drizzle schemas and checked-in SQL migrations. The P0-RISK-002D local implementation retains 117 Drizzle table definitions and 118 public runtime tables, with 37 SQL migrations, 0000 through 0036. [Local Compose](../../docker-compose.yml) and [CI](../../.github/workflows/ci.yml) independently specify PostgreSQL **17-alpine** and Redis **7-alpine**. No production database version or deployed schema was verified.

## Schema map

[Schema exports](../../packages/database/src/schema/) group identity, commerce, challenges, trading, risk, compliance, funded, payouts, ledger, competitions, support and operations. Key durable relations include:

- Purchased model/rule/phase definitions, products, order-item snapshots, challenges, phases and attempts.
- Trading accounts, orders, positions, immutable executions and account events.
- Daily risk states, drawdown states, settled-profit/day aggregates, news evidence and breaches.
- Payments/provider invoices/events/reconciliation and inventory reservation/window records.
- KYC case/submission/document/review/access-token records.
- Funded accounts/instances, universal payout requests/status events and historical scaling/reset records.
- Ledger transactions/entries, audit/governance state, idempotency and transactional outbox records.

## Precision, identity and concurrency

Financial amounts commonly use `NUMERIC(24,8)` with Drizzle string mode. Percentage fields commonly use `NUMERIC(12,8)`. Plisio crypto quantities use `NUMERIC(38,18)`; provider source USD amounts remain `NUMERIC(24,8)`. Do not convert query amounts to JavaScript numbers for decisions or financial text. Timestamps use timezone-aware types; date-only trading-day fields remain distinct.

Internal UUIDs identify relations. [Display counters](../../packages/database/src/schema/operations/display-id-counters.ts) allocate public numbers atomically; avoid `MAX()+1`. Gaps are acceptable and public numbers are not ownership proof.

[Transaction helpers](../../packages/database/src/) and domain persistence own lock order, uniqueness, optimistic versions and retry scope. A unique key is not a replacement for a transaction spanning balance, execution, ledger and outbox changes.

## Payment schema and transactional authority

[Payments](../../packages/database/src/schema/commerce/payments.ts) bind public/internal payment IDs, unique retry identity and purchase checkout, provider root reference, timestamps, safe metadata, reconciliation claims/counts and review reason. [Provider invoices](../../packages/database/src/schema/commerce/payment-provider-invoices.ts) retain unique provider transaction/family identity; [payment events](../../packages/database/src/schema/commerce/payment-events.ts) deduplicate verified-body fingerprints; [reconciliation attempts](../../packages/database/src/schema/commerce/payment-reconciliation-attempts.ts) retain outcome/error evidence. Migration [0030](../../packages/database/src/migrations/0030_plisio_payment_runtime.sql) adds Plisio runtime fields/tables and 18-place crypto precision while retaining historical provider/refund records.

Uniqueness/check constraints restrict identity and valid values. Signature, exact USD binding, permitted transitions and multi-record settlement depend on application checks/locks. [Payment security](../09-security/payment-security.md) separates these controls; [fulfillment](../07-commerce/order-fulfillment.md) distinguishes normal shared settlement from multiple manual-recovery transactions.

## Migration history and historical contracts

[Migration 0031](../../packages/database/src/migrations/0031_one_step_business_model.sql) creates a separate current model and retires sale eligibility, preserving old rows. [0032](../../packages/database/src/migrations/0032_one_step_consistency_40.sql) supersedes One-Step v1 for new sales and creates v2 with 40%, copying phase values. These are previous development-policy decisions, superseded by 0034. [0033](../../packages/database/src/migrations/0033_system_close_provenance.sql) adds constrained nullable close provenance without inventing historical reasons.

[Migration 0034](../../packages/database/src/migrations/0034_development_business_rules.sql) updates existing One-Step rule rows to 35%, links all One-Step development challenges to current rules, aligns phase/trading/fulfillment snapshots and target/drawdown configuration, and updates Universal funded split/minimum snapshots. It creates no persistent table, new rule version, historical reader or financial backfill. Balances, executions, payments and ledger entries are not rewritten. Fresh initialization and populated upgrade use the same migration runner.

Generic phase schema, scaling, resets, refunds and old provider identities remain outside this policy task. Never delete a table because a new catalog has one phase.

One challenge type and one model: migration 0058 narrows the challenge-type CHECK constraints to `ONE_STEP`, deletes the catalog rows of every other model and the `CHALLENGE_2S` and `CHALLENGE_3S` display counters, so `PROP_VENTURAS_ONE_STEP` ("Prop Venturas One-Step") is the only model the database holds. Applied migrations 0000-0057 are unchanged and keep describing the earlier catalog.

## Tooling and validation

[Drizzle config](../../packages/database/drizzle.config.ts), [migration CLI](../../packages/database/scripts/migrate.ts), [journal/meta](../../packages/database/src/migrations/meta/) and [database-tooling validation](../../packages/config/src/database-tooling.ts) define execution. `db:check` checks migration metadata; it does not apply production migrations or prove runtime SQL.

Migration generation/application changes source/data and requires its own scope. Integration tests require an isolated test database and explicit destructive-test opt-in. DOCS-001 applied no migration and queried no production database.

Related: [ledger](ledger-model.md), [historical notes](../10-reference/historical-design-notes.md), [testing guide](../03-development/testing-guide.md).

## P0-RISK-002C1 balance evidence and accepted lock protocol

The original isolated PostgreSQL reproducer retains the confirmed settlement/payout `40P01` cycle. The L1 correction acquires existing authority in separate statements: `trading_accounts` → `funded_accounts` → current instance → payout, scaling or breach domain rows. Non-locking relationship discovery must be revalidated under those locks; stale discovery aborts the transaction rather than acquiring a replacement trading row while funded authority is held. Payout replay reads take no early payout lock. The inactivity Worker skips locked candidates and rechecks the current deadline, identity, ownership and statuses before its atomic terminal-claim/event transaction.

[Migration 0035](../../packages/database/src/migrations/0035_balance_mutation_journal.sql) adds `balance_mutations`, an immutable account-scoped transition journal with UUID entry/source identities, dedicated BIGINT balance versions, exact NUMERIC(24,8) before/delta/after amounts, provenance and a diagnostic observation timestamp. Uniqueness covers account/version and account/source-type/event-ID; a CHECK requires `before_balance + delta = after_balance`. This records simulated closed-balance transitions separately from the existing cash ledger.

An immediate BEFORE row trigger owns `trading_accounts.balance_version`; a balance change advances it exactly once, while an unchanged balance or status/equity update consumes no mutation version. An AFTER row trigger appends evidence from that transition's exact OLD/NEW images in the same transaction. Each update consumes an account-bound business identity provided on the same PostgreSQL connection immediately before the original UPDATE. Missing, invalid or duplicate sources abort the financial transaction. Direct journal INSERT, UPDATE and DELETE are rejected. The trigger append uses a fixed search path and qualified table names. PUBLIC DML/TRUNCATE privileges are revoked; DDL-capable owners and superusers can disable triggers and must remain outside ordinary application access. Isolated test maintenance still truncates complete factory-created databases.

Every new account INSERT receives an atomic `INITIAL_ACCOUNT` version-zero anchor (zero → actual inserted balance), with the account UUID as source identity. Existing rows receive version zero and immutable `LEGACY_UNANCHORED` provenance without journal entries; later transitions retain that provenance. Starting principal, purpose and purchased rule snapshots are preserved. `trading_balance_history_complete(uuid)` checks anchored transition coverage from creation; it rejects legacy histories and does not prove a midnight balance, commit order or any temporal boundary.

Five production UPDATE sites supply identities: trade close execution, approved Admin adjustment, Universal gross payout debit, challenge breach finalization and competition breach finalization. All six account INSERT sites are covered by the common anchor trigger, including initial/next-phase/reset challenge provisioning, funded activation/provisioning and real/test competition participants. Replay behavior and the accepted L1 authority order remain in their original services. The [combined report](../10-reference/p0-risk-002c1-implementation-report.md) records exact coverage and validation. This local implementation has not been applied to ordinary development or production databases. The following P0-RISK-002D implementation supplies evidence-backed rollover and recovery. Archived P2-006 remains inactive.

## P0-RISK-002D authoritative UTC fencing

[Migration 0036](../../packages/database/src/migrations/0036_authoritative_utc_risk_fencing.sql) adds three account/day evidence tables without changing migrations 0000–0035 or replacing the 0035 journal:

| Table                     | Authority                                                                                                                                                                                                       |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `account_day_authorities` | Effective UTC day, OPEN/FROZEN/BLOCKED status, exposure version, committed fence identity, separate visibility witness, frozen balance/exposure/rules and durable actionable diagnostic                         |
| `risk_boundary_captures`  | Immutable account/day midnight identity, witnessed fence/XIDs, exact closed balance/version, exposure/rules and actual capture time                                                                             |
| `risk_boundary_quotes`    | Genuine executable observations in the 30-second pre-midnight window, with original provider/feed identity and timestamps; prices are immutable and conflicting same-timestamp replay marks the tick conflicted |

All balance UPDATEs and position/order/execution INSERT/UPDATE/DELETE paths consult one SQL account-day contract. Production adapters acquire the trading account before child rows and check execution day after replay lookup. The SQL backstop uses PostgreSQL server UTC wall time, rejects new effects in the last 120 seconds before midnight or without current OPEN day authority, and retains the account lock to transaction end. It cannot promise that an earlier admitted transaction commits before midnight. A separate transaction must observe the committed frozen row before midnight; otherwise that interval is unproven and stays blocked. Journal observation timestamps and application execution timestamps are never commit proof.

New accounts receive a creation-day exception tied to their actual version-zero creation anchor, initial flat exposure and purchased snapshot. Existing accounts receive BLOCKED `LEGACY_BOUNDARY_HISTORY_UNPROVEN` with no inferred starting day or balance anchor. Existing daily rows retain their original values and receive `LEGACY_UNVERIFIED`, nullable version/capture/quote links and `UNAVAILABLE` equity evidence. Numeric legacy equity is retained historical data, not newly verified equity. `reference_equity` is nullable; verified flat/market evidence requires finite numeric equity and coherent provenance, quote and capture combinations. Verified daily states and boundary captures are immutable.

Challenge daily insertion, non-decreasing trailing high-water adjustment, general account version and the existing `DailyRiskRolledOver` outbox event commit together. Funded static principal/floor are unchanged. Release separately validates every required UTC day and current frozen rules/versions; a crash between these commits resumes through exact replay. Migration 0040 adopts funded static-only policy without rewriting old snapshots or daily/capture evidence. It audits the superseded mutable floor before reconciling verified original principal, and quarantines inconsistent accounts. Funded capital debits preserve the fixed floor and validate settled flatness; unsupported non-funded capital operations remain contained. Restricted terminal liquidation can reduce exposure under BREACH_PROCESSING without reopening trading; an affected unproven history remains permanently contained.

PUBLIC table DML/TRUNCATE and mutation/cutover function execution are revoked. Before deployment, grant each reviewed non-owner runtime role only its necessary SQL entry points; Engine-only quote/fence/recovery functions must not be granted to ordinary API users. DDL-capable owners/superusers remain trusted maintenance actors outside this enforcement boundary. Tests replace the risk-clock function by DDL only inside factory-created databases; production has no caller-controlled clock override.

The [consolidated P0-RISK-002D report](../10-reference/p0-risk-002d-implementation-report.md) contains the recovery algorithm, 38-scenario evidence mapping, complete validation and exact manifest. Ordinary development/production databases were not migrated or reset. Clock health, non-owner permissions, provider quote continuity, throughput and production recovery are separate release gates.

## Phase 2 financial correctness

[Migration 0040](../../packages/database/src/migrations/0040_phase2_financial_correctness.sql) adds append-only funded policy-adoption evidence, guards original principal and permanent static floors, and accepts immutable genuine provider observations no older than 30 seconds at the UTC boundary. Funded physical boundary recovery requires no daily-loss rows. Per-account quarantine permits independently verified accounts to trade; an unisolatable infrastructure failure remains global.

New posted payout-debit and Admin-balance ledgers require finite positive entries balanced per currency at transaction commit. Posted capital headers and entries are immutable; corrections append evidence. Historical ledgers are preserved without retroactively certifying their balance. The migration's populated-upgrade tests compare original snapshots, balances, journal and daily evidence byte-for-byte. This is local isolated-database evidence, not an applied production migration. Rolling back to binaries requiring the removed timestamp-less quote function is incompatible; release/recovery must coordinate services and database changes. No down migration deletes financial evidence.

## Manual news authority (MANUAL-NEWS-001)

Forward [migration 0044](../../packages/database/src/migrations/0044_manual_admin_news.sql) adds four manual calendar/control/publication/audit tables and replaces the shared funded news SQL functions. It preserves historical migrations, source evidence and due recovery obligations. Missing weeks are nonblocking; corrupt/unavailable authority fails closed. See [calendar persistence and locking](manual-news-calendar.md).
