import type { JsonObject } from "@propfirm/contracts/api";
import type { Clock } from "@propfirm/shared/time";
import {
  buildFundedRuleSnapshot,
  fundedError,
  planScalingReview,
  type FundedMode,
  type ScalingReviewDecision,
} from "../domain/index.js";
import type {
  ActivateFundedAccountPersistenceInput,
  FundedActivationTransaction,
  FundedIdGenerator,
  FundedPersistencePort,
  SubmitScalingReviewPersistenceInput,
  TransactionBoundFundedActivationPersistencePort,
} from "./ports.js";

function requireText(value: string, field: string): void {
  if (value.trim().length === 0) {
    throw fundedError("FUNDED_INPUT_INVALID", `${field} is required`);
  }
}

export class CreateFundedAccountUseCase {
  constructor(
    private readonly persistence: FundedPersistencePort,
    private readonly clock: Clock,
    private readonly ids: FundedIdGenerator,
  ) {}

  execute(sourceChallengeId: string) {
    requireText(sourceChallengeId, "sourceChallengeId");
    return this.persistence.createFundedAccount({
      sourceChallengeId,
      fundedAccountId: this.ids.generate(),
      outboxMessageId: this.ids.generate(),
      createdAt: this.clock.now(),
    });
  }
}

export interface SelectFundedModeInput {
  readonly fundedAccountId: string;
  readonly selectedByUserId: string;
  readonly mode: FundedMode;
}

export class SelectFundedModeUseCase {
  constructor(
    private readonly persistence: FundedPersistencePort,
    private readonly clock: Clock,
    private readonly ids: FundedIdGenerator,
  ) {}

  execute(input: SelectFundedModeInput) {
    requireText(input.fundedAccountId, "fundedAccountId");
    requireText(input.selectedByUserId, "selectedByUserId");
    return this.persistence.selectMode({
      ...input,
      outboxMessageId: this.ids.generate(),
      selectedAt: this.clock.now(),
    });
  }
}

export interface ActivateFundedAccountInput {
  readonly fundedAccountId: string;
  readonly userId: string;
}

export class ActivateFundedAccountUseCase {
  constructor(
    private readonly persistence: FundedPersistencePort,
    private readonly clock: Clock,
    private readonly ids: FundedIdGenerator,
  ) {}

  execute(input: ActivateFundedAccountInput) {
    return this.persistence.activateFundedAccount(this.persistenceInput(input));
  }

  executeInTransaction(
    transaction: FundedActivationTransaction,
    input: ActivateFundedAccountInput,
  ) {
    if (!("activateFundedAccountInTransaction" in this.persistence)) {
      throw fundedError(
        "FUNDED_TRANSACTION_UNAVAILABLE",
        "Funded persistence does not support transaction-bound activation",
      );
    }
    const transactionBound = this.persistence as FundedPersistencePort &
      TransactionBoundFundedActivationPersistencePort;
    return transactionBound.activateFundedAccountInTransaction(
      transaction,
      this.persistenceInput(input),
    );
  }

  private persistenceInput(
    input: ActivateFundedAccountInput,
  ): ActivateFundedAccountPersistenceInput {
    requireText(input.fundedAccountId, "fundedAccountId");
    requireText(input.userId, "userId");
    return {
      ...input,
      activatedAt: this.clock.now(),
      plan: (facts) => ({
        tradingAccountId: this.ids.generate(),
        instanceId: this.ids.generate(),
        scalingGenerationId: this.ids.generate(),
        scalingCycleId: this.ids.generate(),
        outboxMessageId: this.ids.generate(),
        ruleSnapshot: buildFundedRuleSnapshot({
          mode: facts.mode,
          referenceBaseline: facts.currentFundedSize,
          ...(facts.mode === "SCALING" ? { currentScaleLevel: 0 } : {}),
        }),
        ruleSnapshotVersion: 1,
      }),
    };
  }
}

export interface SubmitScalingReviewInput {
  readonly fundedAccountId: string;
  readonly expectedGenerationId: string;
  readonly adminId: string;
  readonly decision: ScalingReviewDecision;
  readonly reason: string;
  readonly riskSnapshot: JsonObject;
}

export class SubmitScalingReviewUseCase {
  constructor(
    private readonly persistence: FundedPersistencePort,
    private readonly clock: Clock,
    private readonly ids: FundedIdGenerator,
  ) {}

  execute(input: SubmitScalingReviewInput) {
    for (const [field, value] of [
      ["fundedAccountId", input.fundedAccountId],
      ["expectedGenerationId", input.expectedGenerationId],
      ["adminId", input.adminId],
      ["reason", input.reason],
    ] as const) {
      requireText(value, field);
    }
    const persistenceInput: SubmitScalingReviewPersistenceInput = {
      ...input,
      decidedAt: this.clock.now(),
      plan: (facts) => ({
        reviewId: this.ids.generate(),
        nextGenerationId: this.ids.generate(),
        nextCycleId: this.ids.generate(),
        outboxMessageId: this.ids.generate(),
        transition: planScalingReview({ ...facts, decision: input.decision }),
      }),
    };
    return this.persistence.submitScalingReview(persistenceInput);
  }
}
