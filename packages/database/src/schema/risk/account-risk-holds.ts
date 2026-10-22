import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { adminIdentities } from "../identity/admin-identities.js";
import { engineRiskContinuityEpochs } from "../operations/engine-risk-continuity-epochs.js";
import { tradingAccounts } from "../trading/trading-accounts.js";
import { riskBreaches } from "./risk-breaches.js";

export const ACCOUNT_RISK_HOLD_KINDS = [
  "EPOCH_SUPERSEDED_BREACH",
  "RISK_INTERVAL_UNCERTAIN",
] as const;
export const ACCOUNT_RISK_HOLD_STATUSES = [
  "PENDING_RECONCILIATION",
  "RESOLVED_CLAIMED",
  "RESOLVED_NO_CLAIM",
] as const;
export const ACCOUNT_RISK_HOLD_RESOLUTION_KINDS = [
  "AUTOMATIC_LATE_CLAIM",
  "AUTOMATIC_EXISTING_BREACH",
  "ADMIN_EXISTING_BREACH",
  "ADMIN_NO_CLAIM",
] as const;
/** EPOCH_SUPERSEDED_BREACH holds carry complete captured breach evidence: only proof that the
 * evidence itself is defective may dismiss them. */
export const ACCOUNT_RISK_HOLD_NO_CLAIM_CATEGORIES = [
  "EVIDENCE_INVALID",
  "NO_THRESHOLD_CROSSING_PROVEN",
  "NOT_EXPOSED_DURING_INTERVAL",
] as const;

export type AccountRiskHoldKind = (typeof ACCOUNT_RISK_HOLD_KINDS)[number];
export type AccountRiskHoldStatus = (typeof ACCOUNT_RISK_HOLD_STATUSES)[number];
export type AccountRiskHoldResolutionKind = (typeof ACCOUNT_RISK_HOLD_RESOLUTION_KINDS)[number];
export type AccountRiskHoldNoClaimCategory = (typeof ACCOUNT_RISK_HOLD_NO_CLAIM_CATEGORIES)[number];

/** Shared durable unresolved-risk hold (migration 0048). Lock order: trading_accounts first,
 * then the hold. Evidence is immutable and content-addressed; rows are never deleted and a
 * resolved hold is final (guard triggers). */
export const accountRiskHolds = pgTable(
  "account_risk_holds",
  {
    id: uuid("id").primaryKey(),
    tradingAccountId: uuid("trading_account_id")
      .notNull()
      .references(() => tradingAccounts.id, { onDelete: "no action", onUpdate: "no action" }),
    holdKind: text("hold_kind").$type<AccountRiskHoldKind>().notNull(),
    sourceScope: text("source_scope")
      .$type<"ENGINE_RISK_OBLIGATION" | "ENGINE_RISK_CONTINUITY">()
      .notNull(),
    sourceKey: text("source_key").notNull(),
    continuityEpochId: uuid("continuity_epoch_id").references(() => engineRiskContinuityEpochs.id, {
      onDelete: "no action",
      onUpdate: "no action",
    }),
    accountVersionAtHold: bigint("account_version_at_hold", { mode: "bigint" }).notNull(),
    accountStatusAtHold: text("account_status_at_hold").notNull(),
    affectedFrom: timestamp("affected_from", { withTimezone: true }).notNull(),
    affectedUntil: timestamp("affected_until", { withTimezone: true }),
    evidence: jsonb("evidence").notNull(),
    evidenceSha256: text("evidence_sha256").notNull(),
    status: text("status")
      .$type<AccountRiskHoldStatus>()
      .default("PENDING_RECONCILIATION")
      .notNull(),
    resolutionKind: text("resolution_kind").$type<AccountRiskHoldResolutionKind>(),
    resolutionCategory: text("resolution_category").$type<AccountRiskHoldNoClaimCategory>(),
    resolutionReason: text("resolution_reason"),
    resolutionEvidence: jsonb("resolution_evidence"),
    resolutionEvidenceSha256: text("resolution_evidence_sha256"),
    riskBreachId: uuid("risk_breach_id").references(() => riskBreaches.id, {
      onDelete: "no action",
      onUpdate: "no action",
    }),
    resolvedByAdminId: uuid("resolved_by_admin_id").references(() => adminIdentities.id, {
      onDelete: "no action",
      onUpdate: "no action",
    }),
    resolutionIdempotencyKey: text("resolution_idempotency_key"),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    reconciliationAttempts: integer("reconciliation_attempts").default(0).notNull(),
    lastReconciliationCode: text("last_reconciliation_code"),
    lastReconciliationAt: timestamp("last_reconciliation_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    version: bigint("version", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
  },
  (table) => [
    unique("account_risk_holds_source_unique").on(
      table.sourceScope,
      table.sourceKey,
      table.tradingAccountId,
    ),
    index("account_risk_holds_pending_account_idx")
      .on(table.tradingAccountId)
      .where(sql`${table.status} = 'PENDING_RECONCILIATION'`),
    index("account_risk_holds_pending_queue_idx")
      .on(table.createdAt, table.id)
      .where(sql`${table.status} = 'PENDING_RECONCILIATION'`),
    index("account_risk_holds_account_history_idx").on(
      table.tradingAccountId,
      table.createdAt.desc(),
      table.id.desc(),
    ),
    uniqueIndex("account_risk_holds_resolution_key_unique")
      .on(table.resolutionIdempotencyKey)
      .where(sql`${table.resolutionIdempotencyKey} IS NOT NULL`),
    check(
      "account_risk_holds_status_check",
      sql`${table.status} IN ('PENDING_RECONCILIATION', 'RESOLVED_CLAIMED', 'RESOLVED_NO_CLAIM')`,
    ),
    check(
      "account_risk_holds_evidence_sha256_check",
      sql`${table.evidenceSha256} = encode(sha256(convert_to(${table.evidence}::text, 'UTF8')), 'hex')`,
    ),
    check("account_risk_holds_version_check", sql`${table.version} >= 0`),
  ],
);

export type AccountRiskHold = typeof accountRiskHolds.$inferSelect;
export type NewAccountRiskHold = typeof accountRiskHolds.$inferInsert;
