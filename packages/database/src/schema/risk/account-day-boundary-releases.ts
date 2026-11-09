import { sql } from "drizzle-orm";
import { check, date, index, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { adminIdentities } from "../identity/admin-identities.js";
import { adminAuditEvents } from "../operations/admin-audit-events.js";
import { tradingAccounts } from "../trading/trading-accounts.js";
import { riskBoundaryCaptures } from "./account-day-authorities.js";
import { dailyRiskStates } from "./daily-risk-states.js";

/** Append-only record of an Admin release of a BLOCKED boundary day (migration 0060). Written only
 * by `release_blocked_boundary_day`, which rebuilds the daily state from durable evidence and never
 * accepts a typed reference number. */
export const accountDayBoundaryReleases = pgTable(
  "account_day_boundary_releases",
  {
    id: uuid("id").primaryKey(),
    tradingAccountId: uuid("trading_account_id")
      .notNull()
      .references(() => tradingAccounts.id, { onDelete: "no action", onUpdate: "no action" }),
    brokerTradingDay: date("broker_trading_day").notNull(),
    authorityBlockedReason: text("authority_blocked_reason").notNull(),
    evidenceCaptureId: uuid("evidence_capture_id")
      .notNull()
      .references(() => riskBoundaryCaptures.id, { onDelete: "no action", onUpdate: "no action" }),
    dailyRiskStateId: uuid("daily_risk_state_id")
      .notNull()
      .references(() => dailyRiskStates.id, { onDelete: "no action", onUpdate: "no action" }),
    adminId: uuid("admin_id")
      .notNull()
      .references(() => adminIdentities.id, { onDelete: "no action", onUpdate: "no action" }),
    reason: text("reason").notNull(),
    auditEventId: uuid("audit_event_id")
      .notNull()
      .references(() => adminAuditEvents.id, { onDelete: "no action", onUpdate: "no action" }),
    idempotencyKey: text("idempotency_key").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    unique("account_day_boundary_releases_idempotency_unique").on(t.idempotencyKey),
    unique("account_day_boundary_releases_account_day_unique").on(
      t.tradingAccountId,
      t.brokerTradingDay,
    ),
    index("account_day_boundary_releases_account_idx").on(t.tradingAccountId, t.createdAt.desc()),
    check(
      "account_day_boundary_releases_reason_check",
      sql`length(${t.reason}) BETWEEN 3 AND 1000`,
    ),
    check(
      "account_day_boundary_releases_blocked_reason_check",
      sql`length(${t.authorityBlockedReason}) BETWEEN 1 AND 200`,
    ),
    check(
      "account_day_boundary_releases_idempotency_check",
      sql`length(${t.idempotencyKey}) BETWEEN 8 AND 200`,
    ),
  ],
);

export type AccountDayBoundaryRelease = typeof accountDayBoundaryReleases.$inferSelect;
export type NewAccountDayBoundaryRelease = typeof accountDayBoundaryReleases.$inferInsert;
