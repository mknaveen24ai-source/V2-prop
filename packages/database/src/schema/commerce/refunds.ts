import { sql } from "drizzle-orm";
import { bigint, check, index, numeric, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { adminIdentities } from "../identity/admin-identities.js";
import { payments } from "./payments.js";

export const REFUND_PROVIDER_OUTCOME_STATES = [
  "PENDING",
  "CONFIRMED",
  "REJECTED",
  "UNKNOWN",
] as const;

export type RefundProviderOutcomeState = (typeof REFUND_PROVIDER_OUTCOME_STATES)[number];

export const refunds = pgTable(
  "refunds",
  {
    id: uuid("id").primaryKey(),
    paymentId: uuid("payment_id")
      .notNull()
      .references(() => payments.id, { onDelete: "no action", onUpdate: "no action" }),
    assetQuantity: numeric("asset_quantity", { precision: 24, scale: 8, mode: "string" }).notNull(),
    asset: text("asset").notNull(),
    network: text("network").notNull(),
    status: text("status").notNull(),
    reason: text("reason").notNull(),
    adminId: uuid("admin_id")
      .notNull()
      .references(() => adminIdentities.id, { onDelete: "no action", onUpdate: "no action" }),
    provider: text("provider"),
    providerReference: text("provider_reference"),
    providerOutcomeState: text("provider_outcome_state")
      .$type<RefundProviderOutcomeState>()
      .notNull(),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    lastReconciledAt: timestamp("last_reconciled_at", { withTimezone: true }),
    version: bigint("version", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
  },
  (table) => [
    index("refunds_payment_created_idx").on(table.paymentId, table.createdAt.desc()),
    index("refunds_outcome_reconcile_idx").on(table.providerOutcomeState, table.lastReconciledAt),
    check("refunds_asset_quantity_check", sql`${table.assetQuantity} > 0`),
    check("refunds_asset_check", sql`${table.asset} IN ('BTC', 'USDT')`),
    check(
      "refunds_provider_outcome_state_check",
      sql`${table.providerOutcomeState} IN ('PENDING', 'CONFIRMED', 'REJECTED', 'UNKNOWN')`,
    ),
    check("refunds_version_check", sql`${table.version} >= 0`),
  ],
);

export type Refund = typeof refunds.$inferSelect;
export type NewRefund = typeof refunds.$inferInsert;
