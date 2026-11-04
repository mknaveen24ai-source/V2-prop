/**
 * Read model of the affiliate Admin surface (design 6): directory with lifetime renewals, achieved
 * tier, next threshold and the recognized/reserved/paid/available money; code settings with the
 * effective rate and its source. It writes nothing and never returns a wallet address.
 */
import type { DatabaseClient, QueryResultRow } from "@propfirm/database";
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
}
