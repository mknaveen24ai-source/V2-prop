import { sql } from "drizzle-orm";
import {
  check,
  integer,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { fundedAccounts } from "../funded/funded-accounts.js";
import { accountLifecycles } from "../trading/account-lifecycles.js";
import { payoutRequests } from "./payout-requests.js";

export const PAYOUT_SETTLEMENT_MODES = ["FULL", "PARTIAL"] as const;
export type PayoutSettlementMode = (typeof PAYOUT_SETTLEMENT_MODES)[number];

const money = (name: string) => numeric(name, { precision: 24, scale: 8, mode: "string" });

/** Immutable approved-payout evidence, one row per request (spec 8.1, 14.2). `paid_count_before` is
 * derived by the guard, never supplied by a client. */
export const payoutSettlementEvidence = pgTable(
  "payout_settlement_evidence",
  {
    id: uuid("id").primaryKey(),
    payoutRequestId: uuid("payout_request_id")
      .notNull()
      .references(() => payoutRequests.id, { onDelete: "no action", onUpdate: "no action" }),
    fundedAccountId: uuid("funded_account_id")
      .notNull()
      .references(() => fundedAccounts.id, { onDelete: "no action", onUpdate: "no action" }),
    lifecycleId: uuid("lifecycle_id")
      .notNull()
      .references(() => accountLifecycles.id, { onDelete: "no action", onUpdate: "no action" }),
    settlementMode: text("settlement_mode").$type<PayoutSettlementMode>().notNull(),
    originalPrincipal: money("original_principal").notNull(),
    balanceAtApproval: money("balance_at_approval").notNull(),
    eligibleGrossAmount: money("eligible_gross_amount").notNull(),
    grossAmount: money("gross_amount").notNull(),
    traderNetAmount: money("trader_net_amount").notNull(),
    firmShareAmount: money("firm_share_amount").notNull(),
    traderSplitPct: numeric("trader_split_pct", {
      precision: 12,
      scale: 8,
      mode: "string",
    }).notNull(),
    paidCountBefore: integer("paid_count_before").notNull(),
    requestPolicyVersion: text("request_policy_version").notNull(),
    approvalPolicyVersion: text("approval_policy_version").notNull(),
    reservedGrossAmount: money("reserved_gross_amount").notNull(),
    recordedAt: timestamp("recorded_at", { withTimezone: true })
      .default(sql`clock_timestamp()`)
      .notNull(),
  },
  (t) => [
    unique("payout_settlement_evidence_payout_unique").on(t.payoutRequestId),
    check("payout_settlement_evidence_mode_check", sql`${t.settlementMode} IN ('FULL', 'PARTIAL')`),
    check("payout_settlement_evidence_count_check", sql`${t.paidCountBefore} >= 0`),
  ],
);
export type PayoutSettlementEvidence = typeof payoutSettlementEvidence.$inferSelect;
export type NewPayoutSettlementEvidence = typeof payoutSettlementEvidence.$inferInsert;
