import { z } from "zod";

/**
 * Shared primitives of the Phase 8 contracts (PV-ROLLING-MODEL-002).
 *
 * Every instant that crosses an API boundary is an ISO-8601 date-time. The accepted forms are the
 * ones the stack really emits: JavaScript `Date#toISOString` (`...Z`, millisecond precision), the
 * database helper `to_char(... 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')` (six digits, `Z`), PostgreSQL JSON
 * (`2026-11-08T12:00:00.123456+00:00`) and PostgreSQL text (`2026-11-08 12:00:00.123456+00`). A bare
 * local time (no offset) and every non-date string stay refused.
 */
const INSTANT_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}(?::?\d{2})?)$/;

/** True when `value` is an offset-qualified instant of a real calendar date and clock time. */
export function isIsoInstant(value: string): boolean {
  const match = INSTANT_PATTERN.exec(value);
  if (match === null) return false;
  const [, year, month, day, hour, minute, second, , offset] = match;
  const y = Number(year);
  const mo = Number(month);
  const d = Number(day);
  if (mo < 1 || mo > 12 || d < 1) return false;
  if (d > new Date(Date.UTC(y, mo, 0)).getUTCDate()) return false;
  if (Number(hour) > 23 || Number(minute) > 59 || Number(second) > 59) return false;
  if (offset !== "Z") {
    const digits = (offset as string).slice(1).replace(":", "");
    if (Number(digits.slice(0, 2)) > 23) return false;
    if (digits.length === 4 && Number(digits.slice(2)) > 59) return false;
  }
  return true;
}

/** An offset-qualified ISO-8601 instant; the string is returned unchanged (never reformatted). */
export const isoInstantSchema = z
  .string()
  .max(40)
  .refine(isIsoInstant, { message: "Invalid ISO datetime" });

/** Canonical RFC-4122-shaped UUID text. PostgreSQL also stores versionless catalog UUIDs. */
export const postgresUuidSchema = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);

/** `bigint` versions travel as decimal strings, never as unsafe JavaScript integers. */
export const versionStringSchema = z.string().regex(/^(0|[1-9]\d{0,17})$/);

/** Exact non-negative USD amount with eight decimals (`NUMERIC(24,8)` text). */
export const usdAmountSchema = z.string().regex(/^(?:0|[1-9]\d{0,15})\.\d{8}$/);

/** Exact signed USD amount with eight decimals (balances, PnL, adjustments). */
export const signedUsdAmountSchema = z.string().regex(/^-?(?:0|[1-9]\d{0,15})\.\d{8}$/);

/** A percentage with eight decimals (`0.00000000` to `100.00000000` is checked by the owner). */
export const percentAmountSchema = z.string().regex(/^(?:0|[1-9]\d{0,2})\.\d{8}$/);

/** Exact signed decimal text of any scale (volumes, prices, costs); no exponent, no `NaN`. */
export const decimalStringSchema = z.string().regex(/^-?(?:0|[1-9]\d{0,23})(?:\.\d{1,12})?$/);

/** Whole positive count of weeks; the server decides which counts are offered. */
export const weeksSchema = z.number().int().min(1).max(10_000);

/** `Idempotency-Key` header / body value accepted by the affiliate and billing Admin APIs. */
export const idempotencyKeySchema = z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/);

/** Mandatory Admin reason text. */
export const adminReasonSchema = z.string().trim().min(3).max(1000);

/** Opaque forward cursor of the timestamp+ID ordered pages. */
export const pageCursorSchema = z.string().min(1).max(512);

export const rollingPlanSchema = z.enum(["ONE_STEP", "TWO_STEP"]);
export type RollingPlan = z.infer<typeof rollingPlanSchema>;

/** The success envelope of the Nest controllers: `{ data, meta: { requestId, replayed? } }`. */
export function apiSuccessSchema<T extends z.ZodType>(data: T) {
  return z
    .object({
      data,
      meta: z.looseObject({
        requestId: z.string().min(1).max(200),
        replayed: z.literal(true).optional(),
      }),
    })
    .strict();
}
