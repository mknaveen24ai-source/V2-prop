import { z } from "zod";

const nonblank = z.string().trim().min(1);

export const adminPaymentReviewFiltersSchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(50),
    offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
  })
  .strict();

export const adminPaymentReviewDecisionSchema = z.object({ reason: nonblank.max(2_000) }).strict();

export type AdminPaymentReviewFilters = z.infer<typeof adminPaymentReviewFiltersSchema>;
export type AdminPaymentReviewDecisionRequest = z.infer<typeof adminPaymentReviewDecisionSchema>;
