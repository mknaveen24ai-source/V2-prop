/**
 * D18 commission category policy versions (PV-ROLLING-MODEL-002 spec 18.2, D18; design 2.1, 4.3, 6, OI-15).
 *
 * The founder has not approved any D18 value, so nothing here has a default: a draft may leave each
 * of the three values unset, and an unset value keeps its gate closed (G2 multiweek first purchase
 * allocation, G3 `reactivation_counts_toward_renewals`, G4 first Funded activation category). The
 * multiweek allocation is an Admin-authored JSON object keyed by weeks (`"2"`), each value a list of
 * `{category, weeks}` parts whose weeks sum to the key; this service validates the shape only.
 *
 * Activation never reclassifies existing events and only newly issued invoices see the new version.
 * Exactly one version is ACTIVE. Activation takes an exclusive transaction advisory lock that
 * issuance (`AffiliateCommissionService.captureAtIssuance`) takes shared (RACE-8 style coherence).
 *
 * The caller records the `admin_audit_events` row and passes its id.
 */
import { randomUUID } from "node:crypto";
import { withTransaction } from "@propfirm/database";
import type { DatabaseClient, DatabaseTransaction, QueryResultRow } from "@propfirm/database";
import { CATEGORY_POLICY_LOCK_KEY, parseAllocationParts } from "./affiliate-commission-service.js";
import type { AdminActor, AdminAuditedActor } from "./affiliate-discount-service.js";

export type CategoryPolicyErrorCode =
  | "CATEGORY_POLICY_INPUT_INVALID"
  | "CATEGORY_POLICY_NOT_FOUND"
  | "CATEGORY_POLICY_NOT_DRAFT"
  | "CATEGORY_POLICY_VERSION_CONFLICT";

export class CategoryPolicyError extends Error {
  readonly code: CategoryPolicyErrorCode;
  constructor(code: CategoryPolicyErrorCode, detail?: string) {
    super(detail === undefined ? code : `${code}: ${detail}`);
    this.name = "CategoryPolicyError";
    this.code = code;
  }
}

export type FirstFundedActivationCategory = "FIRST_PURCHASE" | "ORDINARY_RENEWAL" | "REACTIVATION";

export interface CategoryPolicyValues {
  /** `{ "2": [{ category, weeks }, ...], ... }`; `null` = unset. */
  readonly multiweekFirstPurchaseAllocation?: Readonly<Record<string, unknown>> | null;
  readonly firstFundedActivationCategory?: FirstFundedActivationCategory | null;
  readonly reactivationCountsTowardRenewals?: boolean | null;
}

export interface CategoryPolicyVersion {
  readonly id: string;
  readonly versionNumber: number;
  readonly status: "DRAFT" | "ACTIVE" | "SUPERSEDED";
  readonly multiweekFirstPurchaseAllocation: unknown;
  readonly firstFundedActivationCategory: FirstFundedActivationCategory | null;
  readonly reactivationCountsTowardRenewals: boolean | null;
  readonly reason: string;
  readonly draftedByAdminId: string;
  readonly activatedByAdminId: string | null;
  readonly activationAuditEventId: string | null;
  readonly createdAt: Date;
  readonly activatedAt: Date | null;
  readonly supersededAt: Date | null;
}

export interface CategoryPolicyPreview {
  /** Weeks 2..4 (the offered multiweek sizes): is a complete allocation configured? */
  readonly multiweekAllocation: readonly { readonly weeks: number; readonly configured: boolean }[];
  readonly reactivationCountRuleSet: boolean;
  readonly firstFundedActivationCategorySet: boolean;
  /** The gates this version leaves closed for attributed invoices. */
  readonly closedGates: readonly string[];
}

interface PolicyRow extends QueryResultRow {
  readonly id: string;
  readonly version_number: number;
  readonly status: "DRAFT" | "ACTIVE" | "SUPERSEDED";
  readonly multiweek_first_purchase_allocation: unknown;
  readonly first_funded_activation_category: FirstFundedActivationCategory | null;
  readonly reactivation_counts_toward_renewals: boolean | null;
  readonly reason: string;
  readonly drafted_by_admin_id: string;
  readonly activated_by_admin_id: string | null;
  readonly activation_audit_event_id: string | null;
  readonly created_at: Date;
  readonly activated_at: Date | null;
  readonly superseded_at: Date | null;
}

const COLUMNS = `id, version_number, status, multiweek_first_purchase_allocation, first_funded_activation_category,
  reactivation_counts_toward_renewals, reason, drafted_by_admin_id, activated_by_admin_id,
  activation_audit_event_id, created_at, activated_at, superseded_at`;

/** The multiweek weeks the platform offers (1 week is a single part by definition). */
const OFFERED_MULTIWEEK = [2, 3, 4] as const;

function toVersion(row: PolicyRow): CategoryPolicyVersion {
  return Object.freeze({
    id: row.id,
    versionNumber: row.version_number,
    status: row.status,
    multiweekFirstPurchaseAllocation: row.multiweek_first_purchase_allocation,
    firstFundedActivationCategory: row.first_funded_activation_category,
    reactivationCountsTowardRenewals: row.reactivation_counts_toward_renewals,
    reason: row.reason,
    draftedByAdminId: row.drafted_by_admin_id,
    activatedByAdminId: row.activated_by_admin_id,
    activationAuditEventId: row.activation_audit_event_id,
    createdAt: row.created_at,
    activatedAt: row.activated_at,
    supersededAt: row.superseded_at,
  });
}

function invalid(detail: string): CategoryPolicyError {
  return new CategoryPolicyError("CATEGORY_POLICY_INPUT_INVALID", detail);
}

function validReason(reason: string): string {
  const trimmed = reason.trim();
  if (trimmed.length < 3 || trimmed.length > 1000)
    throw invalid("reason must be 3..1000 characters");
  return trimmed;
}

/**
 * Shape validation of an allocation object: keys are integer weeks >= 2 and each entry is a valid
 * list of parts summing to its key (D18 gives no default content, so nothing is filled in).
 */
export function validateAllocationShape(allocation: unknown): void {
  if (typeof allocation !== "object" || allocation === null || Array.isArray(allocation))
    throw invalid("allocation must be an object keyed by weeks");
  for (const key of Object.keys(allocation)) {
    const weeks = Number(key);
    if (!/^[1-9]\d*$/.test(key) || !Number.isSafeInteger(weeks) || weeks < 2)
      throw invalid(`allocation key ${key} must be an integer week count >= 2`);
    if (parseAllocationParts(allocation, weeks) === null)
      throw invalid(`allocation for ${key} weeks must list parts summing to ${key}`);
  }
}

function normalize(values: CategoryPolicyValues): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (values.multiweekFirstPurchaseAllocation !== undefined) {
    if (values.multiweekFirstPurchaseAllocation !== null)
      validateAllocationShape(values.multiweekFirstPurchaseAllocation);
    out["multiweek_first_purchase_allocation"] =
      values.multiweekFirstPurchaseAllocation === null
        ? null
        : JSON.stringify(values.multiweekFirstPurchaseAllocation);
  }
  if (values.firstFundedActivationCategory !== undefined) {
    const category = values.firstFundedActivationCategory;
    if (
      category !== null &&
      category !== "FIRST_PURCHASE" &&
      category !== "ORDINARY_RENEWAL" &&
      category !== "REACTIVATION"
    )
      throw invalid("firstFundedActivationCategory");
    out["first_funded_activation_category"] = category;
  }
  if (values.reactivationCountsTowardRenewals !== undefined) {
    if (
      values.reactivationCountsTowardRenewals !== null &&
      typeof values.reactivationCountsTowardRenewals !== "boolean"
    )
      throw invalid("reactivationCountsTowardRenewals");
    out["reactivation_counts_toward_renewals"] = values.reactivationCountsTowardRenewals;
  }
  return out;
}

export function previewCategoryPolicy(version: CategoryPolicyVersion): CategoryPolicyPreview {
  const multiweekAllocation = OFFERED_MULTIWEEK.map((weeks) =>
    Object.freeze({
      weeks,
      configured: parseAllocationParts(version.multiweekFirstPurchaseAllocation, weeks) !== null,
    }),
  );
  const closedGates: string[] = [];
  for (const row of multiweekAllocation) if (!row.configured) closedGates.push(`G2:${row.weeks}w`);
  if (version.reactivationCountsTowardRenewals === null) closedGates.push("G3");
  if (version.firstFundedActivationCategory === null) closedGates.push("G4");
  return Object.freeze({
    multiweekAllocation,
    reactivationCountRuleSet: version.reactivationCountsTowardRenewals !== null,
    firstFundedActivationCategorySet: version.firstFundedActivationCategory !== null,
    closedGates,
  });
}

export class AffiliateCategoryPolicyService {
  constructor(private readonly database: DatabaseClient) {}

  private transaction<T>(operation: (tx: DatabaseTransaction) => Promise<T>): Promise<T> {
    return withTransaction(this.database.pool, operation, { maximumAttempts: 3 });
  }

  /** The ACTIVE version, or `null` while the founder has not configured D18 (every gate stays closed). */
  async active(): Promise<CategoryPolicyVersion | null> {
    const row = (
      await this.database.query<PolicyRow>(
        `SELECT ${COLUMNS} FROM affiliate_category_policy_versions WHERE status = 'ACTIVE'`,
        [],
      )
    ).rows[0];
    return row === undefined ? null : toVersion(row);
  }

  async history(): Promise<readonly CategoryPolicyVersion[]> {
    const rows = await this.database.query<PolicyRow>(
      `SELECT ${COLUMNS} FROM affiliate_category_policy_versions ORDER BY version_number DESC`,
      [],
    );
    return rows.rows.map(toVersion);
  }

  async get(id: string): Promise<CategoryPolicyVersion | null> {
    const row = (
      await this.database.query<PolicyRow>(
        `SELECT ${COLUMNS} FROM affiliate_category_policy_versions WHERE id = $1`,
        [id],
      )
    ).rows[0];
    return row === undefined ? null : toVersion(row);
  }

  async preview(id: string): Promise<CategoryPolicyPreview> {
    const version = await this.get(id);
    if (version === null) throw new CategoryPolicyError("CATEGORY_POLICY_NOT_FOUND");
    return previewCategoryPolicy(version);
  }

  /** Next DRAFT. `expectedLatestVersion` is the highest version number so far (0 when none). */
  async createDraft(
    actor: AdminActor,
    input: { values: CategoryPolicyValues; reason: string; expectedLatestVersion: number },
  ): Promise<CategoryPolicyVersion> {
    const values = normalize(input.values);
    const reason = validReason(input.reason);
    return await this.transaction(async (tx) => {
      await this.lockPolicy(tx);
      const latest = (
        await tx.query<{ latest: number } & QueryResultRow>(
          "SELECT COALESCE(max(version_number), 0)::int AS latest FROM affiliate_category_policy_versions",
          [],
        )
      ).rows[0];
      if (latest === undefined || latest.latest !== input.expectedLatestVersion)
        throw new CategoryPolicyError("CATEGORY_POLICY_VERSION_CONFLICT");
      const columns = [
        "id",
        "version_number",
        "status",
        "reason",
        "drafted_by_admin_id",
        "created_at",
      ];
      const params: unknown[] = [randomUUID(), latest.latest + 1, "DRAFT", reason, actor.adminId];
      const placeholders = ["$1", "$2", "$3", "$4", "$5", "public.prop_venturas_risk_now()"];
      for (const [column, value] of Object.entries(values)) {
        params.push(value);
        columns.push(column);
        placeholders.push(
          `$${params.length}${column === "multiweek_first_purchase_allocation" ? "::jsonb" : ""}`,
        );
      }
      const row = (
        await tx.query<PolicyRow>(
          `INSERT INTO affiliate_category_policy_versions (${columns.join(", ")})
           VALUES (${placeholders.join(", ")}) RETURNING ${COLUMNS}`,
          params,
        )
      ).rows[0];
      if (row === undefined) throw new Error("CATEGORY_POLICY_DRAFT_NOT_CREATED");
      return toVersion(row);
    });
  }

  /** Edits a DRAFT: only the values present change; `null` clears one back to unset. */
  async updateDraft(
    actor: AdminActor,
    id: string,
    input: { values: CategoryPolicyValues; reason?: string },
  ): Promise<CategoryPolicyVersion> {
    void actor;
    const values = normalize(input.values);
    const reason = input.reason === undefined ? null : validReason(input.reason);
    return await this.transaction(async (tx) => {
      const target = await this.lockTarget(tx, id);
      if (target.status !== "DRAFT") throw new CategoryPolicyError("CATEGORY_POLICY_NOT_DRAFT");
      const sets: string[] = [];
      const params: unknown[] = [id];
      for (const [column, value] of Object.entries(values)) {
        params.push(value);
        sets.push(
          `${column} = $${params.length}${column === "multiweek_first_purchase_allocation" ? "::jsonb" : ""}`,
        );
      }
      if (reason !== null) {
        params.push(reason);
        sets.push(`reason = $${params.length}`);
      }
      if (sets.length === 0) return toVersion(target);
      const row = (
        await tx.query<PolicyRow>(
          `UPDATE affiliate_category_policy_versions SET ${sets.join(", ")}
            WHERE id = $1 AND status = 'DRAFT' RETURNING ${COLUMNS}`,
          params,
        )
      ).rows[0];
      if (row === undefined) throw new CategoryPolicyError("CATEGORY_POLICY_NOT_DRAFT");
      return toVersion(row);
    });
  }

  /**
   * DRAFT -> ACTIVE; the previous ACTIVE version becomes SUPERSEDED first (one ACTIVE row at a time).
   * `expectedActiveVersion` is the version number being replaced (`null` when none). Existing events
   * are never reclassified; only invoices issued afterwards capture the new version.
   */
  async activate(
    actor: AdminAuditedActor,
    id: string,
    input: { expectedActiveVersion: number | null },
  ): Promise<CategoryPolicyVersion> {
    return await this.transaction(async (tx) => {
      await this.lockPolicy(tx);
      const target = await this.lockTarget(tx, id);
      if (target.status !== "DRAFT") throw new CategoryPolicyError("CATEGORY_POLICY_NOT_DRAFT");
      if (target.multiweek_first_purchase_allocation !== null)
        validateAllocationShape(target.multiweek_first_purchase_allocation);
      const active = (
        await tx.query<PolicyRow>(
          `SELECT ${COLUMNS} FROM affiliate_category_policy_versions WHERE status = 'ACTIVE' FOR UPDATE`,
          [],
        )
      ).rows[0];
      if ((active?.version_number ?? null) !== input.expectedActiveVersion)
        throw new CategoryPolicyError("CATEGORY_POLICY_VERSION_CONFLICT");
      if (active !== undefined)
        await tx.query(
          `UPDATE affiliate_category_policy_versions
              SET status = 'SUPERSEDED', superseded_at = public.prop_venturas_risk_now()
            WHERE id = $1 AND status = 'ACTIVE'`,
          [active.id],
        );
      const row = (
        await tx.query<PolicyRow>(
          `UPDATE affiliate_category_policy_versions
              SET status = 'ACTIVE', activated_at = public.prop_venturas_risk_now(),
                  activated_by_admin_id = $2, activation_audit_event_id = $3
            WHERE id = $1 AND status = 'DRAFT' RETURNING ${COLUMNS}`,
          [id, actor.adminId, actor.auditEventId],
        )
      ).rows[0];
      if (row === undefined) throw new CategoryPolicyError("CATEGORY_POLICY_NOT_DRAFT");
      return toVersion(row);
    });
  }

  private async lockPolicy(tx: DatabaseTransaction): Promise<void> {
    await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
      CATEGORY_POLICY_LOCK_KEY,
    ]);
  }

  private async lockTarget(tx: DatabaseTransaction, id: string): Promise<PolicyRow> {
    const row = (
      await tx.query<PolicyRow>(
        `SELECT ${COLUMNS} FROM affiliate_category_policy_versions WHERE id = $1 FOR UPDATE`,
        [id],
      )
    ).rows[0];
    if (row === undefined) throw new CategoryPolicyError("CATEGORY_POLICY_NOT_FOUND");
    return row;
  }
}
