import { sql } from "drizzle-orm";
import {
  pgTable,
  uuid,
  text,
  timestamp,
  boolean,
  integer,
  jsonb,
  numeric,
  bigint,
  bigserial,
  uniqueIndex,
  index,
  check,
} from "drizzle-orm/pg-core";
import { economicEvents } from "./economic-events.js";
import { tradingAccounts } from "../trading/trading-accounts.js";
import { positions } from "../trading/positions.js";
import { orders } from "../trading/orders.js";

export const calendarSyncRuns = pgTable("calendar_sync_runs", {
  id: uuid("id").primaryKey(),
  provider: text("provider").notNull(),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
  finishedAt: timestamp("finished_at", { withTimezone: true }).notNull(),
  verified: boolean("verified").notNull(),
  coverageFrom: timestamp("coverage_from", { withTimezone: true }),
  coverageUntil: timestamp("coverage_until", { withTimezone: true }),
  evidence: jsonb("evidence").notNull(),
});
export const calendarAuthority = pgTable("calendar_authority", {
  provider: text("provider").primaryKey(),
  verified: boolean("verified").notNull(),
  lastVerifiedAt: timestamp("last_verified_at", { withTimezone: true }),
  coverageFrom: timestamp("coverage_from", { withTimezone: true }),
  coverageUntil: timestamp("coverage_until", { withTimezone: true }),
  lastRunId: uuid("last_run_id").references(() => calendarSyncRuns.id),
  lastError: text("last_error"),
});
export const economicEventRevisions = pgTable(
  "economic_event_revisions",
  {
    id: uuid("id").primaryKey(),
    eventId: uuid("event_id")
      .notNull()
      .references(() => economicEvents.id),
    sourcePayloadHash: text("source_payload_hash").notNull(),
    publicationOrder: bigserial("publication_order", { mode: "bigint" }).notNull(),
    scheduledAt: timestamp("scheduled_at", { withTimezone: true }).notNull(),
    windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
    windowEnd: timestamp("window_end", { withTimezone: true }).notNull(),
    discoveredAt: timestamp("discovered_at", { withTimezone: true }).notNull(),
    supersededAt: timestamp("superseded_at", { withTimezone: true }),
    publicationRunId: uuid("publication_run_id").references(() => calendarSyncRuns.id),
    status: text("status").notNull(),
    evidence: jsonb("evidence").notNull(),
  },
  (t) => [
    uniqueIndex("economic_revision_current")
      .on(t.eventId)
      .where(sql`${t.supersededAt} IS NULL`),
    check(
      "economic_revision_effective_interval",
      sql`${t.supersededAt} IS NULL OR ${t.supersededAt}>=${t.discoveredAt}`,
    ),
    check(
      "economic_revision_window",
      sql`${t.windowStart}=${t.scheduledAt}-interval '3 minutes' AND ${t.windowEnd}=${t.scheduledAt}+interval '3 minutes'`,
    ),
  ],
);
export const fundedNewsRestrictions = pgTable(
  "funded_news_restrictions",
  {
    id: uuid("id").primaryKey(),
    tradingAccountId: uuid("trading_account_id")
      .notNull()
      .references(() => tradingAccounts.id),
    revisionId: uuid("revision_id")
      .notNull()
      .references(() => economicEventRevisions.id),
    state: text("state").notNull().default("LOCKED"),
    discoveredAt: timestamp("discovered_at", { withTimezone: true }).notNull(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("funded_news_account_revision").on(t.tradingAccountId, t.revisionId),
    index("funded_news_restriction_queue").on(t.state, t.tradingAccountId),
    check("funded_news_restriction_state", sql`${t.state} IN ('LOCKED','COMPLETED')`),
  ],
);
export const fundedNewsIntents = pgTable(
  "funded_news_intents",
  {
    id: uuid("id").primaryKey(),
    restrictionId: uuid("restriction_id")
      .notNull()
      .references(() => fundedNewsRestrictions.id),
    positionId: uuid("position_id").references(() => positions.id),
    orderId: uuid("order_id").references(() => orders.id),
    state: text("state").notNull().default("PENDING"),
    attempts: integer("attempts").notNull().default(0),
    availableAt: timestamp("available_at", { withTimezone: true }).notNull(),
    lastError: text("last_error"),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    evidence: jsonb("evidence"),
  },
  (t) => [
    uniqueIndex("funded_news_position_intent").on(t.restrictionId, t.positionId),
    uniqueIndex("funded_news_order_intent").on(t.restrictionId, t.orderId),
    check("funded_news_intent_target", sql`(${t.positionId} IS NULL) <> (${t.orderId} IS NULL)`),
    check("funded_news_intent_state", sql`${t.state} IN ('PENDING','COMPLETED')`),
  ],
);
export const fundedNewsAttempts = pgTable(
  "funded_news_attempts",
  {
    id: uuid("id").primaryKey(),
    intentId: uuid("intent_id")
      .notNull()
      .references(() => fundedNewsIntents.id),
    positionVersion: bigint("position_version", { mode: "bigint" }).notNull(),
    volume: numeric("volume", { precision: 24, scale: 8 }).notNull(),
    commandId: text("command_id").notNull(),
    outcome: text("outcome").notNull().default("PENDING"),
    evidence: jsonb("evidence"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    uniqueIndex("funded_news_attempt_version").on(t.intentId, t.positionVersion),
    uniqueIndex("funded_news_command").on(t.commandId),
    check("funded_news_volume", sql`${t.volume}>0`),
  ],
);
