import { postgresUuidSchema } from "../commerce/presentation/postgres-uuid.schema.js";
import { z } from "zod";
import { campaignWindowValid } from "./coupon-policy.js";
import { decimalFromString } from "@propfirm/shared/decimal";
const money = z
  .string()
  .regex(/^(?:0|[1-9]\d{0,15})(?:\.\d{1,8})?$/)
  .refine(
    (v) => /^(?:0|[1-9]\d{0,15})(?:\.\d{1,8})?$/.test(v) && decimalFromString(v).gt(0),
    "Must be positive",
  );
const instant = z.string().datetime({ offset: true });
export const couponTermsSchema = z
  .object({
    productIds: z.array(postgresUuidSchema).max(100),
    accountSizes: z.array(money).max(100),
    allActiveProducts: z.boolean(),
    purposes: z
      .array(z.enum(["SUBSCRIPTION_PURCHASE", "SUBSCRIPTION_RENEWAL", "FUNDED_UNLOCK"]))
      .min(1)
      .max(3),
    renewalStages: z
      .array(z.enum(["EVALUATION", "FUNDED"]))
      .min(1)
      .max(2)
      .optional(),
    firstPurchaseOnly: z.boolean(),
    customerIds: z.array(postgresUuidSchema).max(1000),
  })
  .strict()
  .refine(
    (t) => t.allActiveProducts || t.productIds.length > 0,
    "Select products or explicitly allow all active products",
  );
export const couponWriteSchema = z
  .object({
    code: z
      .string()
      .trim()
      .min(3)
      .max(64)
      .regex(/^[A-Za-z0-9_-]+$/),
    campaignName: z.string().trim().min(1).max(160),
    description: z.string().trim().max(1000),
    discountType: z.enum(["PERCENTAGE", "FIXED"]),
    discountValue: money,
    active: z.boolean(),
    draft: z.boolean(),
    weeklyPeriodStart: instant,
    startsAt: instant,
    expiresAt: instant,
    globalUsageLimit: z.number().int().min(1).max(1000000000).nullable(),
    budget: money.nullable(),
    terms: couponTermsSchema,
    version: z.string().regex(/^\d+$/).optional(),
    reason: z.string().trim().min(3).max(1000),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (
      v.discountType === "PERCENTAGE" &&
      /^(?:0|[1-9]\d{0,15})(?:\.\d{1,8})?$/.test(v.discountValue) &&
      (decimalFromString(v.discountValue).gt(100) || decimalFromString(v.discountValue).lt(1))
    )
      ctx.addIssue({
        code: "custom",
        path: ["discountValue"],
        message: "Percentage must be between 1 and 100",
      });
    if (
      !campaignWindowValid(
        new Date(v.weeklyPeriodStart),
        new Date(v.startsAt),
        new Date(v.expiresAt),
      )
    )
      ctx.addIssue({
        code: "custom",
        path: ["startsAt"],
        message:
          "Choose a Monday 00:00 UTC period and a window within its preceding Saturday/Sunday UTC payment window",
      });
    if (v.draft && v.active)
      ctx.addIssue({ code: "custom", path: ["active"], message: "A draft cannot be active" });
  });
export type CouponWrite = z.infer<typeof couponWriteSchema>;
export const couponPreviewSchema = z
  .object({
    couponCode: z.string().trim().min(3).max(64),
    productId: postgresUuidSchema,
    subscriptionId: postgresUuidSchema.optional(),
    purpose: z.enum(["SUBSCRIPTION_PURCHASE", "SUBSCRIPTION_RENEWAL", "FUNDED_UNLOCK"]),
  })
  .strict();
export const couponListSchema = z
  .object({
    page: z.coerce.number().int().min(0).max(100000).default(0),
    search: z.string().trim().max(100).default(""),
    state: z.enum(["DRAFT", "SCHEDULED", "ACTIVE", "INACTIVE", "EXPIRED", "EXHAUSTED"]).optional(),
  })
  .strict();

export const couponEstimateSchema = z
  .object({
    discountType: z.enum(["PERCENTAGE", "FIXED"]),
    discountValue: money,
    terms: couponTermsSchema,
  })
  .superRefine((v, ctx) => {
    if (
      v.discountType === "PERCENTAGE" &&
      /^(?:0|[1-9]\d{0,15})(?:\.\d{1,8})?$/.test(v.discountValue) &&
      (decimalFromString(v.discountValue).gt(100) || decimalFromString(v.discountValue).lt(1))
    )
      ctx.addIssue({
        code: "custom",
        path: ["discountValue"],
        message: "Percentage must be between 1 and 100",
      });
  });
