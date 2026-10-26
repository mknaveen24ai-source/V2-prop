import { randomUUID } from "node:crypto";
import type { QueryResultRow } from "pg";
import type { RiskFlagDetector, RiskFlagType } from "../schema/risk/risk-flags.js";

interface Executor {
  query<Row extends QueryResultRow = QueryResultRow>(
    text: string,
    parameters: readonly unknown[],
  ): Promise<{ readonly rows: Row[]; readonly rowCount: number | null }>;
}

export interface RiskFlagInput {
  readonly flagType: RiskFlagType;
  readonly detector: RiskFlagDetector;
  /** Stable for one finding: re-detection never duplicates a flag or reopens a reviewed one. */
  readonly dedupeKey: string;
  readonly subjectUserId: string;
  readonly relatedUserIds?: readonly string[];
  readonly tradingAccountIds?: readonly string[];
  readonly payoutId?: string | null;
  readonly score: number;
  readonly holdsPayouts: boolean;
  readonly evidence: Readonly<Record<string, unknown>>;
  readonly detectedAt: Date;
}

export interface RecordedRiskFlag {
  readonly id: string;
  readonly created: boolean;
}

/** Idempotent by dedupe key. The evidence digest is computed by PostgreSQL over the stored jsonb
 * text, which is exactly what the migration 0052 check constraint verifies. */
export async function recordRiskFlag(
  executor: Executor,
  input: RiskFlagInput,
): Promise<RecordedRiskFlag> {
  const related = [...new Set(input.relatedUserIds ?? [])]
    .filter((userId) => userId !== input.subjectUserId)
    .sort();
  const accounts = [...new Set(input.tradingAccountIds ?? [])].sort();
  const inserted = await executor.query<{ id: string } & QueryResultRow>(
    `INSERT INTO risk_flags
       (id,flag_type,detector,dedupe_key,subject_user_id,related_user_ids,trading_account_ids,
        payout_id,score,holds_payouts,evidence,evidence_sha256,status,detected_at,version)
     VALUES ($1,$2,$3,$4,$5,$6::uuid[],$7::uuid[],$8,$9,$10,$11::jsonb,
             encode(sha256(convert_to($11::jsonb::text,'UTF8')),'hex'),'OPEN',$12,0)
     ON CONFLICT (dedupe_key) DO NOTHING
     RETURNING id`,
    [
      randomUUID(),
      input.flagType,
      input.detector,
      input.dedupeKey,
      input.subjectUserId,
      related,
      accounts,
      input.payoutId ?? null,
      input.score,
      input.holdsPayouts,
      JSON.stringify(input.evidence),
      input.detectedAt,
    ],
  );
  const created = inserted.rows[0];
  if (created) return { id: created.id, created: true };
  const existing = await executor.query<{ id: string } & QueryResultRow>(
    "SELECT id FROM risk_flags WHERE dedupe_key=$1",
    [input.dedupeKey],
  );
  const row = existing.rows[0];
  if (!row) throw new Error("RISK_FLAG_DEDUPE_CONFLICT");
  return { id: row.id, created: false };
}

/** A payout's progress toward money leaving was refused because an open or confirmed holding
 * risk flag names the payout's user. Only an admin review (CLEARED) releases the hold. */
export class PayoutRiskHoldError extends Error {
  override readonly name = "PayoutRiskHoldError";
  readonly code = "PAYOUT_RISK_FLAG_HOLD";

  constructor(
    readonly userId: string,
    readonly flagIds: readonly string[],
  ) {
    super("Payout is held by an open risk flag; an admin must review the flag first");
  }
}

/** Flags that currently hold this user's payouts: as subject or as a related user. */
export async function listPayoutHoldingRiskFlagIds(
  executor: Executor,
  userId: string,
): Promise<readonly string[]> {
  const held = await executor.query<{ id: string } & QueryResultRow>(
    `SELECT id FROM risk_flags
      WHERE holds_payouts AND status IN ('OPEN','CONFIRMED')
        AND (subject_user_id=$1 OR related_user_ids @> ARRAY[$1]::uuid[])
      ORDER BY detected_at, id`,
    [userId],
  );
  return held.rows.map((row) => row.id);
}

export async function assertNoPayoutRiskHold(executor: Executor, userId: string): Promise<void> {
  const flagIds = await listPayoutHoldingRiskFlagIds(executor, userId);
  if (flagIds.length > 0) throw new PayoutRiskHoldError(userId, flagIds);
}
