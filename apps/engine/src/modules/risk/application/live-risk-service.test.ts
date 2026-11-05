import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { TradableQuoteUnavailableError } from "../../market-data/application/engine-market-data.js";
import type { AcceptedQuote } from "../../market-data/domain/index.js";
import { AccountCommandSerializer } from "../../runtime/application/index.js";
import { EngineRuntimeUnavailableError } from "../../runtime/application/index.js";
import { createHydratedAccountFixture } from "../../runtime/domain/engine-hot-state.fixture.js";
import { EngineHotState, type HydratedTradingAccount } from "../../runtime/domain/index.js";
import { dailyReference, riskFloor } from "../domain/index.js";
import type {
  ApplyChallengeDailyRolloverInput,
  AppendDailyRiskStateResult,
  ChallengeTerminalBreachRecord,
  ClaimChallengeTerminalBreachInput,
  ClaimChallengeTerminalBreachResult,
  LiveRiskRuntimePort,
  FundedStaticBreachPort,
  EquityTargetWitnessPort,
  AccountRiskHoldPort,
  PendingLateClaim,
  RiskBreachCandidate,
} from "./ports.js";
import {
  DailyRiskRecoveryRequiredError,
  LiveRiskService,
  RiskEvidencePersistenceError,
} from "./live-risk-service.js";
import { InMemoryRiskObligations } from "./risk-obligation.fixture.js";
import type { BreachLatencySample } from "./breach-latency.js";

const NOW = new Date("2026-09-07T12:00:00.000Z");

function quote(symbol: string, bid: string, ask = bid): AcceptedQuote {
  return Object.freeze({
    symbol,
    bid,
    ask,
    providerTimestamp: NOW.toISOString(),
    receivedTimestamp: NOW.toISOString(),
    providerId: "authoritative-feed",
    feedInstanceId: "feed-1",
    rawSymbol: symbol,
    normalizedSequence: 1n,
    qualityFlags: Object.freeze([]),
  });
}

/** Mirrors `EngineMarketData` quote authority: only an OPEN, safe-spread current quote prices risk. */
function quoteAuthority(currentQuotes: ReadonlyMap<string, AcceptedQuote>) {
  const executable = (value: AcceptedQuote): AcceptedQuote => {
    if (value.marketState !== undefined && value.marketState !== "OPEN")
      throw new TradableQuoteUnavailableError(value.symbol, "MARKET_CLOSED");
    if (value.qualityFlags.includes("ABNORMAL_SPREAD"))
      throw new TradableQuoteUnavailableError(value.symbol, "UNSAFE_SPREAD");
    return value;
  };
  return {
    requireTradableQuote: (symbol: string) => {
      const value = currentQuotes.get(symbol);
      if (value === undefined)
        throw new TradableQuoteUnavailableError(symbol, "CURRENT_FEED_QUOTE_MISSING");
      return executable(value);
    },
    requireTradableAcceptedQuote: executable,
  };
}

function account(id: string, symbol = "EURUSD"): HydratedTradingAccount {
  const base = createHydratedAccountFixture(id, NOW.toISOString().slice(0, 10));
  return {
    ...base,
    positions: [{ ...base.positions[0]!, symbol }],
  };
}

class SerializedRuntimeStub implements LiveRiskRuntimePort {
  readonly #serializer = new AccountCommandSerializer();
  active = 0;
  maximumActive = 0;
  delayMilliseconds = 0;
  available = true;

  constructor(readonly hotState: EngineHotState) {}

  executeAcceptedTickAccountCommand<Result>(
    _capability: unknown,
    accountId: string,
    operation: (account: HydratedTradingAccount) => Promise<Result>,
  ): Promise<Result> {
    if (!this.available) {
      return Promise.reject(new EngineRuntimeUnavailableError("temporarily unavailable"));
    }
    return this.#serializer.run(accountId, async () => {
      this.active += 1;
      this.maximumActive = Math.max(this.maximumActive, this.active);
      try {
        if (this.delayMilliseconds > 0) {
          await new Promise((resolve) => setTimeout(resolve, this.delayMilliseconds));
        }
        return await operation(this.hotState.requireAccount(accountId));
      } finally {
        this.active -= 1;
      }
    });
  }

  executeAccountCommand<Result>(
    accountId: string,
    operation: (account: HydratedTradingAccount) => Promise<Result>,
  ): Promise<Result> {
    return this.#serializer.run(accountId, () =>
      operation(this.hotState.requireAccount(accountId)),
    );
  }

  executeRiskClaimAccountCommand<Result>(
    accountId: string,
    operation: (account: HydratedTradingAccount) => Promise<Result>,
  ): Promise<Result> {
    if (!this.available) {
      return Promise.reject(new EngineRuntimeUnavailableError("temporarily unavailable"));
    }
    return this.#serializer.run(accountId, () =>
      operation(this.hotState.requireAccount(accountId)),
    );
  }

  executeRiskObservationAccountCommand<Result>(
    accountId: string,
    operation: (account: HydratedTradingAccount) => Promise<Result>,
  ): Promise<Result> {
    return this.#serializer.run(accountId, () =>
      operation(this.hotState.requireAccount(accountId)),
    );
  }
}

class BreachClaimStub {
  readonly inputs: ClaimChallengeTerminalBreachInput[] = [];
  failure: Error | undefined;
  delayMilliseconds = 0;

  async execute(
    input: ClaimChallengeTerminalBreachInput,
  ): Promise<ClaimChallengeTerminalBreachResult> {
    this.inputs.push(input);
    if (this.delayMilliseconds > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.delayMilliseconds));
    }
    if (this.failure !== undefined) throw this.failure;
    const breach: ChallengeTerminalBreachRecord = {
      riskBreachId: input.riskBreachId,
      tradingAccountId: input.tradingAccountId,
      lifecycleVersion: input.lifecycleVersion,
      breachKey: `${input.tradingAccountId}:${input.lifecycleVersion}:CHALLENGE_TERMINAL_RISK`,
      ruleType: input.evaluation.type,
      status: "CLAIMED",
      evidence: input.evidence,
      detectedAt: input.detectedAt,
      finalizedAt: null,
    };
    return { breach, claimed: true };
  }
}

class DailyRolloverStub {
  readonly inputs: ApplyChallengeDailyRolloverInput[] = [];
  failure: Error | undefined;
  delayMilliseconds = 0;

  async execute(input: ApplyChallengeDailyRolloverInput): Promise<AppendDailyRiskStateResult> {
    this.inputs.push(input);
    if (this.delayMilliseconds > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.delayMilliseconds));
    }
    if (this.failure !== undefined) throw this.failure;
    const boundary = input.boundarySnapshot;
    if (boundary === null) throw new Error("missing boundary");
    const reference = dailyReference(boundary.eodBalance);
    const dailyFloor = riskFloor(reference, input.dailyLossPercent);
    return {
      replayed: false,
      drawdown: {
        tradingAccountId: input.tradingAccountId,
        highestBalance: boundary.eodBalance,
        currentFloor: riskFloor(boundary.eodBalance, "4"),
        rulePercent: "4",
        updatedAt: boundary.boundaryTimestamp,
        version: 1n,
      },
      state: {
        id: `daily-${input.tradingAccountId}-${input.newBrokerTradingDay}`,
        tradingAccountId: input.tradingAccountId,
        brokerTradingDay: input.newBrokerTradingDay,
        referenceBalance: boundary.eodBalance,
        referenceEquity: boundary.eodEquity,
        dailyReference: reference,
        dailyFloor,
        referenceSource: "EOD_MAX",
        capturedAt: boundary.boundaryTimestamp,
        ruleSnapshotVersion: input.ruleSnapshotVersion,
      },
    };
  }
}

function harness(
  accounts: readonly HydratedTradingAccount[],
  concurrency = 4,
  maximumPendingRiskObligations?: number,
  fundedBreachClaim?: FundedStaticBreachPort,
  extraDependencies: Partial<ConstructorParameters<typeof LiveRiskService>[0]> = {},
) {
  const hotState = new EngineHotState({ accounts, hydratedAt: NOW });
  const runtime = new SerializedRuntimeStub(hotState);
  const breachClaim = new BreachClaimStub();
  const dailyRollover = new DailyRolloverStub();
  const obligations = new InMemoryRiskObligations();
  const diagnostics: Readonly<Record<string, string>>[] = [];
  const brokerCalendar = { currentDay: "2026-09-02" };
  const currentQuotes = new Map<string, AcceptedQuote>([
    ["EURUSD", quote("EURUSD", "1.1", "1.1001")],
    ["EURGBP", quote("EURGBP", "1.1", "1.1001")],
    ["GBPUSD", quote("GBPUSD", "1.25", "1.26")],
  ]);
  const service = new LiveRiskService({
    runtime,
    breachClaim,
    ...(fundedBreachClaim === undefined ? {} : { fundedBreachClaim }),
    dailyRollover,
    brokerCalendar: { brokerTradingDay: () => brokerCalendar.currentDay },
    concurrency,
    obligations,
    onDiagnostic: (event) => diagnostics.push(event),
    ...(maximumPendingRiskObligations === undefined ? {} : { maximumPendingRiskObligations }),
    clock: { now: () => new Date(NOW) },
    createId: randomUUID,
    marketData: quoteAuthority(currentQuotes),
    ...extraDependencies,
  });
  return {
    breachClaim,
    brokerCalendar,
    currentQuotes,
    dailyRollover,
    diagnostics,
    hotState,
    obligations,
    runtime,
    service,
  };
}

describe("LiveRiskService", () => {
  it("updates authoritative hot values in memory and performs no durable write without breach", async () => {
    const test = harness([account("account-1")]);
    const result = await test.service.onAcceptedTick(quote("EURUSD", "1.11", "1.12"), {});

    expect(result).toMatchObject({ affectedAccounts: 1, evaluatedAccounts: 1 });
    expect(result.updates[0]).toMatchObject({
      accountId: "account-1",
      status: "ACTIVE",
      balance: "100100",
      riskAsOf: "2026-09-07T12:00:00.000Z",
      snapshot: {
        floatingPnl: "1000",
        equity: "101100",
        usedMargin: "1000",
        freeMargin: "100100",
      },
    });
    expect(test.hotState.requireAccount("account-1")).toMatchObject({
      floatingPnlSnapshot: "1000",
      equitySnapshot: "101100",
      usedMarginSnapshot: "1000",
      freeMarginSnapshot: "100100",
      riskAvailability: "AVAILABLE",
      riskAsOf: "2026-09-07T12:00:00.000Z",
    });
    expect(test.breachClaim.inputs).toEqual([]);
  });

  it("installs a published rule in hot state before reevaluating without a tick-path rule query", async () => {
    const test = harness([account("account-1")]);
    test.currentQuotes.set("EURUSD", quote("EURUSD", "1.0495", "1.05"));

    const result = await test.service.reevaluateAccountForPublishedRule("account-1", {
      ruleVersion: 2,
      dailyLossPercent: "4",
      overallLossPercent: "10",
    });

    expect(result.status).toBe("BREACH_PROCESSING");
    expect(test.hotState.requireAccount("account-1")).toMatchObject({
      ruleSnapshotVersion: 2,
      ruleSnapshot: {
        ruleVersion: 2,
        dailyLossPercent: "4",
        overallLossPercent: "10",
      },
    });
    expect(test.breachClaim.inputs[0]?.evidence).toMatchObject({
      ruleSnapshotVersion: 2,
      daily: { dailyFloor: "96000" },
    });
  });

  it("durably claims the first terminal breach once and then reconciles hot status", async () => {
    const test = harness([account("account-1")]);
    test.breachClaim.delayMilliseconds = 5;
    const breached = quote("EURUSD", "1.04", "1.041");

    const [first, second] = await Promise.all([
      test.service.onAcceptedTick(breached, {}),
      test.service.onAcceptedTick({ ...breached, normalizedSequence: 2n }, {}),
    ]);

    expect(test.breachClaim.inputs).toHaveLength(1);
    expect(test.breachClaim.inputs[0]).toMatchObject({
      tradingAccountId: "account-1",
      lifecycleVersion: 2n,
      evidence: {
        observedBalance: "100100",
        observedEquity: "94100",
        previousEquity: "100125",
        brokerTradingDay: "2026-09-07",
      },
    });
    expect(test.hotState.requireAccount("account-1")).toMatchObject({
      status: "BREACH_PROCESSING",
      version: 3n,
    });
    expect([...first.updates, ...second.updates].filter((update) => update.breach)).toHaveLength(1);
  });

  it("does not falsely change hot status when the durable claim fails", async () => {
    const test = harness([account("account-1")]);
    test.breachClaim.failure = new Error("database unavailable");

    await expect(test.service.onAcceptedTick(quote("EURUSD", "1.04", "1.041"), {})).rejects.toThrow(
      "database unavailable",
    );
    expect(test.hotState.requireAccount("account-1")).toMatchObject({
      status: "ACTIVE",
      version: 2n,
      equitySnapshot: "94100",
    });
  });

  it("uses the conversion dependency once per account and never scans unrelated accounts", async () => {
    const eurGbp = account("account-1", "EURGBP");
    const unrelated = account("account-2", "EURUSD");
    const test = harness([eurGbp, unrelated]);
    const result = await test.service.onAcceptedTick(quote("GBPUSD", "1.25", "1.26"), {});

    expect(result).toMatchObject({ affectedAccounts: 1, evaluatedAccounts: 1 });
    expect(result.updates.map((update) => update.accountId)).toEqual(["account-1"]);
    expect(test.hotState.requireAccount("account-2").equitySnapshot).toBe("100125");
  });

  it("contains a missing conversion quote to its account without fabricating equity", async () => {
    const test = harness([account("account-1", "EURGBP"), account("account-2", "EURUSD")]);
    test.currentQuotes.delete("GBPUSD");

    await expect(
      test.service.onAcceptedTick(quote("EURGBP", "1.1", "1.1001"), {}),
    ).resolves.toMatchObject({ affectedAccounts: 1, evaluatedAccounts: 0, updates: [] });
    expect(test.hotState.requireAccount("account-1")).toMatchObject({
      equitySnapshot: "100125",
      riskAvailability: "UNAVAILABLE",
      riskAsOf: "2026-09-07T12:00:00.000Z",
    });
    expect(test.service.newExposureRestriction("account-1")).toBe("ACCOUNT_RISK_UNAVAILABLE");
    expect(test.service.newExposureRestriction("account-2")).toBeNull();
    // The unrelated account keeps receiving complete evaluations.
    await expect(
      test.service.onAcceptedTick(quote("EURUSD", "1.11", "1.12"), {}),
    ).resolves.toMatchObject({ evaluatedAccounts: 1 });

    test.currentQuotes.set("GBPUSD", quote("GBPUSD", "1.25", "1.26"));
    await expect(
      test.service.onAcceptedTick(quote("GBPUSD", "1.25", "1.26"), {}),
    ).resolves.toMatchObject({ evaluatedAccounts: 1 });
    expect(test.hotState.requireAccount("account-1").riskAvailability).toBe("AVAILABLE");
    expect(test.service.newExposureRestriction("account-1")).toBeNull();
    expect(test.breachClaim.inputs).toEqual([]);
  });

  it("bounds account fanout concurrency without dropping affected accounts", async () => {
    const accounts = Array.from({ length: 12 }, (_, index) => account(`account-${index + 1}`));
    const test = harness(accounts, 3);
    test.runtime.delayMilliseconds = 2;
    const result = await test.service.onAcceptedTick(quote("EURUSD", "1.1", "1.1001"), {});

    expect(result).toMatchObject({ affectedAccounts: 12, evaluatedAccounts: 12 });
    expect(test.runtime.maximumActive).toBeLessThanOrEqual(3);
  });

  it("suspends risk evaluation for an accepted quote with an unsafe spread", async () => {
    const test = harness([account("account-1")]);
    const unsafe = {
      ...quote("EURUSD", "1", "1.2"),
      qualityFlags: ["ABNORMAL_SPREAD" as const],
    };

    await expect(test.service.onAcceptedTick(unsafe, {})).resolves.toMatchObject({
      affectedAccounts: 1,
      evaluatedAccounts: 0,
    });
    expect(test.hotState.requireAccount("account-1").equitySnapshot).toBe("100125");
    expect(test.breachClaim.inputs).toEqual([]);
  });

  it("retains a complete transient breach while unavailable and claims it once after recovery", async () => {
    const test = harness([account("account-1")]);
    test.runtime.available = false;

    await expect(
      test.service.onAcceptedTick(quote("EURUSD", "1.04", "1.041"), {}),
    ).resolves.toMatchObject({ affectedAccounts: 1, evaluatedAccounts: 0 });
    expect(test.service.pendingRiskObligationCount).toBe(1);
    expect(test.service.pendingBreachClaim("account-1")).toBe(true);
    expect(test.breachClaim.inputs).toEqual([]);
    expect(test.obligations.statuses()).toEqual(["IN_PROGRESS"]);
    expect([...test.obligations.records.values()][0]?.candidate).toMatchObject({
      key: "account-1:2",
      accountVersion: "2",
      unavailableReason: "RUNTIME_NOT_READY",
      snapshot: { equity: "94100" },
      quotes: [{ symbol: "EURUSD", bid: "1.04", feedInstanceId: "feed-1" }],
    });
    // Observation never mutates hot state.
    expect(test.hotState.requireAccount("account-1").equitySnapshot).toBe("100125");

    test.runtime.available = true;
    // The healthy recovery quote cannot erase the earlier complete adverse observation.
    const recovered = await test.service.onAcceptedTick(quote("EURUSD", "1.1", "1.101"), {});

    expect(recovered).toMatchObject({ affectedAccounts: 1, evaluatedAccounts: 1 });
    expect(recovered.updates[0]?.breach).toBeDefined();
    expect(test.breachClaim.inputs).toHaveLength(1);
    expect(test.breachClaim.inputs[0]).toMatchObject({
      lifecycleVersion: 2n,
      evidence: { observedEquity: "94100", previousEquity: "100125" },
    });
    expect(test.service.pendingRiskObligationCount).toBe(0);
    expect(test.obligations.statuses()).toEqual(["COMPLETED"]);
    expect(test.hotState.requireAccount("account-1").status).toBe("BREACH_PROCESSING");
  });

  it("keeps unavailable risk work bounded per account and contains capacity without throwing", async () => {
    const test = harness([account("account-1"), account("account-2")], 2, 1);
    test.runtime.available = false;

    for (let tick = 0; tick < 50; tick += 1) {
      await expect(
        test.service.onAcceptedTick(
          {
            ...quote("EURUSD", tick % 2 ? "1.1" : "1.04", "1.101"),
            normalizedSequence: BigInt(tick),
          },
          {},
        ),
      ).resolves.toMatchObject({ affectedAccounts: 2, evaluatedAccounts: 0 });
    }
    // One candidate per account epoch, regardless of 50 ticks.
    expect(test.service.pendingRiskObligationCount).toBe(2);
    expect(test.obligations.captures).toHaveLength(2);
    expect(test.service.statistics()).toMatchObject({
      pendingBreachClaims: 2,
      capacityPressure: true,
      // Later ticks attempt the claim (refused while unavailable); nothing is re-queued.
      observations: 2,
    });
    expect(test.diagnostics).toContainEqual({
      event: "RISK_OBLIGATION_CAPACITY_PRESSURE",
      pending: "2",
      maximum: "1",
    });
    expect(test.service.newExposureRestriction("account-3")).toBe("ACCOUNT_RISK_UNAVAILABLE");
  });

  it("[broker-day fix] performs no rollover persistence call while the broker trading day already matches", async () => {
    const test = harness([account("account-1")]);

    await test.service.onAcceptedTick(quote("EURUSD", "1.11", "1.12"), {});
    await test.service.onAcceptedTick(
      { ...quote("EURUSD", "1.12", "1.13"), normalizedSequence: 2n },
      {},
    );

    expect(test.dailyRollover.inputs).toEqual([]);
  });

  it.each([
    ["normal midnight", "2026-09-08T00:00:00.000Z"],
    ["four-hour delayed restart", "2026-09-08T04:00:00.000Z"],
    ["48-hour downtime", "2026-09-09T12:00:00.000Z"],
    ["weekend restart", "2026-09-14T04:00:00.000Z"],
  ])(
    "blocks %s without fabricating any boundary or skipping missing days",
    async (_name, instant) => {
      const test = harness([account("account-1")]);
      const before = test.hotState.requireAccount("account-1");
      await expect(test.service.rollAllAccountsAtBoundary(new Date(instant))).rejects.toMatchObject(
        {
          code: "MISSING_AUTHORITATIVE_BOUNDARY_EVIDENCE",
          diagnostic: {
            code: "DAILY_RISK_RECOVERY_REQUIRED",
            tradingAccountId: "account-1",
            latestTradingDay: "2026-09-07",
            requiredTradingDay: instant.slice(0, 10),
          },
        },
      );
      expect(test.dailyRollover.inputs).toEqual([]);
      expect(test.breachClaim.inputs).toEqual([]);
      expect(test.hotState.requireAccount("account-1")).toBe(before);
    },
  );

  it.each(["90000", "100000"])(
    "never evaluates a stale daily floor %s against later equity",
    async (dailyFloor) => {
      const base = account("account-1");
      const test = harness([
        {
          ...base,
          dailyRiskState: { ...base.dailyRiskState!, brokerTradingDay: "2026-09-06", dailyFloor },
        },
      ]);
      const before = test.hotState.requireAccount("account-1");
      await expect(
        test.service.onAcceptedTick(quote("EURUSD", "1.039", "1.04"), {}),
      ).rejects.toBeInstanceOf(DailyRiskRecoveryRequiredError);
      expect(test.dailyRollover.inputs).toEqual([]);
      expect(test.breachClaim.inputs).toEqual([]);
      expect(test.hotState.requireAccount("account-1")).toBe(before);
    },
  );

  it("serializes concurrent ticks without writing an unverified rollover", async () => {
    const base = account("account-1", "EURGBP");
    const test = harness([
      {
        ...base,
        dailyRiskState: { ...base.dailyRiskState!, brokerTradingDay: "2026-09-06" },
      },
    ]);
    const results = await Promise.allSettled([
      test.service.onAcceptedTick(quote("EURGBP", "1.1", "1.1001"), {}),
      test.service.onAcceptedTick(
        { ...quote("GBPUSD", "1.25", "1.26"), normalizedSequence: 2n },
        {},
      ),
    ]);
    expect(
      results.every(
        (result) =>
          result.status === "rejected" && result.reason instanceof DailyRiskRecoveryRequiredError,
      ),
    ).toBe(true);
    expect(test.runtime.maximumActive).toBe(1);
    expect(test.dailyRollover.inputs).toEqual([]);
    expect(test.hotState.requireAccount("account-1").dailyRiskState?.brokerTradingDay).toBe(
      "2026-09-06",
    );
  });

  it("permits a same-day settlement check but blocks a post-midnight check before persistence", async () => {
    const test = harness([account("account-1")]);
    const current = test.hotState.requireAccount("account-1");
    await expect(
      test.service.ensureDailyRiskForSettlement(current, new Date("2026-09-07T23:59:59.999Z")),
    ).resolves.toBe(current);
    await expect(
      test.service.ensureDailyRiskForSettlement(current, new Date("2026-09-08T00:00:00.000Z")),
    ).rejects.toBeInstanceOf(DailyRiskRecoveryRequiredError);
    expect(test.dailyRollover.inputs).toEqual([]);
  });

  it.each(["99000.00000001", "110000.12345678"])(
    "does not backdate later settled or adjusted balance %s",
    async (balance) => {
      const base = account("account-1");
      const test = harness([
        {
          ...base,
          balance,
          dailyRiskState: { ...base.dailyRiskState!, brokerTradingDay: "2026-09-06" },
        },
      ]);
      const before = test.hotState.requireAccount("account-1");
      await expect(test.service.evaluateSettledAccount("account-1", null)).rejects.toBeInstanceOf(
        DailyRiskRecoveryRequiredError,
      );
      expect(test.dailyRollover.inputs).toEqual([]);
      expect(test.hotState.requireAccount("account-1")).toBe(before);
      expect(test.hotState.requireAccount("account-1").drawdownState).toEqual(base.drawdownState);
    },
  );

  it("blocks a silent flat account and duplicate attempts without creating state", async () => {
    const base = account("account-1");
    const test = harness([{ ...base, positions: [], pendingOrders: [] }]);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await expect(
        test.service.rollAllAccountsAtBoundary(new Date("2026-09-10T00:00:00Z")),
      ).rejects.toBeInstanceOf(DailyRiskRecoveryRequiredError);
    }
    expect(test.dailyRollover.inputs).toEqual([]);
    expect(test.hotState.requireAccount("account-1").dailyRiskState?.brokerTradingDay).toBe(
      "2026-09-07",
    );
  });

  it.each([null, "2026-09-08"])("rejects missing or future risk day %s", async (day) => {
    const base = account("account-1");
    const test = harness([
      {
        ...base,
        dailyRiskState: day === null ? null : { ...base.dailyRiskState!, brokerTradingDay: day },
      },
    ]);
    await expect(test.service.onAcceptedTick(quote("EURUSD", "1.1"), {})).rejects.toMatchObject({
      code: "MISSING_AUTHORITATIVE_BOUNDARY_EVIDENCE",
    });
    expect(test.dailyRollover.inputs).toEqual([]);
    expect(test.breachClaim.inputs).toEqual([]);
  });

  describe("one-step funded tick risk", () => {
    function fundedAccount(dailyFloor = "107800") {
      const base = account("funded-1");
      return {
        ...base,
        purpose: "FUNDED" as const,
        balance: "110000",
        version: 0n,
        ruleSnapshot: { dailyLossPercent: "2.00000000", dailyReferenceMode: "EOD_CLOSED_BALANCE" },
        dailyRiskState: {
          ...base.dailyRiskState!,
          brokerTradingDay: "2026-09-07",
          dailyReference: "110000",
          dailyFloor,
        },
        drawdownState: {
          ...base.drawdownState!,
          drawdownType: "STATIC" as const,
          currentFloor: "98000",
          referenceBalance: "100000",
          rulePercent: "2",
        },
      };
    }
    function port() {
      const claim = vi.fn<FundedStaticBreachPort["claim"]>().mockImplementation((input) =>
        Promise.resolve({
          ...input,
          ruleType: input.ruleType ?? "FUNDED_STATIC_MAX_LOSS",
          breachKey: "funded-1:FUNDED_TERMINAL_RISK",
          status: "PROCESSING",
          finalizedAt: null,
          detectedAt: input.evaluationTimestamp,
          evidence: {
            ruleSnapshotVersion: input.ruleSnapshotVersion,
            observedEquity: input.observedEquity,
            staticFloor: input.staticFloor,
            previousEquity: input.previousEquity,
            evaluationTimestamp: input.evaluationTimestamp.toISOString(),
            quoteTimestamp: input.quoteTimestamp.toISOString(),
          },
        }),
      );
      return { claim };
    }
    it.each([
      ["0.9800000000001", false],
      ["0.98", true],
      ["0.9799999999999", true],
    ] as const)(
      "checks permanent static floor inclusively on accepted bid %s",
      async (bid, breached) => {
        const persistence = port();
        const base = fundedAccount();
        const test = harness([{ ...base, balance: "110000" }], 4, undefined, persistence);
        const result = await test.service.onAcceptedTick(quote("EURUSD", bid), {});
        expect(persistence.claim).toHaveBeenCalledTimes(breached ? 1 : 0);
        expect(result.updates[0]?.status).toBe(breached ? "BREACH_PROCESSING" : "ACTIVE");
        if (breached)
          expect(persistence.claim.mock.calls[0]?.[0]).toMatchObject({
            ruleType: "FUNDED_STATIC_MAX_LOSS",
            staticFloor: "98000",
          });
        expect(test.hotState.requireAccount("funded-1").drawdownState?.currentFloor).toBe("98000");
      },
    );
    it.each(["2026-09-06", "2026-09-07", "2026-09-08", null])(
      "ignores historical daily floor and day %s above the permanent static floor",
      async (day) => {
        const persistence = port();
        const base = fundedAccount("109999");
        const test = harness(
          [
            {
              ...base,
              dailyRiskState:
                day === null ? null : { ...base.dailyRiskState, brokerTradingDay: day },
            },
          ],
          4,
          undefined,
          persistence,
        );
        const result = await test.service.onAcceptedTick(quote("EURUSD", "1.078"), {});
        expect(result.updates[0]?.status).toBe("ACTIVE");
        expect(persistence.claim).not.toHaveBeenCalled();
        expect(test.dailyRollover.inputs).toEqual([]);
        expect(test.hotState.requireAccount("funded-1").drawdownState).toMatchObject({
          referenceBalance: "100000",
          currentFloor: "98000",
        });
      },
    );
    it("enforces static breach without funded daily state or a daily snapshot setting", async () => {
      const persistence = port();
      const base = fundedAccount();
      const test = harness(
        [
          {
            ...base,
            ruleSnapshot: { staticDrawdownPct: "2.00000000" },
            dailyRiskState: null,
          },
        ],
        4,
        undefined,
        persistence,
      );
      const result = await test.service.onAcceptedTick(quote("EURUSD", "0.98"), {});
      expect(result.updates[0]?.status).toBe("BREACH_PROCESSING");
      expect(persistence.claim).toHaveBeenCalledTimes(1);
      expect(test.dailyRollover.inputs).toEqual([]);
    });
    it("fails closed when mutable floor has moved away from original principal", async () => {
      const persistence = port();
      const base = fundedAccount();
      const test = harness(
        [
          {
            ...base,
            drawdownState: { ...base.drawdownState, currentFloor: "107800" },
          },
        ],
        4,
        undefined,
        persistence,
      );
      await expect(test.service.onAcceptedTick(quote("EURUSD", "1.078"), {})).rejects.toThrow(
        "Funded immutable static floor is inconsistent",
      );
      expect(persistence.claim).not.toHaveBeenCalled();
    });
  });
});

describe("LiveRiskService epoch-bound breach obligations (PV-BUG-003)", () => {
  const ADVERSE = quote("EURUSD", "1.04", "1.041");
  const HEALTHY = quote("EURUSD", "1.1", "1.101");

  it("supersedes a candidate whose account version changed before the claim", async () => {
    const test = harness([account("account-1")]);
    test.runtime.available = false;
    await test.service.onAcceptedTick(ADVERSE, {});
    // A durable settlement reconciled into hot state changes the account epoch.
    test.hotState.updateAccountSettledBalance("account-1", "100200", "200");

    test.runtime.available = true;
    const result = await test.service.onAcceptedTick(HEALTHY, {});

    expect(test.breachClaim.inputs).toEqual([]);
    expect(result.updates[0]?.breach).toBeUndefined();
    expect(test.obligations.statuses()).toEqual(["FAILED_FINAL"]);
    expect(test.service.pendingBreachClaim("account-1")).toBe(false);
    expect(test.service.newExposureRestriction("account-1")).toBe("ACCOUNT_RISK_UNAVAILABLE");
    expect(test.diagnostics).toContainEqual({
      event: "RISK_BREACH_CANDIDATE_SUPERSEDED",
      tradingAccountId: "account-1",
      candidateKey: "account-1:2",
    });
    expect(test.hotState.requireAccount("account-1").status).toBe("ACTIVE");
  });

  it("supersedes a candidate when the position set changed at the same account version", async () => {
    const test = harness([account("account-1")]);
    test.runtime.available = false;
    await test.service.onAcceptedTick(ADVERSE, {});
    const position = test.hotState.requireAccount("account-1").positions[0]!;
    test.hotState.updatePosition({ ...position, openVolume: "0.5", version: 1n });

    test.runtime.available = true;
    await test.service.onAcceptedTick(HEALTHY, {});

    expect(test.breachClaim.inputs).toEqual([]);
    expect(test.obligations.statuses()).toEqual(["FAILED_FINAL"]);
  });

  it("never judges a new broker day's quote against the previous day's floor", async () => {
    const base = account("account-1");
    const test = harness([
      { ...base, dailyRiskState: { ...base.dailyRiskState!, brokerTradingDay: "2026-09-06" } },
    ]);
    test.runtime.available = false;

    await test.service.onAcceptedTick(ADVERSE, {});

    expect(test.service.pendingRiskObligationCount).toBe(0);
    expect(test.obligations.captures).toEqual([]);
  });

  it("records no numeric candidate when a dependency quote is missing during observation", async () => {
    const test = harness([account("account-1", "EURGBP")]);
    test.currentQuotes.delete("GBPUSD");
    test.runtime.available = false;

    await test.service.onAcceptedTick(quote("EURGBP", "0.5", "0.5001"), {});

    expect(test.obligations.captures).toEqual([]);
    expect(test.service.newExposureRestriction("account-1")).toBe("ACCOUNT_RISK_UNAVAILABLE");
    expect(test.hotState.requireAccount("account-1").riskAvailability).toBe("UNAVAILABLE");
  });

  it("restores a durable candidate after restart and claims it exactly once", async () => {
    const first = harness([account("account-1")]);
    first.runtime.available = false;
    await first.service.onAcceptedTick(ADVERSE, {});
    expect(first.obligations.statuses()).toEqual(["IN_PROGRESS"]);

    const restarted = new LiveRiskService({
      runtime: first.runtime,
      breachClaim: first.breachClaim,
      dailyRollover: first.dailyRollover,
      brokerCalendar: { brokerTradingDay: () => "2026-09-07" },
      clock: { now: () => new Date(NOW) },
      createId: randomUUID,
      obligations: first.obligations,
      marketData: quoteAuthority(first.currentQuotes),
    });
    await restarted.load();
    expect(restarted.pendingBreachClaim("account-1")).toBe(true);
    expect(restarted.newExposureRestriction("account-1")).toBe("RISK_OBLIGATION_PENDING");

    first.runtime.available = true;
    await expect(
      Promise.all([restarted.drainObligations(), restarted.drainObligations()]),
    ).resolves.toEqual(expect.arrayContaining([1]));
    expect(first.breachClaim.inputs).toHaveLength(1);
    expect(first.obligations.statuses()).toEqual(["COMPLETED"]);
    expect(first.hotState.requireAccount("account-1").status).toBe("BREACH_PROCESSING");
  });

  it("fails the tick closed when evidence cannot be secured and never claims it unsecured", async () => {
    const test = harness([account("account-1")]);
    test.obligations.captureFailure = new Error("database unavailable");
    test.runtime.available = false;
    await expect(test.service.onAcceptedTick(ADVERSE, {})).rejects.toBeInstanceOf(
      RiskEvidencePersistenceError,
    );
    expect(test.service.statistics()).toMatchObject({
      pendingBreachClaims: 1,
      unpersistedBreachClaims: 1,
    });
    expect(test.service.newExposureRestriction("account-1")).toBe("RISK_OBLIGATION_PENDING");

    // A favorable tick can neither erase the fenced evidence nor claim it unsecured.
    test.runtime.available = true;
    await expect(test.service.onAcceptedTick(HEALTHY, {})).rejects.toBeInstanceOf(
      RiskEvidencePersistenceError,
    );
    expect(test.breachClaim.inputs).toEqual([]);
    expect(test.service.pendingBreachClaim("account-1")).toBe(true);
    await expect(test.service.drainObligations()).rejects.toBeInstanceOf(
      RiskEvidencePersistenceError,
    );

    test.obligations.captureFailure = undefined;
    await test.service.onAcceptedTick(HEALTHY, {});
    expect(test.breachClaim.inputs).toHaveLength(1);
    expect(test.breachClaim.inputs[0]?.evidence).toMatchObject({ observedEquity: "94100" });
    expect(test.obligations.statuses()).toEqual(["COMPLETED"]);
  });

  it("converges on one durable row when a capture commits but its acknowledgement is lost", async () => {
    const test = harness([account("account-1")]);
    test.obligations.acknowledgementLoss = new Error("connection reset after commit");
    test.runtime.available = false;
    await expect(test.service.onAcceptedTick(ADVERSE, {})).rejects.toBeInstanceOf(
      RiskEvidencePersistenceError,
    );
    expect(test.obligations.statuses()).toEqual(["IN_PROGRESS"]);
    expect(test.service.statistics().unpersistedBreachClaims).toBe(1);

    // The deterministic key rereads the committed row instead of inventing a second one.
    test.obligations.acknowledgementLoss = undefined;
    await expect(test.service.secureUnpersistedEvidence()).resolves.toEqual([]);
    expect(test.service.statistics().unpersistedBreachClaims).toBe(0);
    test.runtime.available = true;
    await expect(test.service.drainObligations()).resolves.toBe(1);
    expect(test.breachClaim.inputs).toHaveLength(1);
    expect(test.obligations.records.size).toBe(1);
    expect(test.obligations.statuses()).toEqual(["COMPLETED"]);
  });

  it("reports evidence that is still unsecured at shutdown with its complete content", async () => {
    const test = harness([account("account-1")]);
    test.obligations.captureFailure = new Error("database unavailable");
    test.runtime.available = false;
    await expect(test.service.onAcceptedTick(ADVERSE, {})).rejects.toBeInstanceOf(
      RiskEvidencePersistenceError,
    );
    const key = `account-1:${test.hotState.requireAccount("account-1").version.toString()}`;
    await expect(test.service.secureUnpersistedEvidence()).resolves.toEqual([key]);
    expect(test.diagnostics).toContainEqual(
      expect.objectContaining({ event: "RISK_BREACH_EVIDENCE_UNSECURED", candidateKey: key }),
    );
    expect(
      JSON.parse(
        test.diagnostics.find((event) => event["event"] === "RISK_BREACH_EVIDENCE_UNSECURED")![
          "evidence"
        ]!,
      ),
    ).toMatchObject({ snapshot: { equity: "94100" }, quotes: [{ symbol: "EURUSD", bid: "1.04" }] });
  });

  it("escalates a failed claim as a typed persistence failure when evidence also fails", async () => {
    const test = harness([account("account-1")]);
    test.breachClaim.failure = new Error("claim transaction failed");
    test.obligations.captureFailure = new Error("database unavailable");
    const failure: unknown = await test.service.onAcceptedTick(ADVERSE, {}).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(RiskEvidencePersistenceError);
    expect(((failure as Error).cause as AggregateError).errors).toEqual([
      test.breachClaim.failure,
      test.obligations.captureFailure,
    ]);
    expect(test.service.pendingBreachClaim("account-1")).toBe(true);
  });

  it("keeps an account-scoped refusal from blocking a healthy account's evaluation", async () => {
    const test = harness([account("account-1"), account("account-2")]);
    const original = test.runtime.executeAcceptedTickAccountCommand.bind(test.runtime);
    test.runtime.executeAcceptedTickAccountCommand = (capability, accountId, operation) =>
      accountId === "account-1"
        ? Promise.reject(new EngineRuntimeUnavailableError("quarantined", "ACCOUNT_QUARANTINED"))
        : original(capability, accountId, operation);

    const result = await test.service.onAcceptedTick(ADVERSE, {});

    expect(result.updates.map((update) => update.accountId)).toEqual(["account-2"]);
    expect(test.breachClaim.inputs.map((input) => input.tradingAccountId)).toEqual(["account-2"]);
    expect(test.obligations.captures).toEqual([]);
  });

  it("retains complete evidence when a normal claim fails, then escalates", async () => {
    const test = harness([account("account-1")]);
    test.breachClaim.failure = new Error("database unavailable");

    await expect(test.service.onAcceptedTick(ADVERSE, {})).rejects.toThrow("database unavailable");
    expect(test.obligations.statuses()).toEqual(["IN_PROGRESS"]);
    expect([...test.obligations.records.values()][0]?.candidate).toMatchObject({
      unavailableReason: "CLAIM_FAILED",
      quotes: [{ symbol: "EURUSD", bid: "1.04" }],
    });
    expect(test.service.pendingBreachClaim("account-1")).toBe(true);
  });

  it("escalates genuine risk-state corruption observed while unavailable", async () => {
    const base = account("funded-1");
    const test = harness([
      {
        ...base,
        purpose: "FUNDED",
        drawdownState: { ...base.drawdownState!, drawdownType: "TRAILING_BALANCE" },
      },
    ]);
    test.runtime.available = false;

    await expect(test.service.onAcceptedTick(ADVERSE, {})).rejects.toThrow(
      "Funded static risk state is unavailable for account funded-1",
    );
  });
});

describe("LiveRiskService shared durable risk holds (C3)", () => {
  function candidate(accountId: string, ruleSnapshotVersion = 1): RiskBreachCandidate {
    return Object.freeze({
      key: `${accountId}:1`,
      accountId,
      accountVersion: "1",
      epoch: "epoch-before",
      decision: {
        kind: "CHALLENGE" as const,
        evaluation: {
          type: "DAILY_LOSS",
          breached: true,
          triggeredRuleIds: ["DAILY_LOSS"],
        } as unknown as ClaimChallengeTerminalBreachInput["evaluation"],
        evidence: {
          ruleSnapshotVersion,
          brokerTradingDay: "2026-09-07",
          observedBalance: "100000",
          observedEquity: "97900",
          triggeredRuleIds: ["DAILY_LOSS"],
          daily: { dailyReference: "100000", dailyFloor: "98000" },
        } as unknown as ClaimChallengeTerminalBreachInput["evidence"],
        detectedAt: NOW.toISOString(),
      },
      snapshot: {} as RiskBreachCandidate["snapshot"],
      quotes: [],
      observedAt: NOW.toISOString(),
      unavailableReason: "RUNTIME_RECONCILING",
    });
  }

  function heldHarness(pending: readonly string[], claims: readonly PendingLateClaim[]) {
    const hotState = new EngineHotState({ accounts: [account("account-1")], hydratedAt: NOW });
    const runtime = new SerializedRuntimeStub(hotState);
    const breachClaim = new BreachClaimStub();
    const held = new Set(pending);
    const holds = {
      pendingAccounts: vi.fn(() => Promise.resolve(new Set(held))),
      pendingLateClaims: vi.fn(() => Promise.resolve(claims)),
      resolveLateClaim: vi.fn((holdId: string) => {
        held.delete(claims.find((claim) => claim.holdId === holdId)!.accountId);
        return Promise.resolve(true);
      }),
      recordAttempt: vi.fn(() => Promise.resolve()),
      resolveWithExistingBreaches: vi.fn(() => Promise.resolve(0)),
    } satisfies AccountRiskHoldPort;
    const diagnostics: Readonly<Record<string, string>>[] = [];
    const service = new LiveRiskService({
      runtime,
      breachClaim,
      dailyRollover: new DailyRolloverStub(),
      brokerCalendar: { brokerTradingDay: () => "2026-09-07" },
      obligations: new InMemoryRiskObligations(),
      holds,
      onDiagnostic: (event) => diagnostics.push(event),
      clock: { now: () => new Date(NOW) },
      createId: randomUUID,
      marketData: quoteAuthority(new Map([["EURUSD", quote("EURUSD", "1.1", "1.1001")]])),
    });
    return { service, holds, breachClaim, runtime, hotState, diagnostics };
  }

  it("refuses new exposure for an account with a pending durable hold and lifts it on resolution", async () => {
    const test = heldHarness(["account-1"], []);
    await test.service.load();
    expect(test.service.newExposureRestriction("account-1")).toBe("ACCOUNT_RISK_HOLD");
    expect(test.service.heldAccountCount()).toBe(1);
    test.holds.pendingAccounts.mockResolvedValueOnce(new Set());
    await test.service.refreshHolds();
    expect(test.service.newExposureRestriction("account-1")).toBeNull();
  });

  it("late-claims captured evidence of the unchanged lifecycle exactly once", async () => {
    const test = heldHarness(
      ["account-1"],
      [{ holdId: "hold-1", accountId: "account-1", candidate: candidate("account-1") }],
    );
    await test.service.load();
    await expect(test.service.reconcileHolds()).resolves.toBe(1);
    expect(test.breachClaim.inputs).toHaveLength(1);
    expect(test.holds.resolveLateClaim).toHaveBeenCalledWith(
      "hold-1",
      test.breachClaim.inputs[0]!.riskBreachId,
      NOW,
    );
    expect(test.hotState.requireAccount("account-1").status).toBe("BREACH_PROCESSING");
    expect(test.service.statistics()).toMatchObject({ lateClaims: 1, riskHoldAccounts: 0 });
  });

  it("keeps a successor-lifecycle hold pending without claiming", async () => {
    const test = heldHarness(
      ["account-1"],
      [{ holdId: "hold-1", accountId: "account-1", candidate: candidate("account-1", 2) }],
    );
    await test.service.load();
    await expect(test.service.reconcileHolds()).resolves.toBe(0);
    expect(test.breachClaim.inputs).toHaveLength(0);
    expect(test.holds.recordAttempt).toHaveBeenCalledWith("hold-1", "RULE_SNAPSHOT_CHANGED", NOW);
    expect(test.service.newExposureRestriction("account-1")).toBe("ACCOUNT_RISK_HOLD");
  });

  it("contains an unexpected claim fault to its account and keeps the hold pending", async () => {
    const test = heldHarness(
      ["account-1"],
      [{ holdId: "hold-1", accountId: "account-1", candidate: candidate("account-1") }],
    );
    test.breachClaim.failure = new TypeError("unexpected adapter fault");
    await test.service.load();
    await expect(test.service.reconcileHolds()).resolves.toBe(0);
    expect(test.holds.recordAttempt).toHaveBeenCalledWith(
      "hold-1",
      "LATE_CLAIM_FAULT:TypeError",
      NOW,
    );
    expect(test.holds.resolveLateClaim).not.toHaveBeenCalled();
    expect(test.diagnostics).toContainEqual(
      expect.objectContaining({ event: "RISK_HOLD_LATE_CLAIM_FAULT", holdId: "hold-1" }),
    );
    expect(test.service.newExposureRestriction("account-1")).toBe("ACCOUNT_RISK_HOLD");
  });

  it("propagates a shared-authority refusal so mandatory recovery stays closed", async () => {
    const test = heldHarness(
      ["account-1"],
      [{ holdId: "hold-1", accountId: "account-1", candidate: candidate("account-1") }],
    );
    await test.service.load();
    test.runtime.available = false;
    await expect(test.service.recover()).rejects.toBeInstanceOf(EngineRuntimeUnavailableError);
    expect(test.holds.recordAttempt).not.toHaveBeenCalled();
  });
});

describe("LiveRiskService breach latency (FI-03)", () => {
  const START = NOW.getTime();

  /** A movable Engine clock; every claim takes `claimMilliseconds` of it. */
  function latencyHarness(
    accounts: readonly HydratedTradingAccount[],
    options: { concurrency?: number; claimMilliseconds?: number; failSink?: boolean } = {},
  ) {
    const clock = { nowMs: START };
    const samples: BreachLatencySample[] = [];
    const hotStatuses: string[][] = [];
    const holder: { test: ReturnType<typeof harness> | undefined } = { test: undefined };
    const test = harness(accounts, options.concurrency ?? 4, undefined, undefined, {
      clock: { now: () => new Date(clock.nowMs) },
      onBreachLatency: (sample) => {
        samples.push(sample);
        hotStatuses.push(
          accounts.map((candidate) => holder.test!.hotState.requireAccount(candidate.id).status),
        );
        if (options.failSink === true) throw new Error("metrics sink exploded");
      },
    });
    holder.test = test;
    const execute = test.breachClaim.execute.bind(test.breachClaim);
    test.breachClaim.execute = async (input) => {
      clock.nowMs += options.claimMilliseconds ?? 750;
      return execute(input);
    };
    return { test, clock, samples, hotStatuses };
  }

  it("reports the claim's committed time against the accepted tick's receive time", async () => {
    const { test, samples } = latencyHarness([account("account-1")], { claimMilliseconds: 750 });

    const result = await test.service.onAcceptedTick(quote("EURUSD", "1.04", "1.041"), {});

    expect(result.updates[0]?.breach).toBeDefined();
    // Detected before the claim; disabled only after the (750 ms) claim committed.
    expect(samples).toEqual([
      { tickReceivedAtMs: START, detectedAtMs: START, disabledAtMs: START + 750 },
    ]);
  });

  it("reports only after the account is BREACH_PROCESSING and the claim is durable", async () => {
    const { test, samples, hotStatuses } = latencyHarness([account("account-1")]);

    await test.service.onAcceptedTick(quote("EURUSD", "1.04", "1.041"), {});

    expect(samples).toHaveLength(1);
    expect(hotStatuses).toEqual([["BREACH_PROCESSING"]]);
    expect(test.breachClaim.inputs).toHaveLength(1);
  });

  it("reports each breached account with its own commit time, not one end-of-tick value", async () => {
    const accounts = [account("account-1"), account("account-2"), account("account-3")];
    const { test, samples, hotStatuses } = latencyHarness(accounts, {
      concurrency: 1,
      claimMilliseconds: 100,
    });

    await test.service.onAcceptedTick(quote("EURUSD", "1.04", "1.041"), {});

    expect(test.breachClaim.inputs).toHaveLength(3);
    expect(samples.map((sample) => sample.disabledAtMs)).toEqual([
      START + 100,
      START + 200,
      START + 300,
    ]);
    // Queue wait behind earlier accounts is inside detected and disabled (t0 stays the tick).
    expect(samples.map((sample) => sample.detectedAtMs)).toEqual([START, START + 100, START + 200]);
    expect(new Set(samples.map((sample) => sample.tickReceivedAtMs))).toEqual(new Set([START]));
    // Each report sees only its own account flipped so far.
    expect(hotStatuses).toEqual([
      ["BREACH_PROCESSING", "ACTIVE", "ACTIVE"],
      ["BREACH_PROCESSING", "BREACH_PROCESSING", "ACTIVE"],
      ["BREACH_PROCESSING", "BREACH_PROCESSING", "BREACH_PROCESSING"],
    ]);
  });

  it("reports nothing when the claim fails or when no breach occurs", async () => {
    const failing = latencyHarness([account("account-1")]);
    failing.test.breachClaim.failure = new Error("database unavailable");
    await expect(
      failing.test.service.onAcceptedTick(quote("EURUSD", "1.04", "1.041"), {}),
    ).rejects.toThrow("database unavailable");
    expect(failing.samples).toEqual([]);

    const healthy = latencyHarness([account("account-1")]);
    await healthy.test.service.onAcceptedTick(quote("EURUSD", "1.11", "1.12"), {});
    expect(healthy.samples).toEqual([]);
  });

  it("does not report breaches claimed outside the tick path", async () => {
    const settled = latencyHarness([account("account-1")]);
    settled.test.currentQuotes.set("EURUSD", quote("EURUSD", "1.04", "1.041"));
    const settledUpdate = await settled.test.service.evaluateSettledAccount("account-1", null);
    expect(settledUpdate?.breach).toBeDefined();
    expect(settled.samples).toEqual([]);

    const reevaluated = latencyHarness([account("account-1")]);
    reevaluated.test.currentQuotes.set("EURUSD", quote("EURUSD", "1.0495", "1.05"));
    const update = await reevaluated.test.service.reevaluateAccountForPublishedRule("account-1", {
      ruleVersion: 2,
      dailyLossPercent: "4",
      overallLossPercent: "10",
    });
    expect(update.status).toBe("BREACH_PROCESSING");
    expect(reevaluated.samples).toEqual([]);
  });

  it("measures a retained breach from when it was first known, on the tick that claims it", async () => {
    const { test, clock, samples } = latencyHarness([account("account-1")], {
      claimMilliseconds: 50,
    });
    test.runtime.available = false;
    await test.service.onAcceptedTick(quote("EURUSD", "1.04", "1.041"), {});
    expect(samples).toEqual([]);

    clock.nowMs = START + 3_000;
    test.runtime.available = true;
    const recoveryTick = {
      ...quote("EURUSD", "1.1", "1.101"),
      receivedTimestamp: new Date(clock.nowMs).toISOString(),
    };
    await test.service.onAcceptedTick(recoveryTick, {});

    expect(samples).toEqual([
      {
        tickReceivedAtMs: START + 3_000,
        detectedAtMs: START,
        disabledAtMs: START + 3_050,
      },
    ]);
  });

  it("never lets a failing metrics sink fail the tick or undo the durable claim", async () => {
    const { test, samples } = latencyHarness([account("account-1")], { failSink: true });

    const result = await test.service.onAcceptedTick(quote("EURUSD", "1.04", "1.041"), {});

    expect(result.updates[0]?.breach).toBeDefined();
    expect(samples).toHaveLength(1);
    expect(test.breachClaim.inputs).toHaveLength(1);
    expect(test.hotState.requireAccount("account-1").status).toBe("BREACH_PROCESSING");
    expect(test.diagnostics).toContainEqual(
      expect.objectContaining({ event: "BREACH_LATENCY_REPORT_FAILED" }),
    );
  });

  it("is optional: without a sink a breach is claimed exactly as before", async () => {
    const test = harness([account("account-1")]);
    const result = await test.service.onAcceptedTick(quote("EURUSD", "1.04", "1.041"), {});
    expect(result.updates[0]?.breach).toBeDefined();
    expect(test.hotState.requireAccount("account-1").status).toBe("BREACH_PROCESSING");
  });
});

describe("LiveRiskService EOD-equity floors and equity witness (spec D1 to D3, EF-WIT)", () => {
  function equityAccount(highestBalance: string): HydratedTradingAccount {
    const base = account("account-eq");
    return {
      ...base,
      ruleSnapshot: {
        dailyLossPercent: "2",
        overallLossPercent: "4",
        dailyReferenceMode: "EOD_EQUITY",
      },
      dailyRiskState: { ...base.dailyRiskState!, dailyReference: "90000", dailyFloor: "88000" },
      drawdownState: { ...base.drawdownState!, highestBalance, rulePercent: "4" },
    };
  }

  it("never lets a stale hot H make the maximum floor more permissive than the closed balance", async () => {
    // Hot H 100000 is below the hot closed balance 100100: H_eff 100100 gives floor 96100.
    const test = harness([equityAccount("100000")]);
    await test.service.onAcceptedTick(quote("EURUSD", "1.06", "1.0601"), {});
    expect(test.breachClaim.inputs).toHaveLength(1);
    expect(test.breachClaim.inputs[0]?.evidence).toMatchObject({
      observedEquity: "96100",
      drawdown: { highestBalance: "100100", trailingFloor: "96100" },
      daily: { dailyReference: "90000", dailyFloor: "88000" },
    });
  });

  it("measures the EQUITY maximum floor from the original principal, not a percent of H", async () => {
    const test = harness([equityAccount("110000")]);
    // Floor 110000 - 4000 = 106000 is above this equity, so the account breaches immediately.
    await test.service.onAcceptedTick(quote("EURUSD", "1.1", "1.1001"), {});
    expect(test.breachClaim.inputs[0]?.evidence).toMatchObject({
      drawdown: { highestBalance: "110000", trailingFloor: "106000" },
    });
  });

  function witnessHarness(mode: string, validForMs = 60_000) {
    const observed: Parameters<EquityTargetWitnessPort["observe"]>[0][] = [];
    let now = new Date(NOW);
    const base = equityAccount("100100");
    const target = {
      ...base,
      ruleSnapshot: { ...(base.ruleSnapshot as object), dailyReferenceMode: mode },
    };
    const test = harness([target], 4, undefined, undefined, {
      clock: { now: () => new Date(now) },
      quoteExpiresAt: (value) => new Date(Date.parse(value.receivedTimestamp!) + validForMs),
      equityWitness: {
        observe: (input) => {
          observed.push(input);
          return Promise.resolve("EMITTED");
        },
      },
    });
    return { test, observed, advance: (ms: number) => (now = new Date(now.getTime() + ms)) };
  }

  it("EF-WIT-1: a mapped-style EOD-equity account at or above S is witnessed with quote evidence", async () => {
    const { test, observed } = witnessHarness("EOD_EQUITY");
    const valued = test.hotState.requireAccount("account-eq");
    await test.service.onAcceptedTick(quote("EURUSD", "1.11", "1.12"), {});
    expect(observed).toHaveLength(1);
    expect(observed[0]).toMatchObject({
      accountId: "account-eq",
      accountVersion: valued.version.toString(),
      positionVersions: valued.positions.map((position) => ({
        id: position.id,
        version: position.version.toString(),
      })),
      equity: "101100",
      balance: "100100",
      validUntil: new Date(NOW.getTime() + 60_000),
    });
    expect(observed[0]?.quotes[0]).toMatchObject({
      symbol: "EURUSD",
      providerId: "authoritative-feed",
    });
  });

  it("EF-WIT-2: re-emits at most every 5 seconds", async () => {
    const { test, observed, advance } = witnessHarness("EOD_EQUITY");
    await test.service.onAcceptedTick(quote("EURUSD", "1.11", "1.12"), {});
    advance(4_999);
    await test.service.onAcceptedTick(
      { ...quote("EURUSD", "1.11", "1.12"), normalizedSequence: 2n },
      {},
    );
    expect(observed).toHaveLength(1);
    advance(1);
    await test.service.onAcceptedTick(
      { ...quote("EURUSD", "1.11", "1.12"), normalizedSequence: 3n },
      {},
    );
    expect(observed).toHaveLength(2);
  });

  it("EF-WIT-3: closed-balance accounts, equity below S, and failures never affect the tick", async () => {
    const legacy = witnessHarness("EOD_CLOSED_BALANCE");
    await legacy.test.service.onAcceptedTick(quote("EURUSD", "1.11", "1.12"), {});
    expect(legacy.observed).toHaveLength(0);
    const below = witnessHarness("EOD_EQUITY");
    // Equity 99100 is below S = 100000 (and above both floors).
    await below.test.service.onAcceptedTick(quote("EURUSD", "1.09", "1.0901"), {});
    expect(below.observed).toHaveLength(0);
    const equityWitness = {
      observe: () => Promise.reject(new Error("db down")),
    };
    const test = harness([equityAccount("100100")], 4, undefined, undefined, {
      quoteExpiresAt: (value) => new Date(Date.parse(value.receivedTimestamp!) + 60_000),
      equityWitness,
    });
    const result = await test.service.onAcceptedTick(quote("EURUSD", "1.11", "1.12"), {});
    expect(result.evaluatedAccounts).toBe(1);
    expect(test.diagnostics.some((event) => event["event"] === "EQUITY_WITNESS_FAILED")).toBe(true);
  });
});
