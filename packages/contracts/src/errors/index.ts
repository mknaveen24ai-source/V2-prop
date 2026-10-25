import type { Brand } from "@propfirm/shared/ids";
import { z } from "zod";
import type { JsonObject, JsonValue } from "../api/index.js";
import type { CorrelationId, RequestId } from "../ids/index.js";

export const ERROR_CODE_PATTERN = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*$/;

export type ErrorCode = Brand<string, "ErrorCode">;

export const errorCodeSchema = z
  .string()
  .regex(ERROR_CODE_PATTERN, "Error code must use UPPER_SNAKE_CASE.")
  .transform((value): ErrorCode => value as ErrorCode);

const requestIdSchema = z
  .string()
  .min(1)
  .transform((value): RequestId => value as RequestId);

const correlationIdSchema = z
  .string()
  .min(1)
  .transform((value): CorrelationId => value as CorrelationId);

const jsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number().finite(),
    z.boolean(),
    z.null(),
    z.array(jsonValueSchema),
    z.record(z.string(), jsonValueSchema),
  ]),
);

const jsonObjectSchema: z.ZodType<JsonObject> = z.record(z.string(), jsonValueSchema);

export const publicErrorSchema = z
  .object({
    code: errorCodeSchema,
    message: z.string().min(1),
    details: jsonObjectSchema.optional(),
  })
  .strict();

export const publicErrorMetaSchema = z
  .object({
    requestId: requestIdSchema,
    correlationId: correlationIdSchema.optional(),
  })
  .strict();

export const publicErrorEnvelopeSchema = z
  .object({
    error: publicErrorSchema,
    meta: publicErrorMetaSchema,
  })
  .strict();

export type PublicError = z.infer<typeof publicErrorSchema>;
export type PublicErrorMeta = z.infer<typeof publicErrorMetaSchema>;
export type PublicErrorEnvelope = z.infer<typeof publicErrorEnvelopeSchema>;
