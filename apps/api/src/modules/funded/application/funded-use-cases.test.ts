import type { Clock } from "@propfirm/shared/time";
import { describe, expect, it } from "vitest";
import type {
  ActivateFundedAccountPersistenceInput,
  CreateFundedAccountPersistenceInput,
  FundedAccountResult,
  FundedActivationResult,
  FundedIdGenerator,
  FundedPersistencePort,
  ScalingReviewResult,
  SelectFundedModePersistenceInput,
  SubmitScalingReviewPersistenceInput,
} from "./ports.js";
import {
  ActivateFundedAccountUseCase,
  CreateFundedAccountUseCase,
  SelectFundedModeUseCase,
  SubmitScalingReviewUseCase,
} from "./funded-use-cases.js";

const NOW = new Date("2026-08-31T10:00:00.000Z");

class FixedClock implements Clock {
  now(): Date {
    return new Date(NOW);
  }
}

class SequentialIds implements FundedIdGenerator {
  private current = 0;

  generate(): string {
    this.current += 1;
    return `id-${this.current}`;
  }
}

const accountResult: FundedAccountResult = {
  fundedAccountId: "funded",
  userId: "user",
  sourceChallengeId: "challenge",
  publicAccountId: "F0000001",
  publicNumber: 1n,
  mode: null,
  originalFundedSize: "100000.00000000",
  currentFundedSize: "100000.00000000",
  status: "PENDING_MODE_SELECTION",
  activatedAt: null,
  failedAt: null,
  version: 0n,
};

class RecordingPersistence implements FundedPersistencePort {
  createInput?: CreateFundedAccountPersistenceInput;
  modeInput?: SelectFundedModePersistenceInput;
  activationInput?: ActivateFundedAccountPersistenceInput;
  reviewInput?: SubmitScalingReviewPersistenceInput;

  createFundedAccount(input: CreateFundedAccountPersistenceInput): Promise<FundedAccountResult> {
    this.createInput = input;
    return Promise.resolve(accountResult);
  }

  selectMode(input: SelectFundedModePersistenceInput): Promise<FundedAccountResult> {
    this.modeInput = input;
    return Promise.resolve({
      ...accountResult,
      mode: input.mode,
      status: "PENDING_ACTIVATION",
    });
  }

  activateFundedAccount(
    input: ActivateFundedAccountPersistenceInput,
  ): Promise<FundedActivationResult> {
    this.activationInput = input;
    const plan = input.plan({
      mode: "SCALING",
      currentFundedSize: "100000.00000000",
      publicAccountId: "F0000001",
    });
    return Promise.resolve({
      ...accountResult,
      mode: "SCALING",
      status: "ACTIVE",
      activatedAt: input.activatedAt,
      tradingAccountId: plan.tradingAccountId,
      instanceId: plan.instanceId,
      instanceNumber: 1,
      ruleSnapshot: plan.ruleSnapshot,
      ruleSnapshotVersion: 1,
    });
  }

  submitScalingReview(input: SubmitScalingReviewPersistenceInput): Promise<ScalingReviewResult> {
    this.reviewInput = input;
    const plan = input.plan({
      accountStatus: "SCALING_REVIEW",
      currentLevel: 0,
      currentSize: "100000.00000000",
      currentBaseline: "100000.00000000",
      generationNumber: 1,
      paidQualifyingPayoutCount: 2,
    });
    return Promise.resolve({
      reviewId: plan.reviewId,
      fundedAccountId: input.fundedAccountId,
      generationId: plan.nextGenerationId,
      decision: input.decision,
      fromLevel: 0,
      toLevel: plan.transition.nextLevel,
      fromSize: "100000.00000000",
      toSize: plan.transition.nextSize,
      status: plan.transition.nextAccountStatus,
      generationNumber: plan.transition.nextGenerationNumber,
    });
  }
}

describe("Funded internal application primitives", () => {
  it("creates a root from only the authoritative source Challenge identifier", async () => {
    const persistence = new RecordingPersistence();
    await new CreateFundedAccountUseCase(
      persistence,
      new FixedClock(),
      new SequentialIds(),
    ).execute("challenge");
    expect(persistence.createInput).toEqual({
      sourceChallengeId: "challenge",
      fundedAccountId: "id-1",
      outboxMessageId: "id-2",
      createdAt: NOW,
    });
  });

  it("uses server Clock and generated outbox identity for immutable mode selection", async () => {
    const persistence = new RecordingPersistence();
    await new SelectFundedModeUseCase(persistence, new FixedClock(), new SequentialIds()).execute({
      fundedAccountId: "funded",
      selectedByUserId: "user",
      mode: "NON_SCALING",
    });
    expect(persistence.modeInput).toMatchObject({
      fundedAccountId: "funded",
      selectedByUserId: "user",
      mode: "NON_SCALING",
      outboxMessageId: "id-1",
      selectedAt: NOW,
    });
  });

  it("server-generates the immutable Funded rule snapshot for activation", async () => {
    const persistence = new RecordingPersistence();
    const result = await new ActivateFundedAccountUseCase(
      persistence,
      new FixedClock(),
      new SequentialIds(),
    ).execute({ fundedAccountId: "funded", userId: "user" });
    expect(result.ruleSnapshot).toEqual({
      schemaVersion: 1,
      fundedMode: "SCALING",
      newsOperationalPolicy: {
        policyId: "NEWS-RULES-001",
        provider: "FOREX_FACTORY",
        impact: "HIGH",
        scope: "ALL_FUNDED_INSTRUMENTS",
        windowMinutes: 3,
        interval: "HALF_OPEN",
        pendingEntries: "CANCEL",
        openPositions: "CLOSE_AT_EXECUTABLE_PRICES",
        entryLockedUntilReconciled: true,
        calendarMaximumAgeMinutes: 30,
        strikes: false,
      },
      staticDrawdownPct: "2.00000000",
      staticDrawdownReference: "ORIGINAL_FUNDED_STARTING_BALANCE",
      staticDrawdownFloor: "98000.00000000",
      currentScaleLevel: 0,
      targetProfitPct: "2.00000000",
      profitSplitTraderPct: "50.00000000",
      profitSplitFirmPct: "50.00000000",
      maxApprovedDoublings: 5,
    });
    expect(persistence.activationInput?.activatedAt).toEqual(NOW);
  });

  it("derives scaling review transitions from locked persistence facts", async () => {
    const persistence = new RecordingPersistence();
    const result = await new SubmitScalingReviewUseCase(
      persistence,
      new FixedClock(),
      new SequentialIds(),
    ).execute({
      fundedAccountId: "funded",
      expectedGenerationId: "generation",
      adminId: "admin",
      decision: "APPROVE",
      reason: "Approved after review",
      riskSnapshot: { schemaVersion: 1 },
    });
    expect(result).toMatchObject({
      decision: "APPROVE",
      fromLevel: 0,
      toLevel: 1,
      fromSize: "100000.00000000",
      toSize: "200000.00000000",
      status: "ACTIVE",
      generationNumber: 1,
    });
    expect(persistence.reviewInput?.decidedAt).toEqual(NOW);
  });
});
