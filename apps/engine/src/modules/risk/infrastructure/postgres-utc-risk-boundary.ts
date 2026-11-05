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

function nextDay(day: string): string {
  return new Date(Date.parse(`${day}T00:00:00.000Z`) + 86_400_000).toISOString().slice(0, 10);
}

/** Timers call this service; only PostgreSQL committed visibility and the durable
 * account fence supply temporal authority. Recovery never uses recorded_at.
 */
export class PostgresUtcRiskBoundary {
  #running: Promise<void> | undefined;
  readonly concurrency: number;
  #lastRecovery = { accounts: 0, isolatedFailures: 0, durationMilliseconds: 0, failed: false };
  get diagnostics() {
    return Object.freeze({ ...this.#lastRecovery, concurrency: this.concurrency });
  }
  constructor(
    private readonly database: DatabaseClient,
    private readonly ownsRecoveryAuthority: () => boolean = () => true,
    concurrency = 4,
  ) {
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
    const started = performance.now();
    this.#lastRecovery = {
      accounts: inventory.rows.length,
      isolatedFailures: 0,
      durationMilliseconds: 0,
      failed: false,
    };
    const failures: unknown[] = [];
    let cursor = 0,
      stopped = false;
    const lane = async () => {
      while (!stopped) {
        if (!this.ownsRecoveryAuthority()) {
          stopped = true;
          throw new Error("UTC_RECOVERY_OWNERSHIP_LOST");
        }
        const account = inventory.rows[cursor++];
        if (!account) return;
        try {
          await this.recoverAccount(account.id);
        } catch (error: unknown) {
          const code =
            typeof error === "object" && error !== null && "code" in error
              ? String(error.code)
              : "";
          if (!this.ownsRecoveryAuthority() || /^(08|53|57P)/.test(code)) {
            stopped = true;
            throw new Error("UTC_RECOVERY_SHARED_AUTHORITY_FAILED", { cause: error });
          }
          try {
            await this.#quarantineAccount(account.id, "BOUNDARY_TRANSACTION_FAILED", {
              attemptId: randomUUID(),
              reason: error instanceof Error ? error.message : "DATABASE_FAILURE",
            });
            this.#lastRecovery.isolatedFailures++;
          } catch (isolationError: unknown) {
            stopped = true;
            throw new AggregateError([error, isolationError], "UTC_ACCOUNT_ISOLATION_FAILED", {
              cause: isolationError,
            });
          }
        }
      }
    };
    // Await every lane even on failure: shutdown/reconciliation must not leave detached writers.
    const results = await Promise.allSettled(
      Array.from({ length: Math.min(this.concurrency, inventory.rows.length) }, lane),
    );
    for (const result of results) if (result.status === "rejected") failures.push(result.reason);
    this.#lastRecovery.durationMilliseconds = performance.now() - started;
    this.#lastRecovery.failed = failures.length !== 0;
    console.info(JSON.stringify({ event: "UTC_BOUNDARY_RECOVERY", ...this.diagnostics }));
    if (failures.length) throw new AggregateError(failures, "UTC_BOUNDARY_BATCH_INCOMPLETE");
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

  async quarantine(issues: readonly EngineReconciliationIssue[]): Promise<void> {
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
        },
        { lockTimeoutMilliseconds: 1000, statementTimeoutMilliseconds: 5000 },
      );
      if (!complete) return;
    }
    await this.#transaction(async (tx) => {
      await tx.query("SELECT public.release_account_day($1,$2,$3)", [accountId, a.fence_id, today]);
    });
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
