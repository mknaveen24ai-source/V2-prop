import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { DatabaseTransaction } from "../transactions/index.js";
import {
  classifyQualifyingActivity,
  createAccountLifecycleForActivation,
  decideLifecycleDeadlines,
  gateLifecycleForCommand,
  lockAccountLifecycle,
  lockAccountLifecycleForBilling,
  lockLifecycleAuthority,
  openAccountLifecycle,
  readDatabaseRiskNow,
  recordQualifyingAccountActivity,
  releaseSatisfiedLifecycleHolds,
  terminateAccountLifecycle,
  withLifecycleSavepoint,
  type DbInstant,
  type LockedAccountLifecycle,
  type QualifyingActivityFacts,
  type SubscriptionCoverage,
} from "./account-lifecycle-authority.js";

const T = (iso: string) => iso.replace("Z", ".000000Z");
const NOW = "2026-11-12T00:00:00.000000Z";
const DEADLINE = "2026-11-15T00:00:00.000000Z";

function resolved(paidThrough: string | null, unpaidDeadline: string | null): SubscriptionCoverage {
  return {
    kind: "RESOLVED",
    subscriptionId: "sub",
    paidThroughText: paidThrough,
    unpaidDeadlineText: unpaidDeadline,
  };
}

describe("decideLifecycleDeadlines", () => {
  const paid = resolved("2026-11-02T00:00:00.000000Z", "2026-11-12T00:00:00.000000Z");

  it("treats equality at the unpaid deadline as terminal (V10)", () => {
    expect(
      decideLifecycleDeadlines({ nowText: NOW, inactivityDeadlineText: DEADLINE, coverage: paid }),
    ).toEqual({ kind: "TERMINAL", reasons: ["UNPAID_EXPIRY"], effectiveText: NOW });
  });

  it("is only EXPIRED one microsecond before the unpaid deadline", () => {
    expect(
      decideLifecycleDeadlines({
        nowText: "2026-11-11T23:59:59.999999Z",
        inactivityDeadlineText: DEADLINE,
        coverage: paid,
      }),
    ).toEqual({
      kind: "EXPIRED",
      paidThroughText: "2026-11-02T00:00:00.000000Z",
      unpaidDeadlineText: "2026-11-12T00:00:00.000000Z",
    });
  });

  it("treats equality at paid_through as expired (half-open)", () => {
    expect(
      decideLifecycleDeadlines({
        nowText: "2026-11-02T00:00:00.000000Z",
        inactivityDeadlineText: DEADLINE,
        coverage: paid,
      }).kind,
    ).toBe("EXPIRED");
    expect(
      decideLifecycleDeadlines({
        nowText: "2026-11-01T23:59:59.999999Z",
        inactivityDeadlineText: DEADLINE,
        coverage: paid,
      }),
    ).toEqual({ kind: "CLEAR", coverage: "ACTIVE" });
  });

  it("treats equality at the inactivity deadline as terminal with an exact effective instant", () => {
    expect(
      decideLifecycleDeadlines({
        nowText: DEADLINE,
        inactivityDeadlineText: DEADLINE,
        coverage: { kind: "NONE" },
      }),
    ).toEqual({ kind: "TERMINAL", reasons: ["INACTIVITY"], effectiveText: DEADLINE });
    expect(
      decideLifecycleDeadlines({
        nowText: "2026-11-14T23:59:59.999999Z",
        inactivityDeadlineText: DEADLINE,
        coverage: { kind: "NONE" },
      }),
    ).toEqual({ kind: "CLEAR", coverage: "UNRESOLVED" });
  });

  it("returns both sorted reasons and the earliest effective instant", () => {
    expect(
      decideLifecycleDeadlines({
        nowText: "2026-11-20T00:00:00.000000Z",
        inactivityDeadlineText: DEADLINE,
        coverage: paid,
      }),
    ).toEqual({
      kind: "TERMINAL",
      reasons: ["INACTIVITY", "UNPAID_EXPIRY"],
      effectiveText: "2026-11-12T00:00:00.000000Z",
    });
    expect(
      decideLifecycleDeadlines({
        nowText: "2026-11-20T00:00:00.000000Z",
        inactivityDeadlineText: "2026-11-10T00:00:00.000000Z",
        coverage: paid,
      }),
    ).toEqual({
      kind: "TERMINAL",
      reasons: ["INACTIVITY", "UNPAID_EXPIRY"],
      effectiveText: "2026-11-10T00:00:00.000000Z",
    });
  });

  it("never derives an unpaid duty from a never-paid or unresolved legacy shared coverage (N4)", () => {
    expect(
      decideLifecycleDeadlines({
        nowText: NOW,
        inactivityDeadlineText: DEADLINE,
        coverage: resolved(null, null),
      }),
    ).toEqual({ kind: "CLEAR", coverage: "PENDING" });
    expect(
      decideLifecycleDeadlines({
        nowText: "2026-12-30T00:00:00.000000Z",
        inactivityDeadlineText: "2027-01-30T00:00:00.000000Z",
        coverage: { kind: "UNRESOLVED_LEGACY_SHARED", subscriptionId: "s" },
      }),
    ).toEqual({ kind: "CLEAR", coverage: "UNRESOLVED" });
  });

  it("rejects malformed instants", () => {
    expect(() =>
      decideLifecycleDeadlines({
        nowText: "2026-11-12T00:00:00Z",
        inactivityDeadlineText: DEADLINE,
        coverage: { kind: "NONE" },
      }),
    ).toThrow("LIFECYCLE_INSTANT_INVALID");
    expect(() =>
      decideLifecycleDeadlines({
        nowText: NOW,
        inactivityDeadlineText: "tomorrow",
        coverage: { kind: "NONE" },
      }),
    ).toThrow("LIFECYCLE_INSTANT_INVALID");
  });
});

describe("classifyQualifyingActivity (V13)", () => {
  const order = (status: string, orderType = "MARKET"): QualifyingActivityFacts => ({
    tradingAccountId: "a",
    source: { type: "ORDER", orderId: "o", orderType, status },
    sourceVersion: 1n,
  });
  const execution = (
    executionType: string,
    closeReason: string | null,
    viaPendingOrder = false,
  ): QualifyingActivityFacts => ({
    tradingAccountId: "a",
    source: {
      type: "TRADE_EXECUTION",
      executionId: "e",
      executionType,
      closeReason,
      viaPendingOrder,
    },
    sourceVersion: 0n,
  });

  it.each([
    ["accepted market order", order("ACCEPTED"), "ORDER_ACCEPTED", "TRADER", "MARKET"],
    ["pending limit order", order("PENDING", "LIMIT"), "ORDER_ACCEPTED", "TRADER", "LIMIT"],
    ["trader opening fill", execution("OPEN", null), "TRADE_OPENED", "TRADER", "OPEN"],
    [
      "pending-order opening fill",
      execution("OPEN", null, true),
      "TRADE_OPENED",
      "TRADER_AUTOMATION",
      "OPEN",
    ],
    ["manual full close", execution("CLOSE", "MANUAL"), "TRADE_CLOSED", "TRADER", "MANUAL"],
    [
      "manual partial close",
      execution("PARTIAL_CLOSE", "MANUAL"),
      "TRADE_CLOSED",
      "TRADER",
      "MANUAL",
    ],
    ["manual SL type", execution("SL", "MANUAL"), "TRADE_CLOSED", "TRADER", "MANUAL"],
    ["manual TP type", execution("TP", "MANUAL"), "TRADE_CLOSED", "TRADER", "MANUAL"],
    [
      "stop loss close",
      execution("SL", "STOP_LOSS"),
      "TRADE_CLOSED",
      "TRADER_AUTOMATION",
      "STOP_LOSS",
    ],
    [
      "take profit close",
      execution("TP", "TAKE_PROFIT"),
      "TRADE_CLOSED",
      "TRADER_AUTOMATION",
      "TAKE_PROFIT",
    ],
  ])("%s qualifies", (_name, facts, kind, actor, reason) => {
    const result = classifyQualifyingActivity(facts);
    expect(result).toMatchObject({ eventKind: kind, actorClass: actor, reasonCode: reason });
    expect(result?.sourceId).toBe(facts.source.type === "ORDER" ? "o" : "e");
  });

  it.each([
    ["rejected order", order("REJECTED")],
    ["order type that the guard cannot label", order("ACCEPTED", "market")],
    ["Friday session close", execution("CLOSE", "FRIDAY_SESSION_CLOSE")],
    ["news window close", execution("CLOSE", "NEWS_WINDOW")],
    ["breach liquidation", execution("CLOSE", "BREACH_LIQUIDATION")],
    ["competition end", execution("CLOSE", "COMPETITION_END")],
    ["subscription expiry liquidation", execution("CLOSE", "SUBSCRIPTION_EXPIRY_LIQUIDATION")],
    ["qualification liquidation", execution("CLOSE", "EVALUATION_QUALIFICATION_LIQUIDATION")],
    ["termination liquidation", execution("CLOSE", "ACCOUNT_TERMINATION_LIQUIDATION")],
    ["LIQUIDATION execution type", execution("LIQUIDATION", "MANUAL")],
    ["unknown close reason", execution("CLOSE", "SOMETHING_ELSE")],
    ["close without a reason", execution("CLOSE", null)],
    ["opening fill carrying a close reason", execution("OPEN", "MANUAL")],
  ])("%s does not qualify", (_name, facts) => {
    expect(classifyQualifyingActivity(facts)).toBeNull();
  });
});

describe("module boundary (V32-b)", () => {
  it("imports no Redis, queue, HTTP or Nest code", () => {
    const source = readFileSync(
      new URL("./account-lifecycle-authority.ts", import.meta.url),
      "utf8",
    );
    const imports = [...source.matchAll(/from\s+"([^"]+)"/g)].map((match) => match[1]);
    expect(imports.sort()).toEqual(
      [
        "@propfirm/contracts/account-lifecycle",
        "../transactions/index.js",
        "node:crypto",
        "pg",
      ].sort(),
    );
    for (const forbidden of ["redis", "ioredis", "bullmq", "@nestjs", "http", "https", "fetch("])
      expect(source).not.toContain(`"${forbidden}`);
  });
});

// --- scripted transaction -----------------------------------------------------------------------

interface Recorded {
  text: string;
  params: readonly unknown[];
}
type Handler = [RegExp, (params: readonly unknown[]) => unknown[] | undefined];

function scriptedTx(handlers: Handler[]): { tx: DatabaseTransaction; queries: Recorded[] } {
  const queries: Recorded[] = [];
  const tx = {
    query(text: string, params: readonly unknown[]) {
      queries.push({ text: text.replace(/\s+/g, " ").trim(), params });
      for (const [pattern, respond] of handlers) {
        if (pattern.test(text)) {
          const rows = respond(params) ?? [];
          return Promise.resolve({ rows, rowCount: rows.length });
        }
      }
      return Promise.resolve({ rows: [], rowCount: 0 });
    },
  } as unknown as DatabaseTransaction;
  return { tx, queries };
}

function lifecycle(overrides: Partial<LockedAccountLifecycle> = {}): LockedAccountLifecycle {
  return {
    id: "life-1",
    scope: "FUNDED",
    challengeId: null,
    fundedAccountId: "funded-1",
    state: "OPEN",
    version: 3n,
    activatedAtText: T("2026-11-01T00:00:00Z"),
    lastActivityAtText: null,
    inactivityDeadlineText: DEADLINE,
    terminalEffectiveText: null,
    terminalReasons: null,
    currentTradingAccountId: "acct-1",
    currentOrdinal: 1,
    ...overrides,
  };
}

const lifecycleRow = (overrides: Record<string, unknown> = {}) => ({
  id: "life-1",
  scope: "FUNDED",
  challenge_id: null,
  funded_account_id: "funded-1",
  state: "OPEN",
  version: "3",
  activated_at_text: T("2026-11-01T00:00:00Z"),
  last_activity_at_text: null,
  inactivity_deadline_text: DEADLINE,
  terminal_effective_text: null,
  terminal_reasons: null,
  ...overrides,
});

const clockHandler = (text: string): Handler => [
  /prop_venturas_risk_now\(\) AS at\) t/,
  () => [{ text }],
];

describe("locks and inertness", () => {
  it("lockAccountLifecycle takes one read and no lock without a mapping", async () => {
    const { tx, queries } = scriptedTx([]);
    expect(await lockAccountLifecycle(tx, "acct-1")).toBeNull();
    expect(queries).toHaveLength(1);
    expect(queries[0]?.text).not.toMatch(/FOR UPDATE/);
  });

  it("lockAccountLifecycleForBilling takes no lock without a mapping and only the lifecycle row with one", async () => {
    const none = scriptedTx([]);
    await lockAccountLifecycleForBilling(none.tx, "acct-1");
    expect(none.queries).toHaveLength(1);
    const mapped = scriptedTx([
      [/FROM account_lifecycle_accounts/, () => [{ lifecycle_id: "life-1" }]],
    ]);
    await lockAccountLifecycleForBilling(mapped.tx, "acct-1");
    expect(mapped.queries).toHaveLength(2);
    expect(mapped.queries[1]?.text).toMatch(/FROM account_lifecycles WHERE id=\$1 FOR UPDATE/);
  });

  it("lockAccountLifecycle locks the account before the lifecycle and reports the current account", async () => {
    const { tx, queries } = scriptedTx([
      [/WHERE trading_account_id=\$1$/, () => [{ lifecycle_id: "life-1", ordinal: 1 }]],
      [/FROM account_lifecycles WHERE id=\$1 FOR UPDATE/, () => [lifecycleRow()]],
      [/ORDER BY ordinal DESC LIMIT 1/, () => [{ trading_account_id: "acct-2", ordinal: 2 }]],
    ]);
    const locked = await lockAccountLifecycle(tx, "acct-1");
    expect(locked?.currentTradingAccountId).toBe("acct-2");
    expect(locked?.version).toBe(3n);
    const forUpdate = queries.filter((query) => /FOR UPDATE/.test(query.text));
    expect(forUpdate.map((query) => query.text.match(/FROM (\w+)/)?.[1])).toEqual([
      "trading_accounts",
      "account_lifecycles",
    ]);
  });

  it("lockLifecycleAuthority follows the global order and ends at the subscription", async () => {
    const discovery = [
      {
        scope: "FUNDED",
        challenge_id: null,
        funded_account_id: "funded-1",
        trading_account_id: "acct-1",
        instance_id: "inst-1",
        user_id: "user-1",
      },
    ];
    const { tx, queries } = scriptedTx([
      [/FROM account_lifecycles l\s+LEFT JOIN LATERAL/, () => discovery],
      [/FROM account_lifecycles WHERE id=\$1 FOR UPDATE/, () => [lifecycleRow()]],
      [/ORDER BY ordinal DESC LIMIT 1/, () => [{ trading_account_id: "acct-1", ordinal: 1 }]],
    ]);
    const locked = await lockLifecycleAuthority(
      tx,
      { by: "lifecycle", lifecycleId: "life-1" },
      { subscription: true },
    );
    expect(locked?.coverage).toEqual({ kind: "NONE" });
    expect(
      queries
        .filter((query) => /FOR UPDATE/.test(query.text))
        .map((q) => q.text.match(/FROM (\w+)/)?.[1]),
    ).toEqual([
      "trading_accounts",
      "funded_accounts",
      "funded_account_instances",
      "users",
      "account_lifecycles",
      "weekly_subscriptions",
    ]);
  });

  it("lockLifecycleAuthority retries (40001) when the authority changed under its locks", async () => {
    let calls = 0;
    const { tx } = scriptedTx([
      [
        /FROM account_lifecycles l\s+LEFT JOIN LATERAL/,
        () => {
          calls += 1;
          return [
            {
              scope: "FUNDED",
              challenge_id: null,
              funded_account_id: "funded-1",
              trading_account_id: "acct-1",
              instance_id: calls === 1 ? "inst-1" : "inst-2",
              user_id: "user-1",
            },
          ];
        },
      ],
      [/FROM account_lifecycles WHERE id=\$1 FOR UPDATE/, () => [lifecycleRow()]],
      [/ORDER BY ordinal DESC LIMIT 1/, () => [{ trading_account_id: "acct-1", ordinal: 1 }]],
    ]);
    await expect(
      lockLifecycleAuthority(
        tx,
        { by: "lifecycle", lifecycleId: "life-1" },
        { subscription: false },
      ),
    ).rejects.toMatchObject({ message: "LIFECYCLE_AUTHORITY_CHANGED", code: "40001" });
  });

  it("returns null for an unmapped account or lifecycle", async () => {
    const { tx } = scriptedTx([]);
    expect(
      await lockLifecycleAuthority(
        tx,
        { by: "account", tradingAccountId: "x" },
        { subscription: true },
      ),
    ).toBeNull();
  });
});

describe("readDatabaseRiskNow", () => {
  it("keeps the microsecond text and a millisecond Date from one clock call", async () => {
    const { tx, queries } = scriptedTx([clockHandler("2026-11-12T00:00:00.123456Z")]);
    const now = await readDatabaseRiskNow(tx);
    expect(now.text).toBe("2026-11-12T00:00:00.123456Z");
    expect(now.date.toISOString()).toBe("2026-11-12T00:00:00.123Z");
    expect(queries).toHaveLength(1);
    expect(queries[0]?.text).toContain("prop_venturas_risk_now()");
    expect(queries[0]?.text).not.toMatch(/now\(\)\s*[,)]|transaction_timestamp/i);
  });
});

describe("activity helper short circuits", () => {
  const facts: QualifyingActivityFacts = {
    tradingAccountId: "acct-1",
    source: { type: "ORDER", orderId: "o", orderType: "MARKET", status: "ACCEPTED" },
    sourceVersion: 1n,
  };
  const coverage: SubscriptionCoverage = { kind: "NONE" };

  it("returns NO_LIFECYCLE without a lifecycle or for a superseded account, with no queries", async () => {
    const { tx, queries } = scriptedTx([]);
    expect(await recordQualifyingAccountActivity(tx, null, facts, { coverage })).toEqual({
      kind: "NO_LIFECYCLE",
    });
    expect(
      await recordQualifyingAccountActivity(
        tx,
        lifecycle({ currentTradingAccountId: "acct-2" }),
        facts,
        { coverage },
      ),
    ).toEqual({ kind: "NO_LIFECYCLE" });
    expect(queries).toHaveLength(0);
  });

  it("returns NOT_QUALIFYING without queries", async () => {
    const { tx, queries } = scriptedTx([]);
    const rejected = {
      ...facts,
      source: { ...facts.source, status: "REJECTED" },
    } as QualifyingActivityFacts;
    expect(await recordQualifyingAccountActivity(tx, lifecycle(), rejected, { coverage })).toEqual({
      kind: "NOT_QUALIFYING",
    });
    expect(queries).toHaveLength(0);
  });

  it("returns DUPLICATE for a replay before any deadline check or write", async () => {
    const { tx, queries } = scriptedTx([
      [
        /FROM account_activity_events/,
        () => [{ id: "event-1", effective_at_text: T("2026-11-05T00:00:00Z") }],
      ],
    ]);
    expect(await recordQualifyingAccountActivity(tx, lifecycle(), facts, { coverage })).toEqual({
      kind: "DUPLICATE",
      eventId: "event-1",
      effectiveAtText: T("2026-11-05T00:00:00Z"),
    });
    expect(queries).toHaveLength(1);
  });

  it("records, advances the deadline and writes one outbox row in the caller's transaction", async () => {
    const effective = T("2026-11-05T00:00:00Z");
    const { tx, queries } = scriptedTx([
      clockHandler(T("2026-11-05T00:00:00Z")),
      [
        /^INSERT INTO account_activity_events/i,
        () => [{ id: "event-new", effective_at_text: effective }],
      ],
      [
        /UPDATE account_lifecycles/,
        () => [{ version: "4", deadline_text: T("2026-11-15T00:00:00Z") }],
      ],
    ]);
    const result = await recordQualifyingAccountActivity(tx, lifecycle(), facts, { coverage });
    expect(result).toMatchObject({ kind: "RECORDED", advanced: true, eventId: "event-new" });
    const texts = queries.map((query) => query.text);
    expect(texts.some((text) => /^(BEGIN|COMMIT|ROLLBACK)\b/.test(text))).toBe(false);
    expect(texts.filter((text) => /INSERT INTO outbox_messages/.test(text))).toHaveLength(1);
    expect(texts.findIndex((t) => /SAVEPOINT account_activity_record/.test(t))).toBeLessThan(
      texts.findIndex((t) => /^INSERT INTO account_activity_events/.test(t)),
    );
    const insert = queries.find((query) => /^INSERT INTO account_activity_events/.test(query.text));
    expect(insert?.text.split("VALUES")[0]).not.toContain("effective_at");
  });

  it("keeps the event but reports advanced:false when the instant does not move the deadline", async () => {
    const effective = T("2026-11-05T00:00:00Z");
    const { tx } = scriptedTx([
      clockHandler(effective),
      [
        /^INSERT INTO account_activity_events/i,
        () => [{ id: "event-new", effective_at_text: effective }],
      ],
      [/SELECT version::text AS version FROM account_lifecycles/, () => [{ version: "3" }]],
    ]);
    expect(
      await recordQualifyingAccountActivity(tx, lifecycle(), facts, { coverage }),
    ).toMatchObject({
      kind: "RECORDED",
      advanced: false,
      inactivityDeadlineText: DEADLINE,
    });
  });

  it("maps the guard's after-deadline error to BLOCKED/TERMINAL_COMMITTED through the savepoint", async () => {
    let inserts = 0;
    const handlers: Handler[] = [
      clockHandler(NOW),
      [/UPDATE account_lifecycles/, () => [{ version: "4", recorded_at: NOW }]],
      [/^INSERT INTO account_liquidation_intents/i, () => [{ id: "intent-1" }]],
    ];
    const { tx, queries } = scriptedTx(handlers);
    const original = tx.query.bind(tx);
    (tx as unknown as { query: unknown }).query = async (
      text: string,
      params: readonly unknown[],
    ) => {
      if (/^INSERT INTO account_activity_events/i.test(text.trim())) {
        inserts += 1;
        queries.push({ text: text.replace(/\s+/g, " ").trim(), params });
        throw Object.assign(new Error("ACCOUNT_ACTIVITY_AFTER_DEADLINE: x"), { code: "23514" });
      }
      return original(text, params);
    };
    // Gate samples before the deadline, the second enforcement after it.
    let clockCalls = 0;
    handlers[0] = [
      /prop_venturas_risk_now\(\) AS at\) t/,
      () => [{ text: ++clockCalls === 1 ? "2026-11-14T23:59:59.999999Z" : DEADLINE }],
    ];
    const result = await recordQualifyingAccountActivity(
      tx,
      lifecycle(),
      {
        tradingAccountId: "acct-1",
        source: { type: "ORDER", orderId: "o", orderType: "MARKET", status: "ACCEPTED" },
        sourceVersion: 1n,
      },
      { coverage: { kind: "NONE" } },
    );
    expect(result).toMatchObject({ kind: "BLOCKED", deadline: { kind: "TERMINAL_COMMITTED" } });
    expect(inserts).toBe(1);
    const texts = queries.map((query) => query.text);
    expect(texts).toContain("ROLLBACK TO SAVEPOINT account_activity_record");
    expect(
      texts.findIndex((t) => /ROLLBACK TO SAVEPOINT account_activity_record/.test(t)),
    ).toBeLessThan(texts.findIndex((t) => /^UPDATE account_lifecycles/.test(t)));
  });
});

describe("terminateAccountLifecycle", () => {
  it("updates the lifecycle first, then the termination intent, then the outbox rows", async () => {
    const now: DbInstant = { text: DEADLINE, date: new Date("2026-11-15T00:00:00.000Z") };
    const { tx, queries } = scriptedTx([
      [/^UPDATE account_lifecycles/, () => [{ version: "4", recorded_at: DEADLINE }]],
      [/^INSERT INTO account_liquidation_intents/i, () => [{ id: "intent-1" }]],
    ]);
    const result = await terminateAccountLifecycle(tx, lifecycle(), {
      reasons: ["INACTIVITY"],
      effectiveText: "2026-11-14T00:00:00.000000Z",
      now,
    });
    // inactivity-only: effective is forced to the exact row deadline (G2)
    expect(result.effectiveText).toBe(DEADLINE);
    expect(result.intentId).toBe("intent-1");
    const order = queries.map((query) => query.text.split(" ").slice(0, 3).join(" "));
    expect(order).toEqual([
      "UPDATE account_lifecycles SET",
      "INSERT INTO account_liquidation_intents",
      "INSERT INTO outbox_messages",
      "INSERT INTO outbox_messages",
    ]);
    expect(queries[0]?.params[1]).toBe(DEADLINE);
    expect(queries[0]?.params[2]).toEqual(["INACTIVITY"]);
    expect(queries[0]?.text).not.toMatch(/trading_accounts|funded_accounts|risk_breaches/);
  });

  it("sorts and de-duplicates reasons and refuses a stale version with a retryable error", async () => {
    const { tx, queries } = scriptedTx([[/^UPDATE account_lifecycles/, () => []]]);
    await expect(
      terminateAccountLifecycle(tx, lifecycle(), {
        reasons: ["UNPAID_EXPIRY", "INACTIVITY", "UNPAID_EXPIRY"],
        effectiveText: NOW,
        now: { text: NOW, date: new Date("2026-11-12T00:00:00.000Z") },
      }),
    ).rejects.toMatchObject({ message: "LIFECYCLE_VERSION_CONFLICT", code: "40001" });
    expect(queries[0]?.params[2]).toEqual(["INACTIVITY", "UNPAID_EXPIRY"]);
    expect(queries).toHaveLength(1);
  });
});

describe("openAccountLifecycle", () => {
  it("refuses a lifecycle that is not pending activation", async () => {
    const { tx, queries } = scriptedTx([]);
    await expect(openAccountLifecycle(tx, lifecycle(), undefined)).rejects.toThrow(
      "ACCOUNT_LIFECYCLE_NOT_PENDING",
    );
    expect(queries).toHaveLength(0);
  });

  it("reads one clock instant and uses it for both the activation and the deadline", async () => {
    const { tx, queries } = scriptedTx([
      clockHandler(NOW),
      [
        /^UPDATE account_lifecycles/,
        () => [{ activated_text: NOW, deadline_text: "2026-11-22T00:00:00.000000Z", version: "1" }],
      ],
    ]);
    const result = await openAccountLifecycle(
      tx,
      lifecycle({
        state: "PENDING_ACTIVATION",
        version: 0n,
        activatedAtText: null,
        inactivityDeadlineText: null,
      }),
    );
    expect(result).toEqual({
      activatedAtText: NOW,
      inactivityDeadlineText: "2026-11-22T00:00:00.000000Z",
      version: 1n,
    });
    expect(queries[1]?.params[1]).toBe(NOW);
    expect(queries[1]?.text).toContain("interval '240 hours'");
  });
});

describe("gateLifecycleForCommand", () => {
  it("is inert without a mapping", async () => {
    const { tx, queries } = scriptedTx([]);
    expect(await gateLifecycleForCommand(tx, "acct-1", "ENTRY")).toEqual({ kind: "NO_LIFECYCLE" });
    expect(queries).toHaveLength(1);
    expect(await gateLifecycleForCommand(tx, "acct-1", "ENTRY", null)).toEqual({
      kind: "NO_LIFECYCLE",
    });
  });

  it("blocks ENTRY on a superseded account without writing", async () => {
    const { tx, queries } = scriptedTx([]);
    const gate = await gateLifecycleForCommand(
      tx,
      "acct-1",
      "ENTRY",
      lifecycle({ currentTradingAccountId: "acct-2" }),
    );
    expect(gate).toMatchObject({
      kind: "BLOCKED",
      code: "ACCOUNT_NOT_ACTIVE",
      reason: "SUPERSEDED",
      committed: false,
    });
    expect(queries.some((query) => /^(INSERT|UPDATE)/.test(query.text))).toBe(false);
  });

  it.each(["RENEWAL", "PROCEED", "ADMIN_UNLOCK", "ACTIVATION", "ENTRY"] as const)(
    "refuses %s on a permanently closed lifecycle",
    async (command) => {
      const { tx, queries } = scriptedTx([clockHandler(NOW)]);
      const gate = await gateLifecycleForCommand(
        tx,
        "acct-1",
        command,
        lifecycle({ state: "PERMANENTLY_CLOSED" }),
      );
      expect(gate).toMatchObject({ kind: "BLOCKED", reason: "ALREADY_TERMINAL", committed: false });
      expect(queries.some((query) => /^(INSERT|UPDATE)/.test(query.text))).toBe(false);
    },
  );

  it("lets only ACTIVATION through a not-yet-activated lifecycle", async () => {
    const pending = lifecycle({ state: "PENDING_ACTIVATION", inactivityDeadlineText: null });
    const blocked = await gateLifecycleForCommand(
      scriptedTx([clockHandler(NOW)]).tx,
      "acct-1",
      "ENTRY",
      pending,
    );
    expect(blocked).toMatchObject({ kind: "BLOCKED", reason: "NOT_ACTIVATED" });
    const activation = await gateLifecycleForCommand(
      scriptedTx([clockHandler(NOW)]).tx,
      "acct-1",
      "ACTIVATION",
      pending,
    );
    expect(activation.kind).toBe("CLEAR");
  });

  it("returns BILLING_NOT_ENTITLED after materializing expiry, except for RENEWAL and CLOSE", async () => {
    const coverageRow = {
      id: "sub-1",
      shared: false,
      paid_through_text: "2026-11-02T00:00:00.000000Z",
      unpaid_deadline_text: "2026-11-12T00:00:00.000000Z",
    };
    const handlers = (): Handler[] => [
      [/FROM weekly_subscriptions s/, () => [coverageRow]],
      clockHandler("2026-11-05T00:00:00.000000Z"),
      [/^INSERT INTO account_lifecycle_holds/i, () => [{ id: "hold-1" }]],
      [/^INSERT INTO account_liquidation_intents/i, () => [{ id: "intent-1" }]],
    ];
    const entry = scriptedTx(handlers());
    expect(await gateLifecycleForCommand(entry.tx, "acct-1", "ENTRY", lifecycle())).toMatchObject({
      kind: "BLOCKED",
      code: "BILLING_NOT_ENTITLED",
      reason: "EXPIRED",
      committed: true,
    });
    const hold = entry.queries.find((query) => /INTO account_lifecycle_holds/.test(query.text));
    expect(hold?.params[2]).toBe("2026-11-02T00:00:00.000000Z");
    const intent = entry.queries.find((query) =>
      /INTO account_liquidation_intents/.test(query.text),
    );
    expect(intent?.params[3]).toBe("2026-11-02T00:00:00.000000Z");
    for (const command of ["RENEWAL", "CLOSE"] as const)
      expect(
        (await gateLifecycleForCommand(scriptedTx(handlers()).tx, "acct-1", command, lifecycle()))
          .kind,
      ).toBe("CLEAR");
  });

  it("does not recreate an expiry generation that already exists (replay)", async () => {
    const { tx, queries } = scriptedTx([
      [
        /FROM weekly_subscriptions s/,
        () => [
          {
            id: "sub-1",
            shared: false,
            paid_through_text: "2026-11-02T00:00:00.000000Z",
            unpaid_deadline_text: "2026-11-12T00:00:00.000000Z",
          },
        ],
      ],
      clockHandler("2026-11-05T00:00:00.000000Z"),
      [/SELECT status FROM account_lifecycle_holds/, () => [{ status: "RELEASED" }]],
    ]);
    expect(await gateLifecycleForCommand(tx, "acct-1", "ENTRY", lifecycle())).toMatchObject({
      reason: "EXPIRED",
      committed: false,
    });
    expect(queries.some((query) => /^INSERT/.test(query.text))).toBe(false);
  });

  describe("liquidation duty entry block (Phase 4)", () => {
    const dutyHandler: Handler = [
      /FROM account_liquidation_intents WHERE trading_account_id=\$1 AND state<>'RECONCILED' LIMIT 1/,
      () => [{ "?column?": 1 }],
    ];

    it("blocks ENTRY with LIQUIDATION_REQUIRED while an unreconciled intent exists, without writing", async () => {
      const { tx, queries } = scriptedTx([clockHandler(NOW), dutyHandler]);
      expect(await gateLifecycleForCommand(tx, "acct-1", "ENTRY", lifecycle())).toMatchObject({
        kind: "BLOCKED",
        code: "ACCOUNT_NOT_ACTIVE",
        reason: "LIQUIDATION_REQUIRED",
        committed: false,
      });
      const duty = queries.filter((query) => /FROM account_liquidation_intents/.test(query.text));
      expect(duty).toHaveLength(1);
      expect(duty[0]?.params).toEqual(["acct-1"]);
      expect(queries.some((query) => /^(INSERT|UPDATE|DELETE)/.test(query.text))).toBe(false);
    });

    it("lets ENTRY through when no unreconciled intent exists", async () => {
      const { tx, queries } = scriptedTx([clockHandler(NOW)]);
      expect((await gateLifecycleForCommand(tx, "acct-1", "ENTRY", lifecycle())).kind).toBe(
        "CLEAR",
      );
      expect(
        queries.filter((query) => /FROM account_liquidation_intents/.test(query.text)),
      ).toHaveLength(1);
    });

    it.each(["CLOSE", "RENEWAL", "ACTIVATION", "ADMIN_LOCK"] as const)(
      "does not read the duty table for %s",
      async (command) => {
        const { tx, queries } = scriptedTx([clockHandler(NOW), dutyHandler]);
        expect((await gateLifecycleForCommand(tx, "acct-1", command, lifecycle())).kind).toBe(
          "CLEAR",
        );
        expect(queries.some((query) => /FROM account_liquidation_intents/.test(query.text))).toBe(
          false,
        );
      },
    );
  });

  it("refuses ADMIN_UNLOCK and PROCEED while any hold is active", async () => {
    const { tx } = scriptedTx([
      clockHandler(NOW),
      [
        /FROM account_lifecycle_holds WHERE lifecycle_id=\$1 AND status='ACTIVE'/,
        () => [{ "?column?": 1 }],
      ],
    ]);
    expect(await gateLifecycleForCommand(tx, "acct-1", "ADMIN_UNLOCK", lifecycle())).toMatchObject({
      kind: "BLOCKED",
      reason: "ACTIVE_HOLD",
    });
  });
});

describe("withLifecycleSavepoint", () => {
  it("releases the savepoint on success", async () => {
    const { tx, queries } = scriptedTx([]);
    const result = await withLifecycleSavepoint(tx, "acct-1", () =>
      Promise.resolve({ done: true as const, value: 7 }),
    );
    expect(result).toEqual({ kind: "DONE", value: 7 });
    expect(queries.map((query) => query.text)).toEqual([
      "SAVEPOINT lifecycle_entry",
      "RELEASE SAVEPOINT lifecycle_entry",
    ]);
  });

  it("rolls back to the savepoint and rethrows when the body throws", async () => {
    const { tx, queries } = scriptedTx([]);
    await expect(
      withLifecycleSavepoint(tx, "acct-1", () => Promise.reject(new Error("boom"))),
    ).rejects.toThrow("boom");
    expect(queries.map((query) => query.text)).toEqual([
      "SAVEPOINT lifecycle_entry",
      "ROLLBACK TO SAVEPOINT lifecycle_entry",
      "RELEASE SAVEPOINT lifecycle_entry",
    ]);
  });

  it("undoes the entry writes then re-applies the gate when the body reports a block", async () => {
    const { tx, queries } = scriptedTx([
      [/WHERE trading_account_id=\$1$/, () => [{ lifecycle_id: "life-1", ordinal: 1 }]],
      [
        /FROM account_lifecycles WHERE id=\$1 FOR UPDATE/,
        () => [lifecycleRow({ state: "PERMANENTLY_CLOSED" })],
      ],
      [/ORDER BY ordinal DESC LIMIT 1/, () => [{ trading_account_id: "acct-1", ordinal: 1 }]],
      clockHandler(NOW),
    ]);
    const result = await withLifecycleSavepoint(tx, "acct-1", () =>
      Promise.resolve({ done: false as const }),
    );
    expect(result).toMatchObject({
      kind: "BLOCKED",
      gate: { kind: "BLOCKED", code: "ACCOUNT_NOT_ACTIVE", reason: "ALREADY_TERMINAL" },
    });
    const texts = queries.map((query) => query.text);
    expect(texts.slice(0, 3)).toEqual([
      "SAVEPOINT lifecycle_entry",
      "ROLLBACK TO SAVEPOINT lifecycle_entry",
      "RELEASE SAVEPOINT lifecycle_entry",
    ]);
  });
});

describe("releaseSatisfiedLifecycleHolds (Phase 5, Phase 4 OI-1)", () => {
  const OPERATION = "11111111-2222-4333-8444-555555555555";
  const holdsHandler = (rows: { id: string; version: string; reconciled: boolean }[]): Handler => [
    /FROM account_lifecycle_holds h/,
    () => rows,
  ];
  const coverageHandler = (paidThroughText: string | null, shared = false): Handler => [
    /FROM weekly_subscriptions s/,
    () => [{ id: "sub-1", shared, paid_through_text: paidThroughText, unpaid_deadline_text: null }],
  ];
  const updateHandler = (rowCount = 1): Handler => [
    /^UPDATE account_lifecycle_holds/,
    () => (rowCount === 1 ? [{}] : []),
  ];
  const FUTURE = "2026-11-20T00:00:00.000000Z";
  const updates = (queries: Recorded[]) =>
    queries.filter((query) => /^UPDATE account_lifecycle_holds/.test(query.text));

  it("refuses PAYOUT_PROCEED_REQUIRED, an empty reason list and a malformed operation id before any query", async () => {
    const { tx, queries } = scriptedTx([]);
    await expect(
      releaseSatisfiedLifecycleHolds(tx, lifecycle(), {
        reasons: ["SUBSCRIPTION_EXPIRY", "PAYOUT_PROCEED_REQUIRED"],
      }),
    ).rejects.toThrow("LIFECYCLE_HOLD_RELEASE_REASON_FORBIDDEN");
    await expect(releaseSatisfiedLifecycleHolds(tx, lifecycle(), { reasons: [] })).rejects.toThrow(
      "LIFECYCLE_HOLD_RELEASE_REASONS_REQUIRED",
    );
    await expect(
      releaseSatisfiedLifecycleHolds(tx, lifecycle(), { operationId: "not-a-uuid" }),
    ).rejects.toThrow("LIFECYCLE_HOLD_OPERATION_ID_INVALID");
    expect(queries).toHaveLength(0);
  });

  it("reads the holds ordered by created_at, id with the default SUBSCRIPTION_EXPIRY reason and stops when there are none", async () => {
    const { tx, queries } = scriptedTx([holdsHandler([])]);
    expect(await releaseSatisfiedLifecycleHolds(tx, lifecycle())).toEqual({
      released: 0,
      heldBack: 0,
    });
    expect(queries).toHaveLength(1);
    expect(queries[0]?.text).toMatch(/ORDER BY h\.created_at, h\.id/);
    expect(queries[0]?.text).toMatch(/i\.state='RECONCILED'/);
    expect(queries[0]?.params).toEqual(["life-1", ["SUBSCRIPTION_EXPIRY"]]);
  });

  it("releases a reconciled hold as SYSTEM when coverage is active, with the given operation id and the read version", async () => {
    const { tx, queries } = scriptedTx([
      holdsHandler([{ id: "hold-1", version: "0", reconciled: true }]),
      clockHandler(NOW),
      coverageHandler(FUTURE),
      updateHandler(),
    ]);
    expect(
      await releaseSatisfiedLifecycleHolds(tx, lifecycle(), { operationId: OPERATION }),
    ).toEqual({ released: 1, heldBack: 0 });
    const [update] = updates(queries);
    expect(update?.params).toEqual(["hold-1", "0", OPERATION]);
    expect(update?.text).toMatch(/release_actor_type='SYSTEM'/);
    expect(update?.text).toMatch(/WHERE id=\$1 AND status='ACTIVE' AND version=\$2::bigint/);
    expect(update?.text).not.toMatch(/released_by_admin_id|release_audit_event_id|released_at/);
    expect(queries.some((query) => /outbox_messages/.test(query.text))).toBe(false);
  });

  it("generates a fresh operation id when none is given and passes custom reasons through", async () => {
    const { tx, queries } = scriptedTx([
      holdsHandler([{ id: "hold-1", version: "2", reconciled: true }]),
      clockHandler(NOW),
      coverageHandler(FUTURE),
      updateHandler(),
    ]);
    await releaseSatisfiedLifecycleHolds(tx, lifecycle(), {
      reasons: ["EVALUATION_QUALIFICATION"],
    });
    expect(queries[0]?.params[1]).toEqual(["EVALUATION_QUALIFICATION"]);
    expect(String(updates(queries)[0]?.params[2])).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it("holds back a hold whose intent is not reconciled and never attempts the update", async () => {
    const { tx, queries } = scriptedTx([
      holdsHandler([
        { id: "hold-1", version: "0", reconciled: false },
        { id: "hold-2", version: "0", reconciled: true },
      ]),
      clockHandler(NOW),
      coverageHandler(FUTURE),
      updateHandler(),
    ]);
    expect(await releaseSatisfiedLifecycleHolds(tx, lifecycle())).toEqual({
      released: 1,
      heldBack: 1,
    });
    expect(updates(queries)).toHaveLength(1);
    expect(updates(queries)[0]?.params[0]).toBe("hold-2");
  });

  it.each([
    ["coverage expired (paid_through equals now)", coverageHandler(NOW)],
    ["coverage expired (paid_through before now)", coverageHandler("2026-11-01T00:00:00.000000Z")],
    ["no paid_through yet", coverageHandler(null)],
    ["a shared legacy row", coverageHandler(FUTURE, true)],
  ])("holds everything back when %s", async (_label, coverage) => {
    const { tx, queries } = scriptedTx([
      holdsHandler([{ id: "hold-1", version: "0", reconciled: true }]),
      clockHandler(NOW),
      coverage,
      updateHandler(),
    ]);
    expect(await releaseSatisfiedLifecycleHolds(tx, lifecycle())).toEqual({
      released: 0,
      heldBack: 1,
    });
    expect(updates(queries)).toHaveLength(0);
  });

  it("holds back when the lifecycle has no subscription row", async () => {
    const { tx, queries } = scriptedTx([
      holdsHandler([{ id: "hold-1", version: "0", reconciled: true }]),
      clockHandler(NOW),
    ]);
    expect(await releaseSatisfiedLifecycleHolds(tx, lifecycle())).toEqual({
      released: 0,
      heldBack: 1,
    });
    expect(updates(queries)).toHaveLength(0);
  });

  it("holds back everything on a lifecycle that is not OPEN without reading the clock or coverage", async () => {
    const { tx, queries } = scriptedTx([
      holdsHandler([{ id: "hold-1", version: "0", reconciled: true }]),
    ]);
    expect(
      await releaseSatisfiedLifecycleHolds(tx, lifecycle({ state: "PERMANENTLY_CLOSED" })),
    ).toEqual({ released: 0, heldBack: 1 });
    expect(queries).toHaveLength(1);
  });

  it("surfaces a stale hold version as a retryable conflict", async () => {
    const { tx } = scriptedTx([
      holdsHandler([{ id: "hold-1", version: "0", reconciled: true }]),
      clockHandler(NOW),
      coverageHandler(FUTURE),
      updateHandler(0),
    ]);
    await expect(releaseSatisfiedLifecycleHolds(tx, lifecycle())).rejects.toMatchObject({
      message: "LIFECYCLE_HOLD_VERSION_CONFLICT",
      code: "40001",
    });
  });

  it("reads coverage under the subscription lock, after the lifecycle was locked by the caller", async () => {
    const { tx, queries } = scriptedTx([
      holdsHandler([{ id: "hold-1", version: "0", reconciled: true }]),
      clockHandler(NOW),
      coverageHandler(FUTURE),
      updateHandler(),
    ]);
    await releaseSatisfiedLifecycleHolds(tx, lifecycle());
    const coverage = queries.find((query) => /FROM weekly_subscriptions s/.test(query.text));
    expect(coverage?.text).toMatch(/FOR UPDATE$/);
    expect(
      queries.some((query) => /account_lifecycles WHERE id=\$1 FOR UPDATE/.test(query.text)),
    ).toBe(false);
  });
});

describe("createAccountLifecycleForActivation (Phase 5, T01)", () => {
  const INPUT = { scope: "EVALUATION", challengeId: "chal-1", tradingAccountId: "acct-1" } as const;
  const insertLifecycle = (created: boolean): Handler => [
    /^INSERT INTO account_lifecycles/,
    () => (created ? [{ id: "life-1" }] : []),
  ];
  const mapping = (account: string): Handler => [
    /FROM account_lifecycle_accounts WHERE lifecycle_id=\$1 AND ordinal=1/,
    () => [{ trading_account_id: account }],
  ];
  const lockedRow: Handler[] = [
    [
      /FROM account_lifecycles WHERE id=\$1 FOR UPDATE/,
      () => [
        lifecycleRow({ scope: "EVALUATION", challenge_id: "chal-1", state: "PENDING_ACTIVATION" }),
      ],
    ],
    [/ORDER BY ordinal DESC LIMIT 1/, () => [{ trading_account_id: "acct-1", ordinal: 1 }]],
  ];

  it("inserts the pending lifecycle at version 0, then the ordinal-1 mapping, and returns it locked", async () => {
    const { tx, queries } = scriptedTx([insertLifecycle(true), mapping("acct-1"), ...lockedRow]);
    const result = await createAccountLifecycleForActivation(tx, INPUT);
    expect(result).toMatchObject({
      id: "life-1",
      currentTradingAccountId: "acct-1",
      currentOrdinal: 1,
    });
    const order = queries.map((query) => query.text.split(" ").slice(0, 3).join(" "));
    expect(order).toEqual([
      "INSERT INTO account_lifecycles",
      "INSERT INTO account_lifecycle_accounts",
      "SELECT trading_account_id FROM",
      "SELECT id, scope,",
      "SELECT trading_account_id, ordinal",
    ]);
    expect(queries[0]?.text).toMatch(
      /VALUES \(\$1, 'EVALUATION', \$2, 'PENDING_ACTIVATION', 0\) ON CONFLICT \(challenge_id\) DO NOTHING/,
    );
    expect(queries[0]?.params[1]).toBe("chal-1");
    expect(queries[1]?.params).toEqual(["acct-1", "life-1"]);
    expect(queries[1]?.text).toMatch(/\$1, \$2, 1\)/);
  });

  it("is idempotent: a replay locks the existing lifecycle first and returns it when the mapping matches", async () => {
    const { tx, queries } = scriptedTx([
      insertLifecycle(false),
      [
        /^SELECT id FROM account_lifecycles WHERE challenge_id=\$1 FOR UPDATE/,
        () => [{ id: "life-1" }],
      ],
      mapping("acct-1"),
      ...lockedRow,
    ]);
    expect((await createAccountLifecycleForActivation(tx, INPUT)).id).toBe("life-1");
    expect(queries[1]?.text).toMatch(/FOR UPDATE/);
  });

  it("refuses a replay whose first mapping names another trading account", async () => {
    const { tx } = scriptedTx([
      insertLifecycle(false),
      [
        /^SELECT id FROM account_lifecycles WHERE challenge_id=\$1 FOR UPDATE/,
        () => [{ id: "life-1" }],
      ],
      mapping("acct-other"),
    ]);
    await expect(createAccountLifecycleForActivation(tx, INPUT)).rejects.toThrow(
      "ACCOUNT_LIFECYCLE_ACTIVATION_MISMATCH",
    );
  });

  it("reports a conflict when the existing row cannot be read after the insert conflicted", async () => {
    const { tx } = scriptedTx([insertLifecycle(false)]);
    await expect(createAccountLifecycleForActivation(tx, INPUT)).rejects.toMatchObject({
      code: "40001",
    });
  });

  it("refuses any scope other than EVALUATION before touching the database", async () => {
    const { tx, queries } = scriptedTx([]);
    await expect(
      createAccountLifecycleForActivation(tx, { ...INPUT, scope: "FUNDED" } as never),
    ).rejects.toThrow("ACCOUNT_LIFECYCLE_ACTIVATION_SCOPE_INVALID");
    expect(queries).toHaveLength(0);
  });
});
