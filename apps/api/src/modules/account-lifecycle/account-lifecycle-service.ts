import { Inject, Injectable } from "@nestjs/common";
import { listDueLifecycles, processDueLifecycle, type SweepItemResult } from "@propfirm/database";
import { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";

/** Counts only: no account, wallet or user identifier (spec section 19 low-cardinality rule). */
export interface AccountLifecycleSweepSummary {
  readonly examined: number;
  readonly terminalized: number;
  readonly expiryMaterialized: number;
  readonly expiryAlreadyRecorded: number;
  readonly extendedOrRenewed: number;
  readonly holdReleased: number;
  readonly alreadyTerminal: number;
  readonly skippedLocked: number;
  readonly unresolvedCoverage: number;
  readonly failed: number;
  readonly maxLagSeconds: number | null;
  readonly more: boolean;
}

/** Lock timeout, statement timeout and serialization failure: another actor owns the row. */
const CONTENTION_CODES: ReadonlySet<string> = new Set(["55P03", "57014", "40001"]);

function errorCode(error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { readonly code: unknown }).code;
    if (typeof code === "string" && /^[A-Za-z0-9_]{1,64}$/.test(code)) return code;
  }
  return "UNKNOWN";
}

/**
 * Staged (PV-ROLLING-MODEL-002 Phase 3): not registered in the application module until Phase 9.
 * The authority owns every decision; this service only discovers candidates, runs one authority
 * transaction per lifecycle, and counts outcomes.
 */
@Injectable()
export class AccountLifecycleService {
  constructor(@Inject(RuntimeClients) private readonly clients: RuntimeClients) {}

  async sweep(limit: number): Promise<AccountLifecycleSweepSummary> {
    const candidates = await listDueLifecycles(this.clients.database.pool, limit);
    const counts = {
      terminalized: 0,
      expiryMaterialized: 0,
      expiryAlreadyRecorded: 0,
      extendedOrRenewed: 0,
      holdReleased: 0,
      alreadyTerminal: 0,
      skippedLocked: 0,
      unresolvedCoverage: 0,
      failed: 0,
    };
    let maxLagMs: number | null = null;
    // Sequential: one authority transaction per lifecycle, never two accounts in one transaction.
    for (const candidate of candidates) {
      try {
        const outcome = await processDueLifecycle(
          this.clients.database.pool,
          candidate.lifecycleId,
        );
        const key = COUNTER_BY_RESULT[outcome.result];
        counts[key] += 1;
        if (outcome.lagMs !== null && (maxLagMs === null || outcome.lagMs > maxLagMs))
          maxLagMs = outcome.lagMs;
      } catch (error) {
        const code = errorCode(error);
        if (CONTENTION_CODES.has(code)) counts.skippedLocked += 1;
        else {
          counts.failed += 1;
          console.error("ACCOUNT_LIFECYCLE_SWEEP_ITEM_FAILED", code);
        }
      }
    }
    return Object.freeze({
      examined: candidates.length,
      ...counts,
      maxLagSeconds: maxLagMs === null ? null : Math.max(0, Math.floor(maxLagMs / 1000)),
      more: candidates.length === limit,
    });
  }
}

const COUNTER_BY_RESULT: Readonly<
  Record<
    SweepItemResult,
    | "terminalized"
    | "expiryMaterialized"
    | "expiryAlreadyRecorded"
    | "extendedOrRenewed"
    | "holdReleased"
    | "alreadyTerminal"
    | "skippedLocked"
    | "unresolvedCoverage"
  >
> = Object.freeze({
  TERMINALIZED: "terminalized",
  EXPIRY_MATERIALIZED: "expiryMaterialized",
  EXPIRY_ALREADY_RECORDED: "expiryAlreadyRecorded",
  EXTENDED_OR_RENEWED: "extendedOrRenewed",
  HOLD_RELEASED: "holdReleased",
  ALREADY_TERMINAL: "alreadyTerminal",
  SKIPPED_LOCKED: "skippedLocked",
  UNRESOLVED_COVERAGE: "unresolvedCoverage",
});
