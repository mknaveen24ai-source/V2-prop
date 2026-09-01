import { z } from "zod";

export const couponValidationSchema = z
  .object({
    challengeProductId: z.string().uuid(),
    couponCode: z.string().trim().min(1).max(100),
  })
  .strict();

export const affiliateValidationSchema = z
  .object({
    challengeProductId: z.string().uuid(),
    affiliateCode: z.string().trim().min(1).max(100),
  })
  .strict();

export const createChallengeOrderSchema = z
  .object({
    challengeProductId: z.string().uuid(),
    quantity: z.number().int().min(1).max(10).default(1),
    couponCode: z.string().trim().min(1).max(100).optional(),
    affiliateCode: z.string().trim().min(1).max(100).optional(),
  })
  .strict()
  .refine((value) => value.couponCode === undefined || value.affiliateCode === undefined, {
    message: "Coupon and affiliate codes are mutually exclusive",
  });

export const challengeOrderFiltersSchema = z
  .object({
    status: z
      .enum([
        "CREATED",
        "AWAITING_PAYMENT",
        "PAYMENT_CONFIRMED",
        "MISMATCH_REVIEW",
        "COMPLETED",
        "CANCELLED",
        "EXPIRED",
        "REFUNDED",
      ])
      .optional(),
    from: z.coerce.date().optional(),
    to: z.coerce.date().optional(),
  })
  .strict();

export type CreateChallengeOrderRequest = z.infer<typeof createChallengeOrderSchema>;
export type ChallengeOrderFilters = z.infer<typeof challengeOrderFiltersSchema>;
export type CouponValidationRequest = z.infer<typeof couponValidationSchema>;
export type AffiliateValidationRequest = z.infer<typeof affiliateValidationSchema>;
