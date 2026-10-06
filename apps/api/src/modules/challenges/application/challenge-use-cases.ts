import { createHash } from "node:crypto";
import type {
  ChallengeId,
  ChallengeOrderId,
  ChallengePhaseAttemptId,
  ChallengePhaseId,
  ChallengeReviewId,
  TradingAccountId,
  UserId,
} from "@propfirm/contracts/ids";
import type { JsonObject, JsonValue } from "@propfirm/contracts/api";
import type { Clock } from "@propfirm/shared/time";
import {
  assertResetEligible,
  challengeError,
  displayNumberNamespace,
  formatPublicAccountId,
  phaseCount,
  phaseTarget,
  type AttemptStatus,
  type ChallengeType,
  type ReviewDecision,
} from "../domain/index.js";
import type {
  ApplyResetPersistenceInput,
  BrokerTradingDayPort,
  ChallengeLifecyclePersistencePort,
  ChallengeCompletionReviewPersistencePort,
  ChallengeReviewResult,
  ChallengeRiskBootstrapPort,
  ChallengeCreationTransaction,
  CreateChallengePersistenceInput,
  IdGenerator,
  RequestPhaseReviewPersistenceInput,
} from "./ports.js";

function asId<Id extends string>(value: string): Id {
  return value as Id;
}

function isJsonObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function fingerprint(value: JsonObject): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function requireText(value: string, field: string): void {
  if (value.trim().length === 0) {
    throw challengeError("STATE_CONFLICT", `${field} is required`);
  }
}

export interface AuthorizedChallengeCreationSpec {
  readonly orderId: ChallengeOrderId;
  readonly orderItemId?: string;
  readonly orderStatus: string;
  readonly userId: UserId;
  readonly challengeType: ChallengeType;
  readonly accountSize: string;
  readonly productVersion: number;
  readonly ruleSnapshot: JsonObject;
  readonly ruleSnapshotVersion: number;
  readonly challengeModelId?: string;
  readonly modelId?: string;
  readonly modelRuleVersionId?: string;
}

export interface PreparedChallengeCreationContext {
  readonly startedAt: Date;
  readonly brokerTradingDay: string;
}

export class CreateChallengeUseCase {
  constructor(
    private readonly persistence: ChallengeLifecyclePersistencePort,
    private readonly riskBootstrap: ChallengeRiskBootstrapPort,
    private readonly brokerTradingDay: BrokerTradingDayPort,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
  ) {}

  async execute(spec: AuthorizedChallengeCreationSpec) {
    return this.persistence.createChallenge(await this.buildPersistenceInput(spec));
  }

  async prepareCreationContext(
    instant: Date = this.clock.now(),
  ): Promise<PreparedChallengeCreationContext> {
    const startedAt = instant;
    return Object.freeze({
      startedAt,
      brokerTradingDay: await this.brokerTradingDay.forInstant(startedAt),
    });
  }

  async executeInTransaction(
    transaction: ChallengeCreationTransaction,
    spec: AuthorizedChallengeCreationSpec,
    preparedContext?: PreparedChallengeCreationContext,
  ) {
    if (!("createChallengeInTransaction" in this.persistence)) {
      throw challengeError(
        "STATE_CONFLICT",
        "Challenge persistence does not support transaction-bound creation",
      );
    }
    const transactionBound = this.persistence as ChallengeLifecyclePersistencePort & {
      createChallengeInTransaction(
        transaction: ChallengeCreationTransaction,
        input: Parameters<ChallengeLifecyclePersistencePort["createChallenge"]>[0],
      ): ReturnType<ChallengeLifecyclePersistencePort["createChallenge"]>;
    };
    return transactionBound.createChallengeInTransaction(
      transaction,
      await this.buildPersistenceInput(spec, preparedContext),
    );
  }

  private async buildPersistenceInput(
    spec: AuthorizedChallengeCreationSpec,
    preparedContext?: PreparedChallengeCreationContext,
  ): Promise<CreateChallengePersistenceInput> {
    if (spec.orderStatus !== "COMPLETED") {
      throw challengeError(
        "CHALLENGE_ORDER_NOT_COMPLETED",
        "Challenge creation requires a COMPLETED ChallengeOrder",
      );
    }
    if (spec.productVersion < 1 || spec.ruleSnapshotVersion < 1) {
      throw challengeError("STATE_CONFLICT", "Product and rule snapshot versions must be positive");
    }

    if (spec.ruleSnapshot["businessModel"] === "ONE_STEP_2026_10") {
      const phases = spec.ruleSnapshot["phases"];
      const phase: unknown = Array.isArray(phases) ? phases[0] : undefined;
      if (
        spec.challengeType !== "ONE_STEP" ||
        !Array.isArray(phases) ||
        phases.length !== 1 ||
        !isJsonObject(phase) ||
        phase["phaseNumber"] !== 1 ||
        phase["profitTargetPercent"] !== "12.00000000"
      ) {
        throw challengeError(
          "STATE_CONFLICT",
          "New one-step purchases require exactly one evaluation",
        );
      }
    }
    const context = preparedContext ?? (await this.prepareCreationContext());
    const createdAt = context.startedAt;
    const brokerTradingDay = context.brokerTradingDay;
    const challengeId = asId<ChallengeId>(this.ids.generate());
    const phaseId = asId<ChallengePhaseId>(this.ids.generate());
    const attemptId = asId<ChallengePhaseAttemptId>(this.ids.generate());
    const tradingAccountId = asId<TradingAccountId>(this.ids.generate());

    return {
      challengeId,
      orderId: spec.orderId,
      ...(spec.orderItemId === undefined ? {} : { orderItemId: spec.orderItemId }),
      userId: spec.userId,
      challengeType: spec.challengeType,
      accountSize: spec.accountSize,
      productVersion: spec.productVersion,
      ruleSnapshot: spec.ruleSnapshot,
      ruleSnapshotVersion: spec.ruleSnapshotVersion,
      phaseId,
      attemptId,
      tradingAccountId,
      createdAt,
      deadlineAt: null,
      profitTargetPct: this.phaseTargetForSpec(spec, 1),
      ...(spec.challengeModelId === undefined ? {} : { challengeModelId: spec.challengeModelId }),
      ...(spec.modelRuleVersionId === undefined
        ? {}
        : { modelRuleVersionId: spec.modelRuleVersionId }),
      displayNumberNamespace: displayNumberNamespace(spec.challengeType),
      publicIdForBaseNumber: (base) => formatPublicAccountId(spec.challengeType, 1, base),
      bootstrap: async (transaction, result) =>
        this.riskBootstrap.bootstrap(transaction, {
          tradingAccountId: result.tradingAccountId,
          attemptId: result.attemptId,
          accountSize: spec.accountSize,
          ruleSnapshot: spec.ruleSnapshot,
          ruleSnapshotVersion: spec.ruleSnapshotVersion,
          brokerTradingDay,
          activatedAt: createdAt,
        }),
    };
  }

  private phaseTargetForSpec(spec: AuthorizedChallengeCreationSpec, phaseNumber: number): string {
    const phases = spec.ruleSnapshot["phases"];
    if (Array.isArray(phases)) {
      const phaseRule = (phases as readonly JsonValue[]).find(
        (value): value is JsonObject => isJsonObject(value) && value["phaseNumber"] === phaseNumber,
      );
      const target = phaseRule?.["profitTargetPercent"];
      if (typeof target === "string") return target;
      throw challengeError("STATE_CONFLICT", "Canonical phase rule is incomplete");
    }
    return phaseTarget(spec.challengeType, phaseNumber);
  }
}

export class RequestPhaseReviewUseCase {
  constructor(
    private readonly persistence: ChallengeLifecyclePersistencePort,
    private readonly clock: Clock,
  ) {}

  execute(input: Omit<RequestPhaseReviewPersistenceInput, "requestedAt">) {
    return this.persistence.requestPhaseReview({ ...input, requestedAt: this.clock.now() });
  }
}

export class RequestChallengeCompletionReviewUseCase {
  constructor(
    private readonly persistence: ChallengeCompletionReviewPersistencePort,
    private readonly clock: Clock,
  ) {}

  execute(
    attemptId: ChallengePhaseAttemptId,
    boundaryFacts: { readonly simultaneousNewTerminalBreachAt?: Date } = {},
  ) {
    return this.persistence.requestCompletionReview({
      attemptId,
      evaluatedAt: this.clock.now(),
      ...boundaryFacts,
    });
  }
}

export interface SubmitChallengeReviewInput {
  readonly attemptId: ChallengePhaseAttemptId;
  readonly adminId: string;
  readonly decision: ReviewDecision;
  readonly reason: string;
  readonly notes?: string;
  readonly idempotencyKey: string;
}

export class SubmitChallengeReviewUseCase {
  constructor(
    private readonly persistence: ChallengeLifecyclePersistencePort,
    private readonly riskBootstrap: ChallengeRiskBootstrapPort,
    private readonly brokerTradingDay: BrokerTradingDayPort,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
  ) {}

  async execute(input: SubmitChallengeReviewInput): Promise<ChallengeReviewResult> {
    requireText(input.adminId, "adminId");
    requireText(input.reason, "reason");
    requireText(input.idempotencyKey, "idempotencyKey");
    const reviewedAt = this.clock.now();
    const brokerTradingDay = await this.brokerTradingDay.forInstant(reviewedAt);
    const reviewId = asId<ChallengeReviewId>(this.ids.generate());
    const request: JsonObject = {
      attemptId: input.attemptId,
      adminId: input.adminId,
      decision: input.decision,
      reason: input.reason,
      ...(input.notes === undefined ? {} : { notes: input.notes }),
    };

    return this.persistence.submitReview({
      ...input,
      reviewId,
      reviewedAt,
      requestFingerprint: fingerprint(request),
      nextPhasePlan: (current) => {
        const nextPhaseNumber = current.phaseNumber + 1;
        if (nextPhaseNumber > phaseCount(current.challengeType)) {
          throw challengeError("STATE_CONFLICT", "Final phase has no next activation plan");
        }
        const phaseId = asId<ChallengePhaseId>(this.ids.generate());
        const attemptId = asId<ChallengePhaseAttemptId>(this.ids.generate());
        const tradingAccountId = asId<TradingAccountId>(this.ids.generate());
        const publicAccountId = formatPublicAccountId(
          current.challengeType,
          nextPhaseNumber,
          current.basePublicNumber,
        );
        return {
          phaseId,
          attemptId,
          tradingAccountId,
          phaseNumber: nextPhaseNumber,
          profitTargetPct: this.phaseTargetForSnapshot(
            current.ruleSnapshot,
            current.challengeType,
            nextPhaseNumber,
          ),
          publicAccountId,
          startedAt: null,
          deadlineAt: null,
          bootstrap: async (transaction, result) =>
            this.riskBootstrap.bootstrap(transaction, {
              tradingAccountId: result.tradingAccountId,
              attemptId: result.attemptId,
              accountSize: current.accountSize,
              ruleSnapshot: current.ruleSnapshot,
              ruleSnapshotVersion: current.ruleSnapshotVersion,
              brokerTradingDay,
              activatedAt: reviewedAt,
            }),
        };
      },
    });
  }

  private phaseTargetForSnapshot(
    snapshot: JsonObject,
    challengeType: ChallengeType,
    phaseNumber: number,
  ): string {
    const phases = snapshot["phases"];
    if (Array.isArray(phases)) {
      const found = (phases as readonly JsonValue[]).find(
        (value): value is JsonObject => isJsonObject(value) && value["phaseNumber"] === phaseNumber,
      );
      const target = found?.["profitTargetPercent"];
      if (typeof target === "string") return target;
      throw challengeError("STATE_CONFLICT", "Canonical next-phase rule is incomplete");
    }
    return phaseTarget(challengeType, phaseNumber);
  }
}

export class ExpireChallengeAttemptUseCase {
  constructor(
    private readonly persistence: ChallengeLifecyclePersistencePort,
    private readonly clock: Clock,
  ) {}

  execute(attemptId: ChallengePhaseAttemptId) {
    return this.persistence.expireAttempt({ attemptId, expiredAt: this.clock.now() });
  }
}

export interface ApplyAuthorizedResetInput {
  readonly failedAttemptId: ChallengePhaseAttemptId;
  readonly authorizationId: string;
}

export class ApplyAuthorizedChallengeResetUseCase {
  constructor(
    private readonly persistence: ChallengeLifecyclePersistencePort,
    private readonly riskBootstrap: ChallengeRiskBootstrapPort,
    private readonly brokerTradingDay: BrokerTradingDayPort,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
  ) {}

  async execute(input: ApplyAuthorizedResetInput) {
    requireText(input.authorizationId, "authorizationId");
    const appliedAt = this.clock.now();
    const brokerTradingDay = await this.brokerTradingDay.forInstant(appliedAt);
    const persistenceInput: ApplyResetPersistenceInput = {
      failedAttemptId: input.failedAttemptId,
      authorizationId: input.authorizationId,
      requestFingerprint: fingerprint({
        failedAttemptId: input.failedAttemptId,
        authorizationId: input.authorizationId,
      }),
      appliedAt,
      resetPlan: (failed) => {
        assertResetEligible(failed.attemptStatus as AttemptStatus);
        const attemptNumber = failed.attemptNumber + 1;
        const challengeType = failed.challengeType;
        const attemptId = asId<ChallengePhaseAttemptId>(this.ids.generate());
        const tradingAccountId = asId<TradingAccountId>(this.ids.generate());
        return {
          attemptId,
          tradingAccountId,
          publicAccountId: formatPublicAccountId(
            challengeType,
            failed.phaseNumber,
            failed.basePublicNumber,
            attemptNumber,
          ),
          startedAt: null,
          deadlineAt: null,
          authorizationId: input.authorizationId,
          bootstrap: async (transaction, result) =>
            this.riskBootstrap.bootstrap(transaction, {
              tradingAccountId: result.tradingAccountId,
              attemptId: result.attemptId,
              accountSize: failed.accountSize,
              ruleSnapshot: failed.ruleSnapshot,
              ruleSnapshotVersion: failed.ruleSnapshotVersion,
              brokerTradingDay,
              activatedAt: appliedAt,
            }),
        };
      },
    };
    return this.persistence.applyAuthorizedReset(persistenceInput);
  }
}
