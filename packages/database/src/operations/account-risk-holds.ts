import type { QueryResultRow } from "pg";

interface Executor {
  query<Row extends QueryResultRow = QueryResultRow>(
    text: string,
    parameters: readonly unknown[],
  ): Promise<{ readonly rows: Row[]; readonly rowCount: number | null }>;
}

/** Margin applied to every exposure timestamp compared with a continuity horizon. Exposure
 * rows are stamped by different writers' clocks; the horizon is PostgreSQL risk time. */
export const RISK_CONTINUITY_CLOCK_MARGIN_SECONDS = 60;

export type AccountRiskHoldRefusal =
  "ACCOUNT_RISK_HOLD_PENDING" | "ACCOUNT_RISK_CONTINUITY_UNPROVEN" | "TRADING_ACCOUNT_NOT_FOUND";

/** A favorable financial or lifecycle transition was refused because the account's historical
 * risk outcome is unresolved. Never a waiver: the transition may be retried only after the hold
 * is resolved, or (UNPROVEN) after the Engine proves or contains the interval. */
export class AccountRiskHoldError extends Error {
  override readonly name = "AccountRiskHoldError";

  constructor(
    readonly code: AccountRiskHoldRefusal,
    readonly tradingAccountId: string,
  ) {
    super(
      code === "ACCOUNT_RISK_HOLD_PENDING"
        ? "An unresolved account risk hold prevents this transition"
        : code === "ACCOUNT_RISK_CONTINUITY_UNPROVEN"
          ? "Risk evidence for this account's recent exposure is not yet proven complete"
          : "Trading account was not found",
    );
  }
}

/** Caller already holds the account row lock (FOR NO KEY UPDATE or stronger), so a concurrent
 * hold insertion (FOR SHARE) is serialized against it. Index-only: one account's pending holds. */
export async function assertNoPendingAccountRiskHold(
  executor: Executor,
  tradingAccountId: string,
): Promise<void> {
  const held = await executor.query(
    `SELECT 1 FROM account_risk_holds
      WHERE trading_account_id=$1 AND status='PENDING_RECONCILIATION' LIMIT 1`,
    [tradingAccountId],
  );
  if ((held.rowCount ?? 0) > 0)
    throw new AccountRiskHoldError("ACCOUNT_RISK_HOLD_PENDING", tradingAccountId);
}

/** For financial benefits that depend on the account's historical risk outcome (payout,
 * qualification, prize). Beyond the hold, the account's exposure must end before the open
 * Engine epoch's proven horizon: while an Engine is down after a crash, nothing proves that its
 * last interval lost no breach, so recently exposed accounts wait for the successor's
 * containment instead of receiving a benefit in that window. Caller holds the account lock. */
export async function assertAccountRiskSettled(
  executor: Executor,
  tradingAccountId: string,
): Promise<void> {
  await assertNoPendingAccountRiskHold(executor, tradingAccountId);
  const unproven = await executor.query<{ unproven: boolean } & QueryResultRow>(
    `SELECT EXISTS (
       SELECT 1 FROM engine_risk_continuity_epochs epoch
        WHERE epoch.status='OPEN'
          AND (EXISTS (SELECT 1 FROM positions p
                        WHERE p.trading_account_id=$1
                          AND (p.status<>'CLOSED' OR p.closed_at >=
                               epoch.evidence_complete_through - make_interval(secs => $2)))
            OR EXISTS (SELECT 1 FROM orders o
                        WHERE o.trading_account_id=$1
                          AND o.status IN ('PENDING','ACCEPTED','TRIGGERED'))
            OR EXISTS (SELECT 1 FROM balance_mutations b
                        WHERE b.trading_account_id=$1 AND b.source_type<>'INITIAL_ACCOUNT'
                          AND b.recorded_at >=
                              epoch.evidence_complete_through - make_interval(secs => $2)))
     ) AS unproven`,
    [tradingAccountId, RISK_CONTINUITY_CLOCK_MARGIN_SECONDS],
  );
  if (unproven.rows[0]?.unproven !== false)
    throw new AccountRiskHoldError("ACCOUNT_RISK_CONTINUITY_UNPROVEN", tradingAccountId);
}

/** Locks other accounts whose risk outcome a transition depends on (for example, the source
 * challenge accounts of a funded activation), in id order, then asserts each. Call before any
 * lock that another writer acquires after these accounts. */
export async function lockAccountsAndAssertRiskSettled(
  executor: Executor,
  tradingAccountIds: readonly string[],
  settled = true,
): Promise<void> {
  for (const accountId of [...new Set(tradingAccountIds)].sort()) {
    const locked = await executor.query(
      "SELECT id FROM trading_accounts WHERE id=$1 FOR NO KEY UPDATE",
      [accountId],
    );
    if ((locked.rowCount ?? 0) !== 1)
      throw new AccountRiskHoldError("TRADING_ACCOUNT_NOT_FOUND", accountId);
    if (settled) await assertAccountRiskSettled(executor, accountId);
    else await assertNoPendingAccountRiskHold(executor, accountId);
  }
}

export interface NewAccountRiskHoldInput {
  readonly id: string;
  readonly tradingAccountId: string;
  readonly holdKind: "EPOCH_SUPERSEDED_BREACH" | "RISK_INTERVAL_UNCERTAIN";
  readonly sourceKey: string;
  readonly continuityEpochId: string | null;
  readonly affectedFrom: Date | "-infinity";
  readonly affectedUntil: Date | null;
  /** Immutable original evidence; its SHA-256 is computed by PostgreSQL from stored content. */
  readonly evidence: Readonly<Record<string, unknown>>;
  readonly createdAt: Date;
}

export interface AccountRiskHoldInsertResult {
  readonly holdId: string;
  readonly created: boolean;
}

/** Idempotent on (source, account): a replay returns the original hold and never replaces its
 * evidence. Locks the account FOR SHARE first, which every favorable gate's stronger lock
 * excludes, so a hold and a benefit can never commit unaware of each other. */
export async function insertAccountRiskHold(
  executor: Executor,
  input: NewAccountRiskHoldInput,
): Promise<AccountRiskHoldInsertResult> {
  const account = await executor.query<{ status: string; version: string } & QueryResultRow>(
    "SELECT status,version::text AS version FROM trading_accounts WHERE id=$1 FOR SHARE",
    [input.tradingAccountId],
  );
  const row = account.rows[0];
  if (row === undefined)
    throw new AccountRiskHoldError("TRADING_ACCOUNT_NOT_FOUND", input.tradingAccountId);
  const scope =
    input.holdKind === "EPOCH_SUPERSEDED_BREACH"
      ? "ENGINE_RISK_OBLIGATION"
      : "ENGINE_RISK_CONTINUITY";
  const inserted = await executor.query<{ id: string } & QueryResultRow>(
    `INSERT INTO account_risk_holds
       (id,trading_account_id,hold_kind,source_scope,source_key,continuity_epoch_id,
        account_version_at_hold,account_status_at_hold,affected_from,affected_until,
        evidence,evidence_sha256,created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::timestamptz,$10,$11::jsonb,
             encode(sha256(convert_to($11::jsonb::text,'UTF8')),'hex'),$12)
     ON CONFLICT (source_scope,source_key,trading_account_id) DO NOTHING
     RETURNING id`,
    [
      input.id,
      input.tradingAccountId,
      input.holdKind,
      scope,
      input.sourceKey,
      input.continuityEpochId,
      row.version,
      row.status,
      input.affectedFrom === "-infinity" ? "-infinity" : input.affectedFrom.toISOString(),
      input.affectedUntil,
      JSON.stringify(input.evidence),
      input.createdAt,
    ],
  );
  if (inserted.rows[0] !== undefined) return { holdId: inserted.rows[0].id, created: true };
  const existing = await executor.query<{ id: string } & QueryResultRow>(
    `SELECT id FROM account_risk_holds
      WHERE source_scope=$1 AND source_key=$2 AND trading_account_id=$3`,
    [scope, input.sourceKey, input.tradingAccountId],
  );
  if (existing.rows[0] === undefined) throw new Error("Account risk hold insertion is ambiguous");
  return { holdId: existing.rows[0].id, created: false };
}
