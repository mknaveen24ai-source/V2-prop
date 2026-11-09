/**
 * Affiliate discount configuration and issuance resolution (PV-ROLLING-MODEL-002 spec 18.5, D9, D10;
 * design 2.1 gate G1, 4.3, 6, OI-6).
 *
 * D10 has no approved values: a draft can hold any subset of the fields, nothing is defaulted, and
 * activation refuses an incomplete (`DISCOUNT_DRAFT_INCOMPLETE`) or over-discounting
 * (`DISCOUNT_CONFIG_UNSAFE`) version. Only ACTIVE versions are ever candidates at issuance (G1).
 *
 * Locking. Writers lock the scope: the `affiliate_codes` row `FOR UPDATE` for a CODE version, an
 * exclusive transaction advisory lock for the GLOBAL version. `resolveForIssuance` takes the same
 * lock shared (code row `FOR SHARE`, shared advisory lock) and then reads the versions in a later
 * statement, so an activation either completes before an issuance or waits for it (RACE-9) and every
 * issued obligation carries one coherent version (a plain row lock would let a READ COMMITTED reader
 * miss the newly inserted ACTIVE row).
 *
 * No external call is made here.
 */
import { randomUUID } from "node:crypto";
import { withTransaction } from "@propfirm/database";
import type {
  DatabaseClient,
  DatabaseTransaction,
  DbInstant,
  QueryResultRow,
} from "@propfirm/database";
import {
  fixedDiscount,
  moneyFromString,
  moneyToString,
  percentDiscount,
  roundMoney,
} from "@propfirm/shared/pricing";
import {
  resolveAffiliateDiscount,
  type AffiliateDiscountPurpose,
  type AffiliateDiscountResolution,
  type AffiliateDiscountVersion,
} from "./affiliate-discount-policy.js";

export const DISCOUNT_GLOBAL_LOCK_KEY = "affiliate-discount-global";

export type AffiliateDiscountErrorCode =
  | "DISCOUNT_VERSION_CONFLICT"
  | "DISCOUNT_NOT_FOUND"
  | "DISCOUNT_NOT_DRAFT"
  | "DISCOUNT_NOT_ACTIVE"
  | "DISCOUNT_DRAFT_INCOMPLETE"
  | "DISCOUNT_CONFIG_UNSAFE"
  | "DISCOUNT_INPUT_INVALID"
  | "DISCOUNT_CODE_NOT_FOUND"
  | "DISCOUNT_PRICE_UNAVAILABLE"
  | "DISCOUNT_REDEMPTION_CONFLICT";

export class AffiliateDiscountError extends Error {
  readonly code: AffiliateDiscountErrorCode;
  readonly missing: readonly string[];
  constructor(code: AffiliateDiscountErrorCode, detail?: string, missing: readonly string[] = []) {
    super(detail === undefined ? code : `${code}: ${detail}`);
    this.name = "AffiliateDiscountError";
    this.code = code;
    this.missing = missing;
  }
}

export type DiscountScope = "GLOBAL" | "CODE";
export type DiscountStatus = "DRAFT" | "ACTIVE" | "SUPERSEDED" | "DISABLED";

/** Every configuration field is optional in a draft: nothing is defaulted (D10). */
export interface DiscountFields {
  readonly discountType?: "PERCENTAGE" | "FIXED" | null;
  readonly value?: string | null;
  readonly capKind?: "NONE" | "USD_MAX" | null;
  readonly capUsd?: string | null;
  readonly validFrom?: Date | null;
  readonly validUntil?: Date | null;
  readonly eligiblePlans?: readonly string[] | null;
  /** Account sizes as integers in text, e.g. `"10000"`. */
  readonly eligibleSizes?: readonly string[] | null;
  readonly eligiblePurposes?: readonly string[] | null;
}

export interface DiscountVersionView extends AffiliateDiscountVersion {
  readonly affiliateCodeId: string | null;
  readonly versionNumber: number;
  readonly reason: string;
  readonly draftedByAdminId: string;
  readonly activatedByAdminId: string | null;
  readonly activationAuditEventId: string | null;
  readonly createdAt: Date;
  readonly activatedAt: Date | null;
  readonly supersededAt: Date | null;
}

export interface AdminActor {
  readonly adminId: string;
}
export interface AdminAuditedActor extends AdminActor {
  /** The `admin_audit_events` row recorded by the caller in the same transaction. */
  readonly auditEventId: string;
}

interface VersionRow extends QueryResultRow {
  readonly id: string;
  readonly scope: DiscountScope;
  readonly affiliate_code_id: string | null;
  readonly version_number: number;
  readonly status: DiscountStatus;
  readonly discount_type: "PERCENTAGE" | "FIXED" | null;
  readonly value: string | null;
  readonly cap_kind: "NONE" | "USD_MAX" | null;
  readonly cap_usd: string | null;
  readonly valid_from: Date | null;
  readonly valid_until: Date | null;
  readonly eligible_plans: string[] | null;
  readonly eligible_sizes: string[] | null;
  readonly eligible_purposes: string[] | null;
  readonly reason: string;
  readonly drafted_by_admin_id: string;
  readonly activated_by_admin_id: string | null;
  readonly activation_audit_event_id: string | null;
  readonly created_at: Date;
  readonly activated_at: Date | null;
  readonly superseded_at: Date | null;
}

const VERSION_COLUMNS = `id, scope, affiliate_code_id, version_number, status, discount_type,
  value::text AS value, cap_kind, cap_usd::text AS cap_usd, valid_from, valid_until, eligible_plans,
  eligible_sizes::text[] AS eligible_sizes, eligible_purposes, reason, drafted_by_admin_id,
  activated_by_admin_id, activation_audit_event_id, created_at, activated_at, superseded_at`;

const PLANS = ["ONE_STEP", "TWO_STEP"] as const;
const SIZES = ["10000", "25000", "50000", "100000", "200000"] as const;
const PURPOSES = ["PURCHASE", "RENEWAL", "REACTIVATION"] as const;

function toView(row: VersionRow): DiscountVersionView {
  return Object.freeze({
    id: row.id,
    scope: row.scope,
    status: row.status,
    affiliateCodeId: row.affiliate_code_id,
    versionNumber: row.version_number,
    discountType: row.discount_type,
    value: row.value,
    capKind: row.cap_kind,
    capUsd: row.cap_usd,
    validFrom: row.valid_from,
    validUntil: row.valid_until,
    eligiblePlans: row.eligible_plans,
    eligibleSizes: row.eligible_sizes,
    eligiblePurposes: row.eligible_purposes,
    reason: row.reason,
    draftedByAdminId: row.drafted_by_admin_id,
    activatedByAdminId: row.activated_by_admin_id,
    activationAuditEventId: row.activation_audit_event_id,
    createdAt: row.created_at,
    activatedAt: row.activated_at,
    supersededAt: row.superseded_at,
  });
}

function invalid(detail: string): AffiliateDiscountError {
  return new AffiliateDiscountError("DISCOUNT_INPUT_INVALID", detail);
}

function money(value: string, label: string): string {
  try {
    const parsed = moneyFromString(value);
    if (!parsed.equals(roundMoney(parsed))) throw invalid(`${label} has more than 8 decimals`);
    return moneyToString(parsed);
  } catch (error) {
    if (error instanceof AffiliateDiscountError) throw error;
    throw invalid(`${label} is not a finite decimal`);
  }
}

function validReason(reason: string): string {
  const trimmed = reason.trim();
  if (trimmed.length < 3 || trimmed.length > 1000)
    throw invalid("reason must be 3..1000 characters");
  return trimmed;
}

/** Light shape validation of the supplied draft fields; completeness is checked at activation. */
function normalizeFields(fields: DiscountFields): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (fields.discountType !== undefined) {
    if (
      fields.discountType !== null &&
      fields.discountType !== "PERCENTAGE" &&
      fields.discountType !== "FIXED"
    )
      throw invalid("discountType");
    out["discountType"] = fields.discountType;
  }
  if (fields.value !== undefined)
    out["value"] = fields.value === null ? null : money(fields.value, "value");
  if (fields.capKind !== undefined) {
    if (fields.capKind !== null && fields.capKind !== "NONE" && fields.capKind !== "USD_MAX")
      throw invalid("capKind");
    out["capKind"] = fields.capKind;
  }
  if (fields.capUsd !== undefined)
    out["capUsd"] = fields.capUsd === null ? null : money(fields.capUsd, "capUsd");
  for (const key of ["validFrom", "validUntil"] as const) {
    const value = fields[key];
    if (value !== undefined) {
      if (value !== null && (!(value instanceof Date) || !Number.isFinite(value.getTime())))
        throw invalid(key);
      out[key] = value;
    }
  }
  const lists = [
    ["eligiblePlans", fields.eligiblePlans, PLANS],
    ["eligibleSizes", fields.eligibleSizes, SIZES],
    ["eligiblePurposes", fields.eligiblePurposes, PURPOSES],
  ] as const;
  for (const [key, list, allowed] of lists) {
    if (list === undefined) continue;
    if (list === null) {
      out[key] = null;
      continue;
    }
    if (list.length === 0) throw invalid(`${key} cannot be empty`);
    const normalized = list.map((entry) =>
      key === "eligibleSizes" ? normalizeSize(entry) : entry,
    );
    for (const entry of normalized) {
      if (!(allowed as readonly string[]).includes(entry)) throw invalid(`${key}: ${entry}`);
    }
    out[key] = [...new Set(normalized)];
  }
  return out;
}

function normalizeSize(value: string): string {
  try {
    const parsed = moneyFromString(value);
    return parsed.isInteger() ? parsed.toFixed(0) : value;
  } catch {
    return value;
  }
}

const FIELD_COLUMNS: Readonly<Record<string, string>> = Object.freeze({
  discountType: "discount_type",
  value: "value",
  capKind: "cap_kind",
  capUsd: "cap_usd",
  validFrom: "valid_from",
  validUntil: "valid_until",
  eligiblePlans: "eligible_plans",
  eligibleSizes: "eligible_sizes",
  eligiblePurposes: "eligible_purposes",
});
const FIELD_CASTS: Readonly<Record<string, string>> = Object.freeze({
  value: "::numeric",
  capUsd: "::numeric",
  eligibleSizes: "::numeric[]",
});

/** Names of the fields a draft still lacks before it may be activated (D10). */
export function missingDiscountFields(version: AffiliateDiscountVersion): readonly string[] {
  const missing: string[] = [];
  if (version.discountType === null) missing.push("discountType");
  if (version.value === null) missing.push("value");
  if (version.capKind === null) missing.push("capKind");
  if (version.capKind === "USD_MAX" && version.capUsd === null) missing.push("capUsd");
  if (version.validFrom === null) missing.push("validFrom");
  if (version.eligiblePlans === null || version.eligiblePlans.length === 0)
    missing.push("eligiblePlans");
  if (version.eligibleSizes === null || version.eligibleSizes.length === 0)
    missing.push("eligibleSizes");
  if (version.eligiblePurposes === null || version.eligiblePurposes.length === 0)
    missing.push("eligiblePurposes");
  return missing;
}

/** Throws `DISCOUNT_INPUT_INVALID` for a complete draft whose values contradict each other. */
function assertCompleteShape(version: AffiliateDiscountVersion): void {
  const value = moneyFromString(version.value as string);
  if (value.lte(0)) throw invalid("value must be positive");
  if (version.discountType === "PERCENTAGE" && value.gt(100)) throw invalid("percentage above 100");
  if (version.discountType === "FIXED" && version.capKind !== "NONE")
    throw invalid("a fixed discount cannot carry a cap");
  if (version.capKind === "NONE" && version.capUsd !== null)
    throw invalid("cap set while capKind is NONE");
  if (version.capKind === "USD_MAX" && moneyFromString(version.capUsd as string).lte(0))
    throw invalid("cap must be positive");
  if (
    version.validUntil !== null &&
    (version.validFrom as Date).getTime() >= version.validUntil.getTime()
  )
    throw invalid("validUntil must be after validFrom");
}

export interface ResolveForIssuanceInput {
  /** The attributed code, or `null` when unattributed (then no affiliate discount applies, §18.5). */
  readonly affiliateCodeId: string | null;
  readonly plan: string;
  readonly size: string;
  readonly purpose: AffiliateDiscountPurpose;
  readonly gross: string;
  readonly now: DbInstant | Date;
}

export interface DiscountPreviewLine {
  readonly plan: string;
  readonly size: string;
  readonly purpose: string;
  readonly listPrice: string;
  readonly candidateDiscount: string;
  readonly winningSource: string;
  readonly winningDiscount: string;
  readonly net: string;
  readonly commissionBasis: string;
}

export type DiscountPreview =
  | { readonly complete: false; readonly missing: readonly string[] }
  | {
      readonly complete: true;
      /** Lines for one week of each eligible plan/size/purpose at the published unit price. */
      readonly lines: readonly DiscountPreviewLine[];
      readonly unsafe: readonly { plan: string; size: string; detail: string }[];
    };

export class AffiliateDiscountService {
  constructor(private readonly database: DatabaseClient) {}

  private transaction<T>(operation: (tx: DatabaseTransaction) => Promise<T>): Promise<T> {
    return withTransaction(this.database.pool, operation, { maximumAttempts: 3 });
  }

  // ---------------------------------------------------------------- reads

  async list(
    scope: DiscountScope,
    affiliateCodeId: string | null,
  ): Promise<readonly DiscountVersionView[]> {
    this.assertScope(scope, affiliateCodeId);
    const rows = await this.database.query<VersionRow>(
      `SELECT ${VERSION_COLUMNS} FROM affiliate_discount_versions
        WHERE scope = $1 AND affiliate_code_id IS NOT DISTINCT FROM $2::uuid
        ORDER BY version_number DESC`,
      [scope, affiliateCodeId],
    );
    return rows.rows.map(toView);
  }

  async get(id: string): Promise<DiscountVersionView | null> {
    const row = (
      await this.database.query<VersionRow>(
        `SELECT ${VERSION_COLUMNS} FROM affiliate_discount_versions WHERE id = $1`,
        [id],
      )
    ).rows[0];
    return row === undefined ? null : toView(row);
  }

  // ---------------------------------------------------------------- admin writes

  /** Creates the next DRAFT of a scope. `expectedLatestVersion` is the highest version number (0 when none). */
  async createDraft(
    actor: AdminActor,
    input: {
      readonly scope: DiscountScope;
      readonly affiliateCodeId: string | null;
      readonly fields: DiscountFields;
      readonly reason: string;
      readonly expectedLatestVersion: number;
    },
  ): Promise<DiscountVersionView> {
    this.assertScope(input.scope, input.affiliateCodeId);
    const fields = normalizeFields(input.fields);
    const reason = validReason(input.reason);
    return await this.transaction(async (tx) => {
      await this.lockScope(tx, input.scope, input.affiliateCodeId, "EXCLUSIVE");
      const latest = (
        await tx.query<{ latest: number } & QueryResultRow>(
          `SELECT COALESCE(max(version_number), 0)::int AS latest FROM affiliate_discount_versions
            WHERE scope = $1 AND affiliate_code_id IS NOT DISTINCT FROM $2::uuid`,
          [input.scope, input.affiliateCodeId],
        )
      ).rows[0];
      if (latest === undefined || latest.latest !== input.expectedLatestVersion)
        throw new AffiliateDiscountError("DISCOUNT_VERSION_CONFLICT");
      const id = randomUUID();
      const columns = [
        "id",
        "scope",
        "affiliate_code_id",
        "version_number",
        "status",
        "reason",
        "drafted_by_admin_id",
        "created_at",
      ];
      const params: unknown[] = [
        id,
        input.scope,
        input.affiliateCodeId,
        latest.latest + 1,
        "DRAFT",
        reason,
        actor.adminId,
      ];
      const placeholders = [
        "$1",
        "$2",
        "$3",
        "$4",
        "$5",
        "$6",
        "$7",
        "public.prop_venturas_risk_now()",
      ];
      for (const [key, value] of Object.entries(fields)) {
        params.push(value);
        columns.push(FIELD_COLUMNS[key] as string);
        placeholders.push(`$${params.length}${FIELD_CASTS[key] ?? ""}`);
      }
      const row = (
        await tx.query<VersionRow>(
          `INSERT INTO affiliate_discount_versions (${columns.join(", ")}) VALUES (${placeholders.join(", ")})
           RETURNING ${VERSION_COLUMNS}`,
          params,
        )
      ).rows[0];
      if (row === undefined) throw new Error("DISCOUNT_DRAFT_NOT_CREATED");
      return toView(row);
    });
  }

  /** Edits the fields of a DRAFT (only fields present in `fields` change; `null` clears one). */
  async updateDraft(
    actor: AdminActor,
    id: string,
    input: { readonly fields: DiscountFields; readonly reason?: string },
  ): Promise<DiscountVersionView> {
    void actor;
    const fields = normalizeFields(input.fields);
    const reason = input.reason === undefined ? null : validReason(input.reason);
    return await this.transaction(async (tx) => {
      const target = await this.lockTarget(tx, id);
      if (target.status !== "DRAFT") throw new AffiliateDiscountError("DISCOUNT_NOT_DRAFT");
      const sets: string[] = [];
      const params: unknown[] = [id];
      for (const [key, value] of Object.entries(fields)) {
        params.push(value);
        sets.push(`${FIELD_COLUMNS[key] as string} = $${params.length}${FIELD_CASTS[key] ?? ""}`);
      }
      if (reason !== null) {
        params.push(reason);
        sets.push(`reason = $${params.length}`);
      }
      if (sets.length === 0) return toView(target);
      const row = (
        await tx.query<VersionRow>(
          `UPDATE affiliate_discount_versions SET ${sets.join(", ")} WHERE id = $1 AND status = 'DRAFT'
           RETURNING ${VERSION_COLUMNS}`,
          params,
        )
      ).rows[0];
      if (row === undefined) throw new AffiliateDiscountError("DISCOUNT_NOT_DRAFT");
      return toView(row);
    });
  }

  /** Read-only preview of a draft (or any version) at the published prices; writes nothing. */
  async preview(id: string, now: Date): Promise<DiscountPreview> {
    const target = await this.get(id);
    if (target === null) throw new AffiliateDiscountError("DISCOUNT_NOT_FOUND");
    const missing = missingDiscountFields(target);
    if (missing.length > 0) return { complete: false, missing };
    assertCompleteShape(target);
    const other = await this.activeVersions(this.database, target.affiliateCodeId, false);
    const lines: DiscountPreviewLine[] = [];
    const unsafe: { plan: string; size: string; detail: string }[] = [];
    const asActive = { ...target, status: "ACTIVE" as const };
    for (const plan of target.eligiblePlans as readonly string[]) {
      for (const sizeRaw of target.eligibleSizes as readonly string[]) {
        const size = normalizeSize(sizeRaw);
        const unit = await this.publishedUnitPrice(this.database, plan, size);
        if (unit === null) {
          unsafe.push({ plan, size, detail: "no published price" });
          continue;
        }
        for (const purpose of target.eligiblePurposes as readonly string[]) {
          try {
            const candidate = this.candidate(asActive, unit);
            const winner = resolveAffiliateDiscount({
              gross: unit,
              plan,
              size,
              purpose: purpose as AffiliateDiscountPurpose,
              now,
              global: target.scope === "GLOBAL" ? asActive : other.global,
              code: target.scope === "CODE" ? asActive : other.code,
            });
            lines.push({
              plan,
              size,
              purpose,
              listPrice: unit,
              candidateDiscount: candidate,
              winningSource: winner.source,
              winningDiscount: winner.discount,
              net: winner.net,
              commissionBasis: winner.net,
            });
          } catch (error) {
            unsafe.push({ plan, size, detail: error instanceof Error ? error.message : "unsafe" });
          }
        }
      }
    }
    return { complete: true, lines, unsafe };
  }

  /**
   * DRAFT -> ACTIVE. Refuses an incomplete draft (`DISCOUNT_DRAFT_INCOMPLETE`, naming each missing
   * field) and a draft that would over-discount any eligible plan and size at the published price
   * (`DISCOUNT_CONFIG_UNSAFE`). The previously ACTIVE version of the scope is superseded first.
   * `expectedActiveVersion` is the number of the version being replaced (`null` when none).
   */
  async activate(
    actor: AdminAuditedActor,
    id: string,
    input: { readonly expectedActiveVersion: number | null },
  ): Promise<DiscountVersionView> {
    return await this.transaction(async (tx) => {
      const probe = await this.lockTarget(tx, id, false);
      await this.lockScope(tx, probe.scope, probe.affiliate_code_id, "EXCLUSIVE");
      const target = await this.lockTarget(tx, id);
      if (target.status !== "DRAFT") throw new AffiliateDiscountError("DISCOUNT_NOT_DRAFT");
      const view = toView(target);
      const missing = missingDiscountFields(view);
      if (missing.length > 0)
        throw new AffiliateDiscountError("DISCOUNT_DRAFT_INCOMPLETE", missing.join(","), missing);
      assertCompleteShape(view);
      for (const plan of view.eligiblePlans as readonly string[]) {
        for (const sizeRaw of view.eligibleSizes as readonly string[]) {
          const size = normalizeSize(sizeRaw);
          const unit = await this.publishedUnitPrice(tx, plan, size);
          if (unit === null)
            throw new AffiliateDiscountError("DISCOUNT_PRICE_UNAVAILABLE", `${plan}/${size}`);
          try {
            this.candidate(view, unit);
          } catch (error) {
            throw new AffiliateDiscountError(
              "DISCOUNT_CONFIG_UNSAFE",
              `${plan}/${size}: ${error instanceof Error ? error.message : "unsafe"}`,
            );
          }
        }
      }
      const active = (
        await tx.query<VersionRow>(
          `SELECT ${VERSION_COLUMNS} FROM affiliate_discount_versions
            WHERE scope = $1 AND affiliate_code_id IS NOT DISTINCT FROM $2::uuid AND status = 'ACTIVE' FOR UPDATE`,
          [target.scope, target.affiliate_code_id],
        )
      ).rows[0];
      if ((active?.version_number ?? null) !== input.expectedActiveVersion)
        throw new AffiliateDiscountError("DISCOUNT_VERSION_CONFLICT");
      if (active !== undefined)
        await tx.query(
          `UPDATE affiliate_discount_versions SET status = 'SUPERSEDED', superseded_at = public.prop_venturas_risk_now()
            WHERE id = $1 AND status = 'ACTIVE'`,
          [active.id],
        );
      const row = (
        await tx.query<VersionRow>(
          `UPDATE affiliate_discount_versions
              SET status = 'ACTIVE', activated_at = public.prop_venturas_risk_now(),
                  activated_by_admin_id = $2, activation_audit_event_id = $3
            WHERE id = $1 AND status = 'DRAFT' RETURNING ${VERSION_COLUMNS}`,
          [id, actor.adminId, actor.auditEventId],
        )
      ).rows[0];
      if (row === undefined) throw new AffiliateDiscountError("DISCOUNT_NOT_DRAFT");
      return toView(row);
    });
  }

  /** ACTIVE -> DISABLED. Invoices already issued keep their captured version; new ones get no discount from it. */
  async disable(actor: AdminAuditedActor, id: string): Promise<DiscountVersionView> {
    void actor;
    return await this.transaction(async (tx) => {
      const probe = await this.lockTarget(tx, id, false);
      await this.lockScope(tx, probe.scope, probe.affiliate_code_id, "EXCLUSIVE");
      const target = await this.lockTarget(tx, id);
      if (target.status !== "ACTIVE") throw new AffiliateDiscountError("DISCOUNT_NOT_ACTIVE");
      const row = (
        await tx.query<VersionRow>(
          `UPDATE affiliate_discount_versions
              SET status = 'DISABLED', superseded_at = public.prop_venturas_risk_now()
            WHERE id = $1 AND status = 'ACTIVE' RETURNING ${VERSION_COLUMNS}`,
          [id],
        )
      ).rows[0];
      if (row === undefined) throw new AffiliateDiscountError("DISCOUNT_NOT_ACTIVE");
      return toView(row);
    });
  }

  // ---------------------------------------------------------------- issuance

  /**
   * The discount of a new invoice (G1). Locks the scopes shared, reads the ACTIVE GLOBAL and CODE
   * versions in a later statement and resolves with the pure policy: no ACTIVE complete eligible
   * version means no discount; an ACTIVE version that is not valid refuses with
   * `DISCOUNT_CONFIG_INVALID` and never falls back to another promotion.
   */
  async resolveForIssuance(
    tx: DatabaseTransaction,
    input: ResolveForIssuanceInput,
  ): Promise<AffiliateDiscountResolution> {
    await this.lockScope(tx, "GLOBAL", null, "SHARE");
    if (input.affiliateCodeId !== null)
      await this.lockScope(tx, "CODE", input.affiliateCodeId, "SHARE");
    return this.resolveWith(tx, input);
  }

  /** The same resolution without locks, for quote previews that write nothing. */
  resolveForPreview(
    executor: Pick<DatabaseTransaction, "query">,
    input: ResolveForIssuanceInput,
  ): Promise<AffiliateDiscountResolution> {
    return this.resolveWith(executor, input);
  }

  private async resolveWith(
    executor: Pick<DatabaseTransaction, "query">,
    input: ResolveForIssuanceInput,
  ): Promise<AffiliateDiscountResolution> {
    // §18.5 (ruling R5-1): the global and per-code settings are both affiliate-code discounts, so
    // a buyer without a valid attributed code gets neither.
    const versions =
      input.affiliateCodeId === null
        ? { global: null, code: null }
        : await this.activeVersions(executor, input.affiliateCodeId, false);
    return resolveAffiliateDiscount({
      gross: input.gross,
      plan: input.plan,
      size: input.size,
      purpose: input.purpose,
      now: input.now instanceof Date ? input.now : input.now.date,
      global: versions.global,
      code: versions.code,
    });
  }

  // ---------------------------------------------------------------- redemptions

  /** RESERVED row of an issued obligation (one per obligation; the amount is the actual USD discount). */
  async reserveRedemption(
    tx: DatabaseTransaction,
    input: {
      obligationId: string;
      discountVersionId: string;
      amount: string;
      now: DbInstant | Date;
    },
  ): Promise<{ id: string }> {
    const id = randomUUID();
    const at = input.now instanceof Date ? input.now.toISOString() : input.now.text;
    await tx.query(
      `INSERT INTO affiliate_discount_redemptions (id, obligation_id, discount_version_id, amount, state, created_at)
       VALUES ($1, $2, $3, $4::numeric, 'RESERVED', $5::timestamptz)`,
      [id, input.obligationId, input.discountVersionId, money(input.amount, "amount"), at],
    );
    return { id };
  }

  /** RESERVED -> COMMITTED with the confirmed payment. Idempotent for the same payment. */
  async commitRedemption(
    tx: DatabaseTransaction,
    input: { obligationId: string; paymentId: string; now: DbInstant | Date },
  ): Promise<{ state: "COMMITTED"; replayed: boolean }> {
    const at = input.now instanceof Date ? input.now.toISOString() : input.now.text;
    const updated = await tx.query(
      `UPDATE affiliate_discount_redemptions SET state = 'COMMITTED', payment_id = $2, resolved_at = $3::timestamptz
        WHERE obligation_id = $1 AND state = 'RESERVED'`,
      [input.obligationId, input.paymentId, at],
    );
    if (updated.rowCount === 1) return { state: "COMMITTED", replayed: false };
    const current = (
      await tx.query<{ state: string; payment_id: string | null } & QueryResultRow>(
        "SELECT state, payment_id FROM affiliate_discount_redemptions WHERE obligation_id = $1",
        [input.obligationId],
      )
    ).rows[0];
    if (current?.state === "COMMITTED" && current.payment_id === input.paymentId)
      return { state: "COMMITTED", replayed: true };
    throw new AffiliateDiscountError("DISCOUNT_REDEMPTION_CONFLICT");
  }

  /** RESERVED -> RELEASED (the invoice will not be paid). No-op for a missing or already resolved row. */
  async releaseRedemption(
    tx: DatabaseTransaction,
    input: { obligationId: string; now: DbInstant | Date },
  ): Promise<{ released: boolean }> {
    const at = input.now instanceof Date ? input.now.toISOString() : input.now.text;
    const updated = await tx.query(
      `UPDATE affiliate_discount_redemptions SET state = 'RELEASED', resolved_at = $2::timestamptz
        WHERE obligation_id = $1 AND state = 'RESERVED'`,
      [input.obligationId, at],
    );
    return { released: updated.rowCount === 1 };
  }

  // ---------------------------------------------------------------- internals

  private assertScope(scope: DiscountScope, affiliateCodeId: string | null): void {
    if (scope === "GLOBAL" && affiliateCodeId !== null)
      throw invalid("a GLOBAL version has no code");
    if (scope === "CODE" && affiliateCodeId === null) throw invalid("a CODE version needs a code");
    if (scope !== "GLOBAL" && scope !== "CODE") throw invalid("scope");
  }

  private async lockScope(
    tx: DatabaseTransaction,
    scope: DiscountScope,
    affiliateCodeId: string | null,
    mode: "EXCLUSIVE" | "SHARE",
  ): Promise<void> {
    if (scope === "GLOBAL") {
      await tx.query(
        mode === "EXCLUSIVE"
          ? "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))"
          : "SELECT pg_advisory_xact_lock_shared(hashtextextended($1, 0))",
        [DISCOUNT_GLOBAL_LOCK_KEY],
      );
      return;
    }
    const locked = await tx.query(
      `SELECT id FROM affiliate_codes WHERE id = $1 ${mode === "EXCLUSIVE" ? "FOR UPDATE" : "FOR SHARE"}`,
      [affiliateCodeId],
    );
    if (locked.rowCount !== 1) throw new AffiliateDiscountError("DISCOUNT_CODE_NOT_FOUND");
  }

  private async lockTarget(tx: DatabaseTransaction, id: string, lock = true): Promise<VersionRow> {
    const row = (
      await tx.query<VersionRow>(
        `SELECT ${VERSION_COLUMNS} FROM affiliate_discount_versions WHERE id = $1 ${lock ? "FOR UPDATE" : ""}`,
        [id],
      )
    ).rows[0];
    if (row === undefined) throw new AffiliateDiscountError("DISCOUNT_NOT_FOUND");
    return row;
  }

  private async activeVersions(
    executor: Pick<DatabaseTransaction, "query">,
    affiliateCodeId: string | null,
    forShare: boolean,
  ): Promise<{ global: DiscountVersionView | null; code: DiscountVersionView | null }> {
    const rows = await executor.query<VersionRow>(
      `SELECT ${VERSION_COLUMNS} FROM affiliate_discount_versions
        WHERE status = 'ACTIVE' AND (scope = 'GLOBAL' OR affiliate_code_id = $1::uuid)
        ${forShare ? "FOR SHARE" : ""}`,
      [affiliateCodeId],
    );
    const views = rows.rows.map(toView);
    return {
      global: views.find((view) => view.scope === "GLOBAL") ?? null,
      code: views.find((view) => view.scope === "CODE") ?? null,
    };
  }

  private async publishedUnitPrice(
    executor: Pick<DatabaseTransaction, "query">,
    plan: string,
    size: string,
  ): Promise<string | null> {
    const row = (
      await executor.query<{ unit_price: string } & QueryResultRow>(
        `SELECT unit_price::text AS unit_price FROM subscription_price_versions
          WHERE plan = $1 AND account_size = $2::numeric AND status = 'PUBLISHED'`,
        [plan, size],
      )
    ).rows[0];
    return row === undefined ? null : moneyToString(moneyFromString(row.unit_price));
  }

  /** USD discount of a complete version on one week at `unit`; throws when it reaches the gross. */
  private candidate(version: AffiliateDiscountVersion, unit: string): string {
    const discount =
      version.discountType === "PERCENTAGE"
        ? percentDiscount(
            unit,
            version.value as string,
            version.capKind === "USD_MAX" ? version.capUsd : null,
          )
        : fixedDiscount(unit, version.value as string);
    const amount = roundMoney(moneyFromString(discount));
    if (amount.lte(0)) throw new Error("discount is zero");
    if (amount.gte(roundMoney(moneyFromString(unit))))
      throw new Error("discount is not below the price");
    return moneyToString(amount);
  }
}
