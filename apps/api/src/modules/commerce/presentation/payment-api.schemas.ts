import { z } from "zod";

export const initiateChallengePaymentSchema = z
  .object({
    asset: z.enum(["BTC", "USDT"]),
    network: z.enum(["BITCOIN_MAINNET", "TRON_TRC20", "POLYGON_POS", "BSC_BEP20"]),
  })
  .strict()
  .superRefine((value, context) => {
    const valid =
      (value.asset === "BTC" && value.network === "BITCOIN_MAINNET") ||
      (value.asset === "USDT" && value.network !== "BITCOIN_MAINNET");
    if (!valid) {
      context.addIssue({
        code: "custom",
        path: ["network"],
        message: "Payment asset and network do not match",
      });
    }
  });

export type InitiateChallengePaymentRequest = z.infer<typeof initiateChallengePaymentSchema>;
