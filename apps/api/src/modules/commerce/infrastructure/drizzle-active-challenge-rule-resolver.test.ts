import type { ChallengeProductId, UserId } from "@propfirm/contracts/ids";
import type { DatabaseClient, DatabaseTransaction } from "@propfirm/database";
import { describe, expect, it } from "vitest";
import type {
  ChallengeCreationTransaction,
  CreateChallengeUseCase,
} from "../../challenges/application/index.js";
import { challengeCreationTransactionForDatabaseTransaction } from "../../challenges/infrastructure/index.js";
import { CreateChallengeOrderUseCase } from "../application/create-challenge-order.js";
import type {
  ChallengeOrderCreationResult,
  ChallengeRuleSnapshotProvider,
  CommerceOrderPersistencePort,
} from "../application/index.js";
import { DrizzleActiveChallengeRuleResolver } from "./drizzle-active-challenge-rule-resolver.js";

const ONE_PHASE = {
  phaseNumber: 1,
  profitTargetPercent: "12.00000000",
  minimumTradingDays: 0,
  requiredProfitableDays: 0,
  requiredGreenDays: 0,
  qualifyingDayPercent: null,
  requiredProfitableWeeks: 0,
  qualifyingWeekPercent: null,
};

function row(
  ruleVersion: number,
  model: { code: string; type: string; phases: readonly unknown[] } = {
    code: "PROP_VENTURAS_ONE_STEP",
    type: "ONE_STEP",
    phases: [ONE_PHASE],
  },
) {
  return {
    product_id: "product-1",
    challenge_model_id: "model-1",
    model_code: model.code,
    model_number: model.type === "ONE_STEP" ? 25 : 26,
    model_name: "Prop Venturas model",
    challenge_type: model.type,
    model_rule_version_id: `rule-${ruleVersion}`,
    rule_version: ruleVersion,
    daily_loss_percent: "2.00000000",
    overall_loss_percent: "4.00000000",
    consistency_percent: "35.00000000",
    duration_days: null,
    journey_minimum_trading_days: 0,
    special_rule_type: "NONE",
    precision_required_score: null,
    precision_average_planned_risk_percent: null,
    precision_max_best_day_percent: null,
    precision_max_single_day_loss_percent: null,
    axis_max_combined_planned_risk_percent: null,
    ea_bots_allowed: true,
    scalping_allowed: true,
    swing_allowed: true,
    overnight_allowed: true,
    weekend_allowed: true,
    copy_trading_allowed: true,
    maximum_open_positions: null,
    news_provider: "FOREX_FACTORY",
    news_impact: "HIGH",
    news_window_minutes: 3,
    news_strike_limit: 2,
    phases: model.phases,
  };
}

function resolverFor(ruleVersion: number, model?: Parameters<typeof row>[1]) {
  const database = {
    query: () => Promise.resolve({ rows: [row(ruleVersion, model)], rowCount: 1 }),
  } as unknown as DatabaseClient;
  return new DrizzleActiveChallengeRuleResolver(database);
}

describe("DrizzleActiveChallengeRuleResolver daily reference mode (spec D1 to D3)", () => {
  it.each([
    [3, "EOD_CLOSED_BALANCE"],
    [4, "EOD_EQUITY"],
    [5, "EOD_EQUITY"],
  ] as const)("rule version %i is sold with %s", async (ruleVersion, mode) => {
    const result = await resolverFor(ruleVersion).current("product-1");
    expect(result.ruleSnapshotVersion).toBe(ruleVersion);
    expect(result.ruleSnapshot).toMatchObject({
      ruleVersion,
      dailyReferenceMode: mode,
      dailyLossPercent: "2.00000000",
      overallLossPercent: "4.00000000",
      maxDrawdownLock: false,
      brokerTimeZone: "UTC",
    });
  });
});

describe("DrizzleActiveChallengeRuleResolver plan selection (spec 4.4)", () => {
  const TWO = (targets: readonly string[]) => ({
    code: "PROP_VENTURAS_TWO_STEP",
    type: "TWO_STEP",
    phases: targets.map((target, index) => ({
      ...ONE_PHASE,
      phaseNumber: index + 1,
      profitTargetPercent: target,
    })),
  });
  it("resolves Two-Step as two 6% phases in end-of-day equity mode without the One-Step marker", async () => {
    const result = await resolverFor(4, TWO(["6.00000000", "6.00000000"])).current("product-1");
    expect(result.ruleSnapshot).toMatchObject({
      modelId: "PROP_VENTURAS_TWO_STEP",
      challengeType: "TWO_STEP",
      stepCount: 2,
      dailyReferenceMode: "EOD_EQUITY",
      consistencyPercent: "35.00000000",
    });
    expect(result.ruleSnapshot).not.toHaveProperty("businessModel");
  });
  it("keeps the One-Step marker and single phase", async () => {
    const result = await resolverFor(4).current("product-1");
    expect(result.ruleSnapshot).toMatchObject({
      businessModel: "ONE_STEP_2026_10",
      stepCount: 1,
    });
  });
  it.each([
    ["wrong Two-Step target", TWO(["6.00000000", "8.00000000"])],
    ["one Two-Step phase", TWO(["6.00000000"])],
    [
      "mismatched model and type",
      { code: "PROP_VENTURAS_TWO_STEP", type: "ONE_STEP", phases: [ONE_PHASE] },
    ],
    ["unknown model", { code: "PROP_VENTURAS_OTHER", type: "ONE_STEP", phases: [ONE_PHASE] }],
  ])("refuses %s", async (_name, model) => {
    await expect(resolverFor(4, model).current("product-1")).rejects.toMatchObject({
      code: "CHALLENGE_RULE_CONFIGURATION_INVALID",
    });
  });
});

describe("transaction-bound rule read (P0-9)", () => {
  it("queries through the caller's transaction and never through the pool", async () => {
    const poolCalls: unknown[] = [];
    const database = {
      query: (...args: unknown[]) => {
        poolCalls.push(args);
        return Promise.reject(new Error("POOL_MUST_NOT_BE_USED"));
      },
    } as unknown as DatabaseClient;
    const transactionCalls: { text: string; parameters: readonly unknown[] }[] = [];
    const transaction = {
      query: (text: string, parameters: readonly unknown[]) => {
        transactionCalls.push({ text, parameters });
        return Promise.resolve({ rows: [row(4)], rowCount: 1 });
      },
    } as unknown as DatabaseTransaction;
    const resolver = new DrizzleActiveChallengeRuleResolver(database);

    const result = await resolver.current(
      "product-1",
      challengeCreationTransactionForDatabaseTransaction(transaction),
    );

    expect(result.ruleSnapshotVersion).toBe(4);
    expect(poolCalls).toEqual([]);
    expect(transactionCalls).toHaveLength(1);
    expect(transactionCalls[0]?.text).toContain("FROM challenge_products products");
    expect(transactionCalls[0]?.parameters).toEqual(["product-1"]);
    // Without a transaction the pool is used, as before.
    await expect(resolver.current("product-1")).rejects.toThrow("POOL_MUST_NOT_BE_USED");
    expect(poolCalls).toHaveLength(1);
  });

  it("the order use case passes its transaction to the rule provider, and none without one", async () => {
    const seen: { productId: string; transaction: ChallengeCreationTransaction | undefined }[] = [];
    const rules: ChallengeRuleSnapshotProvider = {
      current: (productId, transaction) => {
        seen.push({ productId, transaction });
        return Promise.resolve({
          ruleSnapshot: { schemaVersion: 2 },
          ruleSnapshotVersion: 4,
        });
      },
    };
    const created = { checkoutId: "checkout-1" } as unknown as ChallengeOrderCreationResult;
    const inTransaction: ChallengeCreationTransaction[] = [];
    const persistence = {
      createChallengeOrder: () => Promise.resolve(created),
      createChallengeOrderInTransaction: (context: ChallengeCreationTransaction) => {
        inTransaction.push(context);
        return Promise.resolve(created);
      },
    } as unknown as CommerceOrderPersistencePort;
    const challengeCreation = {
      prepareCreationContext: (startedAt: Date) =>
        Promise.resolve({ startedAt, brokerTradingDay: "2026-11-12" }),
    } as unknown as CreateChallengeUseCase;
    let id = 0;
    const orders = new CreateChallengeOrderUseCase(
      persistence,
      challengeCreation,
      rules,
      { now: () => new Date("2026-11-12T00:00:00Z") },
      { generate: () => `id-${(id += 1).toString()}` },
    );
    const transaction = challengeCreationTransactionForDatabaseTransaction(
      {} as unknown as DatabaseTransaction,
    );
    const input = {
      userId: "user-1" as UserId,
      challengeProductId: "product-1" as ChallengeProductId,
      quantity: 1,
      idempotencyKey: "key-1",
    };

    await orders.execute(input, transaction);
    await orders.execute(input);

    expect(seen).toEqual([
      { productId: "product-1", transaction },
      { productId: "product-1", transaction: undefined },
    ]);
    expect(seen[0]?.transaction).toBe(transaction);
    expect(inTransaction).toEqual([transaction]);
  });
});
