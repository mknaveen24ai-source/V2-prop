import { describe, expect, it } from "vitest";
import {
  AdoptionRunnerRefusedError,
  assertAdoptionRunnerGuards,
  canonicalJson,
  classifyAdoptionAccount,
  parseRollingAdoptionArguments,
  sha256Hex,
  statusClassOf,
  type AccountClassificationFacts,
  type AdoptionRunnerGuardInput,
} from "./rolling-adoption-manifest.js";
import {
  ROLLING_ADOPTION_IMMUTABLE_EXCLUSIONS,
  ROLLING_ADOPTION_IMMUTABLE_TABLES,
  findUncoveredImmutableTables,
} from "./rolling-adoption-verify.js";

/** PV-ROLLING-MODEL-002 Phase 9 (U2): pure tests of the manifest classifier, hashing, runner guards and arguments. */

const NOW = "2026-11-10T12:00:00.000000Z";
const SHA = "a".repeat(64);

function facts(overrides: Partial<AccountClassificationFacts> = {}): AccountClassificationFacts {
  return {
    account: {
      id: "acc",
      userId: "usr",
      purpose: "CHALLENGE",
      status: "ACTIVE",
      activatedAtText: "2026-11-09T08:00:00.000000Z",
    },
    attempts: [
      {
        challengeId: "chl",
        challengeUserId: "usr",
        challengeType: "ONE_STEP",
        challengeStatus: "ACTIVE",
      },
    ],
    fundedAccountIds: [],
    subscription: {
      id: "sub",
      paidThroughText: "2026-11-16T00:00:00.000000Z",
      billingState: "PAID",
      weeklyFee: "9.00000000",
      renewalAnchorText: "2026-11-09T00:00:00.000000Z",
      shared: false,
      legacyOrAdopted: true,
      rolling: false,
    },
    legacyPeriods: { count: 1, firstCreatedAtText: "2026-11-09T08:00:00.000000Z" },
    counts: { orders: 0, executions: 0, beforeActivation: 0, afterNow: 0 },
    lastActivity: null,
    mapped: false,
    adopted: false,
    lifecycleOfChallengeMappedElsewhere: false,
    otherLiveAccountsOfChallenge: 0,
    nowText: NOW,
    ...overrides,
  };
}

describe("classifyAdoptionAccount", () => {
  it("adopts a non-shared evaluation account with the full evidence", () => {
    const entry = classifyAdoptionAccount(facts());
    expect(entry.class).toBe("ADOPT_OPEN");
    expect(entry.reasons).toEqual(["ADOPTABLE"]);
    expect(entry.quarantineReason).toBeNull();
    expect(entry.plan).toBe("ONE_STEP");
    expect(entry.evidenceGaps).toEqual([]);
  });

  it("is deterministic and puts every account in exactly one class", () => {
    const first = classifyAdoptionAccount(facts());
    expect(canonicalJson(classifyAdoptionAccount(facts()))).toBe(canonicalJson(first));
  });

  const gaps: readonly (readonly [string, Partial<AccountClassificationFacts>, string])[] = [
    [
      "a shared row",
      { subscription: { ...facts().subscription!, shared: true } },
      "SUBSCRIPTION_SHARED",
    ],
    ["a missing subscription", { subscription: null }, "SUBSCRIPTION_MISSING"],
    [
      "a missing paid_through",
      { subscription: { ...facts().subscription!, paidThroughText: null } },
      "PAID_THROUGH_MISSING",
    ],
    [
      "no settled period",
      { legacyPeriods: { count: 0, firstCreatedAtText: null } },
      "PERIOD_EVIDENCE_MISSING",
    ],
    [
      "a missing activation",
      { account: { ...facts().account, activatedAtText: null } },
      "ACTIVATED_AT_MISSING",
    ],
    [
      "a future activation",
      { account: { ...facts().account, activatedAtText: "2026-11-11T00:00:00.000000Z" } },
      "ACTIVATION_IN_FUTURE",
    ],
    [
      "a source before activation",
      { counts: { orders: 1, executions: 0, beforeActivation: 1, afterNow: 0 } },
      "SOURCE_BEFORE_ACTIVATION",
    ],
    [
      "last activity at activation",
      {
        lastActivity: {
          atText: "2026-11-09T08:00:00.000000Z",
          sourceType: "ORDER",
          sourceId: "o",
          eventKind: "ORDER_ACCEPTED",
          actorClass: "TRADER",
          reasonCode: "ORDER_ACCEPTED",
          sourceVersion: "0",
        } as unknown as NonNullable<AccountClassificationFacts["lastActivity"]>,
      },
      "ACTIVITY_NOT_AFTER_ACTIVATION",
    ],
    [
      "a foreign lineage",
      {
        attempts: [
          {
            challengeId: "chl",
            challengeUserId: "other",
            challengeType: "ONE_STEP",
            challengeStatus: "ACTIVE",
          },
        ],
      },
      "LINEAGE_INVALID",
    ],
    [
      "a second live account",
      { otherLiveAccountsOfChallenge: 1 },
      "CHALLENGE_HAS_MULTIPLE_LIVE_ACCOUNTS",
    ],
    [
      "a BREACH_PROCESSING account",
      { account: { ...facts().account, status: "BREACH_PROCESSING" } },
      "BREACH_PROCESSING",
    ],
  ];
  it.each(gaps)("quarantines %s and names the gap", (_name, overrides, code) => {
    const entry = classifyAdoptionAccount(facts(overrides));
    expect(entry.class).toBe("QUARANTINE_BLOCKING");
    expect(entry.reasons).toContain(code);
    expect(entry.quarantineReason).toContain(code);
    expect(entry.quarantineReason?.length ?? 0).toBeGreaterThanOrEqual(20);
    expect(entry.quarantineReason?.length ?? 0).toBeLessThanOrEqual(4000);
  });

  it("never adopts a FUNDED purpose", () => {
    const entry = classifyAdoptionAccount(
      facts({ account: { ...facts().account, purpose: "FUNDED" } }),
    );
    expect(entry.class).toBe("QUARANTINE_BLOCKING");
    expect(entry.reasons).toContain("FUNDED_PURPOSE_NOT_ADOPTABLE");
  });

  it("excludes competition and terminal accounts and quarantines pending ones without blocking", () => {
    expect(
      classifyAdoptionAccount(facts({ account: { ...facts().account, purpose: "COMPETITION" } }))
        .class,
    ).toBe("EXCLUDED");
    for (const status of ["FAILED", "CLOSED", "ARCHIVED"])
      expect(
        classifyAdoptionAccount(facts({ account: { ...facts().account, status } })).class,
      ).toBe("EXCLUDED");
    expect(
      classifyAdoptionAccount(facts({ account: { ...facts().account, status: "PENDING" } })).class,
    ).toBe("QUARANTINE_NONBLOCKING");
  });

  it("maps statuses to status classes", () => {
    expect(
      ["ACTIVE", "LOCKED", "PENDING", "BREACH_PROCESSING", "FAILED"].map(statusClassOf),
    ).toEqual(["LIVE", "LIVE", "PENDING", "BREACH_PROCESSING", "TERMINAL"]);
  });
});

describe("canonicalJson and sha256Hex", () => {
  it("sorts keys recursively, drops undefined and is stable", () => {
    expect(canonicalJson({ b: 1, a: { d: [2, { y: 1, x: undefined }], c: null } })).toBe(
      '{"a":{"c":null,"d":[2,{"y":1}]},"b":1}',
    );
    expect(sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });
});

describe("assertAdoptionRunnerGuards (R11)", () => {
  const base: AdoptionRunnerGuardInput = {
    command: "adopt",
    appEnv: "local",
    currentDatabase: "propfirm_v2",
    appliedMigrations: 67,
    expectDatabase: "propfirm_v2",
    expectMigrations: 67,
    manifestSha256: SHA,
  };
  const refusal = (input: AdoptionRunnerGuardInput): string => {
    try {
      assertAdoptionRunnerGuards(input);
    } catch (error) {
      expect(error).toBeInstanceOf(AdoptionRunnerRefusedError);
      return (error as AdoptionRunnerRefusedError).code;
    }
    return "ACCEPTED";
  };

  it("accepts local (development) and test with every expectation met", () => {
    expect(refusal(base)).toBe("ACCEPTED");
    expect(refusal({ ...base, appEnv: "test" })).toBe("ACCEPTED");
    expect(refusal({ ...base, command: "manifest", manifestSha256: undefined })).toBe("ACCEPTED");
  });

  it("refuses production, staging, an invalid name and an unset environment", () => {
    for (const appEnv of ["production", "staging", "development", "", undefined, "Local"])
      expect(refusal({ ...base, appEnv })).toBe("ADOPTION_ENVIRONMENT_REFUSED");
  });

  it("refuses a missing, wrong-database or wrong-count expectation", () => {
    expect(refusal({ ...base, expectDatabase: undefined })).toBe("ADOPTION_EXPECTATION_REQUIRED");
    expect(refusal({ ...base, expectMigrations: undefined })).toBe("ADOPTION_EXPECTATION_REQUIRED");
    expect(refusal({ ...base, expectDatabase: "other" })).toBe("ADOPTION_DATABASE_MISMATCH");
    expect(refusal({ ...base, expectMigrations: 66 })).toBe("ADOPTION_MIGRATION_COUNT_MISMATCH");
  });

  it("requires a well-formed manifest sha for adopt and activate only", () => {
    for (const command of ["adopt", "activate"] as const) {
      expect(refusal({ ...base, command, manifestSha256: undefined })).toBe(
        "ADOPTION_MANIFEST_SHA_REQUIRED",
      );
      expect(refusal({ ...base, command, manifestSha256: "xyz" })).toBe(
        "ADOPTION_MANIFEST_SHA_REQUIRED",
      );
    }
    for (const command of ["manifest", "freeze", "verify", "abort"] as const)
      expect(refusal({ ...base, command, manifestSha256: undefined })).toBe("ACCEPTED");
  });
});

describe("parseRollingAdoptionArguments", () => {
  it("parses the command and flags", () => {
    expect(
      parseRollingAdoptionArguments([
        "adopt",
        "--expect-database",
        "d",
        "--expect-migrations",
        "67",
        "--manifest-sha256",
        SHA,
        "--out",
        "m.json",
      ]),
    ).toEqual({
      command: "adopt",
      expectDatabase: "d",
      expectMigrations: 67,
      manifestSha256: SHA,
      out: "m.json",
    });
    expect(parseRollingAdoptionArguments(["freeze"])).toEqual({
      command: "freeze",
      expectDatabase: undefined,
      expectMigrations: undefined,
      manifestSha256: undefined,
      out: undefined,
    });
  });

  it("rejects an unknown command, unknown or repeated flags and valueless flags", () => {
    expect(() => parseRollingAdoptionArguments([])).toThrow(/usage/);
    expect(() => parseRollingAdoptionArguments(["delete"])).toThrow(/usage/);
    expect(() => parseRollingAdoptionArguments(["manifest", "--force", "1"])).toThrow(
      /unknown argument/,
    );
    expect(() => parseRollingAdoptionArguments(["manifest", "--out"])).toThrow(/needs a value/);
    expect(() => parseRollingAdoptionArguments(["manifest", "--out", "--expect-database"])).toThrow(
      /needs a value/,
    );
    expect(() => parseRollingAdoptionArguments(["manifest", "--out", "a", "--out", "b"])).toThrow(
      /twice/,
    );
    expect(() => parseRollingAdoptionArguments(["manifest", "--expect-migrations", "-1"])).toThrow(
      /needs a value|integer/,
    );
    expect(() => parseRollingAdoptionArguments(["manifest", "--expect-migrations", "6x"])).toThrow(
      /integer/,
    );
  });
});

describe("immutable table pinning", () => {
  it("flags a financial-looking table that is neither pinned nor excluded", () => {
    expect(
      findUncoveredImmutableTables(["ledger_new", "payout_requests", "risk_flags", "users"]),
    ).toEqual(["ledger_new"]);
    expect(
      findUncoveredImmutableTables(["payment_future", "affiliate_commission_new", "trade_new"]),
    ).toEqual(["affiliate_commission_new", "payment_future", "trade_new"]);
  });

  it("never pins and excludes the same table", () => {
    for (const table of Object.keys(ROLLING_ADOPTION_IMMUTABLE_EXCLUSIONS))
      expect(table in ROLLING_ADOPTION_IMMUTABLE_TABLES).toBe(false);
  });
});

describe("DEPLOY-BOOT guard matrix (environment x flag x command)", () => {
  const base: AdoptionRunnerGuardInput = {
    command: "freeze",
    appEnv: "local",
    currentDatabase: "propfirm_v2",
    appliedMigrations: 69,
    expectDatabase: "propfirm_v2",
    expectMigrations: 69,
    manifestSha256: SHA,
  };
  const outcome = (input: AdoptionRunnerGuardInput): string => {
    try {
      assertAdoptionRunnerGuards(input);
    } catch (error) {
      expect(error).toBeInstanceOf(AdoptionRunnerRefusedError);
      return (error as AdoptionRunnerRefusedError).code;
    }
    return "ACCEPTED";
  };
  const reviewed = ["manifest", "freeze", "adopt", "verify", "activate", "abort"] as const;

  it("local and test run every reviewed command with or without the flag (behaviour unchanged)", () => {
    for (const appEnv of ["local", "test"])
      for (const command of reviewed)
        for (const confirmEnvironment of [undefined, appEnv, "production", "nonsense"])
          expect(outcome({ ...base, appEnv, command, confirmEnvironment })).toBe("ACCEPTED");
  });

  it("staging and production refuse every reviewed command without the flag or with a different value", () => {
    for (const appEnv of ["staging", "production"])
      for (const command of reviewed)
        for (const confirmEnvironment of [
          undefined,
          "",
          "local",
          "test",
          appEnv === "staging" ? "production" : "staging",
          appEnv.toUpperCase(),
          ` ${appEnv}`,
        ])
          expect(outcome({ ...base, appEnv, command, confirmEnvironment })).toBe(
            "ADOPTION_ENVIRONMENT_REFUSED",
          );
  });

  it("staging and production accept every reviewed command with the exact environment name", () => {
    for (const appEnv of ["staging", "production"])
      for (const command of reviewed)
        expect(outcome({ ...base, appEnv, command, confirmEnvironment: appEnv })).toBe("ACCEPTED");
  });

  it("an unset or unknown environment is refused even with a matching flag", () => {
    for (const appEnv of [undefined, "", "development", "Local", "prod"])
      for (const command of reviewed)
        expect(outcome({ ...base, appEnv, command, confirmEnvironment: appEnv })).toBe(
          "ADOPTION_ENVIRONMENT_REFUSED",
        );
  });

  it("the flag never bypasses the database, count and manifest guards", () => {
    const prod = { ...base, appEnv: "production", confirmEnvironment: "production" };
    expect(outcome({ ...prod, expectDatabase: undefined })).toBe("ADOPTION_EXPECTATION_REQUIRED");
    expect(outcome({ ...prod, expectMigrations: undefined })).toBe("ADOPTION_EXPECTATION_REQUIRED");
    expect(outcome({ ...prod, expectDatabase: "other" })).toBe("ADOPTION_DATABASE_MISMATCH");
    expect(outcome({ ...prod, expectMigrations: 68 })).toBe("ADOPTION_MIGRATION_COUNT_MISMATCH");
    for (const command of ["adopt", "activate"] as const)
      expect(outcome({ ...prod, command, manifestSha256: undefined })).toBe(
        "ADOPTION_MANIFEST_SHA_REQUIRED",
      );
  });

  it("bootstrap-empty needs no flag and no manifest sha in any known environment, but keeps the other guards", () => {
    for (const appEnv of ["local", "test", "staging", "production"]) {
      const input = {
        ...base,
        appEnv,
        command: "bootstrap-empty" as const,
        manifestSha256: undefined,
      };
      expect(outcome(input)).toBe("ACCEPTED");
      expect(outcome({ ...input, confirmEnvironment: "staging" })).toBe("ACCEPTED");
      expect(outcome({ ...input, expectDatabase: undefined })).toBe(
        "ADOPTION_EXPECTATION_REQUIRED",
      );
      expect(outcome({ ...input, expectDatabase: "other" })).toBe("ADOPTION_DATABASE_MISMATCH");
      expect(outcome({ ...input, expectMigrations: 1 })).toBe("ADOPTION_MIGRATION_COUNT_MISMATCH");
    }
    for (const appEnv of [undefined, "", "development", "Production"])
      expect(outcome({ ...base, appEnv, command: "bootstrap-empty" })).toBe(
        "ADOPTION_ENVIRONMENT_REFUSED",
      );
  });

  it("parses --confirm-environment and bootstrap-empty, and rejects a repeated or valueless flag", () => {
    expect(
      parseRollingAdoptionArguments([
        "bootstrap-empty",
        "--expect-database",
        "d",
        "--expect-migrations",
        "69",
      ]),
    ).toMatchObject({ command: "bootstrap-empty", confirmEnvironment: undefined });
    expect(
      parseRollingAdoptionArguments(["freeze", "--confirm-environment", "production"]),
    ).toMatchObject({ command: "freeze", confirmEnvironment: "production" });
    expect(() => parseRollingAdoptionArguments(["freeze", "--confirm-environment"])).toThrow(
      /needs a value/,
    );
    expect(() =>
      parseRollingAdoptionArguments([
        "freeze",
        "--confirm-environment",
        "staging",
        "--confirm-environment",
        "staging",
      ]),
    ).toThrow(/twice/);
  });
});
