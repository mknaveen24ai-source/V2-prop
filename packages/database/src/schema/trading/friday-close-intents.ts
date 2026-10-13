import { sql } from "drizzle-orm";
import {
  pgTable,
  uuid,
  text,
  timestamp,
  integer,
  numeric,
  bigint,
  jsonb,
  uniqueIndex,
  index,
  check,
} from "drizzle-orm/pg-core";
import { positions } from "./positions.js";
import { tradingAccounts } from "./trading-accounts.js";
import { instrumentSessionSchedules } from "./instrument-session-schedules.js";

export const fridayCloseIntents = pgTable(
  "friday_close_intents",
  {
    id: uuid("id").primaryKey(),
    positionId: uuid("position_id")
      .notNull()
      .references(() => positions.id),
    tradingAccountId: uuid("trading_account_id")
      .notNull()
      .references(() => tradingAccounts.id),
    scheduleId: uuid("schedule_id")
      .notNull()
      .references(() => instrumentSessionSchedules.id),
    symbol: text("symbol").notNull(),
    mandatoryCloseAt: timestamp("mandatory_close_at", { withTimezone: true }).notNull(),
    marketCloseAt: timestamp("market_close_at", { withTimezone: true }).notNull(),
    state: text("state").notNull().default("PENDING"),
    availableAt: timestamp("available_at", { withTimezone: true }).notNull(),
    leaseToken: uuid("lease_token"),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("friday_close_position_cutoff_unique").on(t.positionId, t.mandatoryCloseAt),
    index("friday_close_work_queue").on(t.state, t.availableAt),
    check(
      "friday_close_state_check",
      sql`${t.state} IN ('PENDING','PROCESSING','CLOSED','UNRESOLVED')`,
    ),
    check(
      "friday_close_cutoff_check",
      sql`${t.mandatoryCloseAt} = ${t.marketCloseAt} - interval '15 minutes'`,
    ),
  ],
);
export const fridayCloseAttempts = pgTable(
  "friday_close_attempts",
  {
    id: uuid("id").primaryKey(),
    intentId: uuid("intent_id")
      .notNull()
      .references(() => fridayCloseIntents.id),
    positionVersion: bigint("position_version", { mode: "bigint" }).notNull(),
    volume: numeric("volume", { precision: 24, scale: 8 }).notNull(),
    commandId: text("command_id").notNull(),
    outcome: text("outcome").notNull().default("PENDING"),
    evidence: jsonb("evidence"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("friday_attempt_version_unique").on(t.intentId, t.positionVersion),
    uniqueIndex("friday_attempt_command_unique").on(t.commandId),
    check("friday_attempt_volume_check", sql`${t.volume}>0`),
  ],
);
