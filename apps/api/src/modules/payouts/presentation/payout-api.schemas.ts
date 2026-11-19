import { z } from "zod";
import { resolvePayoutRail } from "../domain/payout-rail.js";
import {
  isPayoutNonDestinationAddress,
  isValidPayoutWalletAddress,
} from "../domain/payout-wallet-address.js";

const amount = z.string().regex(/^(?:0|[1-9]\d*)\.\d{8}$/);

/**
 * P-09: the wallet must be a valid address for the named network (unknown network is refused).
 * P-09G: a token contract, zero or burn address is refused here too (same issue as a malformed wallet).
 */
export const payoutDestinationSchema = z
  .object({
    asset: z.enum(["BTC", "USDT"]),
    network: z.string().trim().min(1).max(64),
    wallet: z.string().trim().min(8).max(256),
    confirmWallet: z.string().trim().min(8).max(256),
  })
  .strict()
  .superRefine((destination, ctx) => {
    if (resolvePayoutRail(destination.asset, destination.network) === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["network"],
        message: "Unsupported network for this asset",
      });
      return;
    }
    if (destination.wallet.length < 8) return; // the field's own length issue already covers it
    if (
      !isValidPayoutWalletAddress(destination.asset, destination.network, destination.wallet) ||
      isPayoutNonDestinationAddress(destination.asset, destination.network, destination.wallet)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["wallet"],
        message: "Wallet address is not valid for this network",
      });
    }
  });

export const requestUniversalPayoutSchema = z
  .object({
    fundedAccountId: z.string().uuid(),
    requestedAmount: amount,
    password: z.string().min(1).max(256),
    destination: payoutDestinationSchema,
  })
  .strict();

export const requestCompetitionPrizePayoutSchema = z
  .object({
    awardId: z.string().uuid(),
    password: z.string().min(1).max(256),
    destination: payoutDestinationSchema,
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
