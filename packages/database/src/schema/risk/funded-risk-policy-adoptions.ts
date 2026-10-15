import { sql } from "drizzle-orm";
import {
  check,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { tradingAccounts } from "../trading/trading-accounts.js";
import { fundedAccounts } from "../funded/funded-accounts.js";

// Append-only migration evidence; purchased snapshots and old risk evidence stay intact.
export const fundedRiskPolicyAdoptions = pgTable(
  "funded_risk_policy_adoptions",
  {
    tradingAccountId: uuid("trading_account_id")
      .primaryKey()
      .references(() => tradingAccounts.id),
    fundedAccountId: uuid("funded_account_id").references(() => fundedAccounts.id),
    policyVersion: text("policy_version").notNull(),
    originalFundedSize: numeric("original_funded_size", {
      precision: 24,
      scale: 8,
      mode: "string",
    }),
    fixedFloor: numeric("fixed_floor", { precision: 24, scale: 8, mode: "string" }),
    previousRuleSnapshot: jsonb("previous_rule_snapshot").notNull(),
    previousRuleSnapshotVersion: integer("previous_rule_snapshot_version").notNull(),
    previousDrawdown: jsonb("previous_drawdown"),
    disposition: text("disposition").notNull(),
    reason: text("reason"),
    adoptedAt: timestamp("adopted_at", { withTimezone: true })
      .notNull()
      .default(sql`clock_timestamp()`),
  },
  (t) => [
    check(
      "funded_risk_policy_adoptions_policy_check",
      sql`${t.policyVersion}='FUNDED_STATIC_ONLY_2026_10'`,
    ),
    check(
      "funded_risk_policy_adoptions_disposition_check",
      sql`${t.disposition} IN ('ADOPTED','QUARANTINED')`,
    ),
    check(
      "funded_risk_policy_adoptions_evidence_check",
      sql`(${t.disposition}='ADOPTED' AND ${t.originalFundedSize} IS NOT NULL AND ${t.fixedFloor} IS NOT NULL AND ${t.originalFundedSize}>0 AND ${t.originalFundedSize}<>'NaN'::numeric AND ${t.fixedFloor}=round(${t.originalFundedSize}*0.98,8) AND ${t.reason} IS NULL) OR (${t.disposition}='QUARANTINED' AND ${t.reason} IS NOT NULL)`,
    ),
  ],
);
