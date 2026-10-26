import { assertNoPayoutRiskHold, type DatabaseTransaction } from "@propfirm/database";
import { loadApiConfig, type ApiConfig } from "@propfirm/config/server";
import {
  createPayoutComplianceCheck,
  type PayoutComplianceCheck,
} from "../../compliance/infrastructure/payout-compliance-check.js";

export interface PayoutReleaseInput {
  readonly payoutId: string;
  readonly userId: string;
}

/**
 * Phase 06: every step that moves a payout toward money leaving (APPROVE, MARK_PROCESSING, PAID)
 * runs this gate inside the payout's locked transaction. Rejection and cancellation never do.
 * - F-01/F-02/P-02: an OPEN or CONFIRMED holding risk flag naming the user refuses the step
 *   (PAYOUT_RISK_FLAG_HOLD) until an admin clears it.
 * - F-03: restricted jurisdiction, age and sanctions/PEP screening (D-08, D-41, D-42).
 */
export interface PayoutReleaseGate {
  assertReleasable(transaction: DatabaseTransaction, input: PayoutReleaseInput): Promise<void>;
}

export function createPayoutReleaseGate(compliance: PayoutComplianceCheck): PayoutReleaseGate {
  return Object.freeze({
    async assertReleasable(transaction: DatabaseTransaction, input: PayoutReleaseInput) {
      await assertNoPayoutRiskHold(transaction, input.userId);
      await compliance.assertPayoutCompliant(transaction, input);
    },
  });
}

export function payoutReleaseGateFromConfig(
  config: ApiConfig = loadApiConfig(),
): PayoutReleaseGate {
  return createPayoutReleaseGate(createPayoutComplianceCheck(config));
}
