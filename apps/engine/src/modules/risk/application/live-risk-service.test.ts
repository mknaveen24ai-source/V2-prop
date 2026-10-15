import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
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
} from "./ports.js";
import { DailyRiskRecoveryRequiredError, LiveRiskService } from "./live-risk-service.js";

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
  maximumDeferredEvaluations?: number,
  fundedBreachClaim?: FundedStaticBreachPort,
) {
  const hotState = new EngineHotState({ accounts, hydratedAt: NOW });
  const runtime = new SerializedRuntimeStub(hotState);
  const breachClaim = new BreachClaimStub();
  const dailyRollover = new DailyRolloverStub();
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
    ...(maximumDeferredEvaluations === undefined ? {} : { maximumDeferredEvaluations }),
    clock: { now: () => new Date(NOW) },
    createId: randomUUID,
    marketData: {
      requireTradableQuote: (symbol) => {
        const value = currentQuotes.get(symbol);
        if (value === undefined) throw new Error(`missing ${symbol}`);
        return value;
      },
    },
  });
  return { breachClaim, brokerCalendar, currentQuotes, dailyRollover, hotState, runtime, service };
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

  it("fails closed without an update when a required conversion quote is missing", async () => {
    const test = harness([account("account-1", "EURGBP")]);
    test.currentQuotes.delete("GBPUSD");

    await expect(test.service.onAcceptedTick(quote("EURGBP", "1.1", "1.1001"), {})).rejects.toThrow(
      "Authoritative quote is unavailable for GBPUSD",
    );
    expect(test.hotState.requireAccount("account-1")).toMatchObject({
      equitySnapshot: "100125",
      riskAsOf: "2026-09-07T12:00:00.000Z",
    });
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

  it("retains temporarily unavailable evaluations and later catches a transient breach", async () => {
    const test = harness([account("account-1")]);
    test.runtime.available = false;

    await expect(
      test.service.onAcceptedTick(quote("EURUSD", "1.04", "1.041"), {}),
    ).resolves.toMatchObject({ affectedAccounts: 1, evaluatedAccounts: 0 });
    expect(test.service.deferredEvaluationCount).toBe(1);
    expect(test.breachClaim.inputs).toEqual([]);

    test.runtime.available = true;
    const recovered = await test.service.onAcceptedTick(quote("EURUSD", "1.1", "1.101"), {});

    expect(recovered).toMatchObject({ affectedAccounts: 1, evaluatedAccounts: 2 });
    expect(recovered.updates[0]?.breach).toBeDefined();
    expect(test.breachClaim.inputs).toHaveLength(1);
    expect(test.service.deferredEvaluationCount).toBe(0);
    expect(test.hotState.requireAccount("account-1").status).toBe("BREACH_PROCESSING");
  });

  it("fails closed instead of growing the deferred evaluation queue without bound", async () => {
    const test = harness([account("account-1"), account("account-2")], 2, 1);
    test.runtime.available = false;

    await expect(test.service.onAcceptedTick(quote("EURUSD", "1.1", "1.101"), {})).rejects.toThrow(
      "Deferred live-risk evaluation capacity was exhausted",
    );
    expect(test.service.deferredEvaluationCount).toBe(1);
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
