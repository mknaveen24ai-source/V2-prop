import { randomUUID } from "node:crypto";
import {
  withTransaction,
  type DatabaseClient,
  type DatabaseTransaction,
  type QueryResultRow,
} from "@propfirm/database";
import {
  DAILY_REFERENCE_MODES,
  type DailyReferenceMode,
} from "@propfirm/shared/challenge-products";
import { decimalFromString, decimalToString } from "@propfirm/shared/decimal";
import { pnlDependencySymbols } from "@propfirm/shared/trading";
import type { EngineReconciliationIssue } from "../../runtime/domain/index.js";
import {
  planUtcBoundaryWork,
  UTC_CAPTURE_BATCH_SIZE,
  type UtcBoundaryPlanRow,
} from "./utc-boundary-batch-plan.js";
import type { AcceptedQuote } from "../../market-data/domain/index.js";
import {
  calculatePositionFloatingPnl,
  dailyFloorForMode,
  dailyReference,
  riskFloor,
  roundHalfUpToRiskScale,
  trailingHighWater,
} from "../domain/index.js";

interface AuthorityRow extends QueryResultRow {
  trading_account_id: string;
  starting_day: string | null;
  effective_day: string | null;
  status: string;
  fence_id: string | null;
  fence_boundary: Date | null;
  witnessed_at: Date | null;
  provisioning_balance: string | null;
  provisioned_at: Date | null;
  diagnostic: Record<string, unknown>;
  purpose: string;
  account_status: string;
}
interface FrozenPosition {
  id: string;
  symbol: string;
  side: "BUY" | "SELL";
  openVolume: string;
  entryPrice: string;
  status: string;
  requiredMargin: string | null;
  openingExecutionCount: number;
}
interface BoundaryRow extends QueryResultRow {
  id: string;
  trading_day: string;
  boundary_at: Date;
  captured_at: Date;
  closed_balance: string;
  balance_version: string;
  exposure: { positions: FrozenPosition[]; orders: unknown[] };
  rules: {
    purpose: string;
    ruleSnapshotVersion: number;
    dailyLossPercent: string | null;
    overallLossPercent: string | null;
    startingBalance: string;
  };
}
interface QuoteRow extends QueryResultRow {
  id: string;
  symbol: string;
  bid: string;
  ask: string;
  provider: string;
  provider_timestamp: Date;
  conflicted: boolean;
}

interface PlanRow extends QueryResultRow {
  observed: Date;
  id: string | null;
  starting_day: string | null;
  effective_day: string | null;
  status: string | null;
  fence_id: string | null;
  permanent: boolean;
  provisioning_applicable: boolean;
  provisioning_missing: boolean;
  provisioning_balance: string | null;
  provisioning_daily_loss_percent: string | null;
}

function nextDay(day: string): string {
  return new Date(Date.parse(`${day}T00:00:00.000Z`) + 86_400_000).toISOString().slice(0, 10);
}

/** PF-03: accounts per set-based step. 1 is the pre-PF-03 per-account path exactly. */
export const DEFAULT_UTC_RECOVERY_BATCH_SIZE = 200;
/** A batched statement covers many accounts; on timeout the batch falls back per account. */
const BATCH_TIMEOUTS = { lockTimeoutMilliseconds: 1000, statementTimeoutMilliseconds: 10_000 };

function sqlCode(error: unknown): string {
  return typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";
}

/** Timers call this service; only PostgreSQL committed visibility and the durable
 * account fence supply temporal authority. Recovery never uses recorded_at.
 */
export class PostgresUtcRiskBoundary {
  #running: Promise<void> | undefined;
  readonly concurrency: number;
  readonly batchSize: number;
  #lastRecovery = {
    accounts: 0,
    isolatedFailures: 0,
    durationMilliseconds: 0,
    failed: false,
    /** Proven by the batch plan to need no write. */
    skippedAccounts: 0,
    /** Finished by a batched freeze/witness or capture/release. */
    batchedAccounts: 0,
    /** Sent back through recoverAccount after their batch step failed. */
    fallbackAccounts: 0,
  };
  get diagnostics() {
    return Object.freeze({
      ...this.#lastRecovery,
      concurrency: this.concurrency,
      batchSize: this.batchSize,
    });
  }
  constructor(
    private readonly database: DatabaseClient,
    private readonly ownsRecoveryAuthority: () => boolean = () => true,
    concurrency = 4,
    batchSize = DEFAULT_UTC_RECOVERY_BATCH_SIZE,
  ) {
    if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 1000)
      throw new RangeError("UTC recovery batch size must be an integer from 1 to 1000");
    this.batchSize = batchSize;
    if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 32)
      throw new RangeError("UTC recovery concurrency must be an integer from 1 to 32");
    if ((database.pool.options.max ?? 10) < 3)
      throw new RangeError(
        "UTC recovery requires ownership, recovery and ingress connection slots",
      );
    // Each lane uses at most one connection. Retain two slots for ownership/ingress.
    this.concurrency = Math.max(1, Math.min(concurrency, (database.pool.options.max ?? 10) - 2));
  }

  async recordAcceptedBoundaryQuote(quote: AcceptedQuote): Promise<boolean> {
    if (quote.providerTimestamp === null || quote.qualityFlags.length !== 0) return false;
    const providerTime = new Date(quote.providerTimestamp);
    const received = new Date(quote.receivedTimestamp);
    if (!Number.isFinite(providerTime.getTime()) || !Number.isFinite(received.getTime()))
      return false;
    // The boundary is the next UTC midnight, except an exact-midnight tick.
    // Preserve the genuine provider timestamp rather than synthesizing midnight.
    const dayStart = Date.parse(`${providerTime.toISOString().slice(0, 10)}T00:00:00.000Z`);
    const boundary = providerTime.getTime() === dayStart ? dayStart : dayStart + 86_400_000;
    if (boundary - providerTime.getTime() > 30_000 || providerTime > received) return false;
    const result = await this.database.query<{ result: { conflicted: boolean } } & QueryResultRow>(
      "SELECT public.record_risk_boundary_quote($1,$2,$3,$4,$5,$6,$7,$8) AS result WHERE $8::timestamptz <= public.prop_venturas_risk_now()",
      [
        new Date(boundary),
        quote.symbol,
        quote.bid,
        quote.ask,
        quote.providerId,
        quote.feedInstanceId,
        providerTime,
        received,
      ],
    );
    if (result.rows.length === 0) return false;
    return result.rows[0]!.result.conflicted;
  }

  recover(): Promise<void> {
    this.#running ??= this.#recover()
      .catch((error: unknown) => {
        this.#lastRecovery.failed = true;
        console.error(
          JSON.stringify({ event: "UTC_BOUNDARY_RECOVERY_FAILED", ...this.diagnostics }),
        );
        throw error;
      })
      .finally(() => {
        this.#running = undefined;
      });
    return this.#running;
  }

  async #recover(): Promise<void> {
    // Inventory is reread each invocation, including silent and newly provisioned
    // accounts. No batch LIMIT hides an active account from reconciliation.
    const inventory = await this.database.query<{ id: string } & QueryResultRow>(
      "SELECT id FROM trading_accounts WHERE status IN ('ACTIVE','LOCKED','BREACH_PROCESSING') ORDER BY id",
      [],
    );
    await this.recoverAccounts(inventory.rows.map((row) => row.id));
  }

  /** PF-03: the full pass over these accounts (recover() passes the whole inventory). Lanes take
   * batches; each batch is planned in one statement and its freezes, witnesses, captures and
   * releases run as set-based transactions. Anything a batch cannot prove or finish goes through
   * recoverAccount, one account at a time, exactly as before PF-03. */
  async recoverAccounts(accountIds: readonly string[]): Promise<void> {
    const started = performance.now();
    this.#lastRecovery = {
      accounts: accountIds.length,
      isolatedFailures: 0,
      durationMilliseconds: 0,
      failed: false,
      skippedAccounts: 0,
      batchedAccounts: 0,
      fallbackAccounts: 0,
    };
    const batches: (readonly string[])[] = [];
    for (let start = 0; start < accountIds.length; start += this.batchSize)
      batches.push(accountIds.slice(start, start + this.batchSize));
    const failures: unknown[] = [];
    let cursor = 0,
      stopped = false;
    const lane = async () => {
      while (!stopped) {
        if (!this.ownsRecoveryAuthority()) {
          stopped = true;
          throw new Error("UTC_RECOVERY_OWNERSHIP_LOST");
        }
        const batch = batches[cursor++];
        if (!batch) return;
        try {
          await this.#recoverBatch(batch, () => stopped);
        } catch (error: unknown) {
          stopped = true;
          throw error;
        }
      }
    };
    // Await every lane even on failure: shutdown/reconciliation must not leave detached writers.
    const results = await Promise.allSettled(
      Array.from({ length: Math.min(this.concurrency, batches.length) }, lane),
    );
    for (const result of results) if (result.status === "rejected") failures.push(result.reason);
    this.#lastRecovery.durationMilliseconds = performance.now() - started;
    this.#lastRecovery.failed = failures.length !== 0;
    console.info(JSON.stringify({ event: "UTC_BOUNDARY_RECOVERY", ...this.diagnostics }));
    if (failures.length) throw new AggregateError(failures, "UTC_BOUNDARY_BATCH_INCOMPLETE");
  }

  /** A failure of shared authority stops the whole pass; anything else isolates accounts. */
  #isShared(error: unknown): boolean {
    return !this.ownsRecoveryAuthority() || /^(08|53|57P)/.test(sqlCode(error));
  }

  #throwIfShared(error: unknown): void {
    if (this.#isShared(error))
      throw new Error("UTC_RECOVERY_SHARED_AUTHORITY_FAILED", { cause: error });
  }

  async #recoverBatch(accountIds: readonly string[], stopped: () => boolean): Promise<void> {
    if (this.batchSize === 1) return this.#recoverEach(accountIds, stopped);
    let plan: { observed: Date; rows: Map<string, UtcBoundaryPlanRow> };
    try {
      plan = await this.#plan(accountIds);
    } catch (error: unknown) {
      this.#throwIfShared(error);
      this.#lastRecovery.fallbackAccounts += accountIds.length;
      return this.#recoverEach(accountIds, stopped);
    }
    const freeze: string[] = [],
      capture: string[] = [],
      single: string[] = [];
    for (const accountId of accountIds) {
      const work = planUtcBoundaryWork(plan.rows.get(accountId), plan.observed);
      if (work === "NONE") this.#lastRecovery.skippedAccounts++;
      else if (work === "FREEZE") freeze.push(accountId);
      else if (work === "CAPTURE") capture.push(accountId);
      else single.push(accountId);
    }
    const fallback: string[] = [];
    if (freeze.length !== 0 && !stopped()) fallback.push(...(await this.#freezeBatch(freeze)));
    // Capture transactions stay within PostgreSQL's 64 cached subtransaction ids.
    for (let start = 0; start < capture.length && !stopped(); start += UTC_CAPTURE_BATCH_SIZE)
      fallback.push(
        ...(await this.#captureBatch(
          capture.slice(start, start + UTC_CAPTURE_BATCH_SIZE),
          plan.rows,
          plan.observed.toISOString().slice(0, 10),
        )),
      );
    this.#lastRecovery.fallbackAccounts += fallback.length;
    await this.#recoverEach([...single, ...fallback], stopped);
  }

  async #recoverEach(accountIds: readonly string[], stopped: () => boolean): Promise<void> {
    for (const accountId of accountIds) {
      if (stopped()) return;
      if (!this.ownsRecoveryAuthority()) throw new Error("UTC_RECOVERY_OWNERSHIP_LOST");
      await this.#recoverIsolated(accountId);
    }
  }

  /** The pre-PF-03 lane step: recoverAccount; a failure that is not shared quarantines only
   * this account, and a failed quarantine contains the whole pass. */
  async #recoverIsolated(accountId: string): Promise<void> {
    try {
      await this.recoverAccount(accountId);
    } catch (error: unknown) {
      this.#throwIfShared(error);
      try {
        await this.#quarantineAccount(accountId, "BOUNDARY_TRANSACTION_FAILED", {
          attemptId: randomUUID(),
          reason: error instanceof Error ? error.message : "DATABASE_FAILURE",
        });
        this.#lastRecovery.isolatedFailures++;
      } catch (isolationError: unknown) {
        throw new AggregateError([error, isolationError], "UTC_ACCOUNT_ISOLATION_FAILED", {
          cause: isolationError,
        });
      }
    }
  }

  /** One statement: each account's authority facts and one risk-clock reading. Mirrors the
   * reads recoverAccount and #ensureProvisioningState make before their first write. */
  async #plan(
    accountIds: readonly string[],
  ): Promise<{ observed: Date; rows: Map<string, UtcBoundaryPlanRow> }> {
    if (!this.ownsRecoveryAuthority()) throw new Error("UTC_RECOVERY_OWNERSHIP_LOST");
    const result = await this.database.query<PlanRow>(
      `/* pf03-plan */ WITH clock AS MATERIALIZED (SELECT public.prop_venturas_risk_now() AS observed)
       SELECT clock.observed,p.* FROM clock LEFT JOIN (
         SELECT a.trading_account_id::text AS id,a.starting_day::text AS starting_day,
           a.effective_day::text AS effective_day,a.status,a.fence_id::text AS fence_id,
           COALESCE(a.diagnostic->'permanent'='true'::jsonb,false) AS permanent,
           COALESCE(t.purpose='CHALLENGE' AND a.provisioning_balance IS NOT NULL AND a.provisioned_at IS NOT NULL
             AND jsonb_typeof(a.diagnostic->'provisioningRules'->'dailyLossPercent')='string'
             AND jsonb_typeof(a.diagnostic->'provisioningRuleSnapshotVersion')='number',false)
             AS provisioning_applicable,
           NOT EXISTS (SELECT 1 FROM daily_risk_states s
             WHERE s.trading_account_id=a.trading_account_id AND s.broker_trading_day=a.starting_day)
             AS provisioning_missing,
           a.provisioning_balance::text AS provisioning_balance,
           a.diagnostic->'provisioningRules'->>'dailyLossPercent' AS provisioning_daily_loss_percent
           FROM account_day_authorities a JOIN trading_accounts t ON t.id=a.trading_account_id
          WHERE a.trading_account_id=ANY($1::uuid[])) p ON true`,
      [accountIds],
    );
    const rows = new Map<string, UtcBoundaryPlanRow>();
    for (const row of result.rows) {
      if (row.id === null) continue;
      rows.set(row.id, {
        startingDay: row.starting_day,
        effectiveDay: row.effective_day,
        status: row.status ?? "",
        fenceId: row.fence_id,
        permanent: row.permanent,
        provisioningPending: row.provisioning_applicable && row.provisioning_missing,
        provisioningFloorInputs:
          row.provisioning_applicable &&
          row.provisioning_balance !== null &&
          row.provisioning_daily_loss_percent !== null
            ? {
                balance: row.provisioning_balance,
                percent: row.provisioning_daily_loss_percent,
              }
            : null,
      });
    }
    return { observed: result.rows[0]!.observed, rows };
  }

  /** Accounts, then their day authorities, locked in id order: the order every account-day
   * function uses for one account, so a batch cannot deadlock against single-account writers. */
  async #lockAccountDays(tx: DatabaseTransaction, accountIds: readonly string[]): Promise<void> {
    await tx.query(
      "SELECT id FROM trading_accounts WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE",
      [accountIds],
    );
    await tx.query(
      "SELECT trading_account_id FROM account_day_authorities WHERE trading_account_id=ANY($1::uuid[]) ORDER BY trading_account_id FOR UPDATE",
      [accountIds],
    );
  }

  /** Freeze in one transaction, then witness in a second one (a different XID, as 0036
   * requires). Returns the accounts that must go through recoverAccount instead. */
  async #freezeBatch(accountIds: readonly string[]): Promise<readonly string[]> {
    const ordered = [...accountIds].sort();
    let fences: { id: string; fence: string }[];
    try {
      fences = await this.#transaction(async (tx) => {
        await this.#lockAccountDays(tx, ordered);
        const frozen = await tx.query<{ id: string; fence: string | null } & QueryResultRow>(
          `SELECT f.id::text AS id,public.freeze_account_day(f.id)::text AS fence
             FROM unnest($1::uuid[]) WITH ORDINALITY AS f(id,n) ORDER BY f.n`,
          [ordered],
        );
        return frozen.rows.flatMap((row) =>
          row.fence === null ? [] : [{ id: row.id, fence: row.fence }],
        );
      }, BATCH_TIMEOUTS);
    } catch (error: unknown) {
      this.#throwIfShared(error);
      return ordered;
    }
    if (fences.length !== 0) {
      if (!this.ownsRecoveryAuthority())
        this.#throwIfShared(new Error("UTC_RECOVERY_OWNERSHIP_LOST"));
      try {
        // The freeze transaction has returned from COMMIT; this independent transaction
        // rejects observing its own creating XID as historical proof.
        await this.#transaction(async (tx) => {
          await this.#lockAccountDays(
            tx,
            fences.map((item) => item.id),
          );
          await tx.query(
            `SELECT public.witness_account_day_fence(f.id,f.fence)
               FROM unnest($1::uuid[],$2::uuid[]) WITH ORDINALITY AS f(id,fence,n) ORDER BY f.n`,
            [fences.map((item) => item.id), fences.map((item) => item.fence)],
          );
        }, BATCH_TIMEOUTS);
      } catch (error: unknown) {
        this.#throwIfShared(error);
        this.#lastRecovery.batchedAccounts += ordered.length - fences.length;
        return fences.map((item) => item.id);
      }
    }
    this.#lastRecovery.batchedAccounts += ordered.length;
    return [];
  }

  /** One elapsed day for each account: one transaction with a savepoint per account around the
   * unchanged capture and #applyBoundary, then one release transaction. An account whose
   * savepoint fails, or every account of a failed transaction, goes back through recoverAccount. */
  async #captureBatch(
    accountIds: readonly string[],
    plan: ReadonlyMap<string, UtcBoundaryPlanRow>,
    day: string,
  ): Promise<readonly string[]> {
    const ordered = [...accountIds].sort();
    const completed: string[] = [],
      retry: string[] = [];
    try {
      await this.#transaction(
        async (tx) => {
          await tx.query(
            "SELECT id FROM trading_accounts WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE",
            [ordered],
          );
          for (const accountId of ordered) {
            if (!this.ownsRecoveryAuthority()) throw new Error("UTC_RECOVERY_OWNERSHIP_LOST");
            await tx.query("SAVEPOINT pf03_boundary_account", []);
            try {
              const complete = await this.#captureDay(tx, accountId, day);
              await tx.query("RELEASE SAVEPOINT pf03_boundary_account", []);
              if (complete) completed.push(accountId);
            } catch (error: unknown) {
              if (this.#isShared(error)) throw error;
              await tx.query("ROLLBACK TO SAVEPOINT pf03_boundary_account", []);
              await tx.query("RELEASE SAVEPOINT pf03_boundary_account", []);
              retry.push(accountId);
            }
          }
        },
        { lockTimeoutMilliseconds: 1000, statementTimeoutMilliseconds: 5000 },
      );
    } catch (error: unknown) {
      this.#throwIfShared(error);
      return ordered;
    }
    if (completed.length !== 0) {
      if (!this.ownsRecoveryAuthority())
        this.#throwIfShared(new Error("UTC_RECOVERY_OWNERSHIP_LOST"));
      try {
        await this.#transaction(async (tx) => {
          await this.#lockAccountDays(tx, completed);
          await tx.query(
            `SELECT public.release_account_day(f.id,f.fence,$3::date)
               FROM unnest($1::uuid[],$2::uuid[]) WITH ORDINALITY AS f(id,fence,n) ORDER BY f.n`,
            [completed, completed.map((accountId) => plan.get(accountId)?.fenceId ?? null), day],
          );
        }, BATCH_TIMEOUTS);
      } catch (error: unknown) {
        this.#throwIfShared(error);
        this.#lastRecovery.batchedAccounts += ordered.length - retry.length - completed.length;
        return [...retry, ...completed];
      }
    }
    this.#lastRecovery.batchedAccounts += ordered.length - retry.length;
    return retry;
  }

  async #transaction<Result>(
    operation: (tx: DatabaseTransaction) => Promise<Result>,
    options: Parameters<typeof withTransaction>[2] = {},
  ): Promise<Result> {
    return withTransaction(
      this.database.pool,
      async (tx) => {
        if (!this.ownsRecoveryAuthority()) throw new Error("UTC_RECOVERY_OWNERSHIP_LOST");
        const result = await operation(tx);
        if (!this.ownsRecoveryAuthority()) throw new Error("UTC_RECOVERY_OWNERSHIP_LOST");
        return result;
      },
      options,
    );
  }

  /** PF-03: batches of issues in one transaction each; the first issue per account is the one
   * written, as block_account_day keeps the first diagnostic. A failed batch reruns its issues
   * one by one, which writes the same rows and fails at the same issue as before PF-03. */
  async quarantine(issues: readonly EngineReconciliationIssue[]): Promise<void> {
    if (this.batchSize === 1) return this.#quarantineEach(issues);
    for (let start = 0; start < issues.length; start += this.batchSize) {
      const chunk = issues.slice(start, start + this.batchSize);
      if (!this.ownsRecoveryAuthority()) throw new Error("UTC_RECOVERY_OWNERSHIP_LOST");
      try {
        await this.#quarantineBatch(chunk);
      } catch (error: unknown) {
        // A shared failure is not retried issue by issue.
        if (this.#isShared(error)) throw error;
        await this.#quarantineEach(chunk);
      }
    }
  }

  async #quarantineBatch(issues: readonly EngineReconciliationIssue[]): Promise<void> {
    const first = new Map<string, EngineReconciliationIssue>();
    for (const issue of issues)
      if (!first.has(issue.tradingAccountId)) first.set(issue.tradingAccountId, issue);
    const accountIds = [...first.keys()];
    await this.#transaction(async (tx) => {
      await tx.query(
        "SELECT id FROM trading_accounts WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE",
        [accountIds],
      );
      const authorities = await tx.query<{ id: string; status: string } & QueryResultRow>(
        "SELECT trading_account_id::text AS id,status FROM account_day_authorities WHERE trading_account_id=ANY($1::uuid[]) ORDER BY trading_account_id FOR UPDATE",
        [accountIds],
      );
      const status = new Map(authorities.rows.map((row) => [row.id, row.status]));
      const block: EngineReconciliationIssue[] = [];
      for (const accountId of accountIds) {
        const current = status.get(accountId);
        if (current === undefined) throw new Error("ACCOUNT_DAY_AUTHORITY_MISSING");
        // Retain the first diagnostic, including permanent conflict/legacy evidence.
        if (current !== "BLOCKED") block.push(first.get(accountId)!);
      }
      if (block.length !== 0)
        await tx.query(
          `SELECT public.block_account_day(f.id,f.reason,(public.prop_venturas_risk_now() AT TIME ZONE 'UTC')::date,f.detail::jsonb)
             FROM unnest($1::uuid[],$2::text[],$3::text[]) WITH ORDINALITY AS f(id,reason,detail,n) ORDER BY f.n`,
          [
            block.map((issue) => issue.tradingAccountId),
            block.map((issue) => issue.reason ?? issue.code),
            block.map((issue) => JSON.stringify({ reconciliationIssue: issue })),
          ],
        );
      if (!this.ownsRecoveryAuthority()) throw new Error("UTC_RECOVERY_OWNERSHIP_LOST");
    }, BATCH_TIMEOUTS);
  }

  async #quarantineEach(issues: readonly EngineReconciliationIssue[]): Promise<void> {
    for (const issue of issues) {
      if (!this.ownsRecoveryAuthority()) throw new Error("UTC_RECOVERY_OWNERSHIP_LOST");
      await this.#quarantineAccount(issue.tradingAccountId, issue.reason ?? issue.code, {
        reconciliationIssue: issue,
      });
    }
  }

  async #quarantineAccount(
    accountId: string,
    reason: string,
    detail: Record<string, unknown>,
  ): Promise<void> {
    await this.#transaction(
      async (tx) => {
        await tx.query("SELECT id FROM trading_accounts WHERE id=$1 FOR UPDATE", [accountId]);
        const authority = await tx.query<{ status: string } & QueryResultRow>(
          "SELECT status FROM account_day_authorities WHERE trading_account_id=$1 FOR UPDATE",
          [accountId],
        );
        if (authority.rows[0] === undefined) throw new Error("ACCOUNT_DAY_AUTHORITY_MISSING");
        // Retain the first diagnostic, including permanent conflict/legacy evidence.
        if (authority.rows[0].status !== "BLOCKED") {
          await tx.query(
            "SELECT public.block_account_day($1,$2,(public.prop_venturas_risk_now() AT TIME ZONE 'UTC')::date,$3::jsonb)",
            [accountId, reason, JSON.stringify(detail)],
          );
        }
        if (!this.ownsRecoveryAuthority()) throw new Error("UTC_RECOVERY_OWNERSHIP_LOST");
      },
      { lockTimeoutMilliseconds: 1000, statementTimeoutMilliseconds: 3000 },
    );
  }

  async recoverAccount(accountId: string): Promise<void> {
    if (!this.ownsRecoveryAuthority()) throw new Error("UTC_RECOVERY_OWNERSHIP_LOST");
    const result = await this.database.query<AuthorityRow>(
      `SELECT a.*,a.starting_day::text,a.effective_day::text,t.purpose,t.status AS account_status
         FROM account_day_authorities a JOIN trading_accounts t ON t.id=a.trading_account_id
        WHERE a.trading_account_id=$1`,
      [accountId],
    );
    const a = result.rows[0];
    if (a === undefined) throw new Error("ACCOUNT_DAY_AUTHORITY_MISSING");
    if (a.diagnostic["permanent"] === true) return;
    const time = await this.database.query<{ observed: Date } & QueryResultRow>(
      "SELECT public.prop_venturas_risk_now() AS observed",
      [],
    );
    const now = time.rows[0]!.observed;
    const today = now.toISOString().slice(0, 10);
    if (a.starting_day === null) return; // Migration containment is deliberately unrecoverable from this evidence.
    await this.#ensureProvisioningState(a);
    if (a.effective_day === today) {
      const fence = await this.#transaction(
        async (tx) => {
          const frozen = await tx.query<{ fence: string | null } & QueryResultRow>(
            "SELECT public.freeze_account_day($1) AS fence",
            [accountId],
          );
          return frozen.rows[0]!.fence;
        },
        { lockTimeoutMilliseconds: 1000, statementTimeoutMilliseconds: 3000 },
      );
      if (fence !== null) {
        if (!this.ownsRecoveryAuthority()) throw new Error("UTC_RECOVERY_OWNERSHIP_LOST");
        // The preceding transaction has returned from COMMIT. This independent
        // transaction rejects observing its own creating XID as historical proof.
        await this.#transaction(
          async (tx) => {
            await tx.query("SELECT public.witness_account_day_fence($1,$2)", [accountId, fence]);
          },
          { lockTimeoutMilliseconds: 1000, statementTimeoutMilliseconds: 3000 },
        );
      }
      return;
    }
    if (a.effective_day === null || a.effective_day > today) {
      await this.#block(accountId, "ACCOUNT_DAY_CLOCK_CONFLICT", today);
      return;
    }
    let day = nextDay(a.effective_day);
    for (let recovered = 0; day <= today; recovered += 1, day = nextDay(day)) {
      if (!this.ownsRecoveryAuthority()) throw new Error("UTC_RECOVERY_OWNERSHIP_LOST");
      if (recovered >= 3660) {
        await this.#block(accountId, "BOUNDARY_RECOVERY_RANGE_EXCEEDED", day);
        return;
      }
      const complete = await this.#transaction(
        async (tx) => {
          await tx.query("SELECT id FROM trading_accounts WHERE id=$1 FOR UPDATE", [accountId]);
          return this.#captureDay(tx, accountId, day);
        },
        { lockTimeoutMilliseconds: 1000, statementTimeoutMilliseconds: 5000 },
      );
      if (!complete) return;
    }
    await this.#transaction(async (tx) => {
      await tx.query("SELECT public.release_account_day($1,$2,$3)", [accountId, a.fence_id, today]);
    });
  }

  /** Capture one day and apply it, inside the caller's transaction with the account locked. */
  async #captureDay(tx: DatabaseTransaction, accountId: string, day: string): Promise<boolean> {
    const captured = await tx.query<{ id: string | null } & QueryResultRow>(
      "SELECT public.capture_account_day_boundary($1,$2) AS id",
      [accountId, day],
    );
    if (captured.rows[0]!.id === null) return false;
    const rows = await tx.query<BoundaryRow>(
      "SELECT *,trading_day::text FROM risk_boundary_captures WHERE id=$1",
      [captured.rows[0]!.id],
    );
    return this.#applyBoundary(tx, accountId, rows.rows[0]!);
  }

  async #ensureProvisioningState(a: AuthorityRow): Promise<void> {
    if (a.purpose !== "CHALLENGE" || a.provisioning_balance === null || a.provisioned_at === null)
      return;
    const rules = a.diagnostic["provisioningRules"] as Record<string, unknown> | undefined;
    const percent = rules?.["dailyLossPercent"];
    const version = a.diagnostic["provisioningRuleSnapshotVersion"];
    if (typeof percent !== "string" || typeof version !== "number") return;
    await this.#transaction(async (tx) => {
      await tx.query("SELECT id FROM trading_accounts WHERE id=$1 FOR UPDATE", [
        a.trading_account_id,
      ]);
      await tx.query(
        `INSERT INTO daily_risk_states(id,trading_account_id,broker_trading_day,reference_balance,
        reference_equity,daily_reference,daily_floor,reference_source,captured_at,rule_snapshot_version,
        provenance,balance_version,equity_evidence)
        VALUES($1,$2,$3,$4,$4,$4,$5,'STARTING_BALANCE',$6,$7,'PROVISIONING_VERIFIED',0,'VERIFIED_FLAT')
        ON CONFLICT(trading_account_id,broker_trading_day) DO NOTHING`,
        [
          randomUUID(),
          a.trading_account_id,
          a.starting_day,
          a.provisioning_balance,
          riskFloor(a.provisioning_balance!, percent),
          a.provisioned_at,
          version,
        ],
      );
    });
  }

  async #applyBoundary(
    tx: DatabaseTransaction,
    accountId: string,
    b: BoundaryRow,
  ): Promise<boolean> {
    if (b.rules.purpose === "COMPETITION") return true;
    if (b.rules.purpose === "FUNDED") {
      // Funded accounts share physical cutover, never a daily floor. Validate
      // the immutable static baseline and contain a proven flat static breach.
      const staticState = (
        await tx.query<QueryResultRow>(
          "SELECT * FROM drawdown_states WHERE trading_account_id=$1 FOR UPDATE",
          [accountId],
        )
      ).rows[0];
      const staticFloor = riskFloor(b.rules.startingBalance, "2");
      if (
        staticState === undefined ||
        staticState["drawdown_type"] !== "STATIC" ||
        typeof staticState["reference_balance"] !== "string" ||
        !decimalFromString(staticState["reference_balance"]).equals(b.rules.startingBalance) ||
        !decimalFromString(staticState["rule_percent"] as string).equals("2") ||
        !decimalFromString(staticState["current_floor"] as string).equals(staticFloor)
      ) {
        await this.#blockInTransaction(
          tx,
          accountId,
          "FUNDED_STATIC_STATE_INVALID",
          b.trading_day,
          { permanent: true },
        );
        return false;
      }
      if (
        b.exposure.positions.length === 0 &&
        decimalFromString(b.closed_balance).lessThanOrEqualTo(staticFloor)
      ) {
        await this.#blockInTransaction(
          tx,
          accountId,
          "FUNDED_STATIC_BREACH_RECONCILIATION_REQUIRED",
          b.trading_day,
          {
            permanent: true,
            boundaryCaptureId: b.id,
            equity: b.closed_balance,
            maximumFloor: staticFloor,
          },
        );
        return false;
      }
      return true;
    }
    if (b.rules.dailyLossPercent === null) {
      await this.#blockInTransaction(
        tx,
        accountId,
        "BOUNDARY_RULE_SNAPSHOT_INVALID",
        b.trading_day,
      );
      return false;
    }
    const existing = await tx.query<QueryResultRow>(
      "SELECT * FROM daily_risk_states WHERE trading_account_id=$1 AND broker_trading_day=$2",
      [accountId, b.trading_day],
    );
    // The reference basis is the account's own rule snapshot (the account row is locked by the
    // caller). The evidence trigger reads the same field, so Engine and database agree on the mode.
    // Anything but the explicit EOD-equity mode keeps the closed-balance basis.
    const snapshotMode = (
      await tx.query<{ mode: string | null } & QueryResultRow>(
        "SELECT rule_snapshot->>'dailyReferenceMode' AS mode FROM trading_accounts WHERE id=$1",
        [accountId],
      )
    ).rows[0]?.mode;
    const mode: DailyReferenceMode =
      snapshotMode === DAILY_REFERENCE_MODES.EQUITY
        ? DAILY_REFERENCE_MODES.EQUITY
        : DAILY_REFERENCE_MODES.CLOSED_BALANCE;
    // `exactEquity` is unrounded and is what the admission check compares; `equity` is the
    // half-up 8 dp value persisted as reference_equity and used for the reference (D-65).
    let exactEquity = b.closed_balance;
    let equity = b.closed_balance;
    let quoteEvidence: QuoteRow[] | null = null;
    if (b.exposure.positions.length > 0) {
      if (
        b.exposure.positions.some(
          (p) =>
            p.status !== "OPEN" ||
            p.openingExecutionCount !== 1 ||
            p.requiredMargin === null ||
            !decimalFromString(p.requiredMargin).greaterThan(0),
        )
      ) {
        await this.#blockInTransaction(
          tx,
          accountId,
          "BOUNDARY_POSITION_EVIDENCE_INVALID",
          b.trading_day,
        );
        return false;
      }
      const symbols = [
        ...new Set(b.exposure.positions.flatMap((p) => pnlDependencySymbols(p.symbol))),
      ];
      // Replays must retain the originally selected immutable tick IDs. A
      // later accepted tick cannot silently revise a historical daily state.
      const priorEvidence = existing.rows[0]?.["quote_evidence"] as
        { id: string }[] | null | undefined;
      const quotes = await tx.query<QuoteRow>(
        priorEvidence === undefined || priorEvidence === null
          ? `SELECT DISTINCT ON (symbol) id,symbol,bid::text,ask::text,provider,provider_timestamp,conflicted
             FROM risk_boundary_quotes WHERE boundary_at=$1 AND symbol=ANY($2::text[])
             ORDER BY symbol,provider_timestamp DESC`
          : `SELECT id,symbol,bid::text,ask::text,provider,provider_timestamp,conflicted
             FROM risk_boundary_quotes WHERE boundary_at=$1 AND id=ANY($2::uuid[]) ORDER BY symbol`,
        [
          b.boundary_at,
          priorEvidence === undefined || priorEvidence === null
            ? symbols
            : priorEvidence.map((q) => q.id),
        ],
      );
      if (quotes.rows.length !== symbols.length || quotes.rows.some((q) => q.conflicted)) {
        await this.#blockInTransaction(
          tx,
          accountId,
          "BOUNDARY_EQUITY_QUOTES_UNAVAILABLE",
          b.trading_day,
          {
            requiredSymbols: symbols,
            availableSymbols: quotes.rows.map((q) => q.symbol),
            equity: null,
          },
        );
        return false;
      }
      const bySymbol = new Map(quotes.rows.map((q) => [q.symbol, q]));
      let floating = decimalFromString("0");
      for (const position of b.exposure.positions) {
        floating = floating.plus(
          calculatePositionFloatingPnl(position, (symbol) => {
            const quote = bySymbol.get(symbol);
            if (quote === undefined) throw new Error("BOUNDARY_QUOTE_MISSING");
            return quote;
          }),
        );
      }
      exactEquity = decimalToString(decimalFromString(b.closed_balance).plus(floating));
      equity = roundHalfUpToRiskScale(exactEquity);
      quoteEvidence = quotes.rows;
    }
    const reference = dailyReference(b.closed_balance, equity, mode);
    // Spec D1: the EQUITY floor is R - 0.02S against the original principal S (starting balance).
    const floor = dailyFloorForMode(
      mode,
      reference,
      b.rules.startingBalance,
      b.rules.dailyLossPercent,
    );
    if (existing.rowCount !== 0) {
      const s = existing.rows[0]!;
      // A day committed before an account's snapshot adopted EOD equity keeps the mode it was
      // verified under, so a replay reads the account's current mode only (adoption is Phase 9).
      const storedReference = decimalFromString(s["daily_reference"] as string);
      const storedFloor = decimalFromString(s["daily_floor"] as string);
      const matchesBasis = (candidate: string) =>
        storedReference.equals(candidate) &&
        storedFloor.equals(
          dailyFloorForMode(mode, candidate, b.rules.startingBalance, b.rules.dailyLossPercent!),
        );
      if (
        s["provenance"] !== "UTC_FENCE_VERIFIED" ||
        s["boundary_capture_id"] !== b.id ||
        s["balance_version"] !== b.balance_version ||
        s["rule_snapshot_version"] !== b.rules.ruleSnapshotVersion ||
        !decimalFromString(s["reference_balance"] as string).equals(b.closed_balance) ||
        !decimalFromString(s["reference_equity"] as string).equals(equity) ||
        !matchesBasis(reference)
      ) {
        await this.#blockInTransaction(
          tx,
          accountId,
          "DAILY_STATE_REPLAY_CONFLICT",
          b.trading_day,
          { permanent: true },
        );
        return false;
      }
      return true;
    }
    const dd = await tx.query<QueryResultRow>(
      "SELECT * FROM drawdown_states WHERE trading_account_id=$1 FOR UPDATE",
      [accountId],
    );
    const drawdown = dd.rows[0];
    if (
      drawdown === undefined ||
      (b.rules.purpose === "CHALLENGE" &&
        (drawdown["drawdown_type"] !== "TRAILING_BALANCE" ||
          b.rules.overallLossPercent === null ||
          typeof drawdown["highest_balance"] !== "string" ||
          !decimalFromString(drawdown["rule_percent"] as string).equals(
            b.rules.overallLossPercent,
          ) ||
          !decimalFromString(drawdown["current_floor"] as string).equals(
            dailyFloorForMode(
              mode,
              drawdown["highest_balance"],
              b.rules.startingBalance,
              b.rules.overallLossPercent,
            ),
          )))
    ) {
      await this.#blockInTransaction(
        tx,
        accountId,
        "BOUNDARY_DRAWDOWN_EVIDENCE_INVALID",
        b.trading_day,
      );
      return false;
    }
    // D-03: the high-water is the highest closed balance (never equity, never locked).
    const highWater =
      b.rules.purpose === "CHALLENGE"
        ? trailingHighWater(drawdown["highest_balance"] as string, b.closed_balance)
        : null;
    if (highWater !== null && highWater.raised) {
      await tx.query(
        "UPDATE drawdown_states SET highest_balance=$2,current_floor=$3,updated_at=$4,version=version+1 WHERE trading_account_id=$1",
        [
          accountId,
          highWater.highWater,
          dailyFloorForMode(
            mode,
            highWater.highWater,
            b.rules.startingBalance,
            b.rules.overallLossPercent!,
          ),
          b.captured_at,
        ],
      );
    }
    const id = randomUUID();
    await tx.query(
      `INSERT INTO daily_risk_states(id,trading_account_id,broker_trading_day,reference_balance,reference_equity,
      daily_reference,daily_floor,reference_source,captured_at,rule_snapshot_version,provenance,balance_version,boundary_capture_id,equity_evidence,quote_evidence)
      VALUES($1,$2,$3,$4,$5,$6,$7,'EOD_MAX',$8,$9,'UTC_FENCE_VERIFIED',$10,$11,$12,$13::jsonb)`,
      [
        id,
        accountId,
        b.trading_day,
        b.closed_balance,
        equity,
        reference,
        floor,
        b.captured_at,
        b.rules.ruleSnapshotVersion,
        b.balance_version,
        b.id,
        quoteEvidence === null ? "VERIFIED_FLAT" : "VERIFIED_MARKET",
        quoteEvidence === null ? null : JSON.stringify(quoteEvidence),
      ],
    );
    // This is lifecycle/risk versioning, not a closed-balance mutation.
    await tx.query("UPDATE trading_accounts SET version=version+1,updated_at=$2 WHERE id=$1", [
      accountId,
      b.captured_at,
    ]);
    await tx.query(
      `INSERT INTO outbox_messages(id,event_type,aggregate_type,aggregate_id,payload,created_at,available_at,attempt_count)
      VALUES($1,'DailyRiskRolledOver','TradingAccount',$2,$3::jsonb,$4,$4,0)`,
      [
        id,
        accountId,
        JSON.stringify({
          tradingAccountId: accountId,
          tradingDay: b.trading_day,
          boundaryCaptureId: b.id,
          balanceVersion: b.balance_version,
        }),
        b.captured_at,
      ],
    );
    // A crash may have committed a loss before its terminal claim. Proven
    // midnight equity below an inclusive floor must never reopen that account.
    // Capital policy uncertainty has its own containment and is not a trade loss.
    const admission = (
      await tx.query<
        { status: string; capital_unresolved: boolean; maximum_floor: string } & QueryResultRow
      >(
        `SELECT t.status,COALESCE(a.diagnostic->>'capitalPolicyUnresolved'='true',false) AS capital_unresolved,
        d.current_floor::text AS maximum_floor FROM trading_accounts t
        JOIN account_day_authorities a ON a.trading_account_id=t.id
        JOIN drawdown_states d ON d.trading_account_id=t.id WHERE t.id=$1`,
        [accountId],
      )
    ).rows[0];
    if (admission === undefined) throw new Error("BOUNDARY_ACCOUNT_AUTHORITY_MISSING");
    if (
      admission.status === "ACTIVE" &&
      !admission.capital_unresolved &&
      (decimalFromString(exactEquity).lessThanOrEqualTo(floor) ||
        decimalFromString(exactEquity).lessThanOrEqualTo(admission.maximum_floor))
    ) {
      await this.#blockInTransaction(
        tx,
        accountId,
        "BOUNDARY_BREACH_RECONCILIATION_REQUIRED",
        b.trading_day,
        {
          permanent: true,
          boundaryCaptureId: b.id,
          equity,
          dailyReference: reference,
          dailyFloor: floor,
          maximumFloor: admission.maximum_floor,
          action:
            "Reconcile the verified boundary breach through the owned terminal-risk workflow before any trading admission",
        },
      );
      return false;
    }
    return true;
  }

  #block(accountId: string, reason: string, day: string): Promise<void> {
    return this.#transaction((tx) => this.#blockInTransaction(tx, accountId, reason, day));
  }
  async #blockInTransaction(
    tx: DatabaseTransaction,
    accountId: string,
    reason: string,
    day: string,
    detail: Record<string, unknown> = {},
  ): Promise<void> {
    await tx.query("SELECT public.block_account_day($1,$2,$3,$4::jsonb)", [
      accountId,
      reason,
      day,
      JSON.stringify(detail),
    ]);
  }
}
