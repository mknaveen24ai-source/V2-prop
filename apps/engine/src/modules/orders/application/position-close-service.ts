import type { Clock } from "@propfirm/shared/time";
import { randomUUID } from "node:crypto";
import { decimalFromString, decimalToString } from "@propfirm/shared/decimal";
import { TradableQuoteUnavailableError } from "../../market-data/application/index.js";
import type { EngineMarketData } from "../../market-data/application/index.js";
import type { EngineRuntime } from "../../runtime/application/index.js";
import type { LiveRiskService } from "../../risk/application/live-risk-service.js";
import { calculatePositionFloatingPnl } from "../../risk/domain/index.js";
import { calculateExecutionPricing } from "../domain/index.js";
import type { InternalExecutionConfiguration } from "./internal-execution-policy.js";
import { PositionClosePersistenceError } from "../infrastructure/postgres-position-close-persistence.js";
import type {
  PostgresPositionClosePersistence,
  PositionCloseResult,
} from "../infrastructure/postgres-position-close-persistence.js";

export type LifecycleLiquidationReason =
  "SUBSCRIPTION_EXPIRY" | "EVALUATION_QUALIFICATION" | "ACCOUNT_TERMINATION";

export const LIFECYCLE_LIQUIDATION_REASONS: ReadonlySet<string> =
  new Set<LifecycleLiquidationReason>([
    "SUBSCRIPTION_EXPIRY",
    "EVALUATION_QUALIFICATION",
    "ACCOUNT_TERMINATION",
  ]);

/** Server-internal settlement fence; only the lifecycle recovery service builds one. */
export interface LifecycleCloseFence {
  readonly intentId: string;
  readonly leaseToken: string;
  readonly attemptId: string;
}

export interface ClosePositionCommand {
  readonly accountId: string;
  readonly positionId: string;
  readonly clientCommandId: string;
  readonly volume: string;
  readonly reason?:
    | "MANUAL"
    | "STOP_LOSS"
    | "TAKE_PROFIT"
    | "NEWS_WINDOW"
    | "BREACH_LIQUIDATION"
    | "FRIDAY_SESSION_CLOSE"
    | "COMPETITION_END"
    | LifecycleLiquidationReason;
  readonly lifecycleFence?: LifecycleCloseFence;
  readonly occurredAt?: Date;
}

export class PositionCloseError extends Error {
  constructor(
    readonly code:
      | "POSITION_NOT_FOUND"
      | "POSITION_NOT_OPEN"
      | "INVALID_CLOSE"
      | "IDEMPOTENCY_KEY_CONFLICT"
      | "ACCOUNT_NOT_ACTIVE"
      | "LIFECYCLE_AUTHORITY_LOST"
      | "ENGINE_UNAVAILABLE"
      | "FEED_UNAVAILABLE"
      | "PERSISTENCE_FAILURE",
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "PositionCloseError";
  }
}

export class PositionCloseService {
  constructor(
    private readonly runtime: EngineRuntime,
    private readonly marketData: EngineMarketData,
    private readonly liveRisk: LiveRiskService,
    private readonly persistence: PostgresPositionClosePersistence,
    private readonly execution: InternalExecutionConfiguration,
    private readonly executionClock: Clock = { now: () => new Date() },
  ) {}

  close(command: ClosePositionCommand, capability?: unknown): Promise<PositionCloseResult> {
    if (!/^[A-Za-z0-9._:-]{1,128}$/.test(command.clientCommandId)) {
      throw new PositionCloseError("INVALID_CLOSE", "Invalid close command ID");
    }
    let volume;
    try {
      volume = decimalFromString(command.volume);
      const [integer = "", fraction = ""] = command.volume.split(".");
      if (!volume.greaterThan(0) || integer.length > 16 || fraction.length > 8) throw new Error();
    } catch {
      throw new PositionCloseError(
        "INVALID_CLOSE",
        "Close volume must be a positive numeric(24,8)",
      );
    }
    const lifecycleLiquidation = LIFECYCLE_LIQUIDATION_REASONS.has(command.reason ?? "");
    if (
      lifecycleLiquidation !== (command.lifecycleFence !== undefined) ||
      (lifecycleLiquidation && capability !== undefined)
    ) {
      throw new PositionCloseError(
        "INVALID_CLOSE",
        "Lifecycle liquidation closes are server-internal and require their fence",
      );
    }
    const execute =
      capability === undefined
        ? lifecycleLiquidation
          ? this.runtime.executeLifecycleRecoveryAccountCommand.bind(this.runtime)
          : command.reason === "NEWS_WINDOW"
            ? this.runtime.executeNewsRecoveryAccountCommand.bind(this.runtime)
            : command.reason === "FRIDAY_SESSION_CLOSE"
              ? this.runtime.executeFridayRecoveryAccountCommand.bind(this.runtime)
              : command.reason === "BREACH_LIQUIDATION"
                ? this.runtime.executeTerminalRecoveryAccountCommand.bind(this.runtime)
                : this.runtime.executeAccountCommand.bind(this.runtime)
        : <Result>(
            accountId: string,
            operation: Parameters<EngineRuntime["executeAccountCommand"]>[1],
          ) =>
            this.runtime.executeAcceptedTickAccountCommand(
              capability,
              accountId,
              operation,
            ) as Promise<Result>;
    return execute<PositionCloseResult>(command.accountId, async (initialAccount) => {
      try {
        const previous = await this.persistence.findReplay(
          command.accountId,
          command.clientCommandId,
          command.positionId,
          command.volume,
          command.reason ?? "MANUAL",
        );
        if (previous !== undefined) {
          await this.#reconcile(
            initialAccount,
            previous,
            undefined,
            command.reason === "FRIDAY_SESSION_CLOSE" || lifecycleLiquidation,
          );
          return previous;
        }
        const systemLiquidation =
          command.reason === "FRIDAY_SESSION_CLOSE" ||
          command.reason === "NEWS_WINDOW" ||
          command.reason === "BREACH_LIQUIDATION" ||
          command.reason === "COMPETITION_END";
        if (
          initialAccount.status !== "ACTIVE" &&
          !(systemLiquidation && initialAccount.status === "BREACH_PROCESSING") &&
          !(lifecycleLiquidation && initialAccount.status === "LOCKED")
        ) {
          throw new PositionCloseError("ACCOUNT_NOT_ACTIVE", "Account is not active");
        }
        const position = initialAccount.positions.find((item) => item.id === command.positionId);
        if (position === undefined) {
          throw new PositionCloseError("POSITION_NOT_FOUND", "Position was not found");
        }
        if (position.status !== "OPEN" || volume.greaterThan(position.openVolume)) {
          throw new PositionCloseError(
            "POSITION_NOT_OPEN",
            "Position is not open at the requested volume",
          );
        }
        const quote = this.marketData.requireTradableQuote(position.symbol);
        if (
          quote.providerTimestamp === null ||
          !Number.isFinite(Date.parse(quote.providerTimestamp))
        ) {
          throw new PositionCloseError(
            "FEED_UNAVAILABLE",
            "Authoritative provider timestamp is unavailable",
          );
        }
        const side = position.side === "BUY" ? "SELL" : "BUY";
        const pricing = calculateExecutionPricing({
          providerBid: quote.bid,
          providerAsk: quote.ask,
          side,
          spreadMarkupPoints: this.execution.spreadMarkupPoints,
          adverseSlippagePoints: this.execution.adverseSlippagePoints,
        });
        const gross = calculatePositionFloatingPnl(
          { ...position, openVolume: command.volume },
          (symbol) =>
            symbol === position.symbol
              ? { symbol, bid: pricing.executionPrice, ask: pricing.executionPrice }
              : this.marketData.requireTradableQuote(symbol),
        );
        const executedAt = command.occurredAt ?? this.executionClock.now();
        if (!Number.isFinite(executedAt.getTime())) {
          throw new PositionCloseError("INVALID_CLOSE", "Close timestamp is invalid");
        }
        if (command.reason !== "BREACH_LIQUIDATION" && command.reason !== "FRIDAY_SESSION_CLOSE")
          await this.liveRisk.ensureDailyRiskForSettlement(initialAccount, executedAt);
        const quoteValidUntil = this.marketData.quoteExpiresAt?.(quote);
        const settled = await this.persistence.close({
          ...(quoteValidUntil ? { quoteValidUntil } : {}),
          validateQuote: () => {
            this.marketData.requireTradableQuote(position.symbol);
          },
          accountId: command.accountId,
          positionId: position.id,
          clientCommandId: command.clientCommandId,
          executionId: randomUUID(),
          volume: command.volume,
          grossRealizedPnl: decimalToString(decimalFromString(gross).toDecimalPlaces(8)),
          expectedPositionVersion: position.version,
          expectedOpenVolume: position.openVolume,
          rawProviderBid: quote.bid,
          rawProviderAsk: quote.ask,
          effectiveBid: pricing.effectiveBid,
          effectiveAsk: pricing.effectiveAsk,
          spreadMarkupPoints: this.execution.spreadMarkupPoints,
          slippagePoints: this.execution.adverseSlippagePoints,
          baseExecutionPrice: pricing.baseExecutionPrice,
          executionPrice: pricing.executionPrice,
          closingCommission: this.execution.commission,
          provider: quote.providerId,
          providerTimestamp: new Date(quote.providerTimestamp),
          executedAt,
          reason: command.reason ?? "MANUAL",
          ...(command.lifecycleFence === undefined
            ? {}
            : { lifecycleFence: command.lifecycleFence }),
        });
        await this.#reconcile(initialAccount, settled, quote);
        return settled;
      } catch (error: unknown) {
        if (error instanceof PositionCloseError) throw error;
        if (error instanceof TradableQuoteUnavailableError)
          throw new PositionCloseError("FEED_UNAVAILABLE", "Executable quote is unavailable", {
            cause: error,
          });
        if (error instanceof PositionClosePersistenceError) {
          throw new PositionCloseError(error.code, error.message, { cause: error });
        }
        throw new PositionCloseError("PERSISTENCE_FAILURE", "Position close failed safely", {
          cause: error,
        });
      }
    });
  }

  async #reconcile(
    account: Parameters<Parameters<EngineRuntime["executeAccountCommand"]>[1]>[0],
    settled: PositionCloseResult,
    quote?: ReturnType<EngineMarketData["requireTradableQuote"]>,
    fridayRecovery = false,
  ): Promise<void> {
    const hotState = this.runtime.hotState;
    if (hotState === null) {
      throw new PositionCloseError("ENGINE_UNAVAILABLE", "Engine hot state is unavailable");
    }
    if (settled.replayed) {
      if (fridayRecovery) await this.runtime.rehydrateSerializedFridayRecovery(account.id);
      else await this.runtime.rehydrateSerializedAccount(account.id);
      return;
    }
    const currentAccount = hotState.requireAccount(account.id);
    if (
      currentAccount.balance !== settled.balance ||
      currentAccount.realizedPnlSnapshot !== settled.realizedPnl
    ) {
      hotState.updateAccountSettledBalance(account.id, settled.balance, settled.realizedPnl);
    }
    if (
      settled.dailyRiskState !== null &&
      (currentAccount.dailyRiskState === null ||
        settled.dailyRiskState.brokerTradingDay >= currentAccount.dailyRiskState.brokerTradingDay)
    ) {
      hotState.updateAccountDailyRiskState(account.id, settled.dailyRiskState);
    }
    const position = hotState
      .requireAccount(account.id)
      .positions.find((item) => item.id === settled.positionId);
    if (decimalFromString(settled.remainingVolume).equals(0)) {
      hotState.removePosition(settled.positionId, account.id);
    } else if (position !== undefined && position.version <= settled.positionVersion) {
      hotState.updatePosition({
        ...position,
        openVolume: settled.remainingVolume,
        initialVolume: position.initialVolume ?? position.openVolume,
        version: settled.positionVersion,
      });
    }
    // D-04 / D-61: this settlement already claimed the terminal breach (flat at or below a floor).
    // Mirror the durable BREACH_PROCESSING state so nothing trades on the account and the
    // post-commit evaluation below is a no-op instead of a second claim.
    if (settled.terminalBreach !== undefined && settled.terminalBreach !== null) {
      hotState.updateAccountStatus(
        account.id,
        "BREACH_PROCESSING",
        BigInt(settled.terminalBreach.accountVersion),
      );
    }
    this.runtime.synchronizeMarketDataRequirements();
    if (quote !== undefined) await this.liveRisk.evaluateSettledAccount(account.id, quote);
  }
}
