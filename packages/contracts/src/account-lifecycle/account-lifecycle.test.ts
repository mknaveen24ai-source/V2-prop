import { describe, expect, expectTypeOf, it } from "vitest";
import * as root from "../index.js";
import { ERROR_CODE_PATTERN } from "../errors/index.js";
import type { AccountLifecycleHoldId, AccountLifecycleId } from "../ids/index.js";
import {
  ACCOUNT_ACTIVITY_ACTOR_CLASSES,
  ACCOUNT_ACTIVITY_EVENT_KINDS,
  ACCOUNT_ACTIVITY_SOURCE_TYPES,
  ACCOUNT_INACTIVITY_DURATION_HOURS,
  ACCOUNT_INACTIVITY_DURATION_SECONDS,
  ACCOUNT_LIFECYCLE_ADOPTION_DISPOSITIONS,
  ACCOUNT_LIFECYCLE_ERROR_CODES,
  ACCOUNT_LIFECYCLE_EVENT_NAMES,
  ACCOUNT_LIFECYCLE_HOLD_REASONS,
  ACCOUNT_LIFECYCLE_HOLD_RELEASE_ACTORS,
  ACCOUNT_LIFECYCLE_HOLD_STATUSES,
  ACCOUNT_LIFECYCLE_SCOPES,
  ACCOUNT_LIFECYCLE_STATES,
  ACCOUNT_LIFECYCLE_TERMINAL_REASONS,
  ACCOUNT_LIQUIDATION_ATTEMPT_OUTCOMES,
  ACCOUNT_LIQUIDATION_CAUSES,
  ACCOUNT_LIQUIDATION_INTENT_STATES,
  ACCOUNT_SUBSCRIPTION_COVERAGES,
  EVALUATION_QUALIFICATION_STATUSES,
  PAYOUT_PROCEED_PAYOUT_STATUSES,
  PAYOUT_SETTLEMENT_MODES,
  accountLifecycleEventEnvelopeSchema,
  accountLifecycleViewSchema,
  canonicalizeAccountLifecycleTerminalReasons,
} from "./index.js";

const UUID_A = "11111111-1111-4111-8111-111111111111";
const UUID_B = "22222222-2222-4222-8222-222222222222";

const VOCABULARIES: readonly (readonly [string, readonly string[], readonly string[]])[] = [
  ["ACCOUNT_LIFECYCLE_SCOPES", ACCOUNT_LIFECYCLE_SCOPES, ["EVALUATION", "FUNDED"]],
  [
    "ACCOUNT_LIFECYCLE_STATES",
    ACCOUNT_LIFECYCLE_STATES,
    ["PENDING_ACTIVATION", "OPEN", "COMPLETED", "PERMANENTLY_CLOSED"],
  ],
  [
    "ACCOUNT_LIFECYCLE_TERMINAL_REASONS",
    ACCOUNT_LIFECYCLE_TERMINAL_REASONS,
    ["INACTIVITY", "UNPAID_EXPIRY", "RISK_BREACH"],
  ],
  [
    "ACCOUNT_LIFECYCLE_HOLD_REASONS",
    ACCOUNT_LIFECYCLE_HOLD_REASONS,
    ["SUBSCRIPTION_EXPIRY", "EVALUATION_QUALIFICATION", "PAYOUT_PROCEED_REQUIRED"],
  ],
  ["ACCOUNT_LIFECYCLE_HOLD_STATUSES", ACCOUNT_LIFECYCLE_HOLD_STATUSES, ["ACTIVE", "RELEASED"]],
  [
    "ACCOUNT_LIFECYCLE_HOLD_RELEASE_ACTORS",
    ACCOUNT_LIFECYCLE_HOLD_RELEASE_ACTORS,
    ["ADMIN", "SYSTEM"],
  ],
  ["ACCOUNT_ACTIVITY_SOURCE_TYPES", ACCOUNT_ACTIVITY_SOURCE_TYPES, ["ORDER", "TRADE_EXECUTION"]],
  [
    "ACCOUNT_ACTIVITY_EVENT_KINDS",
    ACCOUNT_ACTIVITY_EVENT_KINDS,
    ["ORDER_ACCEPTED", "TRADE_OPENED", "TRADE_CLOSED"],
  ],
  [
    "ACCOUNT_ACTIVITY_ACTOR_CLASSES",
    ACCOUNT_ACTIVITY_ACTOR_CLASSES,
    ["TRADER", "TRADER_AUTOMATION"],
  ],
  [
    "ACCOUNT_LIQUIDATION_CAUSES",
    ACCOUNT_LIQUIDATION_CAUSES,
    ["SUBSCRIPTION_EXPIRY", "EVALUATION_QUALIFICATION", "ACCOUNT_TERMINATION"],
  ],
  [
    "ACCOUNT_LIQUIDATION_INTENT_STATES",
    ACCOUNT_LIQUIDATION_INTENT_STATES,
    [
      "REQUIRED",
      "CANCELLING",
      "CLOSING",
      "WAITING_EXECUTABLE_MARKET",
      "RETRY_REQUIRED",
      "RECONCILED",
    ],
  ],
  [
    "ACCOUNT_LIQUIDATION_ATTEMPT_OUTCOMES",
    ACCOUNT_LIQUIDATION_ATTEMPT_OUTCOMES,
    ["PENDING", "SETTLED", "PARTIALLY_SETTLED", "FAILED"],
  ],
  [
    "EVALUATION_QUALIFICATION_STATUSES",
    EVALUATION_QUALIFICATION_STATUSES,
    ["QUALIFIED_PENDING_LIQUIDATION", "RECONCILED", "REVIEW_REQUIRED", "RISK_BLOCKED"],
  ],
  ["PAYOUT_SETTLEMENT_MODES", PAYOUT_SETTLEMENT_MODES, ["FULL", "PARTIAL"]],
  [
    "PAYOUT_PROCEED_PAYOUT_STATUSES",
    PAYOUT_PROCEED_PAYOUT_STATUSES,
    ["PAID", "REJECTED", "CANCELLED"],
  ],
  [
    "ACCOUNT_LIFECYCLE_ADOPTION_DISPOSITIONS",
    ACCOUNT_LIFECYCLE_ADOPTION_DISPOSITIONS,
    ["ADOPTED", "QUARANTINED"],
  ],
  [
    "ACCOUNT_SUBSCRIPTION_COVERAGES",
    ACCOUNT_SUBSCRIPTION_COVERAGES,
    ["PENDING", "ACTIVE", "EXPIRED", "ENDED"],
  ],
];

type View = Record<string, unknown> & {
  subscription: Record<string, unknown>;
  inactivity: Record<string, unknown>;
  liquidation: Record<string, unknown>;
  permissions: Record<string, unknown>;
  terminal: unknown;
};

function openView(): View {
  return {
    accountId: UUID_A,
    lifecycleId: UUID_B,
    version: "3",
    serverNow: "2026-11-01T12:00:00.000Z",
    activatedAt: "2026-10-30T12:00:00.000Z",
    state: "OPEN",
    subscription: {
      id: UUID_A,
      paidThrough: "2026-11-06T12:00:00.000Z",
      unpaidTerminationAt: null,
      coverage: "ACTIVE",
      weeklyPrice: "49.00000000",
      currency: "USD",
      purchasableWeeks: [1, 2, 3],
      canRenew: true,
      blockedReasons: [],
    },
    inactivity: {
      lastQualifyingActivityAt: "2026-10-31T12:00:00.000Z",
      lastQualifyingActivityKind: "TRADE_OPENED",
      deadlineAt: "2026-11-10T12:00:00.000Z",
      durationSeconds: 864000,
    },
    holds: [],
    liquidation: { required: false, state: null, reason: null },
    permissions: { canOpenExposure: true, canRequestPayout: false },
    terminal: null,
  };
}

function pendingView(): View {
  const view = openView();
  return {
    ...view,
    state: "PENDING_ACTIVATION",
    activatedAt: null,
    inactivity: {
      lastQualifyingActivityAt: null,
      lastQualifyingActivityKind: null,
      deadlineAt: null,
      durationSeconds: 864000,
    },
  };
}

function closedView(): View {
  return {
    ...openView(),
    state: "PERMANENTLY_CLOSED",
    terminal: {
      effectiveAt: "2026-11-01T11:00:00.000Z",
      reason: "INACTIVITY",
      reasons: ["INACTIVITY", "UNPAID_EXPIRY"],
    },
  };
}

function envelope(): Record<string, unknown> {
  return {
    eventType: "AccountPermanentlyClosed",
    schemaVersion: 1,
    operationId: UUID_A,
    aggregateId: UUID_B,
    aggregateVersion: "7",
    correlationId: "corr-1",
    occurredAt: "2026-11-01T12:00:00.000Z",
  };
}

describe("account lifecycle contract vocabularies", () => {
  it.each(VOCABULARIES)("%s has the designed values in order without duplicates", (_n, a, e) => {
    expect([...a]).toEqual(e);
    expect(new Set(a).size).toBe(a.length);
  });

  it("names exactly the sixteen lifecycle events in PascalCase", () => {
    expect([...ACCOUNT_LIFECYCLE_EVENT_NAMES]).toEqual([
      "SubscriptionActivated",
      "SubscriptionExtended",
      "SubscriptionRenewed",
      "AccountSubscriptionExpired",
      "AccountLiquidationRequired",
      "AccountLiquidationReconciled",
      "AccountQualifyingActivityRecorded",
      "AccountPermanentlyClosed",
      "EvaluationQualified",
      "EvaluationLiquidationReconciled",
      "EvaluationPhaseAdvanced",
      "FundedSubscriptionActivationRequired",
      "FundedActivated",
      "PayoutRequested",
      "PayoutSettled",
      "PayoutProceedAuthorized",
    ]);
    for (const name of ACCOUNT_LIFECYCLE_EVENT_NAMES) expect(name).toMatch(/^[A-Z][A-Za-z]+$/);
  });

  it("uses safe unique UPPER_SNAKE_CASE error codes", () => {
    for (const code of ACCOUNT_LIFECYCLE_ERROR_CODES) expect(code).toMatch(ERROR_CODE_PATTERN);
    expect(new Set(ACCOUNT_LIFECYCLE_ERROR_CODES).size).toBe(ACCOUNT_LIFECYCLE_ERROR_CODES.length);
  });

  it("keeps the 240 hour duration consistent in hours and seconds", () => {
    expect(ACCOUNT_INACTIVITY_DURATION_SECONDS).toBe(ACCOUNT_INACTIVITY_DURATION_HOURS * 3600);
    expect(ACCOUNT_INACTIVITY_DURATION_SECONDS).toBe(864000);
    expect(ACCOUNT_INACTIVITY_DURATION_HOURS).toBe(240);
  });
});

describe("accountLifecycleViewSchema", () => {
  it("accepts open, pending-activation and permanently-closed views", () => {
    expect(accountLifecycleViewSchema.safeParse(openView()).success).toBe(true);
    expect(accountLifecycleViewSchema.safeParse(pendingView()).success).toBe(true);
    expect(accountLifecycleViewSchema.safeParse(closedView()).success).toBe(true);
  });

  it("rejects unknown keys at every level", () => {
    const bad = [
      { ...openView(), extra: 1 },
      { ...openView(), subscription: { ...openView().subscription, extra: 1 } },
      { ...openView(), inactivity: { ...openView().inactivity, extra: 1 } },
      { ...openView(), liquidation: { ...openView().liquidation, extra: 1 } },
      { ...openView(), permissions: { ...openView().permissions, extra: 1 } },
      {
        ...openView(),
        holds: [
          { reason: "SUBSCRIPTION_EXPIRY", since: "2026-11-01T12:00:00Z", sourceId: "x", extra: 1 },
        ],
      },
      {
        ...closedView(),
        terminal: { ...(closedView().terminal as object), extra: 1 },
      },
    ];
    for (const view of bad) expect(accountLifecycleViewSchema.safeParse(view).success).toBe(false);
  });

  it("rejects invalid field values", () => {
    const base = openView();
    const bad: unknown[] = [
      { ...base, inactivity: { ...base.inactivity, durationSeconds: 86400 } },
      { ...base, version: "01" },
      { ...base, version: "-1" },
      { ...base, version: 3 },
      { ...base, state: "SUSPENDED" },
      { ...base, terminal: closedView().terminal },
      { ...closedView(), terminal: null },
      { ...pendingView(), activatedAt: "2026-10-30T12:00:00.000Z" },
      { ...base, inactivity: { ...base.inactivity, deadlineAt: "2026-10-29T12:00:00.000Z" } },
      { ...base, subscription: { ...base.subscription, weeklyPrice: "49.00" } },
      {
        ...closedView(),
        terminal: {
          effectiveAt: "2026-11-01T11:00:00.000Z",
          reason: "RISK_BREACH",
          reasons: ["INACTIVITY"],
        },
      },
    ];
    for (const view of bad) expect(accountLifecycleViewSchema.safeParse(view).success).toBe(false);
  });

  it("has no expiry mirror in its key sets", () => {
    expect(Object.keys(accountLifecycleViewSchema.parse(openView())).sort()).toEqual(
      [
        "accountId",
        "lifecycleId",
        "version",
        "serverNow",
        "activatedAt",
        "state",
        "subscription",
        "inactivity",
        "holds",
        "liquidation",
        "permissions",
        "terminal",
      ].sort(),
    );
    expect(Object.keys(accountLifecycleViewSchema.parse(openView()).subscription).sort()).toEqual(
      [
        "id",
        "paidThrough",
        "unpaidTerminationAt",
        "coverage",
        "weeklyPrice",
        "currency",
        "purchasableWeeks",
        "canRenew",
        "blockedReasons",
      ].sort(),
    );
  });
});

describe("accountLifecycleEventEnvelopeSchema", () => {
  it("accepts a valid envelope", () => {
    expect(accountLifecycleEventEnvelopeSchema.safeParse(envelope()).success).toBe(true);
  });

  it("rejects malformed envelopes", () => {
    const bad = [
      { ...envelope(), schemaVersion: 2 },
      { ...envelope(), eventType: "Unknown" },
      { ...envelope(), operationId: "not-a-uuid" },
      { ...envelope(), aggregateVersion: "1e3" },
      { ...envelope(), correlationId: "" },
      { ...envelope(), extra: true },
    ];
    for (const value of bad) {
      expect(accountLifecycleEventEnvelopeSchema.safeParse(value).success).toBe(false);
    }
  });
});

describe("account lifecycle helpers and exports", () => {
  it("canonicalizes terminal reasons as a sorted distinct set", () => {
    expect(
      canonicalizeAccountLifecycleTerminalReasons(["RISK_BREACH", "INACTIVITY", "INACTIVITY"]),
    ).toEqual(["INACTIVITY", "RISK_BREACH"]);
    expect(canonicalizeAccountLifecycleTerminalReasons(["UNPAID_EXPIRY", "INACTIVITY"])).toEqual([
      "INACTIVITY",
      "UNPAID_EXPIRY",
    ]);
  });

  it("keeps lifecycle ids nominally distinct", () => {
    expectTypeOf<AccountLifecycleId>().not.toEqualTypeOf<AccountLifecycleHoldId>();
    expectTypeOf<AccountLifecycleId>().not.toMatchTypeOf<AccountLifecycleHoldId>();
    expectTypeOf<AccountLifecycleHoldId>().not.toMatchTypeOf<AccountLifecycleId>();
    expectTypeOf<AccountLifecycleId>().toMatchTypeOf<string>();
    expectTypeOf<string>().not.toMatchTypeOf<AccountLifecycleId>();
  });

  it("is re-exported from the package root", () => {
    expect(root.accountLifecycleViewSchema).toBe(accountLifecycleViewSchema);
    expect(root.ACCOUNT_LIFECYCLE_STATES).toBe(ACCOUNT_LIFECYCLE_STATES);
  });
});
