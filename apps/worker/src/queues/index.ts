export const QUEUE_NAMES = {
  CHALLENGE_EVALUATION: "queue:challenge-evaluation",
  RISK_RECONCILIATION: "queue:risk-reconciliation",
  NOTIFICATIONS: "queue:notifications",
  PAYOUT_PROCESSING: "queue:payout-processing",
} as const;

export type QueueName = (typeof QUEUE_NAMES)[keyof typeof QUEUE_NAMES];
