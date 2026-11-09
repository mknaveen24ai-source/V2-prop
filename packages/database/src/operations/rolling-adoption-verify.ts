import type { QueryResultRow } from "pg";
import { readAuthorityState } from "./authority-generation.js";
import {
  ROLLING_ADOPTION_POLICY_VERSION,
  type AdoptionManifest,
  type Queryable,
} from "./rolling-adoption-manifest.js";

/**
 * PV-ROLLING-MODEL-002 Phase 9 (U2): reconciliation (design 5.5).
 *
 * Adoption writes only lifecycle-owned rows (lifecycles, mappings, adoptions, activity events, dispositions, outbox)
 * and three subscription columns. Everything that is money, a payment, a ledger line, a commission, a payout, a
 * risk record or trading history must be byte-identical after adoption. `freeze` captures a watermark (row count
 * and an order-independent digest per pinned table); `verifyAdoption` recomputes it and compares, then runs the
 * structural checks. A new financial table that is not in the pinned list (or an explicit exclusion) is a test
 * failure, so a later migration cannot silently escape the proof.
 */

export interface ImmutableTableSpec {
  /** Columns left out of the digest because adoption legitimately writes them. */
  readonly excludeColumns: readonly string[];
}

const ALL: ImmutableTableSpec = { excludeColumns: [] };

export const ROLLING_ADOPTION_IMMUTABLE_TABLES: Readonly<Record<string, ImmutableTableSpec>> =
  Object.freeze({
    admin_audit_events: ALL,
    affiliate_commission_events: ALL,
    affiliate_commission_overrides: ALL,
    affiliate_commissions: ALL,
    affiliate_customer_links: ALL,
    affiliate_renewal_progress: ALL,
    affiliate_withdrawal_attempts: ALL,
    affiliate_withdrawal_requests: ALL,
    balance_adjustments: ALL,
    balance_mutations: ALL,
    billing_obligations: ALL,
    billing_periods: ALL,
    challenge_checkouts: ALL,
    challenge_orders: ALL,
    challenge_phase_attempts: ALL,
    challenge_phases: ALL,
    challenges: ALL,
    coupon_billing_redemptions: ALL,
    coupon_grants: ALL,
    coupon_redemptions: ALL,
    coupon_reservations: ALL,
    funded_account_instances: ALL,
    funded_accounts: ALL,
    ledger_entries: ALL,
    ledger_transactions: ALL,
    orders: ALL,
    payment_events: ALL,
    payment_mismatch_reviews: ALL,
    payment_provider_invoices: ALL,
    payment_reconciliation_attempts: ALL,
    payments: ALL,
    payout_provider_transfers: ALL,
    payout_reconciliation_resolutions: ALL,
    payout_requests: ALL,
    payout_reviews: ALL,
    payout_status_events: ALL,
    positions: ALL,
    refunds: ALL,
    risk_boundary_captures: ALL,
    risk_boundary_quotes: ALL,
    risk_breaches: ALL,
    risk_warnings: ALL,
    subscription_price_versions: ALL,
    trade_executions: ALL,
    trading_accounts: ALL,
    weekly_affiliate_commissions: ALL,
    // Adoption upgrades exactly these columns (R4); price lineage, fees, anchor and paid_through stay digested.
    weekly_subscriptions: {
      excludeColumns: [
        "scope",
        "plan",
        "activated_at",
        "price_version_id",
        "updated_at",
        "version",
      ],
    },
  });

/** Pattern-matching tables that are deliberately not digested, each with its reason (checked by a test). */
export const ROLLING_ADOPTION_IMMUTABLE_EXCLUSIONS: Readonly<Record<string, string>> =
  Object.freeze({
    payout_settlement_evidence:
      "0061 rolling-only table: empty on a legacy database and never written by adoption",
    payout_proceed_authorizations:
      "0061 rolling-only table: empty on a legacy database and never written by adoption",
    payment_provider_inbox:
      "0067 NOWPayments rolling-only table: empty on a legacy (Plisio-era) database, never written by adoption, and an operational notification queue whose state and claim columns mutate by design (the money evidence it points to is pinned in payments and payment_provider_invoices)",
    risk_flags: "operational fraud-scanner output, mutable by design and not a financial record",
  });

/** A table that looks financial or trading-related by name must be pinned or explicitly excluded. */
export const ROLLING_ADOPTION_IMMUTABLE_PATTERN =
  /^(ledger_|payout_|payment|risk_|trade_)|commission/;

export function findUncoveredImmutableTables(publicTables: readonly string[]): string[] {
  return publicTables
    .filter((table) => ROLLING_ADOPTION_IMMUTABLE_PATTERN.test(table))
    .filter(
      (table) =>
        !(table in ROLLING_ADOPTION_IMMUTABLE_TABLES) &&
        !(table in ROLLING_ADOPTION_IMMUTABLE_EXCLUSIONS),
    )
    .sort();
}

const IDENTIFIER = /^[a-z][a-z0-9_]*$/;

export interface TableWatermark {
  readonly rows: number;
  readonly digest: string;
}

export interface AdoptionWatermark {
  readonly version: "ROLLING_ADOPTION_WATERMARK_V1";
  readonly tables: Readonly<Record<string, TableWatermark>>;
  readonly paidTimeDigest: string;
}

async function tableWatermark(
  q: Queryable,
  table: string,
  spec: ImmutableTableSpec,
): Promise<TableWatermark> {
  if (!IDENTIFIER.test(table)) throw new Error("ADOPTION_TABLE_NAME_INVALID");
  const row = (
    await q.query<{ n: string; digest: string } & QueryResultRow>(
      `SELECT count(*)::text AS n,
              md5(coalesce(string_agg(md5(r.txt), '' ORDER BY r.txt), '')) AS digest
         FROM (SELECT ((to_jsonb(t) - $1::text[])::text) AS txt FROM public."${table}" t) r`,
      [[...spec.excludeColumns]],
    )
  ).rows[0];
  if (!row) throw new Error("ADOPTION_WATERMARK_UNAVAILABLE");
  return { rows: Number(row.n), digest: row.digest };
}

async function paidTimeDigest(q: Queryable): Promise<string> {
  const row = (
    await q.query<{ digest: string } & QueryResultRow>(
      `SELECT md5(coalesce(string_agg(
                s.id::text || '|' || coalesce(extract(epoch FROM s.paid_through)::text, '') || '|' || p.n::text || '|' || p.secs::text,
                ',' ORDER BY s.id), '')) AS digest
         FROM weekly_subscriptions s
         LEFT JOIN LATERAL (SELECT count(*) AS n, coalesce(sum(extract(epoch FROM b.period_end - b.period_start)), 0) AS secs
                              FROM billing_periods b WHERE b.subscription_id = s.id AND b.kind IS NULL) p ON true`,
      [],
    )
  ).rows[0];
  if (!row) throw new Error("ADOPTION_WATERMARK_UNAVAILABLE");
  return row.digest;
}

/** Row counts and digests of every pinned table plus the paid-time allocation digest. */
export async function captureAdoptionWatermark(q: Queryable): Promise<AdoptionWatermark> {
  const tables: Record<string, TableWatermark> = {};
  for (const table of Object.keys(ROLLING_ADOPTION_IMMUTABLE_TABLES).sort())
    tables[table] = await tableWatermark(
      q,
      table,
      ROLLING_ADOPTION_IMMUTABLE_TABLES[table] as ImmutableTableSpec,
    );
  return {
    version: "ROLLING_ADOPTION_WATERMARK_V1",
    tables,
    paidTimeDigest: await paidTimeDigest(q),
  };
}

export interface VerifyCheck {
  readonly id: string;
  readonly ok: boolean;
  readonly detail: string;
}

export interface AdoptionVerification {
  readonly ok: boolean;
  readonly checks: readonly VerifyCheck[];
  readonly failures: readonly string[];
  readonly newRows: Readonly<Record<string, number>>;
}

const count = async (q: Queryable, sql: string, params: readonly unknown[] = []): Promise<number> =>
  Number((await q.query<{ n: number } & QueryResultRow>(sql, params)).rows[0]?.n ?? 0);

function isWatermark(value: unknown): value is AdoptionWatermark {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { version?: unknown }).version === "ROLLING_ADOPTION_WATERMARK_V1" &&
    typeof (value as { tables?: unknown }).tables === "object" &&
    typeof (value as { paidTimeDigest?: unknown }).paidTimeDigest === "string"
  );
}

/**
 * Read-only reconciliation. Pass `watermark` explicitly or let it default to the one `freeze` stored in the
 * generation row. Pass `manifest` to additionally require an adoption row of the right disposition per entry.
 */
export async function verifyAdoption(
  q: Queryable,
  options: { watermark?: AdoptionWatermark; manifest?: AdoptionManifest } = {},
): Promise<AdoptionVerification> {
  const checks: VerifyCheck[] = [];
  const add = (id: string, ok: boolean, detail: string) => checks.push({ id, ok, detail });

  // 1. Immutable evidence against the watermark.
  const stored = options.watermark ?? (await readAuthorityState(q)).watermark;
  if (!isWatermark(stored)) add("WATERMARK_PRESENT", false, "no freeze watermark is stored");
  else {
    add("WATERMARK_PRESENT", true, "freeze watermark found");
    for (const table of Object.keys(ROLLING_ADOPTION_IMMUTABLE_TABLES).sort()) {
      const before = stored.tables[table];
      if (!before) {
        add(`IMMUTABLE_${table}`, false, "table missing from the watermark");
        continue;
      }
      const after = await tableWatermark(
        q,
        table,
        ROLLING_ADOPTION_IMMUTABLE_TABLES[table] as ImmutableTableSpec,
      );
      add(
        `IMMUTABLE_${table}`,
        after.rows === before.rows && after.digest === before.digest,
        `rows ${before.rows} -> ${after.rows}`,
      );
    }
    const paid = await paidTimeDigest(q);
    add(
      "PAID_TIME_ALLOCATION",
      paid === stored.paidTimeDigest,
      "per-subscription paid time unchanged",
    );
  }

  // 2. Per-currency ledger balance.
  const unbalanced = await count(
    q,
    `SELECT count(*)::int AS n FROM (
       SELECT currency FROM ledger_entries GROUP BY currency
       HAVING sum(CASE direction WHEN 'DEBIT' THEN amount ELSE -amount END) <> 0) c`,
  );
  add("LEDGER_DEBIT_EQUALS_CREDIT", unbalanced === 0, `${unbalanced} currencies unbalanced`);

  // 3. Balance roll-forward (accounts with anchored mutation history).
  const rolled = await count(
    q,
    `SELECT count(*)::int AS n FROM trading_accounts a
      WHERE a.balance_history_status = 'ANCHORED'
        AND EXISTS (SELECT 1 FROM balance_mutations m WHERE m.trading_account_id = a.id)
        AND a.balance <> (SELECT sum(m.delta) FROM balance_mutations m WHERE m.trading_account_id = a.id)`,
  );
  add("BALANCE_ROLL_FORWARD", rolled === 0, `${rolled} accounts do not roll forward`);

  // 4. Orphans in the adopted graph.
  const orphans =
    (await count(
      q,
      `SELECT count(*)::int AS n FROM account_lifecycles l WHERE l.challenge_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM challenges c WHERE c.id = l.challenge_id)`,
    )) +
    (await count(
      q,
      `SELECT count(*)::int AS n FROM account_lifecycle_accounts m WHERE NOT EXISTS (SELECT 1 FROM trading_accounts a WHERE a.id = m.trading_account_id) OR NOT EXISTS (SELECT 1 FROM account_lifecycles l WHERE l.id = m.lifecycle_id)`,
    )) +
    (await count(
      q,
      `SELECT count(*)::int AS n FROM account_lifecycle_adoptions d WHERE NOT EXISTS (SELECT 1 FROM trading_accounts a WHERE a.id = d.trading_account_id) OR (d.lifecycle_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM account_lifecycles l WHERE l.id = d.lifecycle_id))`,
    )) +
    (await count(
      q,
      `SELECT count(*)::int AS n FROM account_activity_events e WHERE NOT EXISTS (SELECT 1 FROM account_lifecycles l WHERE l.id = e.lifecycle_id)`,
    )) +
    (await count(
      q,
      `SELECT count(*)::int AS n FROM legacy_billing_dispositions d WHERE NOT EXISTS (SELECT 1 FROM billing_obligations o WHERE o.id = d.obligation_id)`,
    ));
  add("NO_ORPHANS", orphans === 0, `${orphans} orphan rows`);

  // 5. Expected state of every adoption row.
  const badAdopted = await count(
    q,
    `SELECT count(*)::int AS n
       FROM account_lifecycle_adoptions d
       LEFT JOIN account_lifecycles l ON l.id = d.lifecycle_id
       LEFT JOIN account_lifecycle_accounts m ON m.lifecycle_id = l.id AND m.ordinal = 1
       LEFT JOIN weekly_subscriptions s ON s.id = d.subscription_id
      WHERE d.disposition = 'ADOPTED'
        AND NOT (l.id IS NOT NULL AND l.scope = 'EVALUATION' AND l.state IN ('OPEN', 'PERMANENTLY_CLOSED')
                 AND m.trading_account_id = d.trading_account_id
                 AND l.activated_at = d.derived_activated_at
                 AND l.last_qualifying_activity_at IS NOT DISTINCT FROM d.derived_last_qualifying_activity_at
                 AND l.inactivity_deadline_at = COALESCE(d.derived_last_qualifying_activity_at, d.derived_activated_at) + interval '240 hours'
                 AND s.scope = 'EVALUATION' AND s.plan IS NOT NULL AND s.activated_at IS NOT NULL
                 AND s.evaluation_challenge_id = l.challenge_id AND s.funded_account_id IS NULL
                 AND to_char(s.paid_through AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
                     = d.evidence -> 'previousState' -> 'subscription' ->> 'paidThrough'
                 AND s.activated_at = (SELECT min(b.created_at) FROM billing_periods b WHERE b.subscription_id = s.id AND b.kind IS NULL))`,
  );
  add("ADOPTED_STATE", badAdopted === 0, `${badAdopted} adopted rows differ from their evidence`);
  const badQuarantined = await count(
    q,
    `SELECT count(*)::int AS n
       FROM account_lifecycle_adoptions d
      WHERE d.disposition = 'QUARANTINED'
        AND (EXISTS (SELECT 1 FROM account_lifecycle_accounts m WHERE m.trading_account_id = d.trading_account_id)
             OR EXISTS (SELECT 1 FROM weekly_subscriptions s WHERE s.id = d.subscription_id AND s.scope IS NOT NULL))`,
  );
  add(
    "QUARANTINED_UNTOUCHED",
    badQuarantined === 0,
    `${badQuarantined} quarantined accounts were opened or upgraded`,
  );
  const wrongPolicy = await count(
    q,
    `SELECT count(*)::int AS n FROM account_lifecycle_adoptions WHERE policy_version <> $1`,
    [ROLLING_ADOPTION_POLICY_VERSION],
  );
  add("ADOPTION_POLICY", wrongPolicy === 0, `${wrongPolicy} adoption rows carry another policy`);

  // 6. Manifest coverage.
  if (options.manifest) {
    const rows = (
      await q.query<{ trading_account_id: string; disposition: string } & QueryResultRow>(
        "SELECT trading_account_id::text, disposition FROM account_lifecycle_adoptions",
        [],
      )
    ).rows;
    const byAccount = new Map(rows.map((row) => [row.trading_account_id, row.disposition]));
    let missing = 0;
    for (const entry of options.manifest.manifest.accounts) {
      if (entry.class === "EXCLUDED") {
        if (byAccount.has(entry.tradingAccountId)) missing += 1;
        continue;
      }
      const expected = entry.class === "ADOPT_OPEN" ? "ADOPTED" : "QUARANTINED";
      if (byAccount.get(entry.tradingAccountId) !== expected) missing += 1;
    }
    add(
      "MANIFEST_COVERAGE",
      missing === 0,
      `${missing} accounts without the expected adoption row`,
    );
    const dispositions = new Set(
      (
        await q.query<{ obligation_id: string } & QueryResultRow>(
          "SELECT obligation_id::text FROM legacy_billing_dispositions",
          [],
        )
      ).rows.map((row) => row.obligation_id),
    );
    const undisposed = options.manifest.manifest.obligations.filter(
      (entry) => !dispositions.has(entry.obligationId),
    ).length;
    add(
      "OBLIGATION_DISPOSITIONS",
      undisposed === 0,
      `${undisposed} legacy obligations without a disposition`,
    );
  }

  const newRows: Record<string, number> = {
    accountLifecycles: await count(q, "SELECT count(*)::int AS n FROM account_lifecycles"),
    accountLifecycleAccounts: await count(
      q,
      "SELECT count(*)::int AS n FROM account_lifecycle_accounts",
    ),
    adoptionsAdopted: await count(
      q,
      "SELECT count(*)::int AS n FROM account_lifecycle_adoptions WHERE disposition = 'ADOPTED'",
    ),
    adoptionsQuarantined: await count(
      q,
      "SELECT count(*)::int AS n FROM account_lifecycle_adoptions WHERE disposition = 'QUARANTINED'",
    ),
    activityEvents: await count(q, "SELECT count(*)::int AS n FROM account_activity_events"),
    legacyBillingDispositions: await count(
      q,
      "SELECT count(*)::int AS n FROM legacy_billing_dispositions",
    ),
    subscriptionUpgrades: await count(
      q,
      "SELECT count(*)::int AS n FROM weekly_subscriptions WHERE scope IS NOT NULL",
    ),
    lifecycleHolds: await count(q, "SELECT count(*)::int AS n FROM account_lifecycle_holds"),
    liquidationIntents: await count(
      q,
      "SELECT count(*)::int AS n FROM account_liquidation_intents",
    ),
    outboxAdopted: await count(
      q,
      "SELECT count(*)::int AS n FROM outbox_messages WHERE event_type = 'AccountLifecycleAdopted'",
    ),
  };
  const failures = checks
    .filter((check) => !check.ok)
    .map((check) => `${check.id}: ${check.detail}`);
  return { ok: failures.length === 0, checks, failures, newRows };
}
