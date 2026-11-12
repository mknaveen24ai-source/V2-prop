/** PF-03: the UTC boundary work one account needs, decided from one set-based read. Pure.
 *
 * Mirrors the early exits of `PostgresUtcRiskBoundary.recoverAccount` exactly. Anything this
 * cannot prove is routed through `recoverAccount` unchanged:
 * - NONE: recoverAccount would return without a write (permanent evidence, migration
 *   containment, or a current open day well before the freeze window, where
 *   `freeze_account_day` returns NULL without writing, 0036:221-228).
 * - FREEZE: freeze then an independent witness transaction, batched.
 * - CAPTURE: exactly one elapsed day, captured and released, batched.
 * - ACCOUNT: everything else (missing authority, pending provisioning, catch-up over several
 *   days, a clock conflict), one account at a time through recoverAccount.
 */
import { riskFloor } from "../domain/index.js";

export type UtcBoundaryWork = "NONE" | "FREEZE" | "CAPTURE" | "ACCOUNT";

export interface UtcBoundaryPlanRow {
  readonly startingDay: string | null;
  readonly effectiveDay: string | null;
  readonly status: string;
  readonly fenceId: string | null;
  /** `diagnostic.permanent` is JSON true. */
  readonly permanent: boolean;
  /** `#ensureProvisioningState` would insert its provisioning-day state. */
  readonly provisioningPending: boolean;
  /** When `#ensureProvisioningState` applies (even if its row exists), the inputs it passes to
   * `riskFloor` before its idempotent insert; null when it returns early. */
  readonly provisioningFloorInputs: { readonly balance: string; readonly percent: string } | null;
}

/** At most this many accounts share one capture transaction: each opens a writing savepoint,
 * and PostgreSQL caches only 64 subtransaction ids per backend before every concurrent
 * snapshot becomes suboverflowed. Must stay at or below 64. */
export const UTC_CAPTURE_BATCH_SIZE = 50;

/** No skip is taken this close to the next UTC midnight. `freeze_account_day` starts freezing
 * 120 s before it; the extra 10 s covers the time between this read and the freeze. */
export const UTC_BOUNDARY_SKIP_GUARD_MILLISECONDS = 130_000;

const DAY_MILLISECONDS = 86_400_000;

function nextDay(day: string): string {
  return new Date(Date.parse(`${day}T00:00:00.000Z`) + DAY_MILLISECONDS).toISOString().slice(0, 10);
}

export function planUtcBoundaryWork(
  row: UtcBoundaryPlanRow | undefined,
  observed: Date,
): UtcBoundaryWork {
  // recoverAccount raises ACCOUNT_DAY_AUTHORITY_MISSING; keep that exact path.
  if (row === undefined) return "ACCOUNT";
  if (row.permanent) return "NONE";
  if (row.startingDay === null) return "NONE";
  if (row.provisioningPending) return "ACCOUNT";
  // The per-account path computes this floor even when the provisioning row already exists, and
  // a malformed snapshot makes it throw and quarantine the account: keep that exact path.
  if (row.provisioningFloorInputs !== null) {
    try {
      riskFloor(row.provisioningFloorInputs.balance, row.provisioningFloorInputs.percent);
    } catch {
      return "ACCOUNT";
    }
  }
  const today = observed.toISOString().slice(0, 10);
  if (row.effectiveDay === today) {
    const reusableFence =
      row.fenceId !== null && (row.status === "FROZEN" || row.status === "BLOCKED");
    const nextMidnight = Date.parse(`${today}T00:00:00.000Z`) + DAY_MILLISECONDS;
    if (!reusableFence && nextMidnight - observed.getTime() > UTC_BOUNDARY_SKIP_GUARD_MILLISECONDS)
      return "NONE";
    return "FREEZE";
  }
  if (row.effectiveDay === null || row.effectiveDay > today) return "ACCOUNT";
  return nextDay(row.effectiveDay) === today ? "CAPTURE" : "ACCOUNT";
}
