import { z } from "zod";

// S-16: the legacy route needs the same single "Terms, Refund Policy and Risk Disclosure" checkbox
// (D-49) as the rolling purchase; the controller refuses anything but exactly true.
export const initiateChallengePaymentSchema = z
  .object({ acceptCheckoutPolicies: z.boolean().optional() })
  .strict();

export type InitiateChallengePaymentRequest = z.infer<typeof initiateChallengePaymentSchema>;
