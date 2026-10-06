import type { AcceptedQuote } from "../../market-data/domain/index.js";
import { decimalFromString } from "@propfirm/shared/decimal";
import {
  assertCompetitionRuleSnapshot,
  evaluateCompetitionRisk,
  type CompetitionRuleSnapshot,
} from "@propfirm/shared/competitions";
import { EngineRuntimeUnavailableError } from "../../runtime/application/index.js";
import type { HydratedTradingAccount } from "../../runtime/domain/index.js";
import {
  calculateLiveAccountRisk,
  evaluateChallengeRisk,
  riskFloor,
  type ChallengeBreachEvaluation,
  type LiveAccountRiskSnapshot,
} from "../domain/index.js";
import type {
  ChallengeTerminalBreachRecord,
  CompetitionBreachRecord,
  FundedStaticBreachRecord,
  ActiveChallengeRule,
  LiveRiskServiceDependencies,
} from "./ports.js";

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
  readonly breach?:
    ChallengeTerminalBreachRecord | FundedStaticBreachRecord | CompetitionBreachRecord;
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

  async ensureDailyRiskForSettlement(
    account: HydratedTradingAccount,
    instant: Date,
  ): Promise<HydratedTradingAccount> {
    return this.#rolloverDailyRiskIfRequired(account, instant);
  }

  async evaluateSettledAccount(
    accountId: string,
    quote: AcceptedQuote | null,
  ): Promise<LiveRiskAccountUpdate> {
    const hotState = this.dependencies.runtime.hotState;
    if (hotState === null) throw new EngineRuntimeUnavailableError("Engine hot state is absent");
    return this.#evaluateAccount(hotState.requireAccount(accountId), quote);
  }

  async reevaluateAccountForPublishedRule(
    accountId: string,
    rule: ActiveChallengeRule,
  ): Promise<LiveRiskAccountUpdate> {
    if (!Number.isSafeInteger(rule.ruleVersion) || rule.ruleVersion < 1) {
      throw new RangeError("Published challenge rule version is invalid");
    }
    if (this.dependencies.runtime.executeAccountCommand === undefined) {
      throw new EngineRuntimeUnavailableError("Engine account reevaluation is unavailable");
    }
    decimalFromString(rule.dailyLossPercent);
    decimalFromString(rule.overallLossPercent);
    return this.dependencies.runtime.executeAccountCommand(accountId, async (account) => {
      const hotState = this.dependencies.runtime.hotState;
      if (hotState === null) throw new EngineRuntimeUnavailableError("Engine hot state is absent");
      const updated = hotState.updateAccountRuleSnapshot(account.id, rule);
      return this.#evaluateAccount(updated, null, rule.ruleVersion);
    });
  }

  async rollAllAccountsAtBoundary(boundary: Date): Promise<void> {
    const hotState = this.dependencies.runtime.hotState;
    if (
      hotState === null ||
      hotState.accountIds === undefined ||
      this.dependencies.runtime.executeAccountCommand === undefined
    ) {
      throw new EngineRuntimeUnavailableError("Engine account rollover is unavailable");
    }
    for (const accountId of hotState.accountIds) {
      await this.dependencies.runtime.executeAccountCommand(accountId, async (account) => {
        await this.#rolloverDailyRiskIfRequired(account, boundary);
      });
    }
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
    acceptedQuote: AcceptedQuote | null,
    minimumRuleVersion?: number,
  ): Promise<LiveRiskAccountUpdate> {
    const hotState = this.dependencies.runtime.hotState;
    if (hotState === null) throw new EngineRuntimeUnavailableError("Engine hot state is absent");
    const brokerDayInstant = this.dependencies.clock.now();
    const currentAccount = await this.#rolloverDailyRiskIfRequired(account, brokerDayInstant);
    const previousEquity = currentAccount.equitySnapshot;
    const snapshot = calculateLiveAccountRisk(currentAccount, (symbol) =>
      acceptedQuote !== null && symbol === acceptedQuote.symbol
        ? acceptedQuote
        : this.dependencies.marketData.requireTradableQuote(symbol),
    );
    const evaluatedAt = this.dependencies.clock.now();
    hotState.updateAccountRiskSnapshot(currentAccount.id, snapshot, evaluatedAt);

    if (currentAccount.purpose === "FUNDED" && currentAccount.status === "ACTIVE") {
      const drawdown = currentAccount.drawdownState;
      if (drawdown === null || drawdown.drawdownType !== "STATIC") {
        throw new Error(`Funded static risk state is unavailable for account ${currentAccount.id}`);
      }
      const fundedSnapshot = currentAccount.ruleSnapshot as Record<string, unknown>;
      const dailyEnabled = fundedSnapshot["dailyLossPercent"] === "2.00000000";
      const daily = currentAccount.dailyRiskState;
      if (dailyEnabled && daily === null) throw new Error("Funded daily risk state is unavailable");
      const staticBreached = decimalFromString(snapshot.equity).lessThanOrEqualTo(
        drawdown.currentFloor,
      );
      const dailyBreached =
        dailyEnabled &&
        daily !== null &&
        decimalFromString(snapshot.equity).lessThanOrEqualTo(daily.dailyFloor);
      if (staticBreached || dailyBreached) {
        if (this.dependencies.fundedBreachClaim === undefined) {
          throw new Error("Funded static breach persistence is unavailable");
        }
        const quoteTimestamp = new Date(
          acceptedQuote?.providerTimestamp ?? acceptedQuote?.receivedTimestamp ?? evaluatedAt,
        );
        const breach = await this.dependencies.fundedBreachClaim.claim({
          riskBreachId: this.dependencies.createId(),
          tradingAccountId: currentAccount.id,
          lifecycleVersion: currentAccount.version,
          ruleSnapshotVersion: currentAccount.ruleSnapshotVersion,
          observedEquity: snapshot.equity,
          staticFloor: drawdown.currentFloor,
          ruleType: staticBreached ? "FUNDED_STATIC_MAX_LOSS" : "FUNDED_DAILY_LOSS",
          ...(dailyEnabled && daily !== null
            ? { dailyFloor: daily.dailyFloor, dailyReference: daily.dailyReference }
            : {}),
          previousEquity,
          evaluationTimestamp: evaluatedAt,
          quoteTimestamp,
        });
        const breachedAccount = hotState.updateAccountStatus(
          currentAccount.id,
          "BREACH_PROCESSING",
          currentAccount.version + 1n,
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
    }

    if (currentAccount.purpose === "COMPETITION" && currentAccount.status === "ACTIVE") {
      const rules = assertCompetitionRuleSnapshot(
        currentAccount.ruleSnapshot as CompetitionRuleSnapshot,
      );
      const daily = currentAccount.dailyRiskState;
      const drawdown = currentAccount.drawdownState;
      if (daily === null || drawdown === null || drawdown.drawdownType !== "STATIC") {
        throw new Error(`Competition risk state is unavailable for account ${currentAccount.id}`);
      }
      const decision = evaluateCompetitionRisk({
        startingBalance: currentAccount.startingBalance,
        brokerDayStartBalance: daily.dailyReference,
        equity: snapshot.equity,
        rule: rules.risk,
      });
      if (decision.breached) {
        if (this.dependencies.competitionRisk === undefined) {
          throw new Error("Competition risk persistence is unavailable");
        }
        const ruleType =
          decision.breachCode === "DAILY_LOSS"
            ? "COMPETITION_DAILY_LOSS"
            : "COMPETITION_MAXIMUM_DRAWDOWN";
        const quoteTimestamp = new Date(
          acceptedQuote?.providerTimestamp ?? acceptedQuote?.receivedTimestamp ?? evaluatedAt,
        );
        const breach = await this.dependencies.competitionRisk.claim({
          riskBreachId: this.dependencies.createId(),
          tradingAccountId: currentAccount.id,
          lifecycleVersion: currentAccount.version,
          ruleSnapshotVersion: currentAccount.ruleSnapshotVersion,
          ruleType,
          brokerTradingDay: daily.brokerTradingDay,
          observedBalance: currentAccount.balance,
          observedEquity: snapshot.equity,
          previousEquity,
          dailyReference: daily.dailyReference,
          dailyFloor: rules.risk.maxDailyLossPercent === null ? null : daily.dailyFloor,
          maximumDrawdownReference: currentAccount.startingBalance,
          maximumDrawdownFloor:
            rules.risk.maxDrawdownPercent === null ? null : drawdown.currentFloor,
          evaluationTimestamp: evaluatedAt,
          quoteTimestamp,
        });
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
    }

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
    const activeRule = this.#activeRule(currentAccount);
    if (minimumRuleVersion !== undefined && activeRule.ruleVersion < minimumRuleVersion) {
      throw new Error(
        `Published challenge rule ${minimumRuleVersion} is not active for account ${currentAccount.id}`,
      );
    }
    const drawdownReference =
      currentAccount.drawdownState.highestBalance ?? currentAccount.drawdownState.referenceBalance;
    if (drawdownReference === null) {
      throw new Error(
        `Challenge drawdown reference is unavailable for account ${currentAccount.id}`,
      );
    }
    const dailyFloor = riskFloor(
      currentAccount.dailyRiskState.dailyReference,
      activeRule.dailyLossPercent,
    );
    const trailingFloor = riskFloor(drawdownReference, activeRule.overallLossPercent);
    const evaluation = evaluateChallengeRisk({
      accountStatus: currentAccount.status,
      liveEquity: snapshot.equity,
      dailyFloor,
      trailingFloor,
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
      activeRule.ruleVersion,
      dailyFloor,
      trailingFloor,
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
    if (account.status !== "ACTIVE") return account;
    if (account.purpose === "COMPETITION") {
      const daily = account.dailyRiskState;
      if (daily === null) {
        throw new Error(`Competition daily-risk state is unavailable for account ${account.id}`);
      }
      const brokerTradingDay = this.dependencies.brokerCalendar.brokerTradingDay(instant);
      if (daily.brokerTradingDay === brokerTradingDay) return account;
      if (brokerTradingDay < daily.brokerTradingDay) {
        throw new Error(`Broker trading day moved backwards for account ${account.id}`);
      }
      if (this.dependencies.competitionRisk === undefined) {
        throw new Error("Competition risk persistence is unavailable");
      }
      const rules = assertCompetitionRuleSnapshot(account.ruleSnapshot as CompetitionRuleSnapshot);
      const state = await this.dependencies.competitionRisk.rollover({
        tradingAccountId: account.id,
        brokerTradingDay,
        referenceBalance: account.balance,
        referenceEquity: account.equitySnapshot,
        dailyLossPercent: rules.risk.maxDailyLossPercent ?? "100",
        ruleSnapshotVersion: account.ruleSnapshotVersion,
        capturedAt: instant,
      });
      const hotState = this.dependencies.runtime.hotState;
      if (hotState === null) throw new EngineRuntimeUnavailableError("Engine hot state is absent");
      return hotState.updateAccountDailyRiskState(account.id, state);
    }
    if (
      account.purpose === "FUNDED" &&
      (account.ruleSnapshot as Record<string, unknown>)["dailyLossPercent"] === "2.00000000"
    ) {
      const daily = account.dailyRiskState;
      if (daily === null) throw new Error("Funded daily risk state is unavailable");
      const brokerTradingDay = instant.toISOString().slice(0, 10);
      if (daily.brokerTradingDay === brokerTradingDay) return account;
      if (daily.brokerTradingDay > brokerTradingDay)
        throw new Error("Funded broker day moved backwards");
      const persistence = this.dependencies.fundedBreachClaim;
      if (persistence?.rollover === undefined)
        throw new Error("Funded daily rollover persistence is unavailable");
      const state = await persistence.rollover({
        tradingAccountId: account.id,
        brokerTradingDay,
        referenceBalance: account.balance,
        referenceEquity: account.equitySnapshot,
        ruleSnapshotVersion: account.ruleSnapshotVersion,
        capturedAt: new Date(`${brokerTradingDay}T00:00:00.000Z`),
      });
      const hotState = this.dependencies.runtime.hotState;
      if (hotState === null) throw new EngineRuntimeUnavailableError("Engine hot state is absent");
      return hotState.updateAccountDailyRiskState(account.id, state);
    }
    if (account.purpose !== "CHALLENGE") return account;
    const daily = account.dailyRiskState;
    if (daily === null) {
      throw new Error(`Challenge daily-risk state is unavailable for account ${account.id}`);
    }
    const brokerTradingDay = this.dependencies.brokerCalendar.brokerTradingDay(instant);
    if (daily.brokerTradingDay === brokerTradingDay) return account;
    if (brokerTradingDay < daily.brokerTradingDay) {
      throw new Error(`Broker trading day moved backwards for account ${account.id}`);
    }
    const activeRule = this.#activeRule(account);
    const result = await this.dependencies.dailyRollover.execute({
      tradingAccountId: account.id,
      newBrokerTradingDay: brokerTradingDay,
      dailyLossPercent: activeRule.dailyLossPercent,
      ruleSnapshotVersion: activeRule.ruleVersion,
      boundarySnapshot: {
        eodBalance: account.balance,
        eodEquity: account.equitySnapshot,
        boundaryTimestamp: new Date(`${brokerTradingDay}T00:00:00.000Z`),
      },
    });
    const hotState = this.dependencies.runtime.hotState;
    if (hotState === null) throw new EngineRuntimeUnavailableError("Engine hot state is absent");
    hotState.updateAccountDailyRiskState(account.id, {
      brokerTradingDay: result.state.brokerTradingDay,
      referenceBalance: result.state.referenceBalance,
      referenceEquity: result.state.referenceEquity,
      dailyReference: result.state.dailyReference,
      dailyFloor: result.state.dailyFloor,
      ruleSnapshotVersion: result.state.ruleSnapshotVersion,
    });
    return hotState.updateAccountDrawdownState(account.id, {
      drawdownType: "TRAILING_BALANCE",
      highestBalance: result.drawdown.highestBalance,
      referenceBalance: null,
      currentFloor: result.drawdown.currentFloor,
      rulePercent: result.drawdown.rulePercent,
      version: result.drawdown.version,
    });
  }

  #activeRule(account: HydratedTradingAccount) {
    const snapshot = account.ruleSnapshot;
    if (typeof snapshot !== "object" || snapshot === null || Array.isArray(snapshot)) {
      throw new Error(`Challenge rule snapshot is unavailable for account ${account.id}`);
    }
    const values = snapshot as Record<string, unknown>;
    const daily =
      values["dailyLossPercent"] ??
      (account.dailyRiskState === null
        ? undefined
        : decimalFromString("100")
            .minus(
              decimalFromString(account.dailyRiskState.dailyFloor)
                .dividedBy(account.dailyRiskState.dailyReference)
                .times(100),
            )
            .toString());
    const overall =
      values["overallLossPercent"] ??
      values["maxDrawdownPercent"] ??
      account.drawdownState?.rulePercent;
    if (typeof daily !== "string" || typeof overall !== "string") {
      throw new Error(`Challenge risk percentages are unavailable for account ${account.id}`);
    }
    decimalFromString(daily);
    decimalFromString(overall);
    return {
      ruleVersion: account.ruleSnapshotVersion,
      dailyLossPercent: daily,
      overallLossPercent: overall,
    };
  }

  async #claim(
    account: HydratedTradingAccount,
    previousEquity: string,
    snapshot: LiveAccountRiskSnapshot,
    evaluation: ChallengeBreachEvaluation,
    acceptedQuote: AcceptedQuote | null,
    detectedAt: Date,
    activeRuleVersion: number,
    dailyFloor: string,
    trailingFloor: string,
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
      acceptedQuote?.providerTimestamp ?? acceptedQuote?.receivedTimestamp ?? detectedAt,
    ).toISOString();
    const result = await this.dependencies.breachClaim.execute({
      riskBreachId: this.dependencies.createId(),
      tradingAccountId: account.id,
      lifecycleVersion: account.version,
      evaluation,
      evidence: {
        triggeredRuleIds: evaluation.triggeredRuleIds,
        ruleSnapshotVersion: activeRuleVersion,
        brokerTradingDay: daily.brokerTradingDay,
        observedBalance: account.balance,
        observedEquity: snapshot.equity,
        daily: {
          dailyReference: daily.dailyReference,
          dailyFloor,
        },
        drawdown: {
          highestBalance: drawdownReference,
          trailingFloor,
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
