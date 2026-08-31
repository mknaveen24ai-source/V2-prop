import { fundedError } from "./funded-domain.js";
import { fundedStaticFloor, normalizeFundedDecimal } from "./funded-static-risk-policy.js";
import { MAX_SCALING_LEVEL, scalingTarget } from "./scaling-policy.js";
import { decimalFromString } from "@propfirm/shared/decimal";

export const SCALING_REVIEW_DECISIONS = [
  "APPROVE",
  "HOLD",
  "REJECT_CONTINUE",
  "REJECT_BREACH",
] as const;
export type ScalingReviewDecision = (typeof SCALING_REVIEW_DECISIONS)[number];

export interface ScalingReviewFacts {
  readonly decision: ScalingReviewDecision;
  readonly accountStatus: string;
  readonly currentLevel: number;
  readonly currentSize: string;
  readonly currentBaseline: string;
  readonly generationNumber: number;
  readonly paidQualifyingPayoutCount: number;
}

export interface ScalingReviewTransition {
  readonly decision: ScalingReviewDecision;
  readonly proposedLevel: number;
  readonly proposedSize: string;
  readonly nextAccountStatus: "ACTIVE" | "HELD" | "FAILED";
  readonly nextLevel: number;
  readonly nextSize: string;
  readonly nextBaseline: string;
  readonly nextGenerationNumber: number;
  readonly nextPaidQualifyingPayoutCount: number;
  readonly nextStaticFloor: string;
  readonly createGeneration: boolean;
  readonly createCycle: boolean;
}

export function planScalingReview(facts: ScalingReviewFacts): ScalingReviewTransition {
  if (facts.accountStatus !== "SCALING_REVIEW" && facts.accountStatus !== "HELD") {
    throw fundedError(
      "SCALING_REVIEW_NOT_ALLOWED",
      `Funded account in ${facts.accountStatus} is not in scaling review`,
    );
  }
  if (facts.accountStatus === "HELD" && facts.decision === "HOLD") {
    throw fundedError(
      "SCALING_REVIEW_ALREADY_HELD",
      "A HELD review requires a terminal follow-up decision",
    );
  }
  if (!Number.isInteger(facts.currentLevel) || facts.currentLevel < 0 || facts.currentLevel >= 5) {
    throw fundedError("SCALING_MAX_LEVEL_REACHED", "Level 5 cannot advance through scaling review");
  }
  if (facts.paidQualifyingPayoutCount !== 2) {
    throw fundedError(
      "SCALING_REVIEW_NOT_READY",
      "Scaling review requires two PAID qualifying payouts",
    );
  }
  if (!Number.isInteger(facts.generationNumber) || facts.generationNumber < 1) {
    throw fundedError("SCALING_GENERATION_INVALID", "Current scaling generation is invalid");
  }

  const currentSize = normalizeFundedDecimal(facts.currentSize);
  const currentBaseline = normalizeFundedDecimal(facts.currentBaseline);
  const proposedLevel = facts.currentLevel + 1;
  if (proposedLevel > MAX_SCALING_LEVEL) {
    throw fundedError("SCALING_MAX_LEVEL_REACHED", "A sixth Funded scaling doubling is forbidden");
  }
  const proposedSize = normalizeFundedDecimal(decimalFromString(currentSize).times(2).toFixed());

  if (facts.decision === "APPROVE") {
    const nextBaseline = normalizeFundedDecimal(
      decimalFromString(currentBaseline).times(2).toFixed(),
    );
    return Object.freeze({
      decision: facts.decision,
      proposedLevel,
      proposedSize,
      nextAccountStatus: "ACTIVE",
      nextLevel: proposedLevel,
      nextSize: proposedSize,
      nextBaseline,
      nextGenerationNumber: 1,
      nextPaidQualifyingPayoutCount: 0,
      nextStaticFloor: fundedStaticFloor(nextBaseline),
      createGeneration: true,
      createCycle: true,
    });
  }

  if (facts.decision === "REJECT_CONTINUE") {
    return Object.freeze({
      decision: facts.decision,
      proposedLevel,
      proposedSize,
      nextAccountStatus: "ACTIVE",
      nextLevel: facts.currentLevel,
      nextSize: currentSize,
      nextBaseline: currentBaseline,
      nextGenerationNumber: facts.generationNumber + 1,
      nextPaidQualifyingPayoutCount: 0,
      nextStaticFloor: fundedStaticFloor(currentBaseline),
      createGeneration: true,
      createCycle: true,
    });
  }

  return Object.freeze({
    decision: facts.decision,
    proposedLevel,
    proposedSize,
    nextAccountStatus: facts.decision === "HOLD" ? "HELD" : "FAILED",
    nextLevel: facts.currentLevel,
    nextSize: currentSize,
    nextBaseline: currentBaseline,
    nextGenerationNumber: facts.generationNumber,
    nextPaidQualifyingPayoutCount: 2,
    nextStaticFloor: fundedStaticFloor(currentBaseline),
    createGeneration: false,
    createCycle: false,
  });
}

export function initialScalingBootstrap(baseline: string) {
  const target = scalingTarget(baseline);
  return Object.freeze({
    currentScaleLevel: 0,
    currentBaseline: target.baseline,
    generationNumber: 1,
    paidQualifyingPayoutCount: 0,
    cycleNumber: 1,
    ...target,
  });
}

export function reviewCycleForBaseline(baseline: string) {
  return Object.freeze({ cycleNumber: 1, ...scalingTarget(baseline) });
}
