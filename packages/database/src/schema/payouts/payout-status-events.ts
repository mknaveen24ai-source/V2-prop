import { sql } from "drizzle-orm";
import { check, index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { payoutRequests } from "./payout-requests.js";
import type { PayoutStatus } from "./payout-requests.js";

export const payoutStatusEvents = pgTable(
  "payout_status_events",
  {
    id: uuid("id").primaryKey(),
    payoutId: uuid("payout_id")
      .notNull()
      .references(() => payoutRequests.id, { onDelete: "no action", onUpdate: "no action" }),
    fromStatus: text("from_status").$type<PayoutStatus>(),
    toStatus: text("to_status").$type<PayoutStatus>().notNull(),
    actorType: text("actor_type").notNull(),
    actorId: uuid("actor_id"),
    reason: text("reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    index("payout_status_events_payout_created_idx").on(table.payoutId, table.createdAt),
    check(
      "payout_status_events_from_status_check",
      sql`${table.fromStatus} IS NULL OR ${table.fromStatus} IN ('REQUESTED', 'UNDER_REVIEW', 'APPROVED', 'PROCESSING', 'PAID', 'REJECTED', 'CANCELLED')`,
    ),
    check(
      "payout_status_events_to_status_check",
      sql`${table.toStatus} IN ('REQUESTED', 'UNDER_REVIEW', 'APPROVED', 'PROCESSING', 'PAID', 'REJECTED', 'CANCELLED')`,
    ),
  ],
);

export type PayoutStatusEvent = typeof payoutStatusEvents.$inferSelect;
export type NewPayoutStatusEvent = typeof payoutStatusEvents.$inferInsert;
