import { describe, expect, it } from "vitest";
import {
  TRADE_CORRELATION_RULES,
  classifyCorrelation,
  correlationRuleFor,
  ruleForSides,
  withinTimeWindow,
  withinVolumeTolerance,
} from "@propfirm/database";
import { buildScenarioPlan, SCENARIO_SPECS, deterministicUuid, planEnd } from "./scenarios.js";

const BASE = new Date("2026-10-01T00:00:00.000Z");

describe("F-02 planted scenario plan", () => {
  it("is deterministic for a seed and different for another", () => {
    const first = buildScenarioPlan(1, BASE);
    const second = buildScenarioPlan(1, BASE);
    expect(second).toEqual(first);
    expect(buildScenarioPlan(2, BASE).accounts[0]!.id).not.toBe(first.accounts[0]!.id);
    expect(deterministicUuid(1, "x")).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it("plants both detector families and controls beside every threshold", () => {
    const plan = buildScenarioPlan(1, BASE);
    const flagged = plan.expectations.filter((expectation) => expectation.flag !== null);
    expect(new Set(flagged.map((expectation) => expectation.flag))).toEqual(
      new Set(["OWN_ACCOUNT_HEDGING", "CROSS_ACCOUNT_HEDGING", "CROSS_ACCOUNT_COPY"]),
    );
    expect(plan.expectations.length - flagged.length).toBeGreaterThanOrEqual(8);
    expect(plan.expectations).toHaveLength(SCENARIO_SPECS.length);
    // Every trade sits well inside the 30-day lookback of a scan run at the plan's end.
    const end = planEnd(plan).getTime();
    for (const execution of plan.executions)
      expect(end - execution.executedAt.getTime()).toBeLessThan(
        TRADE_CORRELATION_RULES.lookbackDays * 86_400_000,
      );
  });

  it("each case matches the pure D-50 rules exactly as its expectation says", () => {
    const plan = buildScenarioPlan(1, BASE);
    const ownerOf = new Map(plan.accounts.map((account) => [account.id, account.userId]));
    for (const expectation of plan.expectations) {
      const [a, b] = expectation.accounts;
      const opens = (account: string) =>
        plan.executions.filter(
          (execution) => execution.accountId === account && execution.executionType === "OPEN",
        );
      const matched = new Map<
        string,
        "OWN_ACCOUNT_HEDGING" | "CROSS_ACCOUNT_HEDGING" | "CROSS_ACCOUNT_COPY"
      >();
      for (const x of opens(a))
        for (const y of opens(b)) {
          if (x.symbol !== y.symbol) continue;
          const rule = ruleForSides(x.side, y.side);
          if (!withinTimeWindow(x.executedAt, y.executedAt, rule)) continue;
          if (!withinVolumeTolerance(x.volume, y.volume, rule)) continue;
          const type = classifyCorrelation(ownerOf.get(a)!, ownerOf.get(b)!, x.side, y.side);
          if (type !== null)
            matched.set(`${x.executedAt.toISOString()}|${y.executedAt.toISOString()}`, type);
        }
      const types = [...new Set(matched.values())];
      if (expectation.flag === null) {
        // A control never reaches the threshold of any type ...
        for (const type of types)
          expect(
            [...matched.values()].filter((value) => value === type).length,
            expectation.name,
          ).toBeLessThan(correlationRuleFor(type).minMatchedPairs);
        // ... and a "just outside" control matches nothing at all, so it cannot pass by being
        // below the count while sitting inside a loosened window.
        if (expectation.name.includes("just outside") || expectation.name.includes("outside the"))
          expect(matched.size, expectation.name).toBe(0);
      } else {
        expect(types, expectation.name).toEqual([expectation.flag]);
        expect(matched.size, expectation.name).toBeGreaterThanOrEqual(
          correlationRuleFor(expectation.flag).minMatchedPairs,
        );
      }
    }
  });
});
