import { Inject, Injectable, Optional } from "@nestjs/common";
import {
  TradingEntitlementError,
  readInstrumentSchedule,
  instrumentSessionStatus,
  assertExposureEntitlement,
  withTransaction,
  type QueryResultRow,
} from "@propfirm/database";
import type {
  TraderAnalytics,
  TraderAnalyticsQuery,
  TraderTradeHistory,
  TraderTradeHistoryQuery,
} from "@propfirm/contracts/trading";
import { symbolSpecification } from "@propfirm/shared/trading";
import { createLaunchSymbolRegistry } from "@propfirm/providers";
import type { AccountLifecycleResult } from "@propfirm/contracts/account-lifecycle";
import { RuntimeClients } from "../../../platform/infrastructure/runtime-clients.js";
import { AccountLifecycleReadService } from "../../account-lifecycle/account-lifecycle-read.service.js";
import { readTraderTradeHistory } from "../infrastructure/trade-history-read.persistence.js";
import { readTraderAnalytics } from "../infrastructure/trader-analytics-read.persistence.js";
import {
  EngineTradingClient,
  type EnginePlaceOrderInput,
} from "../infrastructure/engine-trading.client.js";

interface AccountRow extends QueryResultRow {
  readonly id: string;
  readonly public_account_id: string;
  readonly purpose: "CHALLENGE" | "FUNDED" | "COMPETITION";
  readonly status: string;
  readonly currency: string;
  readonly starting_balance: string;
  readonly challenge_id: string | null;
  readonly challenge_type: string | null;
  readonly challenge_status: string | null;
  readonly phase_number: number | null;
  readonly attempt_number: number | null;
  readonly funded_public_account_id: string | null;
  readonly funded_mode: string | null;
  readonly funded_status: string | null;
  readonly funded_size: string | null;
}

interface OrderRow extends QueryResultRow {
  readonly id: string;
  readonly client_command_id: string;
  readonly order_type: string;
  readonly side: string;
  readonly symbol: string;
  readonly requested_volume: string;
  readonly requested_price: string | null;
  readonly stop_loss: string | null;
  readonly take_profit: string | null;
  readonly status: string;
  readonly created_at: Date;
  readonly activated_at: Date | null;
  readonly triggered_at: Date | null;
  readonly filled_at: Date | null;
  readonly cancelled_at: Date | null;
  readonly rejected_at: Date | null;
  readonly rejection_code: string | null;
  readonly version: string | bigint;
}

interface PositionRow extends QueryResultRow {
  readonly id: string;
  readonly symbol: string;
  readonly side: string;
  readonly initial_volume: string;
  readonly open_volume: string;
  readonly entry_price: string;
  readonly required_margin: string | null;
  readonly stop_loss: string | null;
  readonly take_profit: string | null;
  readonly opened_at: Date;
  readonly status: "OPEN" | "CLOSING";
  readonly version: string | bigint;
}

export class TradingAccountNotFoundError extends Error {
  override readonly name = "TradingAccountNotFoundError";
  readonly code = "TRADING_ACCOUNT_NOT_FOUND";

  constructor() {
    super("Trading account was not found");
  }
}

export class TradingAccountNotActiveError extends Error {
  override readonly name = "TradingAccountNotActiveError";
  readonly code = "ACCOUNT_NOT_ACTIVE";

  constructor() {
    super("Trading account is not active");
  }
}

export interface PlaceTraderOrderInput {
  readonly userId: string;
  readonly publicAccountId: string;
  readonly clientCommandId: string;
  readonly orderType: EnginePlaceOrderInput["orderType"];
  readonly side: EnginePlaceOrderInput["side"];
  readonly symbol: string;
  readonly requestedVolume: string;
  readonly requestedPrice?: string;
  readonly stopLoss?: string;
  readonly takeProfit?: string;
}

const ACCOUNT_SELECT = `
SELECT account.id, account.public_account_id, account.purpose, account.status, account.currency,
       account.starting_balance,
       challenge.id AS challenge_id, challenge.challenge_type, challenge.status AS challenge_status,
       phase.phase_number, attempt.attempt_number,
       funded.public_account_id AS funded_public_account_id, funded.mode AS funded_mode,
       funded.status AS funded_status, funded.current_funded_size AS funded_size
  FROM trading_accounts account
  LEFT JOIN challenge_phase_attempts attempt ON attempt.trading_account_id = account.id
  LEFT JOIN challenge_phases phase ON phase.id = attempt.challenge_phase_id
  LEFT JOIN challenges challenge ON challenge.id = phase.challenge_id
  LEFT JOIN funded_account_instances funded_instance
    ON funded_instance.trading_account_id = account.id
  LEFT JOIN funded_accounts funded ON funded.id = funded_instance.funded_account_id`;

const UNAVAILABLE_LIFECYCLE: AccountLifecycleResult = Object.freeze({
  model: "UNAVAILABLE",
  lifecycle: null,
});

@Injectable()
export class TradingService {
  private readonly symbols = createLaunchSymbolRegistry();

  readonly #lifecycle: AccountLifecycleReadService;

  constructor(
    @Inject(RuntimeClients) private readonly clients: RuntimeClients,
    @Inject(EngineTradingClient) private readonly engine: EngineTradingClient,
    @Optional()
    @Inject(AccountLifecycleReadService)
    lifecycle?: AccountLifecycleReadService,
  ) {
    this.#lifecycle = lifecycle ?? new AccountLifecycleReadService(clients);
  }

  async listAccounts(userId: string): Promise<readonly Readonly<Record<string, unknown>>[]> {
    const result = await this.clients.database.query<AccountRow>(
      `${ACCOUNT_SELECT}
        WHERE account.user_id = $1
        ORDER BY account.created_at DESC, account.public_account_id`,
      [userId],
    );
    const lifecycles = await this.#lifecycles(
      userId,
      result.rows.map((row) => row.public_account_id),
    );
    return Object.freeze(
      result.rows.map((row) =>
        Object.freeze({
          ...this.#accountContext(row),
          lifecycle: lifecycles.get(row.public_account_id) ?? UNAVAILABLE_LIFECYCLE,
        }),
      ),
    );
  }

  /**
   * One bounded snapshot per 100 accounts. A lifecycle read failure never hides the accounts page:
   * the affected accounts report an explicit UNAVAILABLE result (never a synthetic OPEN lifecycle).
   */
  async #lifecycles(
    userId: string,
    publicIds: readonly string[],
  ): Promise<ReadonlyMap<string, AccountLifecycleResult>> {
    const out = new Map<string, AccountLifecycleResult>();
    for (let index = 0; index < publicIds.length; index += 100) {
      try {
        const batch = await this.#lifecycle.readOwnedMany(
          userId,
          publicIds.slice(index, index + 100),
        );
        for (const item of batch.accounts) out.set(item.publicAccountId, item.result);
      } catch {
        // Leave the chunk absent; the caller substitutes UNAVAILABLE.
      }
    }
    return out;
  }

  listSymbols(): readonly Readonly<Record<string, unknown>>[] {
    return Object.freeze(
      this.symbols.entries.map((entry) => {
        const { digits, tickSize } = symbolSpecification(entry.canonicalSymbol);
        return Object.freeze({
          digits,
          tickSize,
          symbol: entry.canonicalSymbol,
          assetClass: entry.assetClass,
          enabled: entry.enabled,
          orderTypes: Object.freeze(["MARKET", "LIMIT", "STOP"]),
        });
      }),
    );
  }

  async entitlement(userId: string, publicAccountId: string, symbol: string) {
    const account = await this.#ownedAccount(userId, publicAccountId);
    return withTransaction(this.clients.database.pool, async (tx) => {
      let reason: string | null = null;
      try {
        await assertExposureEntitlement(tx, account.id, symbol, userId);
      } catch (e: unknown) {
        if (e instanceof TradingEntitlementError) reason = e.code;
        else throw e;
      }
      const at = (
        await tx.query<{ at: Date } & QueryResultRow>(
          "SELECT public.prop_venturas_risk_now() AS at",
          [],
        )
      ).rows[0]!.at;
      const schedule = await readInstrumentSchedule(tx, symbol);
      const session = instrumentSessionStatus(schedule, at);
      const unresolved = await tx.query(
        "SELECT position_id,symbol,state,last_error FROM friday_close_intents WHERE trading_account_id=$1 AND state='UNRESOLVED' ORDER BY mandatory_close_at DESC LIMIT 100",
        [account.id],
      );
      const midnight = Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate() + 1);
      const boundaries = [
        midnight,
        new Date(schedule?.validUntil ?? at).getTime(),
        ...(schedule?.sessions
          .filter((s) => new Date(s.opensAt) <= at && new Date(s.closesAt) > at)
          .map((s) => new Date(s.closesAt).getTime()) ?? []),
        ...(session.mandatoryCloseAt && new Date(session.mandatoryCloseAt) > at
          ? [new Date(session.mandatoryCloseAt).getTime()]
          : []),
      ];
      const validUntil = new Date(
        boundaries.every(Number.isFinite) ? Math.min(...boundaries) : at.getTime(),
      ).toISOString();
      const risk = (
        await tx.query<{ status: string } & QueryResultRow>(
          "SELECT status FROM trading_accounts WHERE id=$1",
          [account.id],
        )
      ).rows[0]!.status;
      return {
        validUntil,
        asOf: at.toISOString(),
        exposureAllowed: reason === null,
        reason,
        independentRiskStatus: risk,
        session,
        unresolvedClosures: unresolved.rows,
      };
    });
  }
  async snapshot(userId: string, publicAccountId: string) {
    const account = await this.#ownedAccount(userId, publicAccountId);
    return this.engine.snapshot({ userId, accountId: account.id });
  }

  async place(input: PlaceTraderOrderInput) {
    const account = await this.#ownedAccount(input.userId, input.publicAccountId);
    if (account.status !== "ACTIVE") throw new TradingAccountNotActiveError();
    await withTransaction(this.clients.database.pool, (tx) =>
      assertExposureEntitlement(tx, account.id, input.symbol, input.userId),
    );
    return this.engine.place({
      userId: input.userId,
      accountId: account.id,
      clientCommandId: input.clientCommandId,
      orderType: input.orderType,
      side: input.side,
      symbol: input.symbol,
      requestedVolume: input.requestedVolume,
      ...(input.requestedPrice === undefined ? {} : { requestedPrice: input.requestedPrice }),
      ...(input.stopLoss === undefined ? {} : { stopLoss: input.stopLoss }),
      ...(input.takeProfit === undefined ? {} : { takeProfit: input.takeProfit }),
    });
  }

  async cancel(userId: string, publicAccountId: string, orderId: string) {
    const account = await this.#ownedAccount(userId, publicAccountId);
    return this.engine.cancel({ userId, accountId: account.id, orderId });
  }

  async closePosition(
    userId: string,
    publicAccountId: string,
    positionId: string,
    clientCommandId: string,
    volume: string,
  ) {
    const account = await this.#ownedAccount(userId, publicAccountId);
    return this.engine.closePosition({
      userId,
      accountId: account.id,
      positionId,
      clientCommandId,
      volume,
    });
  }

  async modifyProtection(
    userId: string,
    publicAccountId: string,
    positionId: string,
    clientCommandId: string,
    levels: { stopLoss?: string | null; takeProfit?: string | null },
  ) {
    const account = await this.#ownedAccount(userId, publicAccountId);
    const owned = await this.clients.database.query(
      "SELECT id FROM positions WHERE id=$1 AND trading_account_id=$2",
      [positionId, account.id],
    );
    if (owned.rows.length === 0) throw new TradingAccountNotFoundError();
    if (levels.stopLoss !== undefined)
      await withTransaction(this.clients.database.pool, async (tx) => {
        await tx.query("SELECT id FROM trading_accounts WHERE id=$1 FOR UPDATE", [account.id]);
        const p = (
          await tx.query<{ symbol: string; increasing: boolean } & QueryResultRow>(
            `SELECT symbol,stop_loss IS NOT NULL AND ($3::numeric IS NULL OR (side='BUY' AND $3::numeric<stop_loss) OR (side='SELL' AND $3::numeric>stop_loss)) AS increasing FROM positions WHERE id=$1 AND trading_account_id=$2`,
            [positionId, account.id, levels.stopLoss],
          )
        ).rows[0];
        if (p?.increasing) await assertExposureEntitlement(tx, account.id, p.symbol, userId);
      });
    return this.engine.modifyProtection({
      userId,
      accountId: account.id,
      positionId,
      clientCommandId,
      ...levels,
    });
  }

  async listOrders(
    userId: string,
    publicAccountId: string,
    input: Readonly<{ limit: number; status?: string }>,
  ): Promise<readonly Readonly<Record<string, unknown>>[]> {
    const account = await this.#ownedAccount(userId, publicAccountId);
    const result = await this.clients.database.query<OrderRow>(
      `SELECT id, client_command_id, order_type, side, symbol, requested_volume,
              requested_price, stop_loss, take_profit, status, created_at, activated_at,
              triggered_at, filled_at, cancelled_at, rejected_at, rejection_code, version
         FROM orders
        WHERE trading_account_id = $1
          AND ($2::text IS NULL OR status = $2)
        ORDER BY created_at DESC, id DESC
        LIMIT $3`,
      [account.id, input.status ?? null, input.limit],
    );
    return Object.freeze(result.rows.map((row) => this.#order(row)));
  }

  async listPositions(
    userId: string,
    publicAccountId: string,
  ): Promise<readonly Readonly<Record<string, unknown>>[]> {
    const account = await this.#ownedAccount(userId, publicAccountId);
    const result = await this.clients.database.query<PositionRow>(
      `SELECT p.id, p.symbol, p.side, p.initial_volume,
              p.open_volume, p.entry_price, p.stop_loss,
              p.take_profit, p.opened_at, p.status, p.version,
              opening.required_margin
         FROM positions p
         LEFT JOIN LATERAL (
           SELECT CASE WHEN COUNT(*) = 1 THEN MIN(execution.required_margin) ELSE NULL END
                    AS required_margin
             FROM trade_executions execution
            WHERE execution.position_id = p.id
              AND execution.trading_account_id = p.trading_account_id
              AND execution.execution_type = 'OPEN'
         ) opening ON TRUE
        WHERE p.trading_account_id = $1
          AND p.status IN ('OPEN', 'CLOSING')
        ORDER BY p.opened_at DESC, p.id DESC`,
      [account.id],
    );
    return Object.freeze(
      result.rows.map((row) =>
        Object.freeze({
          id: row.id,
          symbol: row.symbol,
          side: row.side,
          initialVolume: row.initial_volume,
          openVolume: row.open_volume,
          entryPrice: row.entry_price,
          requiredMargin: row.required_margin,
          stopLoss: row.stop_loss,
          takeProfit: row.take_profit,
          openedAt: row.opened_at.toISOString(),
          status: row.status,
          version: row.version.toString(),
        }),
      ),
    );
  }

  async #ownedAccount(userId: string, publicAccountId: string): Promise<AccountRow> {
    const result = await this.clients.database.query<AccountRow>(
      `${ACCOUNT_SELECT}
        WHERE account.user_id = $1 AND account.public_account_id = $2`,
      [userId, publicAccountId],
    );
    const account = result.rows[0];
    if (account === undefined) throw new TradingAccountNotFoundError();
    return account;
  }

  async listTradeHistory(
    userId: string,
    publicAccountId: string,
    query: TraderTradeHistoryQuery,
  ): Promise<TraderTradeHistory> {
    const account = await this.#ownedAccount(userId, publicAccountId);
    return readTraderTradeHistory(this.clients.database, account.id, query);
  }

  async getAnalytics(
    userId: string,
    publicAccountId: string,
    query: TraderAnalyticsQuery,
  ): Promise<TraderAnalytics> {
    const account = await this.#ownedAccount(userId, publicAccountId);
    return readTraderAnalytics(this.clients.database, account.id, query);
  }

  #accountContext(row: AccountRow): Readonly<Record<string, unknown>> {
    const context =
      row.purpose === "CHALLENGE"
        ? Object.freeze({
            kind: "CHALLENGE",
            challengeId: row.challenge_id,
            challengeType: row.challenge_type,
            challengeStatus: row.challenge_status,
            phaseNumber: row.phase_number,
            attemptNumber: row.attempt_number,
          })
        : row.purpose === "FUNDED"
          ? Object.freeze({
              kind: "FUNDED",
              fundedAccountId: row.funded_public_account_id,
              mode: row.funded_mode,
              status: row.funded_status,
              fundedSize: row.funded_size,
            })
          : Object.freeze({ kind: "COMPETITION" });
    return Object.freeze({
      publicAccountId: row.public_account_id,
      purpose: row.purpose,
      status: row.status,
      currency: row.currency,
      accountSize: row.starting_balance,
      context,
      capabilities: Object.freeze({
        orderTypes: Object.freeze(["MARKET", "LIMIT", "STOP"]),
        cancelPendingOrder: true,
        closePosition: true,
        partialClose: true,
      }),
    });
  }

  #order(row: OrderRow): Readonly<Record<string, unknown>> {
    return Object.freeze({
      id: row.id,
      clientCommandId: row.client_command_id,
      orderType: row.order_type,
      side: row.side,
      symbol: row.symbol,
      requestedVolume: row.requested_volume,
      requestedPrice: row.requested_price,
      stopLoss: row.stop_loss,
      takeProfit: row.take_profit,
      status: row.status,
      createdAt: row.created_at.toISOString(),
      activatedAt: row.activated_at?.toISOString() ?? null,
      triggeredAt: row.triggered_at?.toISOString() ?? null,
      filledAt: row.filled_at?.toISOString() ?? null,
      cancelledAt: row.cancelled_at?.toISOString() ?? null,
      rejectedAt: row.rejected_at?.toISOString() ?? null,
      rejectionCode: row.rejection_code,
      version: row.version.toString(),
    });
  }
}
