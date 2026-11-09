import { z } from "zod";

const amount = z.string().regex(/^(?:0|[1-9]\d*)\.\d{8}$/);

export const requestUniversalPayoutSchema = z
  .object({
    fundedAccountId: z.string().uuid(),
    requestedAmount: amount,
    password: z.string().min(1).max(256),
    destination: z
      .object({
        asset: z.enum(["BTC", "USDT"]),
        network: z.string().trim().min(1).max(64),
        wallet: z.string().trim().min(8).max(256),
        confirmWallet: z.string().trim().min(8).max(256),
      })
      .strict(),
  })
  .strict();

export const requestCompetitionPrizePayoutSchema = z
  .object({
    awardId: z.string().uuid(),
    password: z.string().min(1).max(256),
    destination: z
      .object({
        asset: z.enum(["BTC", "USDT"]),
        network: z.string().trim().min(1).max(64),
        wallet: z.string().trim().min(8).max(256),
        confirmWallet: z.string().trim().min(8).max(256),
      })
      .strict(),
  })
  .strict();

export const payoutEligibilityQuerySchema = z
  .object({ fundedAccountId: z.string().uuid() })
  .strict();

export const payoutTransitionSchema = z
  .object({
    expectedVersion: z.string().regex(/^\d+$/),
    action: z.enum(["START_REVIEW", "APPROVE", "REJECT", "CANCEL", "MARK_PROCESSING"]),
    reason: z.string().trim().min(3).max(1000),
  })
  .strict();

export const markPayoutPaidSchema = z
  .object({
    expectedVersion: z.string().regex(/^\d+$/),
    provider: z.string().trim().min(1).max(100),
    providerReference: z.string().trim().min(1).max(256),
    providerIdempotencyKey: z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/),
    assetQuantity: amount,
    // D-48: BTC payouts record the BTC/USD rate used (audit evidence); USDT payouts must omit it.
    btcUsdRate: amount.optional(),
  })
  .strict();

export type RequestUniversalPayout = z.infer<typeof requestUniversalPayoutSchema>;
export type RequestCompetitionPrizePayout = z.infer<typeof requestCompetitionPrizePayoutSchema>;
export type PayoutEligibilityQuery = z.infer<typeof payoutEligibilityQuerySchema>;
export type PayoutTransitionRequest = z.infer<typeof payoutTransitionSchema>;
export type MarkPayoutPaidRequest = z.infer<typeof markPayoutPaidSchema>;

export const payoutProceedSchema = z
  .object({
    expectedPayoutVersion: z.string().regex(/^\d+$/),
    expectedLifecycleVersion: z.string().regex(/^\d+$/),
    reason: z.string().trim().min(3).max(1000),
  })
  .strict();
export type PayoutProceedRequest = z.infer<typeof payoutProceedSchema>;
