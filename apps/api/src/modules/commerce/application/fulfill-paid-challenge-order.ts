import type { ChallengeOrderId } from "@propfirm/contracts/ids";
import type { Clock } from "@propfirm/shared/time";
import type { CreateChallengeUseCase } from "../../challenges/application/index.js";
import type {
  ChallengeCreationResultSnapshot,
  PaidOrderFulfillmentPersistencePort,
  PaidOrderFulfillmentResult,
} from "./ports.js";

function challengeResult(
  result: Awaited<ReturnType<CreateChallengeUseCase["executeInTransaction"]>>,
): ChallengeCreationResultSnapshot {
  return Object.freeze({
    challengeId: result.challengeId,
    challengeStatus: result.challengeStatus,
    phaseId: result.phaseId,
    attemptId: result.attemptId,
    tradingAccountId: result.tradingAccountId,
    publicAccountId: result.publicAccountId,
  });
}

export class FulfillPaidChallengeOrderUseCase {
  constructor(
    private readonly persistence: PaidOrderFulfillmentPersistencePort,
    private readonly challengeCreation: CreateChallengeUseCase,
    private readonly clock: Clock,
  ) {}

  execute(orderId: ChallengeOrderId, paymentId: string): Promise<PaidOrderFulfillmentResult> {
    return this.persistence.fulfillPaidOrder({
      orderId,
      paymentId,
      fulfilledAt: this.clock.now(),
      createChallenge: async (transaction, spec) =>
        challengeResult(await this.challengeCreation.executeInTransaction(transaction, spec)),
    });
  }
}
