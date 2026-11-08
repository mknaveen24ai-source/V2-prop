import { z } from "zod";
import { isoInstantSchema } from "../common/index.js";

/**
 * Rolling billing capability read (PV-ROLLING-MODEL-002 Phase 9, design 6).
 *
 * `GET /billing/capabilities` (Trader session) and `GET /admin/billing/capabilities`
 * (`PAYMENTS_READ`) answer what the rolling model may do right now. The values are a read of the
 * owner generation row (`lifecycle_authority_state`) and the catalog, never a stored flag: every
 * boolean is true only at phase `LIVE`. A client shows a rolling surface only when `phase` is
 * `LIVE` and the specific boolean is true; actions still carry their own server decisions.
 */

export const ROLLING_CAPABILITY_PHASES = ["PREPARING", "FROZEN", "LIVE"] as const;
export type RollingCapabilityPhase = (typeof ROLLING_CAPABILITY_PHASES)[number];

/** Owner generation: 0 before activation, 1 once the rolling model owns the system. */
export const ROLLING_CAPABILITY_GENERATIONS = ["0", "1"] as const;
export type RollingCapabilityGeneration = (typeof ROLLING_CAPABILITY_GENERATIONS)[number];

export const rollingBillingCapabilitiesSchema = z
  .object({
    model: z.literal("ROLLING"),
    phase: z.enum(ROLLING_CAPABILITY_PHASES),
    generation: z.enum(ROLLING_CAPABILITY_GENERATIONS),
    /** Rolling weekly purchases and renewals can be issued and paid. */
    rollingSale: z.boolean(),
    /** The paid Funded activation obligation can be issued. */
    fundedActivation: z.boolean(),
    /** Affiliate withdrawal requests are accepted. */
    affiliateWithdrawals: z.boolean(),
    /** The Admin Proceed payout path is reachable. */
    payoutProceed: z.boolean(),
    /** Two-Step products are active in the catalog. */
    twoStepSale: z.boolean(),
    asOf: isoInstantSchema,
  })
  .strict();
export type RollingBillingCapabilities = z.infer<typeof rollingBillingCapabilitiesSchema>;

export const rollingBillingCapabilitiesResponseSchema = z
  .object({ data: rollingBillingCapabilitiesSchema })
  .strict();
export type RollingBillingCapabilitiesResponse = z.infer<
  typeof rollingBillingCapabilitiesResponseSchema
>;

/** `GET /admin/billing/capabilities`: the Admin envelope also carries `meta.requestId`. */
export const adminRollingBillingCapabilitiesResponseSchema = z
  .object({
    data: rollingBillingCapabilitiesSchema,
    meta: z.object({ requestId: z.string().min(1).max(200) }).strict(),
  })
  .strict();
export type AdminRollingBillingCapabilitiesResponse = z.infer<
  typeof adminRollingBillingCapabilitiesResponseSchema
>;

/** `GET /billing/capabilities` and `GET /admin/billing/capabilities` take no query or body. */
export const ROLLING_BILLING_CAPABILITY_ROUTES = Object.freeze({
  trader: "/billing/capabilities",
  admin: "/admin/billing/capabilities",
} as const);
