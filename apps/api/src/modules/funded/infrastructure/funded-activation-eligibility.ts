import type { DatabaseTransaction, QueryResultRow } from "@propfirm/database";
import type {
  RollingEligibilityContext,
  RollingEligibilityPort,
  RollingEligibilityResult,
} from "../../billing/billing-port.js";

/**
 * PV-ROLLING-MODEL-002 Phase 6 (T11, D17, design 7.3): the checks a paid Funded activation needs
 * before the sale and again at confirmation. The same three conditions in both places, read in
 * the caller's transaction (the caller holds the users and Funded locks):
 *
 *  1. the shell is lifecycle-mapped and still unpaid (`PENDING_ACTIVATION`, or
 *     `FUNDED_ACTIVATION_PENDING` when capacity was full at creation; capacity is checked below),
 *  2. the source challenge has exactly one APPROVED Challenge KYC case for this user,
 *  3. the user's live Funded accounts (`ACTIVE`, `PAYOUT_LOCKED`, `HELD`) are below the platform cap
 *     (the SQL of `DrizzleUniversalFundedService`).
 */
export type FundedActivationCheck =
  | {
      readonly ok: true;
      readonly userId: string;
      readonly plan: "ONE_STEP" | "TWO_STEP";
      /** `NUMERIC(24,8)` text of the original Funded size. */
      readonly size: string;
    }
  | {
      readonly ok: false;
      readonly reason:
        "FUNDED_ACTIVATION_NOT_PENDING" | "FUNDED_KYC_NOT_APPROVED" | "FUNDED_CAPACITY_EXCEEDED";
    };

interface ShellRow extends QueryResultRow {
  user_id: string;
  source_challenge_id: string;
  status: string;
  mode: string | null;
  original_funded_size: string;
  challenge_type: string;
  mapped: boolean;
}

export async function checkFundedActivationEligibility(
  tx: DatabaseTransaction,
  fundedAccountId: string,
): Promise<FundedActivationCheck> {
  const shell = (
    await tx.query<ShellRow>(
      `SELECT f.user_id, f.source_challenge_id, f.status, f.mode,
              f.original_funded_size::text AS original_funded_size, c.challenge_type,
              EXISTS (
                SELECT 1 FROM (
                  SELECT a.trading_account_id FROM challenge_phases p
                    JOIN challenge_phase_attempts a ON a.challenge_phase_id = p.id
                   WHERE p.challenge_id = f.source_challenge_id
                   ORDER BY a.started_at DESC, a.id DESC LIMIT 1) last
                  JOIN account_lifecycle_accounts m ON m.trading_account_id = last.trading_account_id
              ) AS mapped
         FROM funded_accounts f JOIN challenges c ON c.id = f.source_challenge_id
        WHERE f.id = $1`,
      [fundedAccountId],
    )
  ).rows[0];
  if (
    shell === undefined ||
    shell.mode !== "UNIVERSAL" ||
    !shell.mapped ||
    (shell.status !== "PENDING_ACTIVATION" && shell.status !== "FUNDED_ACTIVATION_PENDING") ||
    (shell.challenge_type !== "ONE_STEP" && shell.challenge_type !== "TWO_STEP")
  )
    return { ok: false, reason: "FUNDED_ACTIVATION_NOT_PENDING" };
  const kyc = (
    await tx.query<{ count: number } & QueryResultRow>(
      `SELECT COUNT(*)::int AS count FROM kyc_cases
        WHERE source_challenge_id = $1 AND user_id = $2 AND trigger_type = 'CHALLENGE'
          AND status = 'APPROVED'`,
      [shell.source_challenge_id, shell.user_id],
    )
  ).rows[0];
  if (kyc?.count !== 1) return { ok: false, reason: "FUNDED_KYC_NOT_APPROVED" };
  const live = (
    await tx.query<{ count: number; cap: number | null } & QueryResultRow>(
      `SELECT (SELECT COUNT(*)::int FROM funded_accounts
                WHERE user_id = $1 AND status IN ('ACTIVE','PAYOUT_LOCKED','HELD')) AS count,
              (SELECT max_funded_accounts_per_user FROM platform_limits WHERE id = 1) AS cap`,
      [shell.user_id],
    )
  ).rows[0];
  if (live === undefined || live.cap === null || live.count >= live.cap)
    return { ok: false, reason: "FUNDED_CAPACITY_EXCEEDED" };
  return {
    ok: true,
    userId: shell.user_id,
    plan: shell.challenge_type,
    size: shell.original_funded_size,
  };
}

/**
 * `RollingEligibilityPort` for the Funded scope (D17). EVALUATION scope is always eligible. A
 * Funded obligation that is not eligible at confirmation (PAYMENT) or release (RELEASE) takes the
 * Phase 5 held path: the receipt is accounted, no `billing_periods`, no `paid_through`, no
 * lifecycle open, so no time starts; a later Admin release starts the full interval at release.
 */
export class FundedActivationEligibility implements RollingEligibilityPort {
  async assertConfirmable(
    tx: DatabaseTransaction,
    context: RollingEligibilityContext,
  ): Promise<RollingEligibilityResult> {
    if (context.scope !== "FUNDED") return { ok: true };
    const target = (
      await tx.query<{ funded_account_id: string | null } & QueryResultRow>(
        "SELECT funded_account_id FROM weekly_subscriptions WHERE id = $1",
        [context.subscriptionId],
      )
    ).rows[0];
    if (target?.funded_account_id == null)
      return { ok: false, reason: "FUNDED_ACTIVATION_NOT_PENDING" };
    // A renewal of an already activated account has nothing to re-check.
    if (context.purpose !== "FUNDED_ACTIVATION") return { ok: true };
    const checked = await checkFundedActivationEligibility(tx, target.funded_account_id);
    return checked.ok ? { ok: true } : { ok: false, reason: checked.reason };
  }
}
