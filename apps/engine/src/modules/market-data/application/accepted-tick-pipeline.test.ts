import { describe, expect, it } from "vitest";
import type { LiveRiskAccountUpdate } from "../../risk/application/index.js";
import type { AcceptedQuote } from "../domain/index.js";
import { AcceptedTickPipeline } from "./accepted-tick-pipeline.js";

const QUOTE: AcceptedQuote = {
  symbol: "EURUSD",
  bid: "1.04",
  ask: "1.041",
  providerTimestamp: "2026-09-08T12:00:00.000Z",
  receivedTimestamp: "2026-09-08T12:00:00.000Z",
  providerId: "feed",
  feedInstanceId: "feed-1",
  rawSymbol: "EUR/USD.provider",
  normalizedSequence: 1n,
  qualityFlags: [],
};

const BREACH_UPDATE: LiveRiskAccountUpdate = {
  accountId: "account-1",
  publicAccountId: "PF-1",
  status: "BREACH_PROCESSING",
  balance: "100000",
  riskAsOf: "2026-09-08T12:00:00.000Z",
  snapshot: {
    floatingPnl: "-6000",
    equity: "94000",
    usedMargin: "1000",
    freeMargin: "93000",
  },
  breach: {
    riskBreachId: "breach-1",
    tradingAccountId: "account-1",
    lifecycleVersion: 2n,
    breachKey: "account-1:2:CHALLENGE_TERMINAL_RISK",
    ruleType: "RISK-CH-DL-005",
    status: "CLAIMED",
    evidence: {
      triggeredRuleIds: ["RISK-CH-DL-005"],
      ruleSnapshotVersion: 1,
      brokerTradingDay: "2026-09-08",
      observedBalance: "100000",
      observedEquity: "94000",
    },
    detectedAt: new Date("2026-09-08T12:00:00.000Z"),
    finalizedAt: null,
  },
};

describe("AcceptedTickPipeline", () => {
  it("waits for execution and durable breach claim before publishing realtime", async () => {
    const events: string[] = [];
    let commit: (() => void) | undefined;
    const committed = new Promise<void>((resolve) => {
      commit = resolve;
    });
    const pipeline = new AcceptedTickPipeline({
      pendingTriggers: {
        onAcceptedTick: () => {
          events.push("pending-triggers");
          return Promise.resolve();
        },
      },
      executionRecovery: {
        recoverAcceptedTick: () => {
          events.push("execution-recovery");
          return Promise.resolve();
        },
      },
      positionProtection: {
        onAcceptedTick: () => {
          events.push("position-protection");
          return Promise.resolve();
        },
      },
      liveRisk: {
        onAcceptedTick: async () => {
          events.push("risk-detected");
          await committed;
          events.push("breach-committed");
          return { affectedAccounts: 1, evaluatedAccounts: 1, updates: [BREACH_UPDATE] };
        },
      },
      realtime: {
        publishAccountRisk: () => events.push("account-risk"),
        publishAccountStatus: () => events.push("account-status"),
        publishRiskBreach: () => events.push("risk-breach"),
        publishQuote: () => events.push("quote"),
      },
    });

    const processing = pipeline.onAcceptedTick(QUOTE, {});
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(events).toEqual([
      "pending-triggers",
      "execution-recovery",
      "position-protection",
      "risk-detected",
    ]);
    commit?.();
    await processing;
    expect(events).toEqual([
      "pending-triggers",
      "execution-recovery",
      "position-protection",
      "risk-detected",
      "breach-committed",
      "account-risk",
      "account-status",
      "risk-breach",
      "quote",
    ]);
  });

  it("contains realtime publication failures after authoritative work", async () => {
    const pipeline = new AcceptedTickPipeline({
      pendingTriggers: { onAcceptedTick: () => Promise.resolve() },
      executionRecovery: { recoverAcceptedTick: () => Promise.resolve() },
      positionProtection: { onAcceptedTick: () => Promise.resolve() },
      liveRisk: {
        onAcceptedTick: () =>
          Promise.resolve({ affectedAccounts: 1, evaluatedAccounts: 1, updates: [BREACH_UPDATE] }),
      },
      realtime: {
        publishAccountRisk: () => {
          throw new Error("socket failure");
        },
        publishAccountStatus: () => {
          throw new Error("socket failure");
        },
        publishRiskBreach: () => {
          throw new Error("socket failure");
        },
        publishQuote: () => {
          throw new Error("socket failure");
        },
      },
    });

    await expect(pipeline.onAcceptedTick(QUOTE, {})).resolves.toBeUndefined();
  });
});
