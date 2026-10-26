import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { adminIdentities } from "../identity/admin-identities.js";
import { users } from "../identity/users.js";
import { payoutRequests } from "../payouts/payout-requests.js";

export const RISK_FLAG_TYPES = [
  "IDENTITY_LINK",
  "LINKED_CAPITAL_LIMIT",
  "OWN_ACCOUNT_HEDGING",
  "CROSS_ACCOUNT_HEDGING",
  "CROSS_ACCOUNT_COPY",
  "PAYOUT_RECONCILIATION_MISMATCH",
] as const;
export const RISK_FLAG_DETECTORS = [
  "IDENTITY_LINKAGE",
  "TRADE_CORRELATION",
  "PAYOUT_RECONCILIATION",
] as const;
export const RISK_FLAG_STATUSES = ["OPEN", "CLEARED", "CONFIRMED"] as const;

export type RiskFlagType = (typeof RISK_FLAG_TYPES)[number];
export type RiskFlagDetector = (typeof RISK_FLAG_DETECTORS)[number];
export type RiskFlagStatus = (typeof RISK_FLAG_STATUSES)[number];

/** F-01/F-02/P-02 detector output. Guard triggers (migration 0052) keep evidence immutable and
 * allow only one admin review, OPEN → CLEARED | CONFIRMED. */
export const riskFlags = pgTable(
  "risk_flags",
  {
    id: uuid("id").primaryKey(),
    flagType: text("flag_type").$type<RiskFlagType>().notNull(),
    detector: text("detector").$type<RiskFlagDetector>().notNull(),
    dedupeKey: text("dedupe_key").notNull(),
    subjectUserId: uuid("subject_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "no action", onUpdate: "no action" }),
    relatedUserIds: uuid("related_user_ids")
      .array()
      .default(sql`'{}'::uuid[]`)
      .notNull(),
    tradingAccountIds: uuid("trading_account_ids")
      .array()
      .default(sql`'{}'::uuid[]`)
      .notNull(),
    payoutId: uuid("payout_id").references(() => payoutRequests.id, {
      onDelete: "no action",
      onUpdate: "no action",
    }),
    score: integer("score").notNull(),
    holdsPayouts: boolean("holds_payouts").notNull(),
    evidence: jsonb("evidence").notNull(),
    evidenceSha256: text("evidence_sha256").notNull(),
    status: text("status").$type<RiskFlagStatus>().default("OPEN").notNull(),
    detectedAt: timestamp("detected_at", { withTimezone: true }).notNull(),
    reviewedByAdminId: uuid("reviewed_by_admin_id").references(() => adminIdentities.id, {
      onDelete: "no action",
      onUpdate: "no action",
    }),
    reviewReason: text("review_reason"),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    version: bigint("version", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
  },
  (table) => [
    unique("risk_flags_dedupe_key_unique").on(table.dedupeKey),
    index("risk_flags_subject_hold_idx")
      .on(table.subjectUserId)
      .where(sql`${table.holdsPayouts} AND ${table.status} IN ('OPEN', 'CONFIRMED')`),
    index("risk_flags_related_hold_idx")
      .using("gin", table.relatedUserIds)
      .where(sql`${table.holdsPayouts} AND ${table.status} IN ('OPEN', 'CONFIRMED')`),
    index("risk_flags_open_queue_idx")
      .on(table.detectedAt.desc(), table.id.desc())
      .where(sql`${table.status} = 'OPEN'`),
    index("risk_flags_subject_history_idx").on(
      table.subjectUserId,
      table.detectedAt.desc(),
      table.id.desc(),
    ),
    index("risk_flags_related_users_idx").using("gin", table.relatedUserIds),
    // F-02: the flags already recorded for an account pair and type (migration 0053).
    index("risk_flags_trade_correlation_accounts_idx")
      .on(table.flagType, table.tradingAccountIds)
      .where(sql`${table.detector} = 'TRADE_CORRELATION'`),
    check(
      "risk_flags_type_check",
      sql`${table.flagType} IN ('IDENTITY_LINK', 'LINKED_CAPITAL_LIMIT', 'OWN_ACCOUNT_HEDGING', 'CROSS_ACCOUNT_HEDGING', 'CROSS_ACCOUNT_COPY', 'PAYOUT_RECONCILIATION_MISMATCH')`,
    ),
    check(
      "risk_flags_detector_check",
      sql`${table.detector} IN ('IDENTITY_LINKAGE', 'TRADE_CORRELATION', 'PAYOUT_RECONCILIATION')`,
    ),
    check("risk_flags_dedupe_key_check", sql`length(${table.dedupeKey}) BETWEEN 1 AND 300`),
    check("risk_flags_score_check", sql`${table.score} BETWEEN 0 AND 100`),
    check(
      "risk_flags_subject_not_related_check",
      sql`NOT (${table.subjectUserId} = ANY(${table.relatedUserIds}))`,
    ),
    check("risk_flags_evidence_object_check", sql`jsonb_typeof(${table.evidence}) = 'object'`),
    check(
      "risk_flags_evidence_sha256_check",
      sql`${table.evidenceSha256} = encode(sha256(convert_to(${table.evidence}::text, 'UTF8')), 'hex')`,
    ),
    check("risk_flags_status_check", sql`${table.status} IN ('OPEN', 'CLEARED', 'CONFIRMED')`),
    check("risk_flags_version_check", sql`${table.version} >= 0`),
    check(
      "risk_flags_review_reason_check",
      sql`${table.reviewReason} IS NULL OR length(${table.reviewReason}) BETWEEN 20 AND 4000`,
    ),
    check(
      "risk_flags_review_check",
      sql`(${table.status} = 'OPEN' AND ${table.reviewedByAdminId} IS NULL AND ${table.reviewReason} IS NULL AND ${table.reviewedAt} IS NULL) OR (${table.status} IN ('CLEARED', 'CONFIRMED') AND ${table.reviewedByAdminId} IS NOT NULL AND ${table.reviewReason} IS NOT NULL AND ${table.reviewedAt} IS NOT NULL AND ${table.reviewedAt} >= ${table.detectedAt})`,
    ),
    check(
      "risk_flags_payout_type_check",
      sql`(${table.flagType} = 'PAYOUT_RECONCILIATION_MISMATCH') = (${table.payoutId} IS NOT NULL)`,
    ),
  ],
);

export type RiskFlag = typeof riskFlags.$inferSelect;
export type NewRiskFlag = typeof riskFlags.$inferInsert;
