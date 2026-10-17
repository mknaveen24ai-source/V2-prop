import { sql } from "drizzle-orm";
import {
  pgTable,
  text,
  timestamp,
  bigint,
  jsonb,
  uuid,
  check,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { adminIdentities } from "../identity/admin-identities.js";
import { calendarSyncRuns } from "./funded-news.js";

export const manualNewsControl = pgTable(
  "manual_news_control",
  {
    authority: text("authority").primaryKey(),
    cutoverAt: timestamp("cutover_at", { withTimezone: true }).notNull(),
    recoverySnapshot: jsonb("recovery_snapshot").notNull(),
  },
  (t) => [check("manual_news_only_authority", sql`${t.authority}='MANUAL_ADMIN'`)],
);
export const manualNewsWeeks = pgTable(
  "manual_news_weeks",
  {
    weekStart: timestamp("week_start", { withTimezone: true }).primaryKey(),
    version: bigint("version", { mode: "bigint" }).notNull(),
    publishedVersion: bigint("published_version", { mode: "bigint" }),
    events: jsonb("events").notNull(),
    updatedBy: uuid("updated_by")
      .notNull()
      .references(() => adminIdentities.id),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    check(
      "manual_news_monday_utc",
      sql`date_trunc('week',${t.weekStart} AT TIME ZONE 'UTC')=${t.weekStart} AT TIME ZONE 'UTC'`,
    ),
    check(
      "manual_news_versions",
      sql`${t.version}>0 AND (${t.publishedVersion} IS NULL OR ${t.publishedVersion}<=${t.version})`,
    ),
  ],
);
export const manualNewsPublications = pgTable(
  "manual_news_publications",
  {
    id: uuid("id").primaryKey(),
    weekStart: timestamp("week_start", { withTimezone: true })
      .notNull()
      .references(() => manualNewsWeeks.weekStart),
    version: bigint("version", { mode: "bigint" }).notNull(),
    events: jsonb("events").notNull(),
    contentHash: text("content_hash").notNull(),
    publicationRunId: uuid("publication_run_id")
      .notNull()
      .references(() => calendarSyncRuns.id),
    actorId: uuid("actor_id")
      .notNull()
      .references(() => adminIdentities.id),
    reason: text("reason").notNull(),
    publishedAt: timestamp("published_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    uniqueIndex("manual_news_publication_version").on(t.weekStart, t.version),
    uniqueIndex("manual_news_publication_run").on(t.publicationRunId),
  ],
);
export const manualNewsAudit = pgTable("manual_news_audit", {
  id: uuid("id").primaryKey(),
  weekStart: timestamp("week_start", { withTimezone: true })
    .notNull()
    .references(() => manualNewsWeeks.weekStart),
  version: bigint("version", { mode: "bigint" }).notNull(),
  action: text("action").notNull(),
  actorId: uuid("actor_id")
    .notNull()
    .references(() => adminIdentities.id),
  reason: text("reason").notNull(),
  evidence: jsonb("evidence").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
});
