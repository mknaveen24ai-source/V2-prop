import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  foreignKey,
  index,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { accountLifecycleAccounts } from "./account-lifecycle-accounts.js";

export const ACCOUNT_ACTIVITY_SOURCE_TYPES = ["ORDER", "TRADE_EXECUTION"] as const;
export const ACCOUNT_ACTIVITY_EVENT_KINDS = [
  "ORDER_ACCEPTED",
  "TRADE_OPENED",
  "TRADE_CLOSED",
] as const;
export const ACCOUNT_ACTIVITY_ACTOR_CLASSES = ["TRADER", "TRADER_AUTOMATION"] as const;
export type AccountActivitySourceType = (typeof ACCOUNT_ACTIVITY_SOURCE_TYPES)[number];
export type AccountActivityEventKind = (typeof ACCOUNT_ACTIVITY_EVENT_KINDS)[number];
export type AccountActivityActorClass = (typeof ACCOUNT_ACTIVITY_ACTOR_CLASSES)[number];

/** Insert-only qualifying-activity evidence. `effective_at` is trigger-owned (DB clock); any
 * supplied value is ignored. Not to be confused with account_events (sequence/payload stream). */
export const accountActivityEvents = pgTable(
  "account_activity_events",
  {
    id: uuid("id").primaryKey(),
    lifecycleId: uuid("lifecycle_id").notNull(),
    tradingAccountId: uuid("trading_account_id").notNull(),
    sourceType: text("source_type").$type<AccountActivitySourceType>().notNull(),
    sourceId: uuid("source_id").notNull(),
    eventKind: text("event_kind").$type<AccountActivityEventKind>().notNull(),
    actorClass: text("actor_class").$type<AccountActivityActorClass>().notNull(),
    reasonCode: text("reason_code").notNull(),
    sourceVersion: bigint("source_version", { mode: "bigint" }).notNull(),
    effectiveAt: timestamp("effective_at", { withTimezone: true })
      .default(sql`clock_timestamp()`)
      .notNull(),
  },
  (t) => [
    unique("account_activity_events_source_unique").on(
      t.tradingAccountId,
      t.sourceType,
      t.sourceId,
      t.eventKind,
    ),
    index("account_activity_events_lifecycle_effective_idx").on(
      t.lifecycleId,
      t.effectiveAt.desc(),
      t.id.desc(),
    ),
    foreignKey({
      name: "account_activity_events_account_lifecycle_fk",
      columns: [t.tradingAccountId, t.lifecycleId],
      foreignColumns: [
        accountLifecycleAccounts.tradingAccountId,
        accountLifecycleAccounts.lifecycleId,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    check(
      "account_activity_events_source_type_check",
      sql`${t.sourceType} IN ('ORDER', 'TRADE_EXECUTION')`,
    ),
    check(
      "account_activity_events_event_kind_check",
      sql`${t.eventKind} IN ('ORDER_ACCEPTED', 'TRADE_OPENED', 'TRADE_CLOSED')`,
    ),
    check(
      "account_activity_events_actor_class_check",
      sql`${t.actorClass} IN ('TRADER', 'TRADER_AUTOMATION')`,
    ),
    check("account_activity_events_source_version_check", sql`${t.sourceVersion} >= 0`),
  ],
);
export type AccountActivityEvent = typeof accountActivityEvents.$inferSelect;
export type NewAccountActivityEvent = typeof accountActivityEvents.$inferInsert;
