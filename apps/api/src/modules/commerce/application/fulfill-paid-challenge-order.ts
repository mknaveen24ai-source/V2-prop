import type { Clock } from "@propfirm/shared/time";
import type { CreateChallengeUseCase } from "../../challenges/application/index.js";
import type {
  ChallengeCreationResultSnapshot,
  PaidOrderFulfillmentPersistencePort,
  PaidOrderFulfillmentResult,
} from "./ports.js";
import type { PaymentSettlementTransaction } from "./payment-settlement-transaction.js";
import type { PreparedChallengeCreationContext } from "../../challenges/application/index.js";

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

  async execute(checkoutId: string, paymentId: string): Promise<PaidOrderFulfillmentResult> {
    const preparedChallengeContext = await this.prepareTransactionBoundExecution();
    return this.persistence.fulfillPaidOrder({
      checkoutId,
      paymentId,
      fulfilledAt: preparedChallengeContext.startedAt,
      createChallenge: async (transaction, spec) =>
        challengeResult(
          await this.challengeCreation.executeInTransaction(
            transaction,
            spec,
            preparedChallengeContext,
          ),
        ),
    });
  }

  prepareTransactionBoundExecution(): Promise<PreparedChallengeCreationContext> {
    return this.challengeCreation.prepareCreationContext(this.clock.now());
  }

  executeInTransaction(
    transaction: PaymentSettlementTransaction,
    checkoutId: string,
    paymentId: string,
    preparedChallengeContext: PreparedChallengeCreationContext,
  ): Promise<PaidOrderFulfillmentResult> {
    return this.persistence.fulfillPaidOrderInTransaction(transaction, {
      checkoutId,
      paymentId,
      fulfilledAt: preparedChallengeContext.startedAt,
      createChallenge: async (challengeTransaction, spec) =>
        challengeResult(
          await this.challengeCreation.executeInTransaction(
            challengeTransaction,
            spec,
            preparedChallengeContext,
          ),
        ),
    });
  }
}

export { FulfillPaidChallengeOrderUseCase as FulfillPaidChallengeCheckoutUseCase };
