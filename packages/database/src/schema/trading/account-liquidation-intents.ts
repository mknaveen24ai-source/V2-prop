import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { accountLifecycleAccounts } from "./account-lifecycle-accounts.js";

export const ACCOUNT_LIQUIDATION_CAUSES = [
  "SUBSCRIPTION_EXPIRY",
  "EVALUATION_QUALIFICATION",
  "ACCOUNT_TERMINATION",
] as const;
export const ACCOUNT_LIQUIDATION_INTENT_STATES = [
  "REQUIRED",
  "CANCELLING",
  "CLOSING",
  "WAITING_EXECUTABLE_MARKET",
  "RETRY_REQUIRED",
  "RECONCILED",
] as const;
export type AccountLiquidationCause = (typeof ACCOUNT_LIQUIDATION_CAUSES)[number];
export type AccountLiquidationIntentState = (typeof ACCOUNT_LIQUIDATION_INTENT_STATES)[number];

/** Durable, leased liquidation duty (shape of friday_close_intents). The cause is also the close
 * reason passed to the position-close contract in Phase 4. */
export const accountLiquidationIntents = pgTable(
  "account_liquidation_intents",
  {
    id: uuid("id").primaryKey(),
    lifecycleId: uuid("lifecycle_id").notNull(),
    tradingAccountId: uuid("trading_account_id").notNull(),
    cause: text("cause").$type<AccountLiquidationCause>().notNull(),
    sourceGenerationKey: text("source_generation_key").notNull(),
    requiredAt: timestamp("required_at", { withTimezone: true }).notNull(),
    state: text("state").$type<AccountLiquidationIntentState>().default("REQUIRED").notNull(),
    availableAt: timestamp("available_at", { withTimezone: true }).notNull(),
    leaseOwner: text("lease_owner"),
    leaseToken: uuid("lease_token"),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    attempts: integer("attempts").default(0).notNull(),
    lastErrorCode: text("last_error_code"),
    completionProof: jsonb("completion_proof"),
    completionProofSha256: text("completion_proof_sha256"),
    reconciledAt: timestamp("reconciled_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .default(sql`clock_timestamp()`)
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .default(sql`clock_timestamp()`)
      .notNull(),
    version: bigint("version", { mode: "bigint" })
      .default(sql`0`)
      .notNull(),
  },
  (t) => [
    unique("account_liquidation_intents_source_unique").on(
      t.lifecycleId,
      t.cause,
      t.sourceGenerationKey,
    ),
    index("account_liquidation_intents_recoverable_idx")
      .on(t.availableAt, t.id)
      .where(sql`${t.state} <> 'RECONCILED'`),
    index("account_liquidation_intents_open_account_idx")
      .on(t.tradingAccountId)
      .where(sql`${t.state} <> 'RECONCILED'`),
    foreignKey({
      name: "account_liquidation_intents_account_lifecycle_fk",
      columns: [t.tradingAccountId, t.lifecycleId],
      foreignColumns: [
        accountLifecycleAccounts.tradingAccountId,
        accountLifecycleAccounts.lifecycleId,
      ],
    })
      .onDelete("no action")
      .onUpdate("no action"),
    check(
      "account_liquidation_intents_cause_check",
      sql`${t.cause} IN ('SUBSCRIPTION_EXPIRY', 'EVALUATION_QUALIFICATION', 'ACCOUNT_TERMINATION')`,
    ),
    check(
      "account_liquidation_intents_state_check",
      sql`${t.state} IN ('REQUIRED', 'CANCELLING', 'CLOSING', 'WAITING_EXECUTABLE_MARKET', 'RETRY_REQUIRED', 'RECONCILED')`,
    ),
    check("account_liquidation_intents_attempts_check", sql`${t.attempts} >= 0`),
    check("account_liquidation_intents_version_check", sql`${t.version} >= 0`),
  ],
);
export type AccountLiquidationIntent = typeof accountLiquidationIntents.$inferSelect;
export type NewAccountLiquidationIntent = typeof accountLiquidationIntents.$inferInsert;
