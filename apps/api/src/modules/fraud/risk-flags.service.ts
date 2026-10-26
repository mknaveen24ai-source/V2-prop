import { Inject, Injectable } from "@nestjs/common";
import { withTransaction, type QueryResultRow } from "@propfirm/database";
import { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { audit, type AdminActionContext } from "../admin-governance/admin-governance.service.js";
import { RiskFlagError } from "./fraud.errors.js";
import type { RiskFlagListFilters, RiskFlagReviewInput } from "./risk-flags.schemas.js";

interface FlagRow extends QueryResultRow {
  readonly id: string;
  readonly flag_type: string;
  readonly detector: string;
  readonly subject_user_id: string;
  readonly related_user_ids: string[];
  readonly trading_account_ids: string[];
  readonly payout_id: string | null;
  readonly score: number;
  readonly holds_payouts: boolean;
  readonly evidence: unknown;
  readonly evidence_sha256: string;
  readonly status: "OPEN" | "CLEARED" | "CONFIRMED";
  readonly detected_at: Date;
  readonly reviewed_by_admin_id: string | null;
  readonly review_reason: string | null;
  readonly reviewed_at: Date | null;
  readonly version: string;
}

const COLUMNS = `id,flag_type,detector,subject_user_id,related_user_ids,trading_account_ids,payout_id,
  score,holds_payouts,evidence,evidence_sha256,status,detected_at,reviewed_by_admin_id,review_reason,
  reviewed_at,version::text AS version`;

function summary(row: FlagRow) {
  return Object.freeze({
    id: row.id,
    flagType: row.flag_type,
    detector: row.detector,
    subjectUserId: row.subject_user_id,
    relatedUserIds: row.related_user_ids,
    tradingAccountIds: row.trading_account_ids,
    payoutId: row.payout_id,
    score: row.score,
    holdsPayouts: row.holds_payouts,
    status: row.status,
    /** An OPEN or CONFIRMED flag that holds payouts blocks them until an admin clears it. */
    currentlyHoldingPayouts: row.holds_payouts && row.status !== "CLEARED",
    evidence: row.evidence,
    evidenceSha256: row.evidence_sha256,
    detectedAt: row.detected_at.toISOString(),
    reviewedByAdminId: row.reviewed_by_admin_id,
    reviewReason: row.review_reason,
    reviewedAt: row.reviewed_at?.toISOString() ?? null,
    version: row.version,
  });
}

function encodeCursor(row: FlagRow): string {
  return Buffer.from(JSON.stringify([row.detected_at.toISOString(), row.id])).toString("base64url");
}

function decodeCursor(cursor: string): readonly [Date, string] {
  try {
    const [at, id] = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as unknown[];
    const parsed = new Date(String(at));
    if (Number.isNaN(parsed.getTime()) || typeof id !== "string" || !/^[0-9a-f-]{36}$/.test(id))
      throw new Error("invalid");
    return [parsed, id];
  } catch {
    throw new RiskFlagError("RISK_FLAG_CURSOR_INVALID", "Cursor is invalid");
  }
}

/**
 * Admin review of fraud risk flags (F-01/F-02). Reads are keyset-paged newest first. A review
 * locks the flag, requires the expected version and an OPEN status, moves it to CLEARED (hold
 * released) or CONFIRMED (violation recorded, hold kept) with the reviewer's reason, and writes
 * the admin audit record in the same transaction. Evidence is immutable (database triggers) and
 * a reviewed flag is final.
 */
@Injectable()
export class RiskFlagsService {
  constructor(@Inject(RuntimeClients) private readonly clients: RuntimeClients) {}

  async list(filters: RiskFlagListFilters) {
    const after = filters.cursor === undefined ? null : decodeCursor(filters.cursor);
    const selected = await this.clients.database.query<FlagRow>(
      `SELECT ${COLUMNS} FROM risk_flags
        WHERE status=$1 AND ($2::text IS NULL OR flag_type=$2)
          AND ($3::uuid IS NULL OR subject_user_id=$3 OR related_user_ids @> ARRAY[$3]::uuid[])
          AND ($4::boolean IS NULL OR holds_payouts=$4)
          AND ($5::timestamptz IS NULL OR (detected_at,id) < ($5::timestamptz,$6::uuid))
        ORDER BY detected_at DESC,id DESC LIMIT $7`,
      [
        filters.status,
        filters.flagType ?? null,
        filters.userId ?? null,
        filters.holdsPayouts ?? null,
        after?.[0] ?? null,
        after?.[1] ?? null,
        filters.limit + 1,
      ],
    );
    const page = selected.rows.slice(0, filters.limit);
    return Object.freeze({
      items: Object.freeze(page.map(summary)),
      nextCursor:
        selected.rows.length > filters.limit ? encodeCursor(page[page.length - 1]!) : null,
    });
  }

  async detail(flagId: string) {
    const selected = await this.clients.database.query<FlagRow>(
      `SELECT ${COLUMNS} FROM risk_flags WHERE id=$1`,
      [flagId],
    );
    const row = selected.rows[0];
    if (row === undefined)
      throw new RiskFlagError("RISK_FLAG_NOT_FOUND", "Risk flag was not found");
    return summary(row);
  }

  /** What the payout approval screen shows: the flags that currently hold this payout's user. */
  async forPayout(payoutId: string) {
    const payout = await this.clients.database.query<{ user_id: string } & QueryResultRow>(
      "SELECT user_id FROM payout_requests WHERE id=$1",
      [payoutId],
    );
    const userId = payout.rows[0]?.user_id;
    if (userId === undefined)
      throw new RiskFlagError("RISK_FLAG_NOT_FOUND", "Payout was not found");
    const flags = await this.clients.database.query<FlagRow>(
      `SELECT ${COLUMNS} FROM risk_flags
        WHERE status IN ('OPEN','CONFIRMED')
          AND (subject_user_id=$1 OR related_user_ids @> ARRAY[$1]::uuid[])
        ORDER BY holds_payouts DESC,score DESC,detected_at DESC,id DESC LIMIT 50`,
      [userId],
    );
    return Object.freeze({
      userId,
      holdsPayout: flags.rows.some((row) => row.holds_payouts),
      flags: Object.freeze(flags.rows.map(summary)),
    });
  }

  async review(
    flagId: string,
    input: RiskFlagReviewInput,
    context: AdminActionContext,
    now = new Date(),
  ) {
    return withTransaction(this.clients.database.pool, async (transaction) => {
      const locked = await transaction.query<FlagRow>(
        `SELECT ${COLUMNS} FROM risk_flags WHERE id=$1 FOR UPDATE`,
        [flagId],
      );
      const flag = locked.rows[0];
      if (flag === undefined)
        throw new RiskFlagError("RISK_FLAG_NOT_FOUND", "Risk flag was not found");
      if (flag.status !== "OPEN")
        throw new RiskFlagError(
          "RISK_FLAG_ALREADY_REVIEWED",
          "The risk flag already has a final review",
        );
      if (flag.version !== input.expectedVersion)
        throw new RiskFlagError(
          "RISK_FLAG_STALE_VERSION",
          "The risk flag changed; review it again",
        );
      const status = input.decision === "CLEAR" ? "CLEARED" : "CONFIRMED";
      const updated = await transaction.query<{ version: string } & QueryResultRow>(
        `UPDATE risk_flags
            SET status=$2,reviewed_by_admin_id=$3,review_reason=$4,reviewed_at=$5,version=version+1
          WHERE id=$1 AND status='OPEN' AND version=$6::bigint
          RETURNING version::text`,
        [flagId, status, context.actorId, input.reason, now, input.expectedVersion],
      );
      const response = Object.freeze({
        flagId,
        flagType: flag.flag_type,
        status,
        holdsPayouts: flag.holds_payouts,
        /** CLEARED releases the hold; CONFIRMED keeps it. */
        holdReleased: status === "CLEARED",
        version: updated.rows[0]!.version,
        reviewedAt: now.toISOString(),
      });
      await audit(transaction, context, {
        eventType: "RiskFlagReviewed",
        targetType: "RISK_FLAG",
        targetId: flagId,
        reason: input.reason,
        before: {
          status: flag.status,
          flagType: flag.flag_type,
          holdsPayouts: flag.holds_payouts,
          evidenceSha256: flag.evidence_sha256,
          subjectUserId: flag.subject_user_id,
          relatedUserIds: flag.related_user_ids,
        },
        after: response,
        occurredAt: now,
      });
      return response;
    });
  }
}
