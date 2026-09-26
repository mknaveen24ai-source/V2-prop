import { z } from "zod";
import { postgresUuidSchema } from "./postgres-uuid.schema.js";

export const couponValidationSchema = z
  .object({
    challengeProductId: postgresUuidSchema,
    couponCode: z.string().trim().min(1).max(100),
  })
  .strict();

export const affiliateValidationSchema = z
  .object({
    challengeProductId: postgresUuidSchema,
    affiliateCode: z.string().trim().min(1).max(100),
  })
  .strict();

const promotionFields = {
  couponCode: z.string().trim().min(1).max(100).optional(),
  affiliateCode: z.string().trim().min(1).max(100).optional(),
} as const;

const legacyChallengeOrderSchema = z
  .object({
    challengeProductId: postgresUuidSchema,
    quantity: z.number().int().min(1).max(10).default(1),
    ...promotionFields,
  })
  .strict()
  .refine((value) => value.couponCode === undefined || value.affiliateCode === undefined, {
    message: "Coupon and affiliate codes are mutually exclusive",
  });

const bundleChallengeOrderSchema = z
  .object({
    items: z
      .array(
        z
          .object({
            challengeProductId: postgresUuidSchema,
            quantity: z.number().int().min(1).max(10),
          })
          .strict(),
      )
      .min(1)
      .max(10),
  })
  .strict()
  .refine((value) => value.items.reduce((sum, item) => sum + item.quantity, 0) <= 10, {
    message: "Bundle checkout cannot exceed 10 accounts",
  });

export const createChallengeOrderSchema = z.union([
  legacyChallengeOrderSchema,
  bundleChallengeOrderSchema,
]);

export const challengeOrderFiltersSchema = z
  .object({
    status: z
      .enum([
        "CREATED",
        "AWAITING_PAYMENT",
        "PAYMENT_CONFIRMED",
        "MISMATCH_REVIEW",
        "MANUAL_REVIEW",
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
