import {
  ROLLING_AUTHORITY_GENERATION,
  readAuthorityState,
  type DatabaseTransaction,
} from "@propfirm/database";
import { commerceError } from "../domain/index.js";

/**
 * PV-ROLLING-MODEL-002 Phase 9, S7-R1 (no second sales model): once the rolling model owns the system
 * (owner generation `LIVE`), a standalone `CHALLENGE_PURCHASE` can no longer start an invoice or be
 * fulfilled, so the flat-tier purchase path cannot create new money or a new evaluation. The refusal
 * is a stable public code and is raised before any write of the caller. Before `LIVE` it is a no-op
 * and the pre-cutover behavior is unchanged; an unreadable authority row fails closed.
 *
 * Not affected: rolling purchases (`SUBSCRIPTION_PURCHASE` payments carry a billing obligation),
 * competition entries and prizes (their own modules, not `CHALLENGE_PURCHASE`), and the read of an
 * existing payment.
 */
export async function assertStandalonePurchaseAllowed(
  queryable: Pick<DatabaseTransaction, "query">,
): Promise<void> {
  const state = await readAuthorityState(queryable);
  if (state.phase === "LIVE" && state.generation === ROLLING_AUTHORITY_GENERATION)
    throw commerceError(
      "LEGACY_PURCHASE_RETIRED",
      "Standalone challenge purchases are retired; evaluations are sold through rolling billing",
    );
}
