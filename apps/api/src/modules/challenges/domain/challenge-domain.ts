import type { ErrorCode } from "@propfirm/contracts/errors";

export const CHALLENGE_TYPES = ["ONE_STEP", "TWO_STEP"] as const;
export type ChallengeType = (typeof CHALLENGE_TYPES)[number];

export const CHALLENGE_STATUSES = [
  "PENDING_ACTIVATION",
  "ACTIVE",
  "PENDING_ADMIN_REVIEW",
  "HELD",
  "RESET_PENDING",
  "PASSED",
  "FAILED",
  "EXPIRED",
] as const;
export type ChallengeStatus = (typeof CHALLENGE_STATUSES)[number];

export const PHASE_STATUSES = [
  "PENDING",
  "ACTIVE",
  "PENDING_ADMIN_REVIEW",
  "HELD",
  "RESET_PENDING",
  "PASSED",
  "FAILED",
  "EXPIRED",
] as const;
export type PhaseStatus = (typeof PHASE_STATUSES)[number];
export type AttemptStatus = PhaseStatus;

export const REVIEW_DECISIONS = ["APPROVE", "HOLD", "REJECT"] as const;
export type ReviewDecision = (typeof REVIEW_DECISIONS)[number];

export const CHALLENGE_DURATION_MS = 30 * 24 * 60 * 60 * 1_000;
export const REVIEW_LOCK_REASON = "CHALLENGE_ADMIN_REVIEW";
export const ADMIN_REJECTION_REASON = "ADMIN_REVIEW_REJECTED";
export const DEADLINE_EXPIRY_REASON = "CHALLENGE_PHASE_DEADLINE_EXPIRED";

/**
 * Structure only. The profit target of a phase always comes from the purchased rule snapshot
 * (12% for One-Step, 6% then 6% for Two-Step); there is deliberately no default target here, so an
 * incomplete snapshot fails closed instead of silently applying a stale value.
 */
const PHASE_COUNTS = {
  ONE_STEP: 1,
  TWO_STEP: 2,
} as const satisfies Record<ChallengeType, number>;

const DISPLAY_NUMBER_NAMESPACES = {
  ONE_STEP: "CHALLENGE_1S",
  TWO_STEP: "CHALLENGE_2S",
} as const satisfies Record<ChallengeType, string>;

const CHALLENGE_TRANSITIONS: Readonly<Record<ChallengeStatus, readonly ChallengeStatus[]>> = {
  PENDING_ACTIVATION: ["ACTIVE"],
  ACTIVE: ["PENDING_ADMIN_REVIEW", "FAILED", "EXPIRED"],
  PENDING_ADMIN_REVIEW: ["ACTIVE", "HELD", "PASSED", "FAILED"],
  HELD: ["ACTIVE", "HELD", "PASSED", "FAILED"],
  RESET_PENDING: ["ACTIVE"],
  PASSED: [],
  FAILED: ["RESET_PENDING"],
  EXPIRED: [],
};

const PHASE_TRANSITIONS: Readonly<Record<PhaseStatus, readonly PhaseStatus[]>> = {
  PENDING: ["ACTIVE"],
  ACTIVE: ["PENDING_ADMIN_REVIEW", "FAILED", "EXPIRED"],
  PENDING_ADMIN_REVIEW: ["HELD", "PASSED", "FAILED"],
  HELD: ["HELD", "PASSED", "FAILED"],
  RESET_PENDING: ["ACTIVE"],
  PASSED: [],
  FAILED: ["RESET_PENDING"],
  EXPIRED: [],
};

const ATTEMPT_TRANSITIONS: Readonly<Record<AttemptStatus, readonly AttemptStatus[]>> = {
  PENDING: ["ACTIVE"],
  ACTIVE: ["PENDING_ADMIN_REVIEW", "FAILED", "EXPIRED"],
  PENDING_ADMIN_REVIEW: ["HELD", "PASSED", "FAILED"],
  HELD: ["HELD", "PASSED", "FAILED"],
  RESET_PENDING: ["ACTIVE"],
  PASSED: [],
  FAILED: [],
  EXPIRED: [],
};

export class ChallengeDomainError extends Error {
  override readonly name = "ChallengeDomainError";

  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
  }
}

export function challengeError(code: string, message: string): ChallengeDomainError {
  return new ChallengeDomainError(code as ErrorCode, message);
}

function assertTransition<State extends string>(
  aggregate: string,
  transitions: Readonly<Record<State, readonly State[]>>,
  from: State,
  to: State,
): void {
  if (!transitions[from].includes(to)) {
    throw challengeError("STATE_CONFLICT", `Invalid ${aggregate} transition: ${from} -> ${to}`);
  }
}

export function assertChallengeTransition(from: ChallengeStatus, to: ChallengeStatus): void {
  assertTransition("Challenge", CHALLENGE_TRANSITIONS, from, to);
}

export function assertPhaseTransition(from: PhaseStatus, to: PhaseStatus): void {
  assertTransition("ChallengePhase", PHASE_TRANSITIONS, from, to);
}

export function assertAttemptTransition(from: AttemptStatus, to: AttemptStatus): void {
  assertTransition("ChallengePhaseAttempt", ATTEMPT_TRANSITIONS, from, to);
}

export function phaseCount(challengeType: ChallengeType): number {
  return PHASE_COUNTS[challengeType];
}

export function displayNumberNamespace(challengeType: ChallengeType): string {
  return DISPLAY_NUMBER_NAMESPACES[challengeType];
}

function assertValidPhase(challengeType: ChallengeType, phaseNumber: number): void {
  if (
    !Number.isInteger(phaseNumber) ||
    phaseNumber < 1 ||
    phaseNumber > PHASE_COUNTS[challengeType]
  ) {
    throw challengeError("STATE_CONFLICT", `Phase ${phaseNumber} is invalid for ${challengeType}`);
  }
}

export function deadlineFrom(startedAt: Date): Date {
  return new Date(startedAt.getTime() + CHALLENGE_DURATION_MS);
}

export function formatPublicAccountId(
  challengeType: ChallengeType,
  phaseNumber: number,
  basePublicNumber: bigint,
  attemptNumber = 1,
): string {
  if (basePublicNumber <= 0n || attemptNumber < 1 || !Number.isInteger(attemptNumber)) {
    throw challengeError("STATE_CONFLICT", "Public account lineage values are invalid");
  }
  assertValidPhase(challengeType, phaseNumber);

  const numeric = basePublicNumber.toString().padStart(6, "0");
  // OI-13: the historical Two-Step shape `2S{phase}P{number}` (restored from 28abd53^).
  const prefix = challengeType === "TWO_STEP" ? `2S${phaseNumber}P${numeric}` : `1S${numeric}`;
  return attemptNumber === 1 ? prefix : `${prefix}-R${attemptNumber - 1}`;
}

export function assertReviewable(status: AttemptStatus): void {
  if (status !== "PENDING_ADMIN_REVIEW" && status !== "HELD") {
    throw challengeError(
      "CHALLENGE_ATTEMPT_NOT_REVIEWABLE",
      `Attempt in ${status} cannot receive an Admin review`,
    );
  }
}

export function assertResetEligible(status: AttemptStatus): void {
  if (status !== "FAILED") {
    throw challengeError(
      "CHALLENGE_RESET_NOT_ALLOWED",
      `Only a FAILED attempt may be reset; received ${status}`,
    );
  }
}
