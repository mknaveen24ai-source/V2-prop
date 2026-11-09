/**
 * Read model of the affiliate Admin surface (design 6): directory with lifetime renewals, achieved
 * tier, next threshold and the recognized/reserved/paid/available money; code settings with the
 * effective rate and its source; the immutable net-basis commission ledger (keyset paged, newest
 * first). It writes nothing and never returns a wallet address.
 */
import {
  readDatabaseRiskNow,
  withTransaction,
  type DatabaseClient,
  type QueryResultRow,
} from "@propfirm/database";
import { moneyFromString, moneyToString } from "@propfirm/shared/pricing";
import { PROTECTED, TIERS, defaultRate } from "./affiliate-policy.js";
import { AffiliateOverrideService, type OverrideVersion } from "./affiliate-override-service.js";

export interface AffiliateDirectoryEntry {
  readonly affiliateId: string;
  readonly userId: string;
  readonly status: "ACTIVE" | "INACTIVE";
  readonly lifetimeRenewals: string;
  readonly achievedTier: number;
  readonly tierRate: string;
  /** Lifetime renewals needed for the next tier, `null` at the top tier. */
  readonly nextThreshold: string | null;
  readonly commissionRecognized: string;
  readonly withdrawalReserved: string;
  readonly withdrawalPaid: string;
  readonly available: string;
  readonly codeCount: number;
}

export interface AffiliateCodeView {
  readonly id: string;
  readonly affiliateId: string;
  readonly code: string;
  readonly status: "ACTIVE" | "INACTIVE";
}

export interface CodeCommissionSettings {
  readonly code: AffiliateCodeView;
  readonly achievedTier: number;
  readonly tierRate: string;
  /** Effective ordinary-renewal rate for invoices issued now. */
  readonly effectiveRate: string;
  readonly source: "OVERRIDE" | "TIER";
  readonly currentVersion: number;
  readonly override: OverrideVersion | null;
  readonly history: readonly OverrideVersion[];
  /** First purchase and reactivation are protected and not addressable. */
  readonly protectedRates: { readonly firstPurchase: string; readonly reactivation: string };
}

interface DirectoryRow extends QueryResultRow {
  readonly affiliate_id: string;
  readonly user_id: string;
  readonly status: "ACTIVE" | "INACTIVE";
  readonly lifetime_renewals: string | null;
  readonly achieved_tier: number | null;
  readonly commission_recognized: string | null;
  readonly withdrawal_reserved: string | null;
  readonly withdrawal_paid: string | null;
  readonly code_count: string;
}

interface CodeRow extends QueryResultRow {
  readonly id: string;
  readonly affiliate_id: string;
  readonly code_display: string;
  readonly status: "ACTIVE" | "INACTIVE";
}

const ZERO = "0.00000000";

interface LedgerCursor {
  readonly at: string;
  readonly id: string;
}

const CURSOR_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const CURSOR_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function encodeLedgerCursor(cursor: LedgerCursor): string {
  return Buffer.from(JSON.stringify({ v: 1, at: cursor.at, id: cursor.id }), "utf8").toString(
    "base64url",
  );
}

/** Returns `null` for anything that is not a cursor this service issued. */
export function decodeLedgerCursor(value: string): LedgerCursor | null {
  try {
    const parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as {
      v?: unknown;
      at?: unknown;
      id?: unknown;
    } | null;
    if (
      parsed !== null &&
      typeof parsed === "object" &&
      parsed.v === 1 &&
      typeof parsed.at === "string" &&
      typeof parsed.id === "string" &&
      CURSOR_AT.test(parsed.at) &&
      CURSOR_ID.test(parsed.id)
    )
      return { at: parsed.at, id: parsed.id };
  } catch {
    // not a cursor
  }
  return null;
}

/** One immutable recognition event with the rates snapshotted when it was recognized. */
export interface AffiliateLedgerEntry {
  readonly id: string;
  readonly paymentId: string;
  readonly category: "FIRST_PURCHASE" | "ORDINARY_RENEWAL" | "REACTIVATION";
  readonly allocatedWeeks: number;
  readonly countedWeeks: number;
  readonly countBefore: string;
  readonly countAfter: string;
  readonly tierBefore: number;
  readonly tierAfter: number;
  readonly defaultRate: string;
  readonly overrideRate: string | null;
  readonly effectiveRate: string;
  readonly netBasis: string;
  readonly commissionAmount: string;
  readonly recognizedAt: string;
  readonly obligationId: string;
  readonly affiliateCodeId: string;
  readonly ledgerTransactionId: string | null;
}

export interface AffiliateLedgerView {
  readonly affiliateId: string;
  readonly asOf: string;
  readonly currency: "USD";
  readonly totals: {
    readonly recognized: string;
    readonly available: string;
    readonly reserved: string;
    readonly paid: string;
  };
  readonly entries: readonly AffiliateLedgerEntry[];
  readonly nextCursor: string | null;
}

interface LedgerRow extends QueryResultRow {
  readonly id: string;
  readonly payment_id: string;
  readonly category: AffiliateLedgerEntry["category"];
  readonly allocated_weeks: number;
  readonly counted_weeks: number;
  readonly count_before: string;
  readonly count_after: string;
  readonly tier_before: number;
  readonly tier_after: number;
  readonly default_rate: string;
  readonly override_rate: string | null;
  readonly effective_rate: string;
  readonly net_basis: string;
  readonly commission_amount: string;
  readonly recognized_at: string;
  readonly obligation_id: string;
  readonly affiliate_code_id: string;
  readonly ledger_transaction_id: string | null;
}

const MICROS_ISO = `'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'`;

function nextThreshold(tier: number): string | null {
  const next = TIERS[tier + 1];
  return next === undefined ? null : next.minRenewals.toString();
}

function toEntry(row: DirectoryRow): AffiliateDirectoryEntry {
  const tier = row.achieved_tier ?? 0;
  const recognized = moneyFromString(row.commission_recognized ?? ZERO);
  const reserved = moneyFromString(row.withdrawal_reserved ?? ZERO);
  const paid = moneyFromString(row.withdrawal_paid ?? ZERO);
  return Object.freeze({
    affiliateId: row.affiliate_id,
    userId: row.user_id,
    status: row.status,
    lifetimeRenewals: row.lifetime_renewals ?? "0",
    achievedTier: tier,
    tierRate: defaultRate(tier),
    nextThreshold: nextThreshold(tier),
    commissionRecognized: moneyToString(recognized),
    withdrawalReserved: moneyToString(reserved),
    withdrawalPaid: moneyToString(paid),
    available: moneyToString(recognized.minus(reserved).minus(paid)),
    codeCount: Number(row.code_count),
  });
}

function toCode(row: CodeRow): AffiliateCodeView {
  return Object.freeze({
    id: row.id,
    affiliateId: row.affiliate_id,
    code: row.code_display,
    status: row.status,
  });
}

const DIRECTORY_SELECT = `
  SELECT p.id AS affiliate_id, p.user_id, p.status,
         g.lifetime_renewals::text AS lifetime_renewals, g.achieved_tier,
         g.commission_recognized::text AS commission_recognized,
         g.withdrawal_reserved::text AS withdrawal_reserved,
         g.withdrawal_paid::text AS withdrawal_paid,
         (SELECT count(*) FROM affiliate_codes c WHERE c.affiliate_id = p.id)::text AS code_count
    FROM affiliate_profiles p
    LEFT JOIN affiliate_renewal_progress g ON g.affiliate_id = p.id`;

export class AdminAffiliateReadService {
  private readonly overrides: AffiliateOverrideService;

  constructor(private readonly database: DatabaseClient) {
    this.overrides = new AffiliateOverrideService(database);
  }

  async directory(limit: number): Promise<readonly AffiliateDirectoryEntry[]> {
    const rows = await this.database.query<DirectoryRow>(
      `${DIRECTORY_SELECT} ORDER BY p.created_at DESC, p.id DESC LIMIT $1`,
      [limit],
    );
    return rows.rows.map(toEntry);
  }

  async affiliate(
    affiliateId: string,
  ): Promise<{ affiliate: AffiliateDirectoryEntry; codes: readonly AffiliateCodeView[] } | null> {
    const row = (
      await this.database.query<DirectoryRow>(`${DIRECTORY_SELECT} WHERE p.id = $1`, [affiliateId])
    ).rows[0];
    if (row === undefined) return null;
    const codes = await this.database.query<CodeRow>(
      `SELECT id, affiliate_id, code_display, status FROM affiliate_codes
        WHERE affiliate_id = $1 ORDER BY created_at, id`,
      [affiliateId],
    );
    return { affiliate: toEntry(row), codes: codes.rows.map(toCode) };
  }

  async codes(limit: number): Promise<readonly AffiliateCodeView[]> {
    const rows = await this.database.query<CodeRow>(
      `SELECT id, affiliate_id, code_display, status FROM affiliate_codes
        ORDER BY created_at DESC, id DESC LIMIT $1`,
      [limit],
    );
    return rows.rows.map(toCode);
  }

  async code(codeId: string): Promise<AffiliateCodeView | null> {
    const row = (
      await this.database.query<CodeRow>(
        "SELECT id, affiliate_id, code_display, status FROM affiliate_codes WHERE id = $1",
        [codeId],
      )
    ).rows[0];
    return row === undefined ? null : toCode(row);
  }

  async commissionSettings(codeId: string): Promise<CodeCommissionSettings | null> {
    const code = await this.code(codeId);
    if (code === null) return null;
    const progress = (
      await this.database.query<{ achieved_tier: number } & QueryResultRow>(
        "SELECT achieved_tier FROM affiliate_renewal_progress WHERE affiliate_id = $1",
        [code.affiliateId],
      )
    ).rows[0];
    const tier = progress?.achieved_tier ?? 0;
    const override = await this.overrides.current(codeId);
    const history = await this.overrides.history(codeId);
    const overridden = override !== null && override.active && override.ratePct !== null;
    return Object.freeze({
      code,
      achievedTier: tier,
      tierRate: defaultRate(tier),
      effectiveRate: overridden ? override.ratePct : defaultRate(tier),
      source: overridden ? ("OVERRIDE" as const) : ("TIER" as const),
      currentVersion: override?.versionNumber ?? 0,
      override,
      history,
      protectedRates: Object.freeze({
        firstPurchase: PROTECTED.FIRST_PURCHASE,
        reactivation: PROTECTED.REACTIVATION,
      }),
    });
  }

  /**
   * Immutable net-basis commission ledger of one affiliate, newest first, keyset-paged by
   * (recognizedAt, id). Totals and entries come from one repeatable-read snapshot; every amount is
   * PostgreSQL `NUMERIC(24,8)` text. Returns `null` for an unknown affiliate. Writes nothing.
   */
  async ledger(
    affiliateId: string,
    limit: number,
    cursor: string | undefined,
  ): Promise<AffiliateLedgerView | null> {
    const after = cursor === undefined ? null : decodeLedgerCursor(cursor);
    if (cursor !== undefined && after === null)
      throw Object.assign(new Error("invalid ledger cursor"), { code: "VALIDATION_FAILED" });
    return withTransaction(this.database.pool, async (tx) => {
      await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY", []);
      const asOf = (await readDatabaseRiskNow(tx)).text;
      const progress = (
        await tx.query<
          {
            recognized: string;
            reserved: string;
            paid: string;
            available: string;
          } & QueryResultRow
        >(
          `SELECT COALESCE(g.commission_recognized, 0)::text AS recognized,
                  COALESCE(g.withdrawal_reserved, 0)::text AS reserved,
                  COALESCE(g.withdrawal_paid, 0)::text AS paid,
                  (COALESCE(g.commission_recognized, 0) - COALESCE(g.withdrawal_reserved, 0)
                   - COALESCE(g.withdrawal_paid, 0))::text AS available
             FROM affiliate_profiles p
             LEFT JOIN affiliate_renewal_progress g ON g.affiliate_id = p.id
            WHERE p.id = $1`,
          [affiliateId],
        )
      ).rows[0];
      if (progress === undefined) return null;
      const rows = (
        await tx.query<LedgerRow>(
          `SELECT e.id, p.public_payment_id AS payment_id, e.category, e.allocated_weeks,
                  e.counted_weeks, e.count_before::text AS count_before,
                  e.count_after::text AS count_after, e.tier_before, e.tier_after,
                  e.default_rate::text AS default_rate, e.override_rate::text AS override_rate,
                  e.effective_rate::text AS effective_rate, e.basis::text AS net_basis,
                  e.commission_amount::text AS commission_amount,
                  to_char(e.recognized_at AT TIME ZONE 'UTC', ${MICROS_ISO}) AS recognized_at,
                  e.obligation_id, e.affiliate_code_id, e.ledger_transaction_id
             FROM affiliate_commission_events e
             JOIN payments p ON p.id = e.payment_id
            WHERE e.affiliate_id = $1
              AND ($2::timestamptz IS NULL OR (e.recognized_at, e.id) < ($2::timestamptz, $3::uuid))
            ORDER BY e.recognized_at DESC, e.id DESC
            LIMIT $4`,
          [affiliateId, after?.at ?? null, after?.id ?? null, limit + 1],
        )
      ).rows;
      const page = rows.slice(0, limit);
      const last = page[page.length - 1];
      return Object.freeze({
        affiliateId,
        asOf,
        currency: "USD" as const,
        totals: Object.freeze({
          recognized: moneyToString(moneyFromString(progress.recognized)),
          available: moneyToString(moneyFromString(progress.available)),
          reserved: moneyToString(moneyFromString(progress.reserved)),
          paid: moneyToString(moneyFromString(progress.paid)),
        }),
        entries: page.map((row) =>
          Object.freeze({
            id: row.id,
            paymentId: row.payment_id,
            category: row.category,
            allocatedWeeks: row.allocated_weeks,
            countedWeeks: row.counted_weeks,
            countBefore: row.count_before,
            countAfter: row.count_after,
            tierBefore: row.tier_before,
            tierAfter: row.tier_after,
            defaultRate: row.default_rate,
            overrideRate: row.override_rate,
            effectiveRate: row.effective_rate,
            netBasis: row.net_basis,
            commissionAmount: row.commission_amount,
            recognizedAt: row.recognized_at,
            obligationId: row.obligation_id,
            affiliateCodeId: row.affiliate_code_id,
            ledgerTransactionId: row.ledger_transaction_id,
          }),
        ),
        nextCursor:
          rows.length > limit && last !== undefined
            ? encodeLedgerCursor({ at: last.recognized_at, id: last.id })
            : null,
      });
    });
  }
}
