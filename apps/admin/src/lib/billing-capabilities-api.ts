import {
  rollingBillingCapabilitiesSchema,
  type RollingBillingCapabilities,
} from "@propfirm/contracts/rolling-billing";
import { adminClient } from "./api-client";

/**
 * Admin client for `GET /admin/billing/capabilities` (`PAYMENTS_READ`; PV-ROLLING-MODEL-002 Phase 9).
 * Parsed with the strict contract. A failed or unparsable answer is "not live": every caller shows
 * its existing unavailable state and sends nothing (fail closed). Read only, one read per action.
 */
export async function readAdminBillingCapabilities(
  signal?: AbortSignal,
): Promise<RollingBillingCapabilities> {
  // The Admin client already unwraps `{ data, meta }`, so the strict `data` schema is applied.
  const data = await adminClient.request("/api/v1/admin/billing/capabilities", {
    authenticated: true,
    ...(signal === undefined ? {} : { signal }),
  });
  return rollingBillingCapabilitiesSchema.parse(data);
}

export type AdminRollingAction = "rollingSale" | "payoutProceed" | "affiliateWithdrawals";

/** True only for a LIVE generation whose boolean for the action is true; any failure is false. */
export async function adminRollingActionLive(
  action: AdminRollingAction,
  signal?: AbortSignal,
): Promise<boolean> {
  try {
    const capabilities = await readAdminBillingCapabilities(signal);
    return capabilities.phase === "LIVE" && capabilities[action];
  } catch {
    return false;
  }
}
