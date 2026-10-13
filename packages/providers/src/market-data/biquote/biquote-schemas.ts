import { z } from "zod";

export const biquoteTickSchema = z.object({
  symbol: z.string().trim().min(1),
  marketState: z.enum(["open", "closed", "suspended"]).optional(),
  bid: z.number().finite(),
  ask: z.number().finite(),
  timestamp: z.string().datetime({ offset: true }),
});

export const biquoteSubscriptionsSchema = z.array(z.string().trim().min(1));

export type BiQuoteTickPayload = z.infer<typeof biquoteTickSchema>;
