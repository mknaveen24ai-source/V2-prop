import {
  lockAccountLifecycle,
  readDatabaseRiskNow,
  terminateAccountLifecycle,
  type DatabaseTransaction,
} from "@propfirm/database";

export type LifecycleRiskTerminationOutcome =
  "NO_LIFECYCLE" | "NOT_APPLICABLE" | "ALREADY_TERMINAL" | "TERMINATED" | "DEFERRED";

const SAVEPOINT = "lifecycle_risk_termination";

/**
 * Live RISK_BREACH terminal claim (PV-ROLLING-MODEL-002 Phase 4, design 5.5).
 *
 * Runs inside a transaction that already holds the `trading_accounts` row (and, for evaluation
 * accounts, the challenge rows); the lifecycle lock comes after them (spec 7.2 order). Without a
 * lifecycle mapping it costs one primary-key read and takes no lock, no savepoint and writes nothing.
 * A failure of the lifecycle write is rolled back to a savepoint and reported as `DEFERRED`: the
 * breach claim never fails because of the lifecycle, except when the transaction itself is unusable
 * (the original error is then rethrown so the caller fails instead of continuing).
 */
export async function terminateLifecycleForRiskBreach(
  tx: DatabaseTransaction,
  tradingAccountId: string,
): Promise<LifecycleRiskTerminationOutcome> {
  const lifecycle = await lockAccountLifecycle(tx, tradingAccountId);
  if (lifecycle === null) return "NO_LIFECYCLE";
  // A superseded phase account is not the lifecycle's current account.
  if (lifecycle.currentTradingAccountId !== tradingAccountId) return "NOT_APPLICABLE";
  if (lifecycle.state === "PERMANENTLY_CLOSED") return "ALREADY_TERMINAL";
  if (lifecycle.state !== "OPEN") return "NOT_APPLICABLE";
  await tx.query(`SAVEPOINT ${SAVEPOINT}`, []);
  try {
    const now = await readDatabaseRiskNow(tx);
    await terminateAccountLifecycle(tx, lifecycle, {
      reasons: ["RISK_BREACH"],
      effectiveText: now.text,
      now,
    });
    await tx.query(`RELEASE SAVEPOINT ${SAVEPOINT}`, []);
    return "TERMINATED";
  } catch (originalError) {
    try {
      await tx.query(`ROLLBACK TO SAVEPOINT ${SAVEPOINT}`, []);
      await tx.query(`RELEASE SAVEPOINT ${SAVEPOINT}`, []);
    } catch {
      // The transaction is unusable: let the caller fail with the original error (C1).
      throw originalError;
    }
    return "DEFERRED";
  }
}
