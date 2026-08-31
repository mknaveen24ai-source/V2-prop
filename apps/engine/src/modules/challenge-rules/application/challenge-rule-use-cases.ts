import type {
  ChallengeNewsViolationPersistencePort,
  ChallengeSettledExecutionMetricsPersistencePort,
  RecordNewsViolationInput,
} from "./ports.js";

export class ApplyChallengeSettledExecutionMetrics {
  constructor(private readonly persistence: ChallengeSettledExecutionMetricsPersistencePort) {}

  execute(executionId: string) {
    if (executionId.trim().length === 0) throw new TypeError("executionId is required");
    return this.persistence.apply(executionId);
  }
}

export class RecordChallengeNewsViolation {
  constructor(private readonly persistence: ChallengeNewsViolationPersistencePort) {}

  execute(input: RecordNewsViolationInput) {
    if (input.logicalActionId.trim().length === 0)
      throw new TypeError("logicalActionId is required");
    return this.persistence.record(input);
  }
}
