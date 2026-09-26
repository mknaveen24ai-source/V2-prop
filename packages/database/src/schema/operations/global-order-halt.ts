import { sql } from "drizzle-orm";
import { boolean, check, integer, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { adminIdentities } from "../identity/admin-identities.js";
import { adminBreakGlassSessions } from "./admin-break-glass-sessions.js";

export const globalOrderHalt = pgTable(
  "global_order_halt",
  {
    id: integer("id").primaryKey(),
    halted: boolean("halted").notNull().default(false),
    changedAt: timestamp("changed_at", { withTimezone: true }).notNull(),
    changedByAdminId: uuid("changed_by_admin_id").references(() => adminIdentities.id),
    breakGlassId: uuid("break_glass_id").references(() => adminBreakGlassSessions.id),
    reason: text("reason"),
    lastIdempotencyKey: text("last_idempotency_key").unique(),
  },
  (table) => [check("global_order_halt_singleton_check", sql`${table.id} = 1`)],
);
