import { describe, expect, it } from "vitest";
import {
  assertAttemptTransition,
  assertChallengeTransition,
  assertPhaseTransition,
  assertResetEligible,
  assertReviewable,
  deadlineFrom,
  displayNumberNamespace,
  formatPublicAccountId,
  phaseTargets,
} from "./challenge-domain.js";

describe("Challenge domain", () => {
  it("keeps the canonical target configuration for every product type", () => {
    expect(phaseTargets("ONE_STEP")).toEqual(["15"]);
    expect(phaseTargets("TWO_STEP")).toEqual(["7.5", "7.5"]);
    expect(phaseTargets("THREE_STEP")).toEqual(["6", "6", "6"]);
  });

  it("formats one-, two-, and three-step public IDs from one numeric lineage", () => {
    expect(formatPublicAccountId("ONE_STEP", 1, 421n)).toBe("1S000421");
    expect(formatPublicAccountId("TWO_STEP", 1, 421n)).toBe("2S1P000421");
    expect(formatPublicAccountId("TWO_STEP", 2, 421n)).toBe("2S2P000421");
    expect(formatPublicAccountId("THREE_STEP", 1, 421n)).toBe("3S1P000421");
    expect(formatPublicAccountId("THREE_STEP", 2, 421n)).toBe("3S2P000421");
    expect(formatPublicAccountId("THREE_STEP", 3, 421n)).toBe("3S3P000421");
  });

  it("uses the canonical type-separated display-number namespaces", () => {
    expect(displayNumberNamespace("ONE_STEP")).toBe("CHALLENGE_1S");
    expect(displayNumberNamespace("TWO_STEP")).toBe("CHALLENGE_2S");
    expect(displayNumberNamespace("THREE_STEP")).toBe("CHALLENGE_3S");
  });

  it("uses reset suffix N-1 without renaming previous attempts", () => {
    expect(formatPublicAccountId("TWO_STEP", 2, 421n, 1)).toBe("2S2P000421");
    expect(formatPublicAccountId("TWO_STEP", 2, 421n, 2)).toBe("2S2P000421-R1");
    expect(formatPublicAccountId("TWO_STEP", 2, 421n, 3)).toBe("2S2P000421-R2");
  });

  it("adds exactly 30 days to the authoritative activation instant", () => {
    expect(deadlineFrom(new Date("2026-08-30T00:00:00.000Z"))).toEqual(
      new Date("2026-09-29T00:00:00.000Z"),
    );
  });

  it("allows the canonical Challenge, Phase, and Attempt review transitions", () => {
    expect(() => assertChallengeTransition("ACTIVE", "PENDING_ADMIN_REVIEW")).not.toThrow();
    expect(() => assertPhaseTransition("PENDING_ADMIN_REVIEW", "HELD")).not.toThrow();
    expect(() => assertAttemptTransition("HELD", "PASSED")).not.toThrow();
    expect(() => assertReviewable("PENDING_ADMIN_REVIEW")).not.toThrow();
    expect(() => assertReviewable("HELD")).not.toThrow();
  });

  it("rejects invalid lifecycle transitions", () => {
    expect(() => assertChallengeTransition("PASSED", "ACTIVE")).toThrow(/Invalid Challenge/);
    expect(() => assertPhaseTransition("EXPIRED", "RESET_PENDING")).toThrow(
      /Invalid ChallengePhase/,
    );
    expect(() => assertAttemptTransition("FAILED", "ACTIVE")).toThrow(
      /Invalid ChallengePhaseAttempt/,
    );
    expect(() => assertReviewable("ACTIVE")).toThrow(/cannot receive/);
  });

  it("permits reset only from FAILED and rejects EXPIRED", () => {
    expect(() => assertResetEligible("FAILED")).not.toThrow();
    expect(() => assertResetEligible("EXPIRED")).toThrow(/Only a FAILED attempt/);
  });
});
