/**
 * Versioned affiliate commission overrides (PV-ROLLING-MODEL-002 spec 18.4, D8; design 4.3, 6).
 *
 * An override applies to the ordinary renewal rate of one code, 0 to 100 inclusive, and to invoices
 * issued after the change only: the version is captured on the obligation by
 * `AffiliateCommissionService.captureAtIssuance`, so a later edit never touches an issued invoice.
 * First purchase (40%) and Funded reactivation (10%) are not addressable here (table CHECK).
 * Versions are append-only; a change supersedes the current row first (the partial unique index is
 * immediate) and inserts `version_number + 1`. `ratePct = null` records a disabled version (the tier
 * default applies again).
 *
 * The caller (the Admin controller) records the `admin_audit_events` row in the same transaction and
 * passes its id; this service never opens an audit row of its own.
 */
import { randomUUID } from "node:crypto";
import { withTransaction } from "@propfirm/database";
import type { DatabaseClient, DatabaseTransaction, QueryResultRow } from "@propfirm/database";
import { moneyFromString, moneyToString, roundMoney } from "@propfirm/shared/pricing";
import type { AdminAuditedActor } from "./affiliate-discount-service.js";

export type AffiliateOverrideErrorCode =
  | "OVERRIDE_RATE_INVALID"
  | "OVERRIDE_REASON_INVALID"
  | "OVERRIDE_VERSION_CONFLICT"
  | "OVERRIDE_CODE_NOT_FOUND";

export class AffiliateOverrideError extends Error {
  readonly code: AffiliateOverrideErrorCode;
  constructor(code: AffiliateOverrideErrorCode, detail?: string) {
    super(detail === undefined ? code : `${code}: ${detail}`);
    this.name = "AffiliateOverrideError";
    this.code = code;
  }
}

export interface OverrideVersion {
  readonly id: string;
  readonly affiliateCodeId: string;
  readonly versionNumber: number;
  readonly active: boolean;
  /** Percent, 8 dp; `null` for a disabled version. */
  readonly ratePct: string | null;
  readonly effectiveFrom: Date;
  readonly supersededAt: Date | null;
  readonly reason: string;
  readonly source: "ADMIN" | "PROFILE_ADOPTION";
  readonly createdByAdminId: string | null;
  readonly auditEventId: string | null;
}

interface OverrideRow extends QueryResultRow {
  readonly id: string;
  readonly affiliate_code_id: string;
  readonly version_number: number;
  readonly active: boolean;
  readonly rate_pct: string | null;
  readonly effective_from: Date;
  readonly superseded_at: Date | null;
  readonly reason: string;
  readonly source: "ADMIN" | "PROFILE_ADOPTION";
  readonly created_by_admin_id: string | null;
  readonly audit_event_id: string | null;
}

const COLUMNS = `id, affiliate_code_id, version_number, active, rate_pct::text AS rate_pct, effective_from,
  superseded_at, reason, source, created_by_admin_id, audit_event_id`;

function toVersion(row: OverrideRow): OverrideVersion {
  return Object.freeze({
    id: row.id,
    affiliateCodeId: row.affiliate_code_id,
    versionNumber: row.version_number,
    active: row.active,
    ratePct: row.rate_pct === null ? null : moneyToString(moneyFromString(row.rate_pct)),
    effectiveFrom: row.effective_from,
    supersededAt: row.superseded_at,
    reason: row.reason,
    source: row.source,
    createdByAdminId: row.created_by_admin_id,
    auditEventId: row.audit_event_id,
  });
}

/** 0..100 inclusive with at most 8 decimals; anything else (100.00000001, -0.00000001) is refused. */
export function validateOverrideRate(ratePct: string): string {
  let parsed;
  try {
    parsed = moneyFromString(ratePct);
  } catch {
    throw new AffiliateOverrideError("OVERRIDE_RATE_INVALID", "not a finite decimal");
  }
  if (!parsed.equals(roundMoney(parsed)))
    throw new AffiliateOverrideError("OVERRIDE_RATE_INVALID", "more than 8 decimals");
  if (parsed.isNegative() || parsed.gt(100))
    throw new AffiliateOverrideError("OVERRIDE_RATE_INVALID", "must be 0..100 inclusive");
  return moneyToString(parsed);
}

export class AffiliateOverrideService {
  constructor(private readonly database: DatabaseClient) {}

  /** The current (non-superseded) version of a code, or `null` when none was ever set. */
  async current(affiliateCodeId: string): Promise<OverrideVersion | null> {
    const row = (
      await this.database.query<OverrideRow>(
        `SELECT ${COLUMNS} FROM affiliate_commission_overrides
          WHERE affiliate_code_id = $1 AND category = 'ORDINARY_RENEWAL' AND superseded_at IS NULL`,
        [affiliateCodeId],
      )
    ).rows[0];
    return row === undefined ? null : toVersion(row);
  }

  /** Every version of a code, newest first (set, edit, disable, restore history). */
  async history(affiliateCodeId: string): Promise<readonly OverrideVersion[]> {
    const rows = await this.database.query<OverrideRow>(
      `SELECT ${COLUMNS} FROM affiliate_commission_overrides
        WHERE affiliate_code_id = $1 AND category = 'ORDINARY_RENEWAL' ORDER BY version_number DESC`,
      [affiliateCodeId],
    );
    return rows.rows.map(toVersion);
  }

  /**
   * Sets, edits, disables (`ratePct = null`) or restores the override of one code. `expectedVersion`
   * is the current version number (0 when none): a stale caller gets `OVERRIDE_VERSION_CONFLICT`.
   * Applies to invoices issued after this transaction commits.
   */
  async set(
    actor: AdminAuditedActor,
    input: {
      readonly affiliateCodeId: string;
      readonly ratePct: string | null;
      readonly reason: string;
      readonly expectedVersion: number;
    },
  ): Promise<OverrideVersion> {
    const rate = input.ratePct === null ? null : validateOverrideRate(input.ratePct);
    const reason = input.reason.trim();
    if (reason.length < 3 || reason.length > 1000)
      throw new AffiliateOverrideError("OVERRIDE_REASON_INVALID");
    return await withTransaction(
      this.database.pool,
      async (tx: DatabaseTransaction) => {
        // The code row is the serialization point shared with issuance (`FOR SHARE` there).
        const code = await tx.query("SELECT id FROM affiliate_codes WHERE id = $1 FOR UPDATE", [
          input.affiliateCodeId,
        ]);
        if (code.rowCount !== 1) throw new AffiliateOverrideError("OVERRIDE_CODE_NOT_FOUND");
        const current = (
          await tx.query<{ id: string; version_number: number } & QueryResultRow>(
            `SELECT id, version_number FROM affiliate_commission_overrides
              WHERE affiliate_code_id = $1 AND category = 'ORDINARY_RENEWAL' AND superseded_at IS NULL`,
            [input.affiliateCodeId],
          )
        ).rows[0];
        if ((current?.version_number ?? 0) !== input.expectedVersion)
          throw new AffiliateOverrideError("OVERRIDE_VERSION_CONFLICT");
        if (current !== undefined)
          await tx.query(
            "UPDATE affiliate_commission_overrides SET superseded_at = public.prop_venturas_risk_now() WHERE id = $1 AND superseded_at IS NULL",
            [current.id],
          );
        const row = (
          await tx.query<OverrideRow>(
            `INSERT INTO affiliate_commission_overrides
               (id, affiliate_code_id, category, version_number, active, rate_pct, effective_from, reason, source,
                created_by_admin_id, audit_event_id, created_at)
             VALUES ($1, $2, 'ORDINARY_RENEWAL', $3, $4, $5::numeric, public.prop_venturas_risk_now(), $6, 'ADMIN', $7, $8,
                     public.prop_venturas_risk_now())
             RETURNING ${COLUMNS}`,
            [
              randomUUID(),
              input.affiliateCodeId,
              (current?.version_number ?? 0) + 1,
              rate !== null,
              rate,
              reason,
              actor.adminId,
              actor.auditEventId,
            ],
          )
        ).rows[0];
        if (row === undefined) throw new Error("OVERRIDE_NOT_RECORDED");
        return toVersion(row);
      },
      { maximumAttempts: 3 },
    );
  }
}
