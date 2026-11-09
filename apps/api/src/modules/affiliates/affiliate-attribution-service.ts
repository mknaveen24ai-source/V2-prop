/**
 * Affiliate attribution (PV-ROLLING-MODEL-002 spec 18.3, D13; design 4.3).
 *
 * A buyer's attribution is a server-recorded period of exactly 2,160 hours (90 UTC days, OI-14). The
 * database guard `guard_affiliate_attribution` stamps `recorded_at`/`expires_at` from the database
 * risk clock, so no caller-supplied instant can start or extend a period. A new, different valid
 * code supersedes the current period (kept as history) and starts a fresh one. After expiry there is
 * no fallback: not to a legacy customer link, a payment or a login. Only a newly entered valid code
 * attributes again.
 *
 * Every method takes an open transaction and takes no lock of its own beyond the `users` row lock the
 * caller already holds (design 5, lock order).
 */
import { randomUUID } from "node:crypto";
import type { DatabaseTransaction, DbInstant, QueryResultRow } from "@propfirm/database";

export type AttributionSource = "CHECKOUT" | "CODE_ENTRY";

export type AffiliateAttributionErrorCode =
  "AFFILIATE_CODE_INVALID" | "AFFILIATE_SELF_REFERRAL" | "AFFILIATE_CODE_REENTRY_POLICY_REQUIRED";

export class AffiliateAttributionError extends Error {
  readonly code: AffiliateAttributionErrorCode;
  constructor(code: AffiliateAttributionErrorCode) {
    super(code);
    this.name = "AffiliateAttributionError";
    this.code = code;
  }
}

export interface AttributionPeriod {
  readonly id: string;
  readonly affiliateId: string;
  readonly affiliateCodeId: string;
  readonly buyerUserId: string;
  readonly codeUsed: string;
  readonly source: AttributionSource;
  readonly recordedAt: Date;
  readonly expiresAt: Date;
}

export interface RecordCodeInput {
  readonly buyerUserId: string;
  readonly code: string;
  readonly source: AttributionSource;
}

export interface RecordCodeResult {
  readonly period: AttributionPeriod;
  /** True when a new period row was written. Explicit same-code reuse is refused (FD-4). */
  readonly recorded: boolean;
  /** The period this one superseded, when a different code (or an expired period) was replaced. */
  readonly supersededPeriodId: string | null;
}

interface PeriodRow extends QueryResultRow {
  readonly id: string;
  readonly affiliate_id: string;
  readonly affiliate_code_id: string;
  readonly buyer_user_id: string;
  readonly code_used: string;
  readonly source: AttributionSource;
  readonly recorded_at: Date;
  readonly expires_at: Date;
}

const PERIOD_COLUMNS = `p.id, p.affiliate_id, p.affiliate_code_id, p.buyer_user_id, p.code_used, p.source,
  p.recorded_at, p.expires_at`;

function toPeriod(row: PeriodRow): AttributionPeriod {
  return Object.freeze({
    id: row.id,
    affiliateId: row.affiliate_id,
    affiliateCodeId: row.affiliate_code_id,
    buyerUserId: row.buyer_user_id,
    codeUsed: row.code_used,
    source: row.source,
    recordedAt: row.recorded_at,
    expiresAt: row.expires_at,
  });
}

/** The instant as microsecond text when available (never truncated to milliseconds), else ISO. */
export function instantText(now: DbInstant | Date): string {
  return now instanceof Date ? now.toISOString() : now.text;
}

export function normalizeAffiliateCode(code: string): string {
  return code.trim().toUpperCase();
}

export class AffiliateAttributionService {
  /**
   * Validates `code` (ACTIVE code and ACTIVE profile, no self referral) and records the attribution.
   *
   * Replacement rules (D13, design 4.3):
   * - a different valid code supersedes the current period and starts a fresh 2,160 h period;
   * - any explicit reentry of a historically used code is refused pending founder policy (FD-4).
   */
  async recordCode(tx: DatabaseTransaction, input: RecordCodeInput): Promise<RecordCodeResult> {
    const code = (
      await tx.query<
        {
          id: string;
          affiliate_id: string;
          user_id: string;
          code_normalized: string;
        } & QueryResultRow
      >(
        `SELECT c.id, c.affiliate_id, c.code_normalized, p.user_id
           FROM affiliate_codes c JOIN affiliate_profiles p ON p.id = c.affiliate_id
          WHERE c.code_normalized = $1 AND c.status = 'ACTIVE' AND p.status = 'ACTIVE'`,
        [normalizeAffiliateCode(input.code)],
      )
    ).rows[0];
    if (code === undefined) throw new AffiliateAttributionError("AFFILIATE_CODE_INVALID");
    if (code.user_id === input.buyerUserId)
      throw new AffiliateAttributionError("AFFILIATE_SELF_REFERRAL");

    // FD-4: explicit reuse is blocked across current, expired and superseded periods.
    // An already stored valid period can still be used without presenting the code again.
    if (
      (
        await tx.query(
          "SELECT id FROM affiliate_attribution_periods WHERE buyer_user_id=$1 AND affiliate_code_id=$2 LIMIT 1",
          [input.buyerUserId, code.id],
        )
      ).rows.length > 0
    )
      throw new AffiliateAttributionError("AFFILIATE_CODE_REENTRY_POLICY_REQUIRED");

    const current = (
      await tx.query<PeriodRow & { still_valid: boolean }>(
        `SELECT ${PERIOD_COLUMNS},
                (p.recorded_at <= public.prop_venturas_risk_now() AND public.prop_venturas_risk_now() < p.expires_at) AS still_valid
           FROM affiliate_attribution_periods p
          WHERE p.buyer_user_id = $1 AND p.superseded_at IS NULL
          FOR UPDATE`,
        [input.buyerUserId],
      )
    ).rows[0];
    const id = randomUUID();
    if (current !== undefined) {
      // The deferred FK on superseded_by_id lets the old row point at the not-yet-inserted new row.
      await tx.query(
        "UPDATE affiliate_attribution_periods SET superseded_by_id = $2 WHERE id = $1 AND superseded_at IS NULL",
        [current.id, id],
      );
    }
    // recorded_at / expires_at / created_at are stamped by the guard from the database risk clock.
    const inserted = (
      await tx.query<PeriodRow>(
        `INSERT INTO affiliate_attribution_periods AS p
           (id, affiliate_id, affiliate_code_id, buyer_user_id, code_used, source, recorded_at, expires_at, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, public.prop_venturas_risk_now(), public.prop_venturas_risk_now(), public.prop_venturas_risk_now())
         RETURNING ${PERIOD_COLUMNS}`,
        [id, code.affiliate_id, code.id, input.buyerUserId, code.code_normalized, input.source],
      )
    ).rows[0];
    if (inserted === undefined) throw new Error("ATTRIBUTION_NOT_RECORDED");
    return Object.freeze({
      period: toPeriod(inserted),
      recorded: true,
      supersededPeriodId: current?.id ?? null,
    });
  }

  /**
   * The buyer's current attribution at `now`, or `null`. Valid only while `recorded_at <= now <
   * expires_at` (half-open) and the code and profile are still ACTIVE. An expired or superseded
   * period never falls back to a customer link, a payment or a login.
   */
  async currentPeriod(
    tx: DatabaseTransaction,
    buyerUserId: string,
    now: DbInstant | Date,
  ): Promise<AttributionPeriod | null> {
    const row = (
      await tx.query<PeriodRow>(
        `SELECT ${PERIOD_COLUMNS}
           FROM affiliate_attribution_periods p
           JOIN affiliate_codes c ON c.id = p.affiliate_code_id
           JOIN affiliate_profiles a ON a.id = p.affiliate_id
          WHERE p.buyer_user_id = $1 AND p.superseded_at IS NULL
            AND p.recorded_at <= $2::timestamptz AND $2::timestamptz < p.expires_at
            AND c.status = 'ACTIVE' AND a.status = 'ACTIVE'`,
        [buyerUserId, instantText(now)],
      )
    ).rows[0];
    return row === undefined ? null : toPeriod(row);
  }

  /** Every period of a buyer, newest first: the history that replacement keeps. */
  async history(
    tx: DatabaseTransaction,
    buyerUserId: string,
  ): Promise<readonly AttributionPeriod[]> {
    const rows = await tx.query<PeriodRow>(
      `SELECT ${PERIOD_COLUMNS} FROM affiliate_attribution_periods p
        WHERE p.buyer_user_id = $1 ORDER BY p.recorded_at DESC, p.id DESC`,
      [buyerUserId],
    );
    return rows.rows.map(toPeriod);
  }
}
