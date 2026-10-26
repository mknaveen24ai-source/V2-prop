import { sql } from "drizzle-orm";
import { check, index, jsonb, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { users } from "../identity/users.js";

export const IDENTITY_SIGNAL_TYPE_VALUES = [
  "KYC_IDENTITY",
  "PAYOUT_WALLET",
  "DEVICE",
  "IP",
  "EMAIL",
  "PHONE",
] as const;
export const FRAUD_SCAN_NAMES = [
  "IDENTITY_SIGNAL_SYNC",
  "IDENTITY_LINKAGE",
  "TRADE_CORRELATION",
] as const;

export type IdentitySignalTypeValue = (typeof IDENTITY_SIGNAL_TYPE_VALUES)[number];
export type FraudScanName = (typeof FRAUD_SCAN_NAMES)[number];

/** F-01 (D-37): blind-indexed linkage signal. `signal_hash` is an HMAC; no raw value is stored. */
export const identitySignals = pgTable(
  "identity_signals",
  {
    id: uuid("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "no action", onUpdate: "no action" }),
    signalType: text("signal_type").$type<IdentitySignalTypeValue>().notNull(),
    signalHash: text("signal_hash").notNull(),
    source: text("source").notNull(),
    firstSeenAt: timestamp("first_seen_at", { withTimezone: true }).notNull(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    unique("identity_signals_user_type_hash_unique").on(
      table.userId,
      table.signalType,
      table.signalHash,
    ),
    index("identity_signals_type_hash_idx").on(table.signalType, table.signalHash),
    index("identity_signals_last_seen_idx").on(table.lastSeenAt),
    check(
      "identity_signals_type_check",
      sql`${table.signalType} IN ('KYC_IDENTITY', 'PAYOUT_WALLET', 'DEVICE', 'IP', 'EMAIL', 'PHONE')`,
    ),
    check("identity_signals_hash_check", sql`${table.signalHash} ~ '^[0-9a-f]{64}$'`),
    check("identity_signals_source_check", sql`length(${table.source}) BETWEEN 1 AND 64`),
    check("identity_signals_seen_check", sql`${table.lastSeenAt} >= ${table.firstSeenAt}`),
  ],
);

/** F-01/F-02: one incremental-scan watermark per detector. */
export const fraudScanState = pgTable(
  "fraud_scan_state",
  {
    scanName: text("scan_name").$type<FraudScanName>().primaryKey(),
    watermarkAt: timestamp("watermark_at", { withTimezone: true }).notNull(),
    lastStartedAt: timestamp("last_started_at", { withTimezone: true }).notNull(),
    lastCompletedAt: timestamp("last_completed_at", { withTimezone: true }).notNull(),
    lastStats: jsonb("last_stats")
      .default(sql`'{}'::jsonb`)
      .notNull(),
  },
  (table) => [
    check(
      "fraud_scan_state_name_check",
      sql`${table.scanName} IN ('IDENTITY_SIGNAL_SYNC', 'IDENTITY_LINKAGE', 'TRADE_CORRELATION')`,
    ),
    check("fraud_scan_state_stats_object_check", sql`jsonb_typeof(${table.lastStats}) = 'object'`),
    check("fraud_scan_state_order_check", sql`${table.lastCompletedAt} >= ${table.lastStartedAt}`),
  ],
);

export type IdentitySignalRow = typeof identitySignals.$inferSelect;
export type NewIdentitySignalRow = typeof identitySignals.$inferInsert;
export type FraudScanStateRow = typeof fraudScanState.$inferSelect;
