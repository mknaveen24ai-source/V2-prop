import { RISK_FLAG_TYPES } from "@propfirm/database";
import { z } from "zod";

export const riskFlagListFiltersSchema = z
  .object({
    status: z.enum(["OPEN", "CLEARED", "CONFIRMED"] as const).default("OPEN"),
    flagType: z.enum(RISK_FLAG_TYPES).optional(),
    /** Flags naming this user as subject or as a related user. */
    userId: z.string().uuid().optional(),
    holdsPayouts: z
      .enum(["true", "false"] as const)
      .transform((value) => value === "true")
      .optional(),
    limit: z.coerce.number().int().min(1).max(100).default(25),
    /** Opaque keyset cursor returned as `nextCursor`. */
    cursor: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,200}$/)
      .optional(),
  })
  .strict();

/** CLEAR releases the payout hold; CONFIRM records a confirmed violation and keeps it. */
export const riskFlagReviewSchema = z
  .object({
    decision: z.enum(["CLEAR", "CONFIRM"] as const),
    reason: z.string().trim().min(20).max(4000),
    expectedVersion: z.string().regex(/^\d{1,18}$/),
  })
  .strict();

export type RiskFlagListFilters = z.infer<typeof riskFlagListFiltersSchema>;
export type RiskFlagReviewInput = z.infer<typeof riskFlagReviewSchema>;
