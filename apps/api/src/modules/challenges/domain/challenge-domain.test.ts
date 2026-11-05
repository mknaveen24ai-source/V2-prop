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
  phaseCount,
} from "./challenge-domain.js";
import * as challengeDomain from "./challenge-domain.js";

describe("Challenge domain", () => {
  it("has exactly one evaluation phase for the One-Step type", () => {
    expect(phaseCount("ONE_STEP")).toBe(1);
  });

  it("restores two phases and the historical Two-Step account lineage", () => {
    expect(phaseCount("TWO_STEP")).toBe(2);
    expect(displayNumberNamespace("TWO_STEP")).toBe("CHALLENGE_2S");
    expect(formatPublicAccountId("TWO_STEP", 1, 421n)).toBe("2S1P000421");
    expect(formatPublicAccountId("TWO_STEP", 2, 421n)).toBe("2S2P000421");
    expect(formatPublicAccountId("TWO_STEP", 2, 421n, 2)).toBe("2S2P000421-R1");
    expect(() => formatPublicAccountId("TWO_STEP", 3, 421n)).toThrow(/Phase 3 is invalid/);
  });

  it("carries no default profit target: the purchased snapshot is the only source", () => {
    // The stale 15% default is gone; targets come from the rule snapshot (12% today).
    expect(Object.keys(challengeDomain)).not.toContain("phaseTargets");
    expect(Object.keys(challengeDomain)).not.toContain("phaseTarget");
  });

  it("formats One-Step public IDs from one numeric lineage", () => {
    expect(formatPublicAccountId("ONE_STEP", 1, 421n)).toBe("1S000421");
    expect(() => formatPublicAccountId("ONE_STEP", 2, 421n)).toThrow(/Phase 2 is invalid/);
  });

  it("uses the canonical display-number namespace", () => {
    expect(displayNumberNamespace("ONE_STEP")).toBe("CHALLENGE_1S");
  });

  it("uses reset suffix N-1 without renaming previous attempts", () => {
    expect(formatPublicAccountId("ONE_STEP", 1, 421n, 1)).toBe("1S000421");
    expect(formatPublicAccountId("ONE_STEP", 1, 421n, 2)).toBe("1S000421-R1");
    expect(formatPublicAccountId("ONE_STEP", 1, 421n, 3)).toBe("1S000421-R2");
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
