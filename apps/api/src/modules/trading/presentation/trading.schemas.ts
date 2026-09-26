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

export const historicalSymbolSchema = z.enum(EXPECTED_CANONICAL_SYMBOLS);
export const historicalBarsQuerySchema = z
  .object({
    interval: z.enum(HISTORICAL_BAR_INTERVALS).default("1h"),
    limit: z.coerce.number().int().min(1).max(1000).default(300),
  })
  .strict();
export type HistoricalBarsRequestQuery = z.infer<typeof historicalBarsQuerySchema>;
