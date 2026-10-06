import { z } from "zod";

export const adminChallengeReviewQueueSchema = z
  .object({
    status: z.enum(["PENDING_ADMIN_REVIEW", "HELD"]).optional(),
    search: z.string().trim().max(200).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(25),
    offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
  })
  .strict();

export const adminChallengeReviewDecisionSchema = z
  .object({
    decision: z.enum(["APPROVE", "HOLD", "REJECT"]),
    reason: z.string().trim().min(1).max(2000),
    notes: z.string().trim().max(2000).optional(),
    idempotencyKey: z.string().uuid(),
  })
  .strict();

export type AdminChallengeReviewQueueInput = z.infer<typeof adminChallengeReviewQueueSchema>;
export type AdminChallengeReviewDecisionInput = z.infer<typeof adminChallengeReviewDecisionSchema>;
