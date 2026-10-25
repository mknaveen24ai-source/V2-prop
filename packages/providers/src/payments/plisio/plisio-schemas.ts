import { z } from "zod";

const scalarString = z.union([z.string(), z.number()]).transform(String);
const nullableScalarString = scalarString.nullish().transform((value) => value ?? null);
const nullableInteger = z
  .union([z.number(), z.string()])
  .nullish()
  .transform((value, context) => {
    if (value === null || value === undefined || value === "") return null;
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed)) {
      context.addIssue({ code: z.ZodIssueCode.custom, message: "Expected an integer" });
      return z.NEVER;
    }
    return parsed;
  });

export const plisioStatusSchema = z
  .string()
  .trim()
  .min(1)
  .transform((value) => value.toLowerCase().replaceAll("_", " "));

export const plisioCreateDataSchema = z
  .object({
    txn_id: z.string().min(1),
    invoice_url: z.string().url(),
    invoice_total_sum: nullableScalarString,
    invoice_commission: nullableScalarString,
    wallet_hash: z.string().nullish(),
    psys_cid: z.string().nullish(),
    expire_utc: nullableInteger,
  })
  .passthrough();

export const plisioCreateResponseSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("success"), data: plisioCreateDataSchema }),
  z.object({
    status: z.literal("error"),
    data: z.union([z.string(), z.record(z.string(), z.unknown()), z.array(z.unknown())]).optional(),
  }),
]);

export const plisioOperationSchema = z
  .object({
    id: z.string().nullish(),
    txn_id: z.string().nullish(),
    status: plisioStatusSchema,
    source_amount: nullableScalarString,
    source_currency: z
      .string()
      .nullish()
      .transform((value) => value ?? null),
    amount: nullableScalarString,
    actual_sum: nullableScalarString,
    psys_cid: z
      .string()
      .nullish()
      .transform((value) => value ?? null),
    currency: z
      .string()
      .nullish()
      .transform((value) => value ?? null),
    received_amount: nullableScalarString,
    confirmations: nullableInteger,
    parent_id: z
      .string()
      .nullish()
      .transform((value) => value ?? null),
    child_ids: z
      .array(z.string())
      .nullish()
      .transform((value) => value ?? []),
    switch_id: z
      .string()
      .nullish()
      .transform((value) => value ?? null),
    invoice_url: z
      .string()
      .url()
      .nullish()
      .transform((value) => value ?? null),
    expire_utc: nullableInteger,
    created_utc: nullableInteger,
    expire_at_utc: nullableInteger,
    created_at_utc: nullableInteger,
    params: z
      .object({
        order_number: z.string().nullish(),
        source_amount: nullableScalarString,
        source_currency: z.string().nullish(),
        amount: nullableScalarString,
        currency: z.string().nullish(),
      })
      .passthrough()
      .nullish(),
  })
  .passthrough();

export const plisioOperationResponseSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("success"), data: plisioOperationSchema }),
  z.object({ status: z.literal("error"), data: z.unknown().optional() }),
]);

export const plisioOperationListResponseSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("success"),
    data: z.union([
      z.array(plisioOperationSchema),
      z.object({ operations: z.array(plisioOperationSchema) }).passthrough(),
    ]),
  }),
  z.object({ status: z.literal("error"), data: z.unknown().optional() }),
]);

export const plisioCurrencySchema = z
  .object({
    cid: z.string().min(1),
    name: z.string().nullish(),
    hidden: z.union([z.boolean(), z.number(), z.string()]).nullish(),
    maintenance: z.union([z.boolean(), z.number(), z.string()]).nullish(),
    min_sum_in: nullableScalarString,
    precision: nullableInteger,
  })
  .passthrough();

export const plisioCurrencyResponseSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("success"), data: z.array(plisioCurrencySchema) }),
  z.object({ status: z.literal("error"), data: z.unknown().optional() }),
]);

export const plisioCallbackSchema = z
  .object({
    verify_hash: z.string().regex(/^[a-f\d]{40}$/i),
    ipn_type: z.literal("invoice"),
    txn_id: z.string().min(1),
    order_number: z.string().min(1),
    status: plisioStatusSchema,
    source_amount: nullableScalarString,
    source_currency: z
      .string()
      .nullish()
      .transform((value) => value ?? null),
    amount: nullableScalarString,
    invoice_total_sum: nullableScalarString,
    psys_cid: z
      .string()
      .nullish()
      .transform((value) => value ?? null),
    currency: z
      .string()
      .nullish()
      .transform((value) => value ?? null),
    received_amount: nullableScalarString,
    confirmations: nullableInteger,
    parent_id: z
      .string()
      .nullish()
      .transform((value) => value ?? null),
    child_ids: z
      .array(z.string())
      .nullish()
      .transform((value) => value ?? []),
    switch_id: z
      .string()
      .nullish()
      .transform((value) => value ?? null),
  })
  .passthrough();

export type PlisioOperationDto = z.infer<typeof plisioOperationSchema>;
