import { z } from "zod";

export const challengeFiltersSchema = z
  .object({
    status: z
      .enum([
        "PENDING_ACTIVATION",
        "ACTIVE",
        "PENDING_ADMIN_REVIEW",
        "HELD",
        "RESET_PENDING",
        "PASSED",
        "FAILED",
        "EXPIRED",
      ])
      .optional(),
    model: z.enum(["ONE_STEP", "TWO_STEP"]).optional(),
    phase: z.coerce.number().int().min(1).max(2).optional(),
    from: z.coerce.date().optional(),
    to: z.coerce.date().optional(),
    displayId: z.string().trim().min(1).max(64).optional(),
  })
  .strict();

export type ChallengeFilters = z.infer<typeof challengeFiltersSchema>;

export const createChallengeResetOrderSchema = z.object({}).strict().default({});
export type CreateChallengeResetOrderRequest = z.infer<typeof createChallengeResetOrderSchema>;
