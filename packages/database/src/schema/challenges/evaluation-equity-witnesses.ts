import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  jsonb,
  numeric,
  pgTable,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { tradingAccounts } from "../trading/trading-accounts.js";
import { challengePhaseAttempts } from "./challenge-phase-attempts.js";

/** The Engine's last observed qualification-target equity per phase attempt (migration 0064).
 * Upsert-only; there is no history. The qualification path trusts a row only while valid_until
 * has not passed and account/balance versions and the entire open-position version set match. */
export const evaluationEquityWitnesses = pgTable(
  "evaluation_equity_witnesses",
  {
    challengePhaseAttemptId: uuid("challenge_phase_attempt_id")
      .primaryKey()
      .references(() => challengePhaseAttempts.id, {
        onDelete: "no action",
        onUpdate: "no action",
      }),
    tradingAccountId: uuid("trading_account_id")
      .notNull()
      .references(() => tradingAccounts.id, { onDelete: "no action", onUpdate: "no action" }),
    balanceVersion: bigint("balance_version", { mode: "bigint" }).notNull(),
    accountVersion: bigint("account_version", { mode: "bigint" }).notNull(),
    positionVersions: jsonb("position_versions")
      .notNull()
      .default(sql`'[]'::jsonb`),
    equity: numeric("equity", { precision: 24, scale: 8, mode: "string" }).notNull(),
    quotes: jsonb("quotes").notNull(),
    schedules: jsonb("schedules").notNull(),
    observedAt: timestamp("observed_at", { withTimezone: true }).notNull(),
    validUntil: timestamp("valid_until", { withTimezone: true }).notNull(),
    sequence: bigint("sequence", { mode: "bigint" }).notNull(),
  },
  (t) => [
    index("evaluation_equity_witnesses_account_idx").on(t.tradingAccountId),
    check(
      "evaluation_equity_witnesses_versions_check",
      sql`${t.balanceVersion} >= 0 AND ${t.accountVersion} >= 0 AND ${t.sequence} >= 0`,
    ),
    check("evaluation_equity_witnesses_equity_check", sql`${t.equity} <> 'NaN'::numeric`),
    check("evaluation_equity_witnesses_validity_check", sql`${t.validUntil} > ${t.observedAt}`),
    check(
      "evaluation_equity_witnesses_evidence_check",
      sql`jsonb_typeof(${t.quotes}) = 'array' AND jsonb_typeof(${t.schedules}) = 'array' AND jsonb_typeof(${t.positionVersions}) = 'array'`,
    ),
  ],
);

export type EvaluationEquityWitness = typeof evaluationEquityWitnesses.$inferSelect;
export type NewEvaluationEquityWitness = typeof evaluationEquityWitnesses.$inferInsert;
