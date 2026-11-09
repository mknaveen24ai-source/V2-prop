import { z } from "zod";
import { idToken, numericToken } from "./lossless-json.js";

const optionalText = z
  .string()
  .nullish()
  .transform((value) => value ?? null);
const optionalId = idToken.nullish().transform((value) => value ?? null);
const optionalNumeric = numericToken.nullish().transform((value) => value ?? null);
const optionalTimestamp = z
  .string()
  .nullish()
  .transform((value, context) => {
    if (value === null || value === undefined || value === "") return null;
    const date = new Date(value);
    if (Number.isNaN(date.valueOf())) {
      context.addIssue({ code: "custom", message: "Expected an ISO timestamp" });
      return z.NEVER;
    }
    return date;
  });

/** Shared error body of the provider: `{ status:false, statusCode, code, message }`. */
export const nowPaymentsErrorSchema = z.object({
  status: z.literal(false),
  statusCode: numericToken,
  code: z.string().min(1),
  message: z.string(),
});

export const nowPaymentsInvoiceSchema = z
  .object({
    id: idToken,
    order_id: z.string().min(1),
    invoice_url: z.url(),
    price_amount: numericToken,
    price_currency: z.string().min(1),
    created_at: optionalTimestamp,
  })
  .passthrough();

export const nowPaymentsPaymentSchema = z
  .object({
    payment_id: idToken,
    payment_status: z.string().trim().min(1),
    order_id: z.string().min(1),
    price_amount: numericToken,
    price_currency: z.string().min(1),
    pay_currency: z.string().min(1),
    pay_amount: numericToken,
    actually_paid: numericToken,
    invoice_id: optionalId,
    parent_payment_id: optionalId,
    origin_type: optionalText,
    network: optionalText,
    outcome_amount: optionalNumeric,
    outcome_currency: optionalText,
    actually_paid_at_fiat: optionalNumeric,
    created_at: optionalTimestamp,
    updated_at: optionalTimestamp,
    expiration_estimate_date: optionalTimestamp,
  })
  .passthrough();

export const nowPaymentsListItemSchema = z
  .object({
    payment_id: idToken,
    payment_status: z.string().trim().min(1),
    invoice_id: optionalId,
    parent_payment_id: optionalId,
    origin_type: optionalText,
    price_amount: optionalNumeric,
    pay_amount: optionalNumeric,
    actually_paid: optionalNumeric,
    outcome_amount: optionalNumeric,
  })
  .passthrough();

export const nowPaymentsListSchema = z
  .object({
    data: z.array(nowPaymentsListItemSchema),
    pagesCount: optionalNumeric,
  })
  .passthrough();

export const nowPaymentsCoinsSchema = z
  .object({ currencies: z.array(z.string().min(1).max(64)) })
  .passthrough();

export const nowPaymentsAuthSchema = z.object({ token: z.string().min(1) }).passthrough();

/** IPN body claims; deliberately lenient except identity and status (settlement re-retrieves). */
export const nowPaymentsIpnSchema = z
  .object({
    payment_id: idToken,
    payment_status: z.string().trim().min(1),
    order_id: optionalText,
    invoice_id: optionalId,
    parent_payment_id: optionalId,
    price_amount: optionalNumeric,
    price_currency: optionalText,
    pay_currency: optionalText,
    pay_amount: optionalNumeric,
    actually_paid: optionalNumeric,
    outcome_amount: optionalNumeric,
    outcome_currency: optionalText,
    network: optionalText,
    updated_at: optionalTimestamp,
  })
  .passthrough();
