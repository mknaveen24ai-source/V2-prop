import {
  ROLLING_AUTHORITY_GENERATION,
  readAuthorityState,
  readDatabaseRiskNow,
  withTransaction,
  type DatabaseClient,
  type QueryResultRow,
} from "@propfirm/database";
import type { RollingBillingCapabilities } from "@propfirm/contracts/rolling-billing";

/**
 * PV-ROLLING-MODEL-002 Phase 9 (design 6): the rolling capability read.
 *
 * Computed from the owner generation row (`lifecycle_authority_state`) and the catalog in ONE
 * read-only repeatable-read snapshot, so the phase and the Two-Step flag never disagree. Nothing is
 * stored or cached here and nothing is written: a GET of this value can never change authority.
 * Every boolean is true only at phase `LIVE` (generation 1); before that no rolling surface is on.
 */
export class BillingCapabilityService {
  constructor(private readonly database: DatabaseClient) {}

  async read(): Promise<RollingBillingCapabilities> {
    return withTransaction(this.database.pool, async (tx) => {
      await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY", []);
      const state = await readAuthorityState(tx);
      const live = state.phase === "LIVE" && state.generation === ROLLING_AUTHORITY_GENERATION;
      const catalog = (
        await tx.query<{ active: boolean } & QueryResultRow>(
          `SELECT EXISTS (
                    SELECT 1 FROM challenge_products
                     WHERE challenge_type = 'TWO_STEP' AND billing_kind = 'WEEKLY' AND status = 'ACTIVE'
                  ) AS active`,
          [],
        )
      ).rows[0];
      const asOf = (await readDatabaseRiskNow(tx)).text;
      return {
        model: "ROLLING",
        phase: state.phase,
        generation: state.generation === ROLLING_AUTHORITY_GENERATION ? "1" : "0",
        rollingSale: live,
        fundedActivation: live,
        affiliateWithdrawals: live,
        payoutProceed: live,
        twoStepSale: live && catalog?.active === true,
        asOf,
      } satisfies RollingBillingCapabilities;
    });
  }
}
