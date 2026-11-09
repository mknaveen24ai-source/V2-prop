import { z } from "zod";

export const manualInventoryFulfillmentSchema = z
  .object({ reason: z.string().trim().min(3).max(500) })
  .strict();
export type ManualInventoryFulfillmentRequest = z.infer<typeof manualInventoryFulfillmentSchema>;

export const adminPaymentFiltersSchema = z
  .object({
    provider: z.enum(["PLISIO", "BTCPAY_SERVER", "NOWPAYMENTS", "MOCK"]).optional(),
    status: z
      .enum([
        "CREATED",
        "CREATE_UNKNOWN",
        "AWAITING_PAYMENT",
        "DETECTED",
        "CONFIRMING",
        "CONFIRMED",
        "MISMATCH_REVIEW",
        "MANUAL_REVIEW",
        "EXPIRED",
        "FAILED",
        "REFUNDED",
      ])
      .optional(),
    search: z.string().trim().min(1).max(200).optional(),
    createdFrom: z.string().datetime({ offset: true }).optional(),
    createdTo: z.string().datetime({ offset: true }).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
  })
  .strict();

export const adminPaymentReasonSchema = z
  .object({ reason: z.string().trim().min(3).max(2_000) })
  .strict();

export type AdminPaymentFiltersRequest = z.infer<typeof adminPaymentFiltersSchema>;
export type AdminPaymentReasonRequest = z.infer<typeof adminPaymentReasonSchema>;
