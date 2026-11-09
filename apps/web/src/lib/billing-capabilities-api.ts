import {
  rollingBillingCapabilitiesResponseSchema,
  type RollingBillingCapabilities,
} from "@propfirm/contracts/rolling-billing";
import { createPublicApiClient } from "./api-client";

/**
 * Trader client for `GET /billing/capabilities` (PV-ROLLING-MODEL-002 Phase 9). The answer is
 * parsed with the strict contract; an unparsable or failed answer rejects, and callers treat a
 * rejection as "not available" (fail closed). It is a read of the owner generation, never a flag.
 */
export async function readBillingCapabilities(
  signal?: AbortSignal,
): Promise<RollingBillingCapabilities> {
  const body = await createPublicApiClient().request<unknown>("/api/v1/billing/capabilities", {
    ...(signal === undefined ? {} : { signal }),
  });
  return rollingBillingCapabilitiesResponseSchema.parse(body).data;
}
