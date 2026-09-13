import { z } from "zod";

const decimalStringSchema = z.string().regex(/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/);

export const btcPayInvoiceSchema = z
  .object({
    id: z.string().min(1),
    storeId: z.string().min(1),
    amount: decimalStringSchema,
    paidAmount: decimalStringSchema.optional().nullable(),
    currency: z.string().min(1),
    status: z.string().min(1),
    additionalStatus: z.string().min(1).optional().nullable(),
    checkoutLink: z.string().url().optional().nullable(),
    expirationTime: z.number().finite().optional().nullable(),
    manuallyMarked: z.boolean().optional(),
    metadata: z
      .object({
        orderId: z.string().min(1),
      })
      .passthrough(),
  })
  .passthrough();

export const btcPayInvoiceListSchema = z.array(btcPayInvoiceSchema);

export const btcPayPaymentMethodSchema = z
  .object({
    paymentMethod: z.string().min(1).optional(),
    paymentMethodId: z.string().min(1).optional(),
    rate: decimalStringSchema.optional().nullable(),
    paymentMethodPaid: decimalStringSchema.optional().nullable(),
    totalPaid: decimalStringSchema.optional().nullable(),
    due: decimalStringSchema.optional().nullable(),
    amount: decimalStringSchema.optional().nullable(),
    paymentMethodFee: decimalStringSchema.optional().nullable(),
    paid: decimalStringSchema.optional().nullable(),
  })
  .passthrough()
  .refine((value) => value.paymentMethod !== undefined || value.paymentMethodId !== undefined, {
    message: "BTCPay payment method identity is missing",
  });

export const btcPayPaymentMethodsSchema = z.array(btcPayPaymentMethodSchema);

export const btcPayWebhookSchema = z
  .object({
    deliveryId: z.string().min(1),
    originalDeliveryId: z.string().min(1).optional().nullable(),
    isRedelivery: z.boolean().optional(),
    type: z.string().min(1),
    storeId: z.string().min(1),
    invoiceId: z.string().min(1),
    manuallyMarked: z.boolean().optional(),
    overPaid: z.boolean().optional(),
  })
  .passthrough();

export type BtcPayInvoiceDto = z.infer<typeof btcPayInvoiceSchema>;
export type BtcPayPaymentMethodDto = z.infer<typeof btcPayPaymentMethodSchema>;
