import { sql } from "drizzle-orm";
import {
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
import { orders } from "../trading/orders.js";
import { tradeExecutions } from "../trading/trade-executions.js";
import { tradingAccounts } from "../trading/trading-accounts.js";
import { economicEvents } from "./economic-events.js";

export const NEWS_RULE_EVENT_DISPOSITIONS = ["WARNING", "BREACH"] as const;

export type NewsRuleEventDisposition = (typeof NEWS_RULE_EVENT_DISPOSITIONS)[number];

export const newsRuleEvents = pgTable(
  "news_rule_events",
  {
    id: uuid("id").primaryKey(),
    tradingAccountId: uuid("trading_account_id")
      .notNull()
      .references(() => tradingAccounts.id, {
        onDelete: "no action",
        onUpdate: "no action",
      }),
    economicEventId: uuid("economic_event_id")
      .notNull()
      .references(() => economicEvents.id, {
        onDelete: "no action",
        onUpdate: "no action",
      }),
    actionType: text("action_type").notNull(),
    relatedOrderId: uuid("related_order_id").references(() => orders.id, {
      onDelete: "no action",
      onUpdate: "no action",
    }),
    relatedExecutionId: uuid("related_execution_id").references(() => tradeExecutions.id, {
      onDelete: "no action",
      onUpdate: "no action",
    }),
    violationNumber: integer("violation_number").notNull(),
    disposition: text("disposition").$type<NewsRuleEventDisposition>().notNull(),
    evidence: jsonb("evidence").notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    eventKey: text("event_key").notNull(),
  },
  (table) => [
    unique("news_rule_events_event_key_unique").on(table.eventKey),
    index("news_rule_events_account_occurred_idx").on(
      table.tradingAccountId,
      table.occurredAt.desc(),
    ),
    check("news_rule_events_disposition_check", sql`${table.disposition} IN ('WARNING', 'BREACH')`),
    check("news_rule_events_violation_number_check", sql`${table.violationNumber} IN (1, 2)`),
    check(
      "news_rule_events_violation_disposition_check",
      sql`(${table.violationNumber} = 1 AND ${table.disposition} = 'WARNING') OR (${table.violationNumber} = 2 AND ${table.disposition} = 'BREACH')`,
    ),
  ],
);

export type NewsRuleEvent = typeof newsRuleEvents.$inferSelect;
export type NewNewsRuleEvent = typeof newsRuleEvents.$inferInsert;
