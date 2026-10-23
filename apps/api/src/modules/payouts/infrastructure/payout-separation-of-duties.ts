import type { DatabaseTransaction, QueryResultRow } from "@propfirm/database";

/**
 * P-01 / D-23: the reviewing, approving and paying admin accounts of a payout must differ.
 * Migration 0050 enforces the same rule in PostgreSQL; this pre-check turns it into a
 * stable 403 code instead of a commit-time constraint failure.
 */
export async function assertPayoutSeparationOfDuties(
  transaction: DatabaseTransaction,
  payoutId: string,
  adminId: string,
  resultingStatus: string,
): Promise<void> {
  const conflicting =
    resultingStatus === "APPROVED"
      ? ["UNDER_REVIEW"]
      : resultingStatus === "PROCESSING" || resultingStatus === "PAID"
        ? ["UNDER_REVIEW", "APPROVED"]
        : [];
  if (conflicting.length === 0) return;
  const duty = await transaction.query<{ conflict: boolean } & QueryResultRow>(
    `SELECT EXISTS(SELECT 1 FROM payout_status_events
                    WHERE payout_id=$1 AND actor_type='ADMIN' AND actor_id=$2
                      AND to_status = ANY($3::text[])) AS conflict`,
    [payoutId, adminId, conflicting],
  );
  if (duty.rows[0]?.conflict) throw new Error("PAYOUT_SEPARATION_OF_DUTIES_PERMISSION_DENIED");
}
