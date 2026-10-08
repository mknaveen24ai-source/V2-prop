import { EXPECTED_CANONICAL_SYMBOLS, HISTORICAL_BAR_INTERVALS } from "@propfirm/providers";
import { z } from "zod";

const decimalString = z
  .string()
  .regex(/^(?:0|[1-9]\d*)(?:\.\d+)?$/)
  .refine((value) => /[1-9]/.test(value), { message: "Decimal must be positive" })
  .refine((value) => {
    const [integerPart = "", fractionalPart = ""] = value.split(".");
    return (
      integerPart.length <= 16 &&
      fractionalPart.length <= 8 &&
      integerPart.length + fractionalPart.length <= 24
    );
  });

export const publicTradingAccountIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[A-Z0-9-]+$/);

export const placeOrderSchema = z
  .object({
    orderType: z.enum(["MARKET", "LIMIT", "STOP"]),
    side: z.enum(["BUY", "SELL"]),
    symbol: z.enum(EXPECTED_CANONICAL_SYMBOLS),
    requestedVolume: decimalString,
    requestedPrice: decimalString.optional(),
    stopLoss: decimalString.optional(),
    takeProfit: decimalString.optional(),
  })
  .strict()
  .superRefine((input, context) => {
    if (input.orderType === "MARKET" && input.requestedPrice !== undefined) {
      context.addIssue({
        code: "custom",
        path: ["requestedPrice"],
        message: "MARKET orders must not include requestedPrice",
      });
    }
    if (input.orderType !== "MARKET" && input.requestedPrice === undefined) {
      context.addIssue({
        code: "custom",
        path: ["requestedPrice"],
        message: `${input.orderType} orders require requestedPrice`,
      });
    }
  });

export const orderListQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(200).default(100),
    status: z
      .enum(["PENDING", "ACCEPTED", "TRIGGERED", "FILLED", "CANCELLED", "REJECTED", "EXPIRED"])
      .optional(),
  })
  .strict();

export type PlaceOrderRequest = z.infer<typeof placeOrderSchema>;
export const closePositionSchema = z.object({ volume: decimalString }).strict();
export type ClosePositionRequest = z.infer<typeof closePositionSchema>;
export type OrderListQuery = z.infer<typeof orderListQuerySchema>;

// Only canonical whole-number query strings are coerced; arrays, blanks and booleans fail.
const queryInteger = (minimum: number, maximum: number, fallback: number) =>
  z
    .union([
      z.number(),
      z
        .string()
        .regex(/^(?:0|[1-9]\d*)$/)
        .transform(Number),
    ])
    .pipe(z.number().int().min(minimum).max(maximum))
    .default(fallback);

function invertedDateRange(from: string, to: string): boolean {
  const fromMilliseconds = Date.parse(from);
  const toMilliseconds = Date.parse(to);
  if (fromMilliseconds !== toMilliseconds) return fromMilliseconds > toMilliseconds;
  // Date.parse truncates sub-millisecond ISO precision; compare the fractions exactly on ties.
  const fromFraction = /\.(\d+)/.exec(from)?.[1] ?? "";
  const toFraction = /\.(\d+)/.exec(to)?.[1] ?? "";
  const precision = Math.max(fromFraction.length, toFraction.length);
  return fromFraction.padEnd(precision, "0") > toFraction.padEnd(precision, "0");
}

export const tradeHistoryQuerySchema = z
  .object({
    limit: queryInteger(1, 100, 25),
    offset: queryInteger(0, 100_000, 0),
    symbol: z.enum(EXPECTED_CANONICAL_SYMBOLS).optional(),
    side: z.enum(["BUY", "SELL"]).optional(),
    from: z.string().datetime({ offset: true }).optional(),
    to: z.string().datetime({ offset: true }).optional(),
  })
  .strict()
  .superRefine((input, context) => {
    if (
      input.from !== undefined &&
      input.to !== undefined &&
      invertedDateRange(input.from, input.to)
    ) {
      context.addIssue({
        code: "custom",
        path: ["from"],
        message: "from must be before or equal to to",
      });
    }
  });
export type TradeHistoryQuery = z.infer<typeof tradeHistoryQuerySchema>;

export const traderAnalyticsQuerySchema = z
  .object({
    symbol: z.enum(EXPECTED_CANONICAL_SYMBOLS).optional(),
    from: z.string().datetime({ offset: true }).optional(),
    to: z.string().datetime({ offset: true }).optional(),
  })
  .strict()
  .superRefine((input, context) => {
    if (
      input.from !== undefined &&
      input.to !== undefined &&
      invertedDateRange(input.from, input.to)
    ) {
      context.addIssue({
        code: "custom",
        path: ["from"],
        message: "from must be before or equal to to",
      });
    }
  });
export type TraderAnalyticsQuery = z.infer<typeof traderAnalyticsQuerySchema>;

export const historicalSymbolSchema = z.enum(EXPECTED_CANONICAL_SYMBOLS);
export const historicalBarsQuerySchema = z
  .object({
    interval: z.enum(HISTORICAL_BAR_INTERVALS).default("1h"),
    limit: z.coerce.number().int().min(1).max(1000).default(300),
  })
  .strict();
export type HistoricalBarsRequestQuery = z.infer<typeof historicalBarsQuerySchema>;

export const modifyProtectionSchema = z
  .object({
    stopLoss: decimalString.nullable().optional(),
    takeProfit: decimalString.nullable().optional(),
  })
  .strict()
  .refine((value) => value.stopLoss !== undefined || value.takeProfit !== undefined, {
    message: "Supply at least one protection field",
  });
export type ModifyProtectionRequest = z.infer<typeof modifyProtectionSchema>;
