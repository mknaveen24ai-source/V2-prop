import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as contracts from "@propfirm/contracts/account-lifecycle";
import { getTableConfig } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import * as schema from "./index.js";

const MIGRATION_SQL = readFileSync(
  fileURLToPath(new URL("../migrations/0061_account_lifecycle_foundation.sql", import.meta.url)),
  "utf8",
);

interface VocabularyPair {
  readonly name: string;
  readonly constraint: string;
  readonly database: readonly string[];
  readonly contract: readonly string[];
}

const PAIRS: readonly VocabularyPair[] = [
  {
    name: "ACCOUNT_LIFECYCLE_SCOPES",
    constraint: "account_lifecycles_scope_check",
    database: schema.ACCOUNT_LIFECYCLE_SCOPES,
    contract: contracts.ACCOUNT_LIFECYCLE_SCOPES,
  },
  {
    name: "ACCOUNT_LIFECYCLE_STATES",
    constraint: "account_lifecycles_state_check",
    database: schema.ACCOUNT_LIFECYCLE_STATES,
    contract: contracts.ACCOUNT_LIFECYCLE_STATES,
  },
  {
    name: "ACCOUNT_LIFECYCLE_TERMINAL_REASONS",
    constraint: "account_lifecycles_terminal_reasons_check",
    database: schema.ACCOUNT_LIFECYCLE_TERMINAL_REASONS,
    contract: contracts.ACCOUNT_LIFECYCLE_TERMINAL_REASONS,
  },
  {
    name: "ACCOUNT_LIFECYCLE_HOLD_REASONS",
    constraint: "account_lifecycle_holds_reason_check",
    database: schema.ACCOUNT_LIFECYCLE_HOLD_REASONS,
    contract: contracts.ACCOUNT_LIFECYCLE_HOLD_REASONS,
  },
  {
    name: "ACCOUNT_LIFECYCLE_HOLD_STATUSES",
    constraint: "account_lifecycle_holds_status_check",
    database: schema.ACCOUNT_LIFECYCLE_HOLD_STATUSES,
    contract: contracts.ACCOUNT_LIFECYCLE_HOLD_STATUSES,
  },
  {
    name: "ACCOUNT_LIFECYCLE_HOLD_RELEASE_ACTORS",
    constraint: "account_lifecycle_holds_release_actor_check",
    database: schema.ACCOUNT_LIFECYCLE_HOLD_RELEASE_ACTORS,
    contract: contracts.ACCOUNT_LIFECYCLE_HOLD_RELEASE_ACTORS,
  },
  {
    name: "ACCOUNT_ACTIVITY_SOURCE_TYPES",
    constraint: "account_activity_events_source_type_check",
    database: schema.ACCOUNT_ACTIVITY_SOURCE_TYPES,
    contract: contracts.ACCOUNT_ACTIVITY_SOURCE_TYPES,
  },
  {
    name: "ACCOUNT_ACTIVITY_EVENT_KINDS",
    constraint: "account_activity_events_event_kind_check",
    database: schema.ACCOUNT_ACTIVITY_EVENT_KINDS,
    contract: contracts.ACCOUNT_ACTIVITY_EVENT_KINDS,
  },
  {
    name: "ACCOUNT_ACTIVITY_ACTOR_CLASSES",
    constraint: "account_activity_events_actor_class_check",
    database: schema.ACCOUNT_ACTIVITY_ACTOR_CLASSES,
    contract: contracts.ACCOUNT_ACTIVITY_ACTOR_CLASSES,
  },
  {
    name: "ACCOUNT_LIQUIDATION_CAUSES",
    constraint: "account_liquidation_intents_cause_check",
    database: schema.ACCOUNT_LIQUIDATION_CAUSES,
    contract: contracts.ACCOUNT_LIQUIDATION_CAUSES,
  },
  {
    name: "ACCOUNT_LIQUIDATION_INTENT_STATES",
    constraint: "account_liquidation_intents_state_check",
    database: schema.ACCOUNT_LIQUIDATION_INTENT_STATES,
    contract: contracts.ACCOUNT_LIQUIDATION_INTENT_STATES,
  },
  {
    name: "ACCOUNT_LIQUIDATION_ATTEMPT_OUTCOMES",
    constraint: "account_liquidation_attempts_outcome_check",
    database: schema.ACCOUNT_LIQUIDATION_ATTEMPT_OUTCOMES,
    contract: contracts.ACCOUNT_LIQUIDATION_ATTEMPT_OUTCOMES,
  },
  {
    name: "EVALUATION_QUALIFICATION_STATUSES",
    constraint: "evaluation_qualification_reconciliations_status_check",
    database: schema.EVALUATION_QUALIFICATION_STATUSES,
    contract: contracts.EVALUATION_QUALIFICATION_STATUSES,
  },
  {
    name: "PAYOUT_SETTLEMENT_MODES",
    constraint: "payout_settlement_evidence_mode_check",
    database: schema.PAYOUT_SETTLEMENT_MODES,
    contract: contracts.PAYOUT_SETTLEMENT_MODES,
  },
  {
    name: "PAYOUT_PROCEED_PAYOUT_STATUSES",
    constraint: "payout_proceed_authorizations_status_check",
    database: schema.PAYOUT_PROCEED_PAYOUT_STATUSES,
    contract: contracts.PAYOUT_PROCEED_PAYOUT_STATUSES,
  },
  {
    name: "ACCOUNT_LIFECYCLE_ADOPTION_DISPOSITIONS",
    constraint: "account_lifecycle_adoptions_disposition_check",
    database: schema.ACCOUNT_LIFECYCLE_ADOPTION_DISPOSITIONS,
    contract: contracts.ACCOUNT_LIFECYCLE_ADOPTION_DISPOSITIONS,
  },
];

/** The text of one named CHECK: from its name to the next constraint or the end of the statement. */
function constraintText(name: string): string {
  const start = MIGRATION_SQL.indexOf(`CONSTRAINT "${name}" CHECK`);
  if (start < 0) throw new Error(`constraint ${name} not found in migration 0061`);
  const rest = MIGRATION_SQL.slice(start + 1);
  const ends = [rest.indexOf('CONSTRAINT "'), rest.indexOf("\n);")].filter((i) => i >= 0);
  return rest.slice(0, Math.min(...ends));
}

function quotedValues(text: string): string[] {
  return [...text.matchAll(/'([^']*)'/g)].map((match) => match[1] as string);
}

describe("account lifecycle database and contract vocabulary parity", () => {
  it.each(PAIRS.map((pair) => [pair.name, pair] as const))(
    "%s is identical in the schema file and the contracts module",
    (_name, pair) => {
      expect([...pair.database]).toEqual([...pair.contract]);
    },
  );

  it.each(PAIRS.map((pair) => [pair.name, pair] as const))(
    "%s equals the quoted values of its migration CHECK",
    (_name, pair) => {
      const values = quotedValues(constraintText(pair.constraint));
      expect(new Set(values).size).toBe(values.length);
      expect([...values].sort()).toEqual([...pair.database].sort());
    },
  );

  it("pins the 240 hour deadline constant in the deadline CHECK", () => {
    expect(contracts.ACCOUNT_INACTIVITY_DURATION_HOURS).toBe(240);
    expect(constraintText("account_lifecycles_deadline_check")).toContain(
      `interval '${contracts.ACCOUNT_INACTIVITY_DURATION_HOURS} hours'`,
    );
  });

  it("exposes the eleven tables through the schema barrel with their SQL names", () => {
    const tables = {
      account_lifecycles: schema.accountLifecycles,
      account_lifecycle_accounts: schema.accountLifecycleAccounts,
      account_lifecycle_holds: schema.accountLifecycleHolds,
      account_activity_events: schema.accountActivityEvents,
      account_liquidation_intents: schema.accountLiquidationIntents,
      account_liquidation_attempts: schema.accountLiquidationAttempts,
      evaluation_qualifications: schema.evaluationQualifications,
      evaluation_qualification_reconciliations: schema.evaluationQualificationReconciliations,
      payout_settlement_evidence: schema.payoutSettlementEvidence,
      payout_proceed_authorizations: schema.payoutProceedAuthorizations,
      account_lifecycle_adoptions: schema.accountLifecycleAdoptions,
    };
    for (const [sqlName, table] of Object.entries(tables)) {
      expect(getTableConfig(table).name).toBe(sqlName);
    }
    expect(Object.keys(tables)).toHaveLength(11);
  });
});
