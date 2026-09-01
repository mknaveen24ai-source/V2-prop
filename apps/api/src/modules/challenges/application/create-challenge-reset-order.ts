import type { Clock } from "@propfirm/shared/time";
import { challengeError } from "../domain/index.js";
import type {
  ChallengeResetOrderPersistencePort,
  CreateChallengeResetOrderResult,
  IdGenerator,
} from "./ports.js";

export interface CreateChallengeResetOrderInput {
  readonly userId: string;
  readonly phaseId: string;
  readonly idempotencyKey: string;
}

export class CreateChallengeResetOrderUseCase {
  constructor(
    private readonly persistence: ChallengeResetOrderPersistencePort,
    private readonly clock: Clock,
    private readonly ids: IdGenerator,
  ) {}

  execute(input: CreateChallengeResetOrderInput): Promise<CreateChallengeResetOrderResult> {
    const key = input.idempotencyKey.trim();
    if (key.length === 0) {
      throw challengeError("IDEMPOTENCY_KEY_REQUIRED", "Idempotency key is required");
    }
    return this.persistence.createResetOrder({
      resetOrderId: this.ids.generate(),
      userId: input.userId,
      phaseId: input.phaseId,
      idempotencyOperationKey: `${input.userId}:${key}`,
      createdAt: this.clock.now(),
    });
  }
}
