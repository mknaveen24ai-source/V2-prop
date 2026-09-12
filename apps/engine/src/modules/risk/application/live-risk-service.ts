import type { AcceptedQuote } from "../../market-data/domain/index.js";
import { decimalFromString } from "@propfirm/shared/decimal";
import { EngineRuntimeUnavailableError } from "../../runtime/application/index.js";
import type { HydratedTradingAccount } from "../../runtime/domain/index.js";
import {
  calculateLiveAccountRisk,
  evaluateChallengeRisk,
  type ChallengeBreachEvaluation,
  type LiveAccountRiskSnapshot,
} from "../domain/index.js";
import type { ChallengeTerminalBreachRecord, LiveRiskServiceDependencies } from "./ports.js";

const DEFAULT_LIVE_RISK_CONCURRENCY = 32;
const MAXIMUM_LIVE_RISK_CONCURRENCY = 1_024;
const DEFAULT_MAXIMUM_DEFERRED_EVALUATIONS = 65_536;

interface LiveRiskEvaluation {
  readonly ordinal: bigint;
  readonly accountId: string;
  readonly quote: AcceptedQuote;
}

export interface LiveRiskAccountUpdate {
  readonly accountId: string;
  readonly publicAccountId: string;
  readonly status: HydratedTradingAccount["status"];
  readonly balance: string;
  readonly riskAsOf: string;
  readonly snapshot: LiveAccountRiskSnapshot;
  readonly breach?: ChallengeTerminalBreachRecord;
}

export interface LiveRiskTickResult {
  readonly affectedAccounts: number;
  readonly evaluatedAccounts: number;
  readonly updates: readonly LiveRiskAccountUpdate[];
}

export class LiveRiskService {
  readonly #concurrency: number;
  readonly #maximumDeferredEvaluations: number;
  readonly #deferredEvaluations: LiveRiskEvaluation[] = [];
  #nextEvaluationOrdinal = 0n;

  constructor(private readonly dependencies: LiveRiskServiceDependencies) {
    this.#concurrency = dependencies.concurrency ?? DEFAULT_LIVE_RISK_CONCURRENCY;
    if (
      !Number.isSafeInteger(this.#concurrency) ||
      this.#concurrency < 1 ||
      this.#concurrency > MAXIMUM_LIVE_RISK_CONCURRENCY
    ) {
      throw new Error("Live-risk concurrency must be an integer between 1 and 1024");
    }
    this.#maximumDeferredEvaluations =
      dependencies.maximumDeferredEvaluations ?? DEFAULT_MAXIMUM_DEFERRED_EVALUATIONS;
    if (
      !Number.isSafeInteger(this.#maximumDeferredEvaluations) ||
      this.#maximumDeferredEvaluations < 1
    ) {
      throw new Error("Maximum deferred live-risk evaluations must be a positive safe integer");
    }
  }

  get deferredEvaluationCount(): number {
    return this.#deferredEvaluations.length;
  }

  async onAcceptedTick(quote: AcceptedQuote, capability: unknown): Promise<LiveRiskTickResult> {
    const hotState = this.dependencies.runtime.hotState;
    if (hotState === null) return this.#result(0, []);
    const accountIds = hotState.riskAccountIdsForSymbol(quote.symbol);
    if (quote.qualityFlags.includes("ABNORMAL_SPREAD")) {
      return this.#result(accountIds.length, []);
    }
    const evaluations = [
      ...this.#deferredEvaluations.splice(0),
      ...accountIds.map((accountId) => this.#evaluation(accountId, quote)),
    ].sort((left, right) =>
      left.ordinal < right.ordinal ? -1 : left.ordinal > right.ordinal ? 1 : 0,
    );
    const updates = evaluations.map((): LiveRiskAccountUpdate | undefined => undefined);
    const groups = new Map<
      string,
      Array<Readonly<{ index: number; evaluation: LiveRiskEvaluation }>>
    >();
    for (const [index, evaluation] of evaluations.entries()) {
      const group = groups.get(evaluation.accountId) ?? [];
      group.push(Object.freeze({ index, evaluation }));
      groups.set(evaluation.accountId, group);
    }
    const accountGroups = [...groups.entries()];
    let next = 0;

    const worker = async () => {
      while (next < accountGroups.length) {
        const group = accountGroups[next++];
        if (group === undefined) return;
        const [accountId, accountEvaluations] = group;
        let completed = 0;
        try {
          await this.dependencies.runtime.executeAcceptedTickAccountCommand(
            capability,
            accountId,
            async (initialAccount) => {
              let account = initialAccount;
              for (const item of accountEvaluations) {
                updates[item.index] = await this.#evaluateAccount(account, item.evaluation.quote);
                const hotState = this.dependencies.runtime.hotState;
                if (hotState === null) {
                  throw new EngineRuntimeUnavailableError("Engine hot state is absent");
                }
                account = hotState.requireAccount(accountId);
                completed += 1;
              }
            },
          );
        } catch (error: unknown) {
          if (error instanceof EngineRuntimeUnavailableError) {
            for (const item of accountEvaluations.slice(completed)) {
              this.#defer(item.evaluation);
            }
            continue;
          }
          throw error;
        }
      }
    };

    const settled = await Promise.allSettled(
      Array.from({ length: Math.min(this.#concurrency, accountGroups.length) }, worker),
    );
    const failure = settled.find(
      (result): result is PromiseRejectedResult => result.status === "rejected",
    );
    if (failure !== undefined) throw failure.reason;
    return this.#result(
      accountGroups.length,
      updates.filter((update): update is LiveRiskAccountUpdate => update !== undefined),
    );
  }

  #evaluation(accountId: string, quote: AcceptedQuote): LiveRiskEvaluation {
    const evaluation = Object.freeze({
      ordinal: this.#nextEvaluationOrdinal,
      accountId,
      quote,
    });
    this.#nextEvaluationOrdinal += 1n;
    return evaluation;
  }

  #defer(evaluation: LiveRiskEvaluation): void {
    if (this.#deferredEvaluations.length >= this.#maximumDeferredEvaluations) {
      throw new Error("Deferred live-risk evaluation capacity was exhausted");
    }
    this.#deferredEvaluations.push(evaluation);
  }

  async #evaluateAccount(
    account: HydratedTradingAccount,
    acceptedQuote: AcceptedQuote,
  ): Promise<LiveRiskAccountUpdate> {
    const hotState = this.dependencies.runtime.hotState;
    if (hotState === null) throw new EngineRuntimeUnavailableError("Engine hot state is absent");
    const brokerDayInstant = this.dependencies.clock.now();
    const currentAccount = await this.#rolloverDailyRiskIfRequired(account, brokerDayInstant);
    const previousEquity = currentAccount.equitySnapshot;
    const snapshot = calculateLiveAccountRisk(currentAccount, (symbol) =>
      symbol === acceptedQuote.symbol
        ? acceptedQuote
        : this.dependencies.marketData.requireTradableQuote(symbol),
    );
    const evaluatedAt = this.dependencies.clock.now();
    hotState.updateAccountRiskSnapshot(currentAccount.id, snapshot, evaluatedAt);

    if (currentAccount.purpose !== "CHALLENGE" || currentAccount.status !== "ACTIVE") {
      return Object.freeze({
        accountId: currentAccount.id,
        publicAccountId: currentAccount.publicAccountId,
        status: currentAccount.status,
        balance: currentAccount.balance,
        riskAsOf: evaluatedAt.toISOString(),
        snapshot,
      });
    }
    if (currentAccount.dailyRiskState === null || currentAccount.drawdownState === null) {
      throw new Error(`Challenge risk state is unavailable for account ${currentAccount.id}`);
    }
    const evaluation = evaluateChallengeRisk({
      accountStatus: currentAccount.status,
      liveEquity: snapshot.equity,
      dailyFloor: currentAccount.dailyRiskState.dailyFloor,
      trailingFloor: currentAccount.drawdownState.currentFloor,
      eligibility: "ELIGIBLE",
    });
    if (
      evaluation.type !== "DAILY_LOSS" &&
      evaluation.type !== "MAX_DRAWDOWN" &&
      evaluation.type !== "MULTIPLE"
    ) {
      return Object.freeze({
        accountId: currentAccount.id,
        publicAccountId: currentAccount.publicAccountId,
        status: currentAccount.status,
        balance: currentAccount.balance,
        riskAsOf: evaluatedAt.toISOString(),
        snapshot,
      });
    }

    const breach = await this.#claim(
      currentAccount,
      previousEquity,
      snapshot,
      evaluation,
      acceptedQuote,
      evaluatedAt,
    );
    const breachedAccount = hotState.updateAccountStatus(
      currentAccount.id,
      "BREACH_PROCESSING",
      breach.lifecycleVersion + 1n,
    );
    return Object.freeze({
      accountId: currentAccount.id,
      publicAccountId: currentAccount.publicAccountId,
      status: breachedAccount.status,
      balance: currentAccount.balance,
      riskAsOf: evaluatedAt.toISOString(),
      snapshot,
      breach,
    });
  }

  async #rolloverDailyRiskIfRequired(
    account: HydratedTradingAccount,
    instant: Date,
  ): Promise<HydratedTradingAccount> {
    if (account.purpose !== "CHALLENGE" || account.status !== "ACTIVE") return account;
    const daily = account.dailyRiskState;
    if (daily === null) {
      throw new Error(`Challenge daily-risk state is unavailable for account ${account.id}`);
    }
    const brokerTradingDay = this.dependencies.brokerCalendar.brokerTradingDay(instant);
    if (daily.brokerTradingDay === brokerTradingDay) return account;
    if (brokerTradingDay < daily.brokerTradingDay) {
      throw new Error(`Broker trading day moved backwards for account ${account.id}`);
    }
    const dailyLossPercent = this.#dailyLossPercent(account);
    const result = await this.dependencies.dailyRollover.execute({
      tradingAccountId: account.id,
      newBrokerTradingDay: brokerTradingDay,
      dailyLossPercent,
      ruleSnapshotVersion: account.ruleSnapshotVersion,
      boundarySnapshot: {
        eodBalance: account.balance,
        eodEquity: account.equitySnapshot,
        boundaryTimestamp: instant,
      },
    });
    const hotState = this.dependencies.runtime.hotState;
    if (hotState === null) throw new EngineRuntimeUnavailableError("Engine hot state is absent");
    return hotState.updateAccountDailyRiskState(account.id, {
      brokerTradingDay: result.state.brokerTradingDay,
      referenceBalance: result.state.referenceBalance,
      referenceEquity: result.state.referenceEquity,
      dailyReference: result.state.dailyReference,
      dailyFloor: result.state.dailyFloor,
      ruleSnapshotVersion: result.state.ruleSnapshotVersion,
    });
  }

  #dailyLossPercent(account: HydratedTradingAccount): string {
    const snapshot = account.ruleSnapshot;
    if (typeof snapshot !== "object" || snapshot === null || Array.isArray(snapshot)) {
      throw new Error(`Challenge rule snapshot is unavailable for account ${account.id}`);
    }
    const value = (snapshot as Record<string, unknown>)["dailyLossPercent"];
    if (typeof value !== "string" || value.length === 0) {
      throw new Error(`Daily-loss percent is unavailable for account ${account.id}`);
    }
    decimalFromString(value);
    return value;
  }

  async #claim(
    account: HydratedTradingAccount,
    previousEquity: string,
    snapshot: LiveAccountRiskSnapshot,
    evaluation: ChallengeBreachEvaluation,
    acceptedQuote: AcceptedQuote,
    detectedAt: Date,
  ): Promise<ChallengeTerminalBreachRecord> {
    const daily = account.dailyRiskState;
    const drawdown = account.drawdownState;
    if (daily === null || drawdown === null) {
      throw new Error(`Challenge risk state is unavailable for account ${account.id}`);
    }
    const drawdownReference = drawdown.highestBalance ?? drawdown.referenceBalance;
    if (drawdownReference === null) {
      throw new Error(`Challenge drawdown reference is unavailable for account ${account.id}`);
    }
    const quoteTimestamp = new Date(
      acceptedQuote.providerTimestamp ?? acceptedQuote.receivedTimestamp,
    ).toISOString();
    const result = await this.dependencies.breachClaim.execute({
      riskBreachId: this.dependencies.createId(),
      tradingAccountId: account.id,
      lifecycleVersion: account.version,
      evaluation,
      evidence: {
        triggeredRuleIds: evaluation.triggeredRuleIds,
        ruleSnapshotVersion: account.ruleSnapshotVersion,
        brokerTradingDay: daily.brokerTradingDay,
        observedBalance: account.balance,
        observedEquity: snapshot.equity,
        daily: {
          dailyReference: daily.dailyReference,
          dailyFloor: daily.dailyFloor,
        },
        drawdown: {
          highestBalance: drawdownReference,
          trailingFloor: drawdown.currentFloor,
        },
        previousEquity,
        evaluationTimestamp: detectedAt.toISOString(),
        quoteTimestamp,
      },
      detectedAt,
    });
    return result.breach;
  }

  #result(affectedAccounts: number, updates: readonly LiveRiskAccountUpdate[]): LiveRiskTickResult {
    return Object.freeze({
      affectedAccounts,
      evaluatedAccounts: updates.length,
      updates: Object.freeze([...updates]),
    });
  }
}
