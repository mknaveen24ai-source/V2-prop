import type { JsonObject } from "@propfirm/contracts/api";
import type {
  ChallengeId,
  ChallengeOrderId,
  ChallengePhaseAttemptId,
  ChallengePhaseId,
  TradingAccountId,
  UserId,
} from "@propfirm/contracts/ids";
import type { Clock } from "@propfirm/shared/time";
import { describe, expect, it, vi } from "vitest";
import { challengeError, phaseCount } from "../domain/index.js";
import {
  ApplyAuthorizedChallengeResetUseCase,
  CreateChallengeUseCase,
  ExpireChallengeAttemptUseCase,
  RequestPhaseReviewUseCase,
  SubmitChallengeReviewUseCase,
} from "./challenge-use-cases.js";
import type {
  ApplyResetPersistenceInput,
  BrokerTradingDayPort,
  ChallengeLifecyclePersistencePort,
  ChallengeLifecycleResult,
  ChallengeReviewResult,
  ChallengeRiskBootstrapPort,
  CreateChallengePersistenceInput,
  ExpireAttemptPersistenceInput,
  IdGenerator,
  RequestPhaseReviewPersistenceInput,
  SubmitReviewPersistenceInput,
} from "./ports.js";

function id<Id extends string>(value: string): Id {
  return value as Id;
}

class FakeClock implements Clock {
  constructor(private instant: Date) {}

  now(): Date {
    return new Date(this.instant);
  }

  set(instant: Date): void {
    this.instant = instant;
  }
}

class SequentialIds implements IdGenerator {
  private value = 0;

  generate(): string {
    this.value += 1;
    return `00000000-0000-4000-8000-${this.value.toString().padStart(12, "0")}`;
  }
}

const activationTransaction = Object.freeze({
  kind: "CHALLENGE_ACTIVATION_TRANSACTION" as const,
});

class InMemoryPersistence implements ChallengeLifecyclePersistencePort {
  readonly events: string[] = [];
  readonly reviewRequests = new Map<string, JsonObject>();
  readonly histories = new Map<string, ChallengeLifecycleResult>();
  readonly reviews: ChallengeReviewResult[] = [];
  readonly fingerprints = new Map<string, { fingerprint: string; result: ChallengeReviewResult }>();
  readonly resetResults = new Map<
    string,
    { fingerprint: string; result: ChallengeLifecycleResult }
  >();
  allocateCalls = 0;
  bootstrapCalls = 0;
  lifecycle: ChallengeLifecycleResult | undefined;
  private reviewQueue: Promise<void> = Promise.resolve();

  async createChallenge(input: CreateChallengePersistenceInput): Promise<ChallengeLifecycleResult> {
    if (this.lifecycle !== undefined) return this.lifecycle;
    this.allocateCalls += 1;
    const result: ChallengeLifecycleResult = {
      challengeId: input.challengeId,
      phaseId: input.phaseId,
      attemptId: input.attemptId,
      tradingAccountId: input.tradingAccountId,
      challengeStatus: "ACTIVE",
      phaseStatus: "ACTIVE",
      attemptStatus: "ACTIVE",
      tradingAccountStatus: "ACTIVE",
      challengeType: input.challengeType,
      accountSize: input.accountSize,
      ruleSnapshot: input.ruleSnapshot,
      ruleSnapshotVersion: input.ruleSnapshotVersion,
      phaseNumber: 1,
      attemptNumber: 1,
      basePublicNumber: 421n,
      publicAccountId: input.publicIdForBaseNumber(421n),
      startedAt: null,
      deadlineAt: input.deadlineAt,
    };
    this.lifecycle = result;
    await input.bootstrap(activationTransaction, result);
    this.bootstrapCalls += 1;
    this.events.push("ChallengeCreated", "ChallengePhaseActivated");
    return result;
  }

  requestPhaseReview(input: RequestPhaseReviewPersistenceInput): Promise<ChallengeLifecycleResult> {
    const current = this.required();
    const existing = this.reviewRequests.get(input.attemptId);
    if (existing !== undefined) return Promise.resolve(current);
    if (current.attemptId !== input.attemptId || current.attemptStatus !== "ACTIVE") {
      return Promise.reject(
        challengeError("CHALLENGE_ATTEMPT_NOT_ACTIVE", "Only ACTIVE attempts may request review"),
      );
    }
    this.reviewRequests.set(input.attemptId, input.eligibilitySnapshot);
    this.lifecycle = {
      ...current,
      challengeStatus: "PENDING_ADMIN_REVIEW",
      phaseStatus: "PENDING_ADMIN_REVIEW",
      attemptStatus: "PENDING_ADMIN_REVIEW",
      tradingAccountStatus: "LOCKED",
    };
    this.events.push("ChallengePhaseReviewRequested");
    return Promise.resolve(this.lifecycle);
  }

  async submitReview(input: SubmitReviewPersistenceInput): Promise<ChallengeReviewResult> {
    let release: (() => void) | undefined;
    const previous = this.reviewQueue;
    this.reviewQueue = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await this.submitReviewSerialized(input);
    } finally {
      release?.();
    }
  }

  private async submitReviewSerialized(
    input: SubmitReviewPersistenceInput,
  ): Promise<ChallengeReviewResult> {
    const existing = this.fingerprints.get(input.idempotencyKey);
    if (existing !== undefined) {
      if (existing.fingerprint !== input.requestFingerprint) {
        throw challengeError("IDEMPOTENCY_CONFLICT", "Idempotency payload differs");
      }
      return { ...existing.result, replayed: true };
    }
    const current = this.required();
    if (
      current.attemptId !== input.attemptId ||
      (current.attemptStatus !== "PENDING_ADMIN_REVIEW" && current.attemptStatus !== "HELD")
    ) {
      throw challengeError("CHALLENGE_ATTEMPT_NOT_REVIEWABLE", "Attempt is not reviewable");
    }
    if (!this.reviewRequests.has(input.attemptId)) {
      throw challengeError("CHALLENGE_ATTEMPT_NOT_REVIEWABLE", "Evidence is missing");
    }
    this.histories.set(current.attemptId, current);
    if (input.decision === "HOLD") {
      this.lifecycle = {
        ...current,
        challengeStatus: "HELD",
        phaseStatus: "HELD",
        attemptStatus: "HELD",
        tradingAccountStatus: "LOCKED",
      };
      this.events.push("ChallengePhaseHeld");
    } else if (input.decision === "REJECT") {
      this.lifecycle = {
        ...current,
        challengeStatus: "FAILED",
        phaseStatus: "FAILED",
        attemptStatus: "FAILED",
        tradingAccountStatus: "LOCKED",
      };
      this.events.push("ChallengePhaseRejected");
    } else if (current.phaseNumber === phaseCount(current.challengeType)) {
      this.lifecycle = {
        ...current,
        challengeStatus: "PASSED",
        phaseStatus: "PASSED",
        attemptStatus: "PASSED",
        tradingAccountStatus: "LOCKED",
      };
      this.events.push("ChallengePhaseApproved");
    } else {
      const next = input.nextPhasePlan(current);
      const nextResult: ChallengeLifecycleResult = {
        ...current,
        phaseId: next.phaseId,
        attemptId: next.attemptId,
        tradingAccountId: next.tradingAccountId,
        challengeStatus: "ACTIVE",
        phaseStatus: "ACTIVE",
        attemptStatus: "ACTIVE",
        tradingAccountStatus: "ACTIVE",
        phaseNumber: next.phaseNumber,
        attemptNumber: 1,
        publicAccountId: next.publicAccountId,
        startedAt: next.startedAt,
        deadlineAt: next.deadlineAt,
      };
      await next.bootstrap(activationTransaction, nextResult);
      this.bootstrapCalls += 1;
      this.lifecycle = nextResult;
      this.events.push("ChallengePhaseApproved", "ChallengePhaseActivated");
    }
    const result = {
      reviewId: input.reviewId,
      lifecycle: this.required(),
      decision: input.decision,
      replayed: false,
    } satisfies ChallengeReviewResult;
    this.reviews.push(result);
    this.fingerprints.set(input.idempotencyKey, {
      fingerprint: input.requestFingerprint,
      result,
    });
    return result;
  }

  expireAttempt(input: ExpireAttemptPersistenceInput): Promise<ChallengeLifecycleResult> {
    const current = this.required();
    if (current.attemptStatus === "EXPIRED") return Promise.resolve(current);
    if (current.attemptStatus !== "ACTIVE") {
      return Promise.reject(challengeError("CHALLENGE_ATTEMPT_NOT_ACTIVE", "Not ACTIVE"));
    }
    if (current.deadlineAt === null || input.expiredAt < current.deadlineAt) {
      return Promise.reject(challengeError("CHALLENGE_NOT_ACTIVE", "Deadline not reached"));
    }
    this.lifecycle = {
      ...current,
      challengeStatus: "EXPIRED",
      phaseStatus: "EXPIRED",
      attemptStatus: "EXPIRED",
      tradingAccountStatus: "LOCKED",
    };
    this.events.push("ChallengeExpired");
    return Promise.resolve(this.lifecycle);
  }

  async applyAuthorizedReset(input: ApplyResetPersistenceInput): Promise<ChallengeLifecycleResult> {
    const replay = this.resetResults.get(input.authorizationId);
    if (replay !== undefined) {
      if (replay.fingerprint !== input.requestFingerprint) {
        throw challengeError("IDEMPOTENCY_CONFLICT", "Reset authorization payload differs");
      }
      return replay.result;
    }
    const current = this.required();
    if (current.attemptStatus !== "FAILED") {
      throw challengeError("CHALLENGE_RESET_NOT_ALLOWED", "Only FAILED may reset");
    }
    const plan = input.resetPlan(current);
    this.histories.set(current.attemptId, current);
    const result: ChallengeLifecycleResult = {
      ...current,
      attemptId: plan.attemptId,
      tradingAccountId: plan.tradingAccountId,
      challengeStatus: "ACTIVE",
      phaseStatus: "ACTIVE",
      attemptStatus: "ACTIVE",
      tradingAccountStatus: "ACTIVE",
      attemptNumber: current.attemptNumber + 1,
      publicAccountId: plan.publicAccountId,
      startedAt: plan.startedAt,
      deadlineAt: plan.deadlineAt,
    };
    await plan.bootstrap(activationTransaction, result);
    this.bootstrapCalls += 1;
    this.lifecycle = result;
    this.resetResults.set(input.authorizationId, {
      fingerprint: input.requestFingerprint,
      result,
    });
    this.events.push("ChallengeResetApplied");
    return result;
  }

  private required(): ChallengeLifecycleResult {
    if (this.lifecycle === undefined) throw new Error("No lifecycle");
    return this.lifecycle;
  }
}

const USER_ID = id<UserId>("10000000-0000-4000-8000-000000000001");
const ORDER_ID = id<ChallengeOrderId>("20000000-0000-4000-8000-000000000001");
const ATTEMPT_ID = id<ChallengePhaseAttemptId>("30000000-0000-4000-8000-000000000001");

function harness(type: "ONE_STEP" | "TWO_STEP" | "THREE_STEP" = "TWO_STEP") {
  const persistence = new InMemoryPersistence();
  const clock = new FakeClock(new Date("2026-08-30T10:00:00.000Z"));
  const ids = new SequentialIds();
  const bootstrapMock = vi.fn().mockResolvedValue(undefined);
  const riskBootstrap: ChallengeRiskBootstrapPort = { bootstrap: bootstrapMock };
  const brokerTradingDay: BrokerTradingDayPort = {
    forInstant: vi.fn().mockResolvedValue("2026-08-30"),
  };
  const create = new CreateChallengeUseCase(
    persistence,
    riskBootstrap,
    brokerTradingDay,
    clock,
    ids,
  );
  return {
    persistence,
    clock,
    ids,
    riskBootstrap,
    bootstrapMock,
    brokerTradingDay,
    create,
    spec: {
      orderId: ORDER_ID,
      orderStatus: "COMPLETED",
      userId: USER_ID,
      challengeType: type,
      accountSize: "100000.00000000",
      productVersion: 4,
      ruleSnapshot: { version: 7 },
      ruleSnapshotVersion: 7,
    } as const,
  };
}

describe("Challenge creation application flow", () => {
  it.each([
    ["ONE_STEP", "1S000421"],
    ["TWO_STEP", "2S1P000421"],
    ["THREE_STEP", "3S1P000421"],
  ] as const)(
    "creates only Phase 1 for %s with atomic activation state",
    async (type, publicId) => {
      const test = harness(type);
      const result = await test.create.execute(test.spec);
      expect(result).toMatchObject({
        phaseNumber: 1,
        attemptNumber: 1,
        publicAccountId: publicId,
        challengeStatus: "ACTIVE",
        phaseStatus: "ACTIVE",
        attemptStatus: "ACTIVE",
        tradingAccountStatus: "ACTIVE",
      });
      expect(result.startedAt).toBeNull();
      expect(result.deadlineAt).toBeNull();
      expect(test.persistence.allocateCalls).toBe(1);
      expect(test.persistence.events).toEqual(["ChallengeCreated", "ChallengePhaseActivated"]);
      expect(test.bootstrapMock).toHaveBeenCalledOnce();
    },
  );

  it("creates the marked one-step contract with one 12% phase and one bootstrap", async () => {
    const test = harness("ONE_STEP");
    const rules = {
      businessModel: "ONE_STEP_2026_10",
      durationDays: null,
      phases: [{ phaseNumber: 1, profitTargetPercent: "12.00000000" }],
    };
    const result = await test.create.execute({ ...test.spec, ruleSnapshot: rules });
    expect(result.ruleSnapshot).toEqual(rules);
    expect(result).toMatchObject({ phaseNumber: 1, attemptNumber: 1 });
    expect(test.persistence.allocateCalls).toBe(1);
    expect(test.bootstrapMock).toHaveBeenCalledOnce();
  });
  it.each([
    ["ONE_STEP", []],
    ["ONE_STEP", [{ phaseNumber: 1, profitTargetPercent: "15.00000000" }]],
    [
      "ONE_STEP",
      [
        { phaseNumber: 1, profitTargetPercent: "12.00000000" },
        { phaseNumber: 2, profitTargetPercent: "12.00000000" },
      ],
    ],
    ["TWO_STEP", [{ phaseNumber: 1, profitTargetPercent: "12.00000000" }]],
    ["THREE_STEP", [{ phaseNumber: 1, profitTargetPercent: "12.00000000" }]],
  ] as const)(
    "rejects an incompatible marked purchase %# before allocating any account",
    async (challengeType, phases) => {
      const test = harness(challengeType);
      await expect(
        test.create.execute({
          ...test.spec,
          ruleSnapshot: { businessModel: "ONE_STEP_2026_10", durationDays: null, phases },
        }),
      ).rejects.toMatchObject({ code: "STATE_CONFLICT" });
      expect(test.persistence.allocateCalls).toBe(0);
      expect(test.bootstrapMock).not.toHaveBeenCalled();
    },
  );

  it("rejects PAYMENT_CONFIRMED without calling persistence", async () => {
    const test = harness();
    await expect(
      test.create.execute({ ...test.spec, orderStatus: "PAYMENT_CONFIRMED" }),
    ).rejects.toMatchObject({ code: "CHALLENGE_ORDER_NOT_COMPLETED" });
    expect(test.persistence.allocateCalls).toBe(0);
  });

  it("replays duplicate and concurrent creation with one lineage and one allocation", async () => {
    const test = harness();
    const [first, second] = await Promise.all([
      test.create.execute(test.spec),
      test.create.execute(test.spec),
    ]);
    expect(second.challengeId).toBe(first.challengeId);
    expect(test.persistence.allocateCalls).toBe(1);
    expect(test.persistence.bootstrapCalls).toBe(1);
  });
});

describe("Challenge review and progression application flow", () => {
  it("captures immutable request evidence and locks the complete lifecycle", async () => {
    const test = harness();
    const created = await test.create.execute(test.spec);
    const request = new RequestPhaseReviewUseCase(test.persistence, test.clock);
    const snapshot = { targetReached: true, source: "DAY16" } as const;
    const first = await request.execute({
      attemptId: created.attemptId,
      eligibilitySnapshot: snapshot,
    });
    expect(first).toMatchObject({
      challengeStatus: "PENDING_ADMIN_REVIEW",
      phaseStatus: "PENDING_ADMIN_REVIEW",
      attemptStatus: "PENDING_ADMIN_REVIEW",
      tradingAccountStatus: "LOCKED",
    });
    await request.execute({
      attemptId: created.attemptId,
      eligibilitySnapshot: { targetReached: false },
    });
    expect(test.persistence.reviewRequests.get(created.attemptId)).toEqual(snapshot);
    expect(
      test.persistence.events.filter((event) => event === "ChallengePhaseReviewRequested"),
    ).toHaveLength(1);
  });

  it("preserves HOLD history and allows a later APPROVE without resuming trading first", async () => {
    const test = harness("TWO_STEP");
    const created = await test.create.execute(test.spec);
    await new RequestPhaseReviewUseCase(test.persistence, test.clock).execute({
      attemptId: created.attemptId,
      eligibilitySnapshot: { eligible: true },
    });
    const review = new SubmitChallengeReviewUseCase(
      test.persistence,
      test.riskBootstrap,
      test.brokerTradingDay,
      test.clock,
      test.ids,
    );
    const held = await review.execute({
      attemptId: created.attemptId,
      adminId: "40000000-0000-4000-8000-000000000001",
      decision: "HOLD",
      reason: "Manual evidence check",
      idempotencyKey: "hold-1",
    });
    expect(held.lifecycle).toMatchObject({
      attemptStatus: "HELD",
      challengeStatus: "HELD",
      tradingAccountStatus: "LOCKED",
    });
    test.clock.set(new Date("2026-08-31T10:00:00.000Z"));
    const approved = await review.execute({
      attemptId: created.attemptId,
      adminId: "40000000-0000-4000-8000-000000000001",
      decision: "APPROVE",
      reason: "Evidence cleared",
      idempotencyKey: "approve-1",
    });
    expect(test.persistence.reviews).toHaveLength(2);
    expect(approved.lifecycle).toMatchObject({
      phaseNumber: 2,
      attemptNumber: 1,
      publicAccountId: "2S2P000421",
      basePublicNumber: 421n,
      attemptStatus: "ACTIVE",
    });
    expect(approved.lifecycle.deadlineAt).toBeNull();
  });

  it("final approval passes Challenge without inventing funded, KYC, or completion events", async () => {
    const test = harness("ONE_STEP");
    const created = await test.create.execute(test.spec);
    await new RequestPhaseReviewUseCase(test.persistence, test.clock).execute({
      attemptId: created.attemptId,
      eligibilitySnapshot: { eligible: true },
    });
    const review = new SubmitChallengeReviewUseCase(
      test.persistence,
      test.riskBootstrap,
      test.brokerTradingDay,
      test.clock,
      test.ids,
    );
    const approved = await review.execute({
      attemptId: created.attemptId,
      adminId: "40000000-0000-4000-8000-000000000001",
      decision: "APPROVE",
      reason: "Final phase approved",
      idempotencyKey: "approve-final",
    });
    expect(approved.lifecycle).toMatchObject({
      challengeStatus: "PASSED",
      phaseStatus: "PASSED",
      attemptStatus: "PASSED",
      tradingAccountStatus: "LOCKED",
    });
    expect(test.persistence.events).toContain("ChallengePhaseApproved");
    expect(test.persistence.events).not.toContain("ChallengeCompleted");
    expect(test.persistence.events).not.toContain("KycApproved");
    expect(test.persistence.events).not.toContain("FundedAccountActivated");
  });

  it("rejects Admin review as FAILED and preserves non-tradeable account state", async () => {
    const test = harness();
    const created = await test.create.execute(test.spec);
    await new RequestPhaseReviewUseCase(test.persistence, test.clock).execute({
      attemptId: created.attemptId,
      eligibilitySnapshot: { eligible: true },
    });
    const result = await new SubmitChallengeReviewUseCase(
      test.persistence,
      test.riskBootstrap,
      test.brokerTradingDay,
      test.clock,
      test.ids,
    ).execute({
      attemptId: created.attemptId,
      adminId: "40000000-0000-4000-8000-000000000001",
      decision: "REJECT",
      reason: "Review rejection",
      idempotencyKey: "reject-1",
    });
    expect(result.lifecycle).toMatchObject({
      challengeStatus: "FAILED",
      phaseStatus: "FAILED",
      attemptStatus: "FAILED",
      tradingAccountStatus: "LOCKED",
    });
    expect(test.persistence.events).not.toContain("RiskBreachDetected");
  });

  it("deduplicates identical review retry and conflicts on changed payload", async () => {
    const test = harness("ONE_STEP");
    const created = await test.create.execute(test.spec);
    await new RequestPhaseReviewUseCase(test.persistence, test.clock).execute({
      attemptId: created.attemptId,
      eligibilitySnapshot: { eligible: true },
    });
    const review = new SubmitChallengeReviewUseCase(
      test.persistence,
      test.riskBootstrap,
      test.brokerTradingDay,
      test.clock,
      test.ids,
    );
    const command = {
      attemptId: created.attemptId,
      adminId: "40000000-0000-4000-8000-000000000001",
      decision: "APPROVE" as const,
      reason: "Approved",
      idempotencyKey: "same-key",
    };
    const first = await review.execute(command);
    const replay = await review.execute(command);
    expect(replay.reviewId).toBe(first.reviewId);
    expect(replay.replayed).toBe(true);
    expect(test.persistence.reviews).toHaveLength(1);
    await expect(review.execute({ ...command, reason: "Different" })).rejects.toMatchObject({
      code: "IDEMPOTENCY_CONFLICT",
    });
  });

  it("serializes concurrent approvals so only one next phase is created", async () => {
    const test = harness("TWO_STEP");
    const created = await test.create.execute(test.spec);
    await new RequestPhaseReviewUseCase(test.persistence, test.clock).execute({
      attemptId: created.attemptId,
      eligibilitySnapshot: { eligible: true },
    });
    const review = new SubmitChallengeReviewUseCase(
      test.persistence,
      test.riskBootstrap,
      test.brokerTradingDay,
      test.clock,
      test.ids,
    );
    const base = {
      attemptId: created.attemptId,
      adminId: "40000000-0000-4000-8000-000000000001",
      decision: "APPROVE" as const,
      reason: "Approved",
    };
    const outcomes = await Promise.allSettled([
      review.execute({ ...base, idempotencyKey: "concurrent-a" }),
      review.execute({ ...base, idempotencyKey: "concurrent-b" }),
    ]);
    expect(outcomes.filter((outcome) => outcome.status === "fulfilled")).toHaveLength(1);
    expect(outcomes.filter((outcome) => outcome.status === "rejected")).toHaveLength(1);
    expect(test.persistence.reviews).toHaveLength(1);
    expect(test.persistence.lifecycle).toMatchObject({
      phaseNumber: 2,
      publicAccountId: "2S2P000421",
    });
  });
});

describe("Challenge expiry and reset boundaries", () => {
  it("rejects expiry before deadline, expires after it, and replays once", async () => {
    const test = harness();
    const created = await test.create.execute(test.spec);
    test.persistence.lifecycle = {
      ...test.persistence.lifecycle!,
      startedAt: new Date("2026-08-30T10:00:00.000Z"),
      deadlineAt: new Date("2026-09-29T10:00:00.000Z"),
    };
    const expire = new ExpireChallengeAttemptUseCase(test.persistence, test.clock);
    test.clock.set(new Date("2026-09-28T10:00:00.000Z"));
    await expect(expire.execute(created.attemptId)).rejects.toMatchObject({
      code: "CHALLENGE_NOT_ACTIVE",
    });
    test.clock.set(new Date("2026-09-29T10:00:00.001Z"));
    const expired = await expire.execute(created.attemptId);
    expect(expired).toMatchObject({
      challengeStatus: "EXPIRED",
      phaseStatus: "EXPIRED",
      attemptStatus: "EXPIRED",
      tradingAccountStatus: "LOCKED",
    });
    await expire.execute(created.attemptId);
    expect(test.persistence.events.filter((event) => event === "ChallengeExpired")).toHaveLength(1);
    expect(test.persistence.events).not.toContain("RiskBreachDetected");
  });

  it("applies an authorized FAILED Phase 2 reset as Attempt 2 with fresh state", async () => {
    const test = harness("TWO_STEP");
    test.persistence.lifecycle = {
      challengeId: id<ChallengeId>("50000000-0000-4000-8000-000000000001"),
      phaseId: id<ChallengePhaseId>("50000000-0000-4000-8000-000000000002"),
      attemptId: ATTEMPT_ID,
      tradingAccountId: id<TradingAccountId>("50000000-0000-4000-8000-000000000003"),
      challengeStatus: "FAILED",
      phaseStatus: "FAILED",
      attemptStatus: "FAILED",
      tradingAccountStatus: "LOCKED",
      challengeType: "TWO_STEP",
      accountSize: "100000.00000000",
      ruleSnapshot: { version: 7 },
      ruleSnapshotVersion: 7,
      phaseNumber: 2,
      attemptNumber: 1,
      basePublicNumber: 421n,
      publicAccountId: "2S2P000421",
      startedAt: new Date("2026-07-01T00:00:00.000Z"),
      deadlineAt: new Date("2026-07-31T00:00:00.000Z"),
    };
    const reset = new ApplyAuthorizedChallengeResetUseCase(
      test.persistence,
      test.riskBootstrap,
      test.brokerTradingDay,
      test.clock,
      test.ids,
    );
    const result = await reset.execute({
      failedAttemptId: ATTEMPT_ID,
      authorizationId: "internal-reset-authorization-1",
    });
    expect(result).toMatchObject({
      phaseNumber: 2,
      attemptNumber: 2,
      basePublicNumber: 421n,
      publicAccountId: "2S2P000421-R1",
      attemptStatus: "ACTIVE",
      tradingAccountStatus: "ACTIVE",
    });
    expect(result.tradingAccountId).not.toBe(
      id<TradingAccountId>("50000000-0000-4000-8000-000000000003"),
    );
    expect(test.persistence.histories.get(ATTEMPT_ID)?.attemptStatus).toBe("FAILED");
    const replay = await reset.execute({
      failedAttemptId: ATTEMPT_ID,
      authorizationId: "internal-reset-authorization-1",
    });
    expect(replay.attemptId).toBe(result.attemptId);
    expect(
      test.persistence.events.filter((event) => event === "ChallengeResetApplied"),
    ).toHaveLength(1);
  });

  it("rejects EXPIRED reset and requires an internal authorization identity", async () => {
    const test = harness();
    const created = await test.create.execute(test.spec);
    test.persistence.lifecycle = { ...created, attemptStatus: "EXPIRED" };
    const reset = new ApplyAuthorizedChallengeResetUseCase(
      test.persistence,
      test.riskBootstrap,
      test.brokerTradingDay,
      test.clock,
      test.ids,
    );
    await expect(
      reset.execute({ failedAttemptId: created.attemptId, authorizationId: "authorized" }),
    ).rejects.toMatchObject({ code: "CHALLENGE_RESET_NOT_ALLOWED" });
    await expect(
      reset.execute({ failedAttemptId: created.attemptId, authorizationId: "" }),
    ).rejects.toMatchObject({ code: "STATE_CONFLICT" });
  });
});
