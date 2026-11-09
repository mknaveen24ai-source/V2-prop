import type { z } from "zod";
import {
  adminReviewDecisionRequestSchema,
  adminReviewQueueQuerySchema,
} from "@propfirm/contracts/admin-operations";

/** Queue filters (Phase 8): plan, phase, trader, challenge and status history; offset paging kept. */
export const adminChallengeReviewQueueSchema = adminReviewQueueQuerySchema;

/**
 * Versioned decision. The frozen contract carries `expectedAttemptVersion`, `expectedPhaseNumber`
 * and (rolling) `expectedLifecycleVersion`. A pre-Phase 8 client that sends none of the three keeps
 * the legacy body; sending only some is a malformed fence and is refused. A lifecycle-mapped
 * attempt additionally refuses an unversioned body in the persistence (STATE_CONFLICT).
 */
export const adminChallengeReviewDecisionSchema = adminReviewDecisionRequestSchema
  .partial({ expectedAttemptVersion: true, expectedPhaseNumber: true })
  .refine(
    (body) =>
      (body.expectedAttemptVersion === undefined) === (body.expectedPhaseNumber === undefined) &&
      (body.expectedLifecycleVersion === undefined || body.expectedAttemptVersion !== undefined),
    { message: "expectedAttemptVersion and expectedPhaseNumber are sent together" },
  );

export type AdminChallengeReviewQueueInput = z.infer<typeof adminChallengeReviewQueueSchema>;
export type AdminChallengeReviewDecisionInput = z.infer<typeof adminChallengeReviewDecisionSchema>;
