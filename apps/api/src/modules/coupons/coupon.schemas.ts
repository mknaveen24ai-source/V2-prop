import { postgresUuidSchema } from "../commerce/presentation/postgres-uuid.schema.js";
import { z } from "zod";
import { decimalFromString } from "@propfirm/shared/decimal";
const money = z
  .string()
  .regex(/^(?:0|[1-9]\d{0,15})(?:\.\d{1,8})?$/)
  .refine(
    (v) => /^(?:0|[1-9]\d{0,15})(?:\.\d{1,8})?$/.test(v) && decimalFromString(v).gt(0),
    "Must be positive",
  );
export const couponTermsSchema = z
  .object({
    productIds: z.array(postgresUuidSchema).max(100),
    accountSizes: z.array(money).max(100),
    allActiveProducts: z.boolean(),
    purposes: z
      .array(z.enum(["SUBSCRIPTION_PURCHASE", "SUBSCRIPTION_RENEWAL"]))
      .min(1)
      .max(2),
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
