import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import * as contracts from "@propfirm/contracts/account-lifecycle";
import { getTableName } from "drizzle-orm";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyMigrations } from "./migrations/migrate.js";
import * as schema from "./schema/index.js";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  plantFundedAccount,
  plantTradingAccounts,
  plantUsers,
  resetDatabaseTables,
  setDatabaseRiskClock,
  type IsolatedTestDatabase,
} from "./test-utils/index.js";

/**
 * PV-ROLLING-MODEL-002 Phase 2, design 8.2 file 1 (S1 to S14): clean upgrade, catalog, ACL and
 * TypeScript parity of migration 0061 on one fresh database. The expected catalog below is the
 * transcription of the CREATE TABLE, ALTER TABLE, CREATE INDEX and CREATE TRIGGER statements of
 * design sections 3 and 4 in compact form, not a copy of the migration file:
 *   columns:     table|column|data_type|N(ot null)/Y|D(efault)/-|precision,scale (numeric only)
 *   constraints: table|name|kind (p, u, c) or table|name|f|columns>referenced(columns)
 *   triggers:    name|table|function
 */

const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));
const T0 = new Date("2026-11-02T00:00:00.000Z");

const EXPECTED_COLUMNS = [
  "account_lifecycles|id|uuid|N|-|,",
  "account_lifecycles|scope|text|N|-|,",
  "account_lifecycles|challenge_id|uuid|Y|-|,",
  "account_lifecycles|funded_account_id|uuid|Y|-|,",
  "account_lifecycles|state|text|N|-|,",
  "account_lifecycles|activated_at|timestamp with time zone|Y|-|,",
  "account_lifecycles|last_qualifying_activity_at|timestamp with time zone|Y|-|,",
  "account_lifecycles|last_qualifying_activity_event_id|uuid|Y|-|,",
  "account_lifecycles|inactivity_deadline_at|timestamp with time zone|Y|-|,",
  "account_lifecycles|completed_at|timestamp with time zone|Y|-|,",
  "account_lifecycles|terminal_effective_at|timestamp with time zone|Y|-|,",
  "account_lifecycles|terminal_recorded_at|timestamp with time zone|Y|-|,",
  "account_lifecycles|terminal_reasons|ARRAY|Y|-|,",
  "account_lifecycles|created_at|timestamp with time zone|N|D|,",
  "account_lifecycles|updated_at|timestamp with time zone|N|D|,",
  "account_lifecycles|version|bigint|N|D|,",
  "account_lifecycle_accounts|trading_account_id|uuid|N|-|,",
  "account_lifecycle_accounts|lifecycle_id|uuid|N|-|,",
  "account_lifecycle_accounts|ordinal|integer|N|-|,",
  "account_lifecycle_accounts|mapped_at|timestamp with time zone|N|D|,",
  "account_lifecycle_holds|id|uuid|N|-|,",
  "account_lifecycle_holds|lifecycle_id|uuid|N|-|,",
  "account_lifecycle_holds|reason|text|N|-|,",
  "account_lifecycle_holds|source_operation_key|text|N|-|,",
  "account_lifecycle_holds|status|text|N|D|,",
  "account_lifecycle_holds|created_at|timestamp with time zone|N|D|,",
  "account_lifecycle_holds|released_at|timestamp with time zone|Y|-|,",
  "account_lifecycle_holds|release_actor_type|text|Y|-|,",
  "account_lifecycle_holds|released_by_admin_id|uuid|Y|-|,",
  "account_lifecycle_holds|release_operation_id|uuid|Y|-|,",
  "account_lifecycle_holds|release_audit_event_id|uuid|Y|-|,",
  "account_lifecycle_holds|version|bigint|N|D|,",
  "account_activity_events|id|uuid|N|-|,",
  "account_activity_events|lifecycle_id|uuid|N|-|,",
  "account_activity_events|trading_account_id|uuid|N|-|,",
  "account_activity_events|source_type|text|N|-|,",
  "account_activity_events|source_id|uuid|N|-|,",
  "account_activity_events|event_kind|text|N|-|,",
  "account_activity_events|actor_class|text|N|-|,",
  "account_activity_events|reason_code|text|N|-|,",
  "account_activity_events|source_version|bigint|N|-|,",
  "account_activity_events|effective_at|timestamp with time zone|N|D|,",
  "account_liquidation_intents|id|uuid|N|-|,",
  "account_liquidation_intents|lifecycle_id|uuid|N|-|,",
  "account_liquidation_intents|trading_account_id|uuid|N|-|,",
  "account_liquidation_intents|cause|text|N|-|,",
  "account_liquidation_intents|source_generation_key|text|N|-|,",
  "account_liquidation_intents|required_at|timestamp with time zone|N|-|,",
  "account_liquidation_intents|state|text|N|D|,",
  "account_liquidation_intents|available_at|timestamp with time zone|N|-|,",
  "account_liquidation_intents|lease_owner|text|Y|-|,",
  "account_liquidation_intents|lease_token|uuid|Y|-|,",
  "account_liquidation_intents|lease_until|timestamp with time zone|Y|-|,",
  "account_liquidation_intents|attempts|integer|N|D|,",
  "account_liquidation_intents|last_error_code|text|Y|-|,",
  "account_liquidation_intents|completion_proof|jsonb|Y|-|,",
  "account_liquidation_intents|completion_proof_sha256|text|Y|-|,",
  "account_liquidation_intents|reconciled_at|timestamp with time zone|Y|-|,",
  "account_liquidation_intents|created_at|timestamp with time zone|N|D|,",
  "account_liquidation_intents|updated_at|timestamp with time zone|N|D|,",
  "account_liquidation_intents|version|bigint|N|D|,",
  "account_liquidation_attempts|id|uuid|N|-|,",
  "account_liquidation_attempts|intent_id|uuid|N|-|,",
  "account_liquidation_attempts|position_id|uuid|N|-|,",
  "account_liquidation_attempts|position_version|bigint|N|-|,",
  "account_liquidation_attempts|requested_volume|numeric|N|-|24,8",
  "account_liquidation_attempts|close_command_id|text|N|-|,",
  "account_liquidation_attempts|outcome|text|N|D|,",
  "account_liquidation_attempts|trade_execution_id|uuid|Y|-|,",
  "account_liquidation_attempts|executed_volume|numeric|Y|-|24,8",
  "account_liquidation_attempts|error_code|text|Y|-|,",
  "account_liquidation_attempts|evidence|jsonb|Y|-|,",
  "account_liquidation_attempts|created_at|timestamp with time zone|N|D|,",
  "account_liquidation_attempts|resolved_at|timestamp with time zone|Y|-|,",
  "evaluation_qualifications|id|uuid|N|-|,",
  "evaluation_qualifications|challenge_phase_attempt_id|uuid|N|-|,",
  "evaluation_qualifications|lifecycle_id|uuid|N|-|,",
  "evaluation_qualifications|trading_account_id|uuid|N|-|,",
  "evaluation_qualifications|model_rule_version_id|uuid|N|-|,",
  "evaluation_qualifications|rule_snapshot_version|integer|N|-|,",
  "evaluation_qualifications|account_version|bigint|N|-|,",
  "evaluation_qualifications|balance_version|bigint|N|-|,",
  "evaluation_qualifications|baseline_balance|numeric|N|-|24,8",
  "evaluation_qualifications|profit_target_pct|numeric|N|-|12,8",
  "evaluation_qualifications|target_balance|numeric|N|-|24,8",
  "evaluation_qualifications|realized_balance|numeric|N|-|24,8",
  "evaluation_qualifications|equity|numeric|N|-|24,8",
  "evaluation_qualifications|net_realized_profit|numeric|N|-|24,8",
  "evaluation_qualifications|highest_profitable_day_profit|numeric|N|-|24,8",
  "evaluation_qualifications|consistency_limit_pct|numeric|N|-|12,8",
  "evaluation_qualifications|daily_risk_state_id|uuid|N|-|,",
  "evaluation_qualifications|daily_reference|numeric|N|-|24,8",
  "evaluation_qualifications|daily_loss_pct|numeric|N|-|12,8",
  "evaluation_qualifications|daily_floor|numeric|N|-|24,8",
  "evaluation_qualifications|highest_closed_balance|numeric|N|-|24,8",
  "evaluation_qualifications|max_loss_pct|numeric|N|-|12,8",
  "evaluation_qualifications|maximum_floor|numeric|N|-|24,8",
  "evaluation_qualifications|execution_watermark_execution_id|uuid|N|-|,",
  "evaluation_qualifications|execution_watermark_at|timestamp with time zone|N|-|,",
  "evaluation_qualifications|provenance|jsonb|N|-|,",
  "evaluation_qualifications|provenance_sha256|text|N|-|,",
  "evaluation_qualifications|qualified_at|timestamp with time zone|N|D|,",
  "evaluation_qualification_reconciliations|id|uuid|N|-|,",
  "evaluation_qualification_reconciliations|qualification_id|uuid|N|-|,",
  "evaluation_qualification_reconciliations|sequence|integer|N|-|,",
  "evaluation_qualification_reconciliations|status|text|N|-|,",
  "evaluation_qualification_reconciliations|liquidation_intent_id|uuid|N|-|,",
  "evaluation_qualification_reconciliations|reason_code|text|Y|-|,",
  "evaluation_qualification_reconciliations|pre_liquidation_balance|numeric|Y|-|24,8",
  "evaluation_qualification_reconciliations|post_liquidation_balance|numeric|Y|-|24,8",
  "evaluation_qualification_reconciliations|attribution_evidence|jsonb|Y|-|,",
  "evaluation_qualification_reconciliations|recorded_at|timestamp with time zone|N|D|,",
  "payout_settlement_evidence|id|uuid|N|-|,",
  "payout_settlement_evidence|payout_request_id|uuid|N|-|,",
  "payout_settlement_evidence|funded_account_id|uuid|N|-|,",
  "payout_settlement_evidence|lifecycle_id|uuid|N|-|,",
  "payout_settlement_evidence|settlement_mode|text|N|-|,",
  "payout_settlement_evidence|original_principal|numeric|N|-|24,8",
  "payout_settlement_evidence|balance_at_approval|numeric|N|-|24,8",
  "payout_settlement_evidence|eligible_gross_amount|numeric|N|-|24,8",
  "payout_settlement_evidence|gross_amount|numeric|N|-|24,8",
  "payout_settlement_evidence|trader_net_amount|numeric|N|-|24,8",
  "payout_settlement_evidence|firm_share_amount|numeric|N|-|24,8",
  "payout_settlement_evidence|trader_split_pct|numeric|N|-|12,8",
  "payout_settlement_evidence|paid_count_before|integer|N|-|,",
  "payout_settlement_evidence|request_policy_version|text|N|-|,",
  "payout_settlement_evidence|approval_policy_version|text|N|-|,",
  "payout_settlement_evidence|reserved_gross_amount|numeric|N|-|24,8",
  "payout_settlement_evidence|recorded_at|timestamp with time zone|N|D|,",
  "payout_proceed_authorizations|id|uuid|N|-|,",
  "payout_proceed_authorizations|payout_request_id|uuid|N|-|,",
  "payout_proceed_authorizations|hold_id|uuid|N|-|,",
  "payout_proceed_authorizations|lifecycle_id|uuid|N|-|,",
  "payout_proceed_authorizations|admin_identity_id|uuid|N|-|,",
  "payout_proceed_authorizations|idempotency_key|text|N|-|,",
  "payout_proceed_authorizations|request_fingerprint|text|N|-|,",
  "payout_proceed_authorizations|expected_payout_version|bigint|N|-|,",
  "payout_proceed_authorizations|expected_lifecycle_version|bigint|N|-|,",
  "payout_proceed_authorizations|payout_status_at_authorization|text|N|-|,",
  "payout_proceed_authorizations|audit_event_id|uuid|N|-|,",
  "payout_proceed_authorizations|resulting_permissions|jsonb|N|-|,",
  "payout_proceed_authorizations|authorized_at|timestamp with time zone|N|D|,",
  "account_lifecycle_adoptions|trading_account_id|uuid|N|-|,",
  "account_lifecycle_adoptions|lifecycle_id|uuid|Y|-|,",
  "account_lifecycle_adoptions|subscription_id|uuid|Y|-|,",
  "account_lifecycle_adoptions|policy_version|text|N|-|,",
  "account_lifecycle_adoptions|previous_account_status|text|N|-|,",
  "account_lifecycle_adoptions|derived_activated_at|timestamp with time zone|Y|-|,",
  "account_lifecycle_adoptions|derived_last_qualifying_activity_at|timestamp with time zone|Y|-|,",
  "account_lifecycle_adoptions|disposition|text|N|-|,",
  "account_lifecycle_adoptions|reason|text|Y|-|,",
  "account_lifecycle_adoptions|evidence|jsonb|N|-|,",
  "account_lifecycle_adoptions|evidence_sha256|text|N|-|,",
  "account_lifecycle_adoptions|adopted_at|timestamp with time zone|N|D|,",
];
const EXPECTED_CONSTRAINTS = [
  "account_lifecycles|account_lifecycles_pkey|p",
  "account_lifecycles|account_lifecycles_challenge_unique|u",
  "account_lifecycles|account_lifecycles_funded_account_unique|u",
  "account_lifecycles|account_lifecycles_scope_check|c",
  "account_lifecycles|account_lifecycles_target_check|c",
  "account_lifecycles|account_lifecycles_state_check|c",
  "account_lifecycles|account_lifecycles_deadline_check|c",
  "account_lifecycles|account_lifecycles_activity_check|c",
  "account_lifecycles|account_lifecycles_completed_check|c",
  "account_lifecycles|account_lifecycles_terminal_check|c",
  "account_lifecycles|account_lifecycles_terminal_reasons_check|c",
  "account_lifecycles|account_lifecycles_version_check|c",
  "account_lifecycle_accounts|account_lifecycle_accounts_pkey|p",
  "account_lifecycle_accounts|account_lifecycle_accounts_lifecycle_ordinal_unique|u",
  "account_lifecycle_accounts|account_lifecycle_accounts_account_lifecycle_unique|u",
  "account_lifecycle_accounts|account_lifecycle_accounts_ordinal_check|c",
  "account_lifecycle_holds|account_lifecycle_holds_pkey|p",
  "account_lifecycle_holds|account_lifecycle_holds_reason_check|c",
  "account_lifecycle_holds|account_lifecycle_holds_status_check|c",
  "account_lifecycle_holds|account_lifecycle_holds_source_key_check|c",
  "account_lifecycle_holds|account_lifecycle_holds_release_actor_check|c",
  "account_lifecycle_holds|account_lifecycle_holds_release_check|c",
  "account_lifecycle_holds|account_lifecycle_holds_version_check|c",
  "account_activity_events|account_activity_events_pkey|p",
  "account_activity_events|account_activity_events_source_unique|u",
  "account_activity_events|account_activity_events_source_type_check|c",
  "account_activity_events|account_activity_events_event_kind_check|c",
  "account_activity_events|account_activity_events_actor_class_check|c",
  "account_activity_events|account_activity_events_kind_source_check|c",
  "account_activity_events|account_activity_events_reason_code_check|c",
  "account_activity_events|account_activity_events_source_version_check|c",
  "account_liquidation_intents|account_liquidation_intents_pkey|p",
  "account_liquidation_intents|account_liquidation_intents_source_unique|u",
  "account_liquidation_intents|account_liquidation_intents_cause_check|c",
  "account_liquidation_intents|account_liquidation_intents_state_check|c",
  "account_liquidation_intents|account_liquidation_intents_source_key_check|c",
  "account_liquidation_intents|account_liquidation_intents_required_check|c",
  "account_liquidation_intents|account_liquidation_intents_lease_check|c",
  "account_liquidation_intents|account_liquidation_intents_lease_owner_check|c",
  "account_liquidation_intents|account_liquidation_intents_lease_state_check|c",
  "account_liquidation_intents|account_liquidation_intents_attempts_check|c",
  "account_liquidation_intents|account_liquidation_intents_error_code_check|c",
  "account_liquidation_intents|account_liquidation_intents_completion_check|c",
  "account_liquidation_intents|account_liquidation_intents_version_check|c",
  "account_liquidation_attempts|account_liquidation_attempts_pkey|p",
  "account_liquidation_attempts|account_liquidation_attempts_position_unique|u",
  "account_liquidation_attempts|account_liquidation_attempts_command_unique|u",
  "account_liquidation_attempts|account_liquidation_attempts_position_version_check|c",
  "account_liquidation_attempts|account_liquidation_attempts_volume_check|c",
  "account_liquidation_attempts|account_liquidation_attempts_command_check|c",
  "account_liquidation_attempts|account_liquidation_attempts_outcome_check|c",
  "account_liquidation_attempts|account_liquidation_attempts_error_code_check|c",
  "account_liquidation_attempts|account_liquidation_attempts_evidence_check|c",
  "account_liquidation_attempts|account_liquidation_attempts_resolution_check|c",
  "evaluation_qualifications|evaluation_qualifications_pkey|p",
  "evaluation_qualifications|evaluation_qualifications_attempt_unique|u",
  "evaluation_qualifications|evaluation_qualifications_versions_check|c",
  "evaluation_qualifications|evaluation_qualifications_finite_check|c",
  "evaluation_qualifications|evaluation_qualifications_target_check|c",
  "evaluation_qualifications|evaluation_qualifications_attained_check|c",
  "evaluation_qualifications|evaluation_qualifications_consistency_check|c",
  "evaluation_qualifications|evaluation_qualifications_risk_check|c",
  "evaluation_qualifications|evaluation_qualifications_watermark_check|c",
  "evaluation_qualifications|evaluation_qualifications_provenance_check|c",
  "evaluation_qualification_reconciliations|evaluation_qualification_reconciliations_pkey|p",
  "evaluation_qualification_reconciliations|evaluation_qualification_reconciliations_sequence_unique|u",
  "evaluation_qualification_reconciliations|evaluation_qualification_reconciliations_sequence_check|c",
  "evaluation_qualification_reconciliations|evaluation_qualification_reconciliations_status_check|c",
  "evaluation_qualification_reconciliations|evaluation_qualification_reconciliations_reason_check|c",
  "evaluation_qualification_reconciliations|evaluation_qualification_reconciliations_finite_check|c",
  "evaluation_qualification_reconciliations|evaluation_qualification_reconciliations_shape_check|c",
  "payout_settlement_evidence|payout_settlement_evidence_pkey|p",
  "payout_settlement_evidence|payout_settlement_evidence_payout_unique|u",
  "payout_settlement_evidence|payout_settlement_evidence_mode_check|c",
  "payout_settlement_evidence|payout_settlement_evidence_finite_check|c",
  "payout_settlement_evidence|payout_settlement_evidence_amounts_check|c",
  "payout_settlement_evidence|payout_settlement_evidence_mode_amount_check|c",
  "payout_settlement_evidence|payout_settlement_evidence_first_five_check|c",
  "payout_settlement_evidence|payout_settlement_evidence_count_check|c",
  "payout_settlement_evidence|payout_settlement_evidence_policy_check|c",
  "payout_proceed_authorizations|payout_proceed_authorizations_pkey|p",
  "payout_proceed_authorizations|payout_proceed_authorizations_hold_unique|u",
  "payout_proceed_authorizations|payout_proceed_authorizations_idempotency_unique|u",
  "payout_proceed_authorizations|payout_proceed_authorizations_key_check|c",
  "payout_proceed_authorizations|payout_proceed_authorizations_fingerprint_check|c",
  "payout_proceed_authorizations|payout_proceed_authorizations_versions_check|c",
  "payout_proceed_authorizations|payout_proceed_authorizations_status_check|c",
  "payout_proceed_authorizations|payout_proceed_authorizations_permissions_check|c",
  "account_lifecycle_adoptions|account_lifecycle_adoptions_pkey|p",
  "account_lifecycle_adoptions|account_lifecycle_adoptions_policy_check|c",
  "account_lifecycle_adoptions|account_lifecycle_adoptions_status_check|c",
  "account_lifecycle_adoptions|account_lifecycle_adoptions_disposition_check|c",
  "account_lifecycle_adoptions|account_lifecycle_adoptions_evidence_check|c",
  "account_lifecycle_adoptions|account_lifecycle_adoptions_outcome_check|c",
  "account_lifecycle_adoptions|account_lifecycle_adoptions_activity_check|c",
  "account_lifecycles|account_lifecycles_challenge_id_fk|f|challenge_id>challenges(id)",
  "account_lifecycles|account_lifecycles_funded_account_id_fk|f|funded_account_id>funded_accounts(id)",
  "account_lifecycles|account_lifecycles_last_activity_event_id_fk|f|last_qualifying_activity_event_id>account_activity_events(id)",
  "account_lifecycle_accounts|account_lifecycle_accounts_trading_account_id_fk|f|trading_account_id>trading_accounts(id)",
  "account_lifecycle_accounts|account_lifecycle_accounts_lifecycle_id_fk|f|lifecycle_id>account_lifecycles(id)",
  "account_lifecycle_holds|account_lifecycle_holds_lifecycle_id_fk|f|lifecycle_id>account_lifecycles(id)",
  "account_lifecycle_holds|account_lifecycle_holds_released_by_admin_id_fk|f|released_by_admin_id>admin_identities(id)",
  "account_activity_events|account_activity_events_account_lifecycle_fk|f|trading_account_id,lifecycle_id>account_lifecycle_accounts(trading_account_id,lifecycle_id)",
  "account_liquidation_intents|account_liquidation_intents_account_lifecycle_fk|f|trading_account_id,lifecycle_id>account_lifecycle_accounts(trading_account_id,lifecycle_id)",
  "account_liquidation_attempts|account_liquidation_attempts_intent_id_fk|f|intent_id>account_liquidation_intents(id)",
  "account_liquidation_attempts|account_liquidation_attempts_position_id_fk|f|position_id>positions(id)",
  "account_liquidation_attempts|account_liquidation_attempts_trade_execution_id_fk|f|trade_execution_id>trade_executions(id)",
  "evaluation_qualifications|evaluation_qualifications_attempt_id_fk|f|challenge_phase_attempt_id>challenge_phase_attempts(id)",
  "evaluation_qualifications|evaluation_qualifications_account_lifecycle_fk|f|trading_account_id,lifecycle_id>account_lifecycle_accounts(trading_account_id,lifecycle_id)",
  "evaluation_qualifications|evaluation_qualifications_rule_version_id_fk|f|model_rule_version_id>challenge_model_rule_versions(id)",
  "evaluation_qualifications|evaluation_qualifications_daily_risk_state_id_fk|f|daily_risk_state_id>daily_risk_states(id)",
  "evaluation_qualifications|evaluation_qualifications_watermark_execution_id_fk|f|execution_watermark_execution_id>trade_executions(id)",
  "evaluation_qualification_reconciliations|evaluation_qualification_reconciliations_qualification_id_fk|f|qualification_id>evaluation_qualifications(id)",
  "evaluation_qualification_reconciliations|evaluation_qualification_reconciliations_intent_id_fk|f|liquidation_intent_id>account_liquidation_intents(id)",
  "payout_settlement_evidence|payout_settlement_evidence_payout_request_id_fk|f|payout_request_id>payout_requests(id)",
  "payout_settlement_evidence|payout_settlement_evidence_funded_account_id_fk|f|funded_account_id>funded_accounts(id)",
  "payout_settlement_evidence|payout_settlement_evidence_lifecycle_id_fk|f|lifecycle_id>account_lifecycles(id)",
  "payout_proceed_authorizations|payout_proceed_authorizations_payout_request_id_fk|f|payout_request_id>payout_requests(id)",
  "payout_proceed_authorizations|payout_proceed_authorizations_hold_id_fk|f|hold_id>account_lifecycle_holds(id)",
  "payout_proceed_authorizations|payout_proceed_authorizations_lifecycle_id_fk|f|lifecycle_id>account_lifecycles(id)",
  "payout_proceed_authorizations|payout_proceed_authorizations_admin_identity_id_fk|f|admin_identity_id>admin_identities(id)",
  "account_lifecycle_adoptions|account_lifecycle_adoptions_trading_account_id_fk|f|trading_account_id>trading_accounts(id)",
  "account_lifecycle_adoptions|account_lifecycle_adoptions_lifecycle_id_fk|f|lifecycle_id>account_lifecycles(id)",
  "account_lifecycle_adoptions|account_lifecycle_adoptions_subscription_id_fk|f|subscription_id>weekly_subscriptions(id)",
];
const EXPECTED_INDEXES = [
  'CREATE INDEX "account_lifecycles_inactivity_due_idx" ON "account_lifecycles" USING btree ("inactivity_deadline_at", "id") WHERE "state" = \'OPEN\'',
  'CREATE UNIQUE INDEX "account_lifecycle_holds_active_unique" ON "account_lifecycle_holds" USING btree ("lifecycle_id", "reason", "source_operation_key") WHERE "status" = \'ACTIVE\'',
  'CREATE INDEX "account_activity_events_lifecycle_effective_idx" ON "account_activity_events" USING btree ("lifecycle_id", "effective_at" DESC, "id" DESC)',
  'CREATE INDEX "account_liquidation_intents_recoverable_idx" ON "account_liquidation_intents" USING btree ("available_at", "id") WHERE "state" <> \'RECONCILED\'',
  'CREATE INDEX "account_liquidation_intents_open_account_idx" ON "account_liquidation_intents" USING btree ("trading_account_id") WHERE "state" <> \'RECONCILED\'',
  'CREATE UNIQUE INDEX "account_liquidation_attempts_execution_unique" ON "account_liquidation_attempts" USING btree ("trade_execution_id") WHERE "trade_execution_id" IS NOT NULL',
  'CREATE INDEX "evaluation_qualifications_lifecycle_idx" ON "evaluation_qualifications" USING btree ("lifecycle_id", "qualified_at" DESC, "id" DESC)',
  'CREATE INDEX "payout_proceed_authorizations_payout_idx" ON "payout_proceed_authorizations" USING btree ("payout_request_id")',
];
const EXPECTED_TRIGGERS = [
  "account_lifecycles_insert_guard|account_lifecycles|guard_account_lifecycle_insert",
  "account_lifecycles_guard|account_lifecycles|guard_account_lifecycle",
  "account_lifecycle_accounts_insert_guard|account_lifecycle_accounts|guard_account_lifecycle_account",
  "account_lifecycle_accounts_immutable|account_lifecycle_accounts|guard_append_only_audit",
  "account_lifecycle_holds_insert_guard|account_lifecycle_holds|guard_account_lifecycle_hold_insert",
  "account_lifecycle_holds_guard|account_lifecycle_holds|guard_account_lifecycle_hold",
  "account_activity_events_insert_guard|account_activity_events|guard_account_activity_event",
  "account_activity_events_immutable|account_activity_events|guard_append_only_audit",
  "account_liquidation_intents_insert_guard|account_liquidation_intents|guard_account_liquidation_intent_insert",
  "account_liquidation_intents_guard|account_liquidation_intents|guard_account_liquidation_intent",
  "account_liquidation_attempts_insert_guard|account_liquidation_attempts|guard_account_liquidation_attempt_insert",
  "account_liquidation_attempts_guard|account_liquidation_attempts|guard_account_liquidation_attempt",
  "evaluation_qualifications_insert_guard|evaluation_qualifications|guard_evaluation_qualification_insert",
  "evaluation_qualifications_immutable|evaluation_qualifications|guard_append_only_audit",
  "evaluation_qualifications_initial_status|evaluation_qualifications|guard_evaluation_qualification_initial_status",
  "evaluation_qualification_reconciliations_insert_guard|evaluation_qualification_reconciliations|guard_evaluation_qualification_reconciliation_insert",
  "evaluation_qualification_reconciliations_immutable|evaluation_qualification_reconciliations|guard_append_only_audit",
  "payout_settlement_evidence_insert_guard|payout_settlement_evidence|guard_payout_settlement_evidence_insert",
  "payout_settlement_evidence_immutable|payout_settlement_evidence|guard_append_only_audit",
  "payout_proceed_authorizations_insert_guard|payout_proceed_authorizations|guard_payout_proceed_authorization_insert",
  "payout_proceed_authorizations_immutable|payout_proceed_authorizations|guard_append_only_audit",
  "account_lifecycle_adoptions_insert_guard|account_lifecycle_adoptions|guard_account_lifecycle_adoption_insert",
  "account_lifecycle_adoptions_immutable|account_lifecycle_adoptions|guard_append_only_audit",
];
const EXPECTED_FUNCTIONS = [
  "guard_account_lifecycle_insert",
  "guard_account_lifecycle",
  "guard_account_lifecycle_account",
  "guard_account_lifecycle_hold_insert",
  "guard_account_lifecycle_hold",
  "guard_account_activity_event",
  "guard_account_liquidation_intent_insert",
  "guard_account_liquidation_intent",
  "guard_account_liquidation_attempt_insert",
  "guard_account_liquidation_attempt",
  "guard_evaluation_qualification_insert",
  "guard_evaluation_qualification_initial_status",
  "guard_evaluation_qualification_reconciliation_insert",
  "guard_payout_settlement_evidence_insert",
  "guard_payout_proceed_authorization_insert",
  "guard_account_lifecycle_adoption_insert",
];

const TABLES = [
  "account_lifecycles",
  "account_lifecycle_accounts",
  "account_lifecycle_holds",
  "account_activity_events",
  "account_liquidation_intents",
  "account_liquidation_attempts",
  "evaluation_qualifications",
  "evaluation_qualification_reconciliations",
  "payout_settlement_evidence",
  "payout_proceed_authorizations",
  "account_lifecycle_adoptions",
] as const;
const INSERT_ONLY = [
  "account_lifecycle_accounts",
  "account_activity_events",
  "evaluation_qualifications",
  "evaluation_qualification_reconciliations",
  "payout_settlement_evidence",
  "payout_proceed_authorizations",
  "account_lifecycle_adoptions",
];
const GUARDED_UPDATE = [
  "account_lifecycles",
  "account_lifecycle_holds",
  "account_liquidation_intents",
  "account_liquidation_attempts",
];
const MIRRORS: Record<(typeof TABLES)[number], PgTable> = {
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
/** Vocabulary array, its table and the CHECK that quotes it (design 5.1 and 3). */
const VOCABULARIES: [string, (typeof TABLES)[number], string][] = [
  ["ACCOUNT_LIFECYCLE_SCOPES", "account_lifecycles", "account_lifecycles_scope_check"],
  ["ACCOUNT_LIFECYCLE_STATES", "account_lifecycles", "account_lifecycles_state_check"],
  [
    "ACCOUNT_LIFECYCLE_TERMINAL_REASONS",
    "account_lifecycles",
    "account_lifecycles_terminal_reasons_check",
  ],
  [
    "ACCOUNT_LIFECYCLE_HOLD_REASONS",
    "account_lifecycle_holds",
    "account_lifecycle_holds_reason_check",
  ],
  [
    "ACCOUNT_LIFECYCLE_HOLD_STATUSES",
    "account_lifecycle_holds",
    "account_lifecycle_holds_status_check",
  ],
  [
    "ACCOUNT_LIFECYCLE_HOLD_RELEASE_ACTORS",
    "account_lifecycle_holds",
    "account_lifecycle_holds_release_actor_check",
  ],
  [
    "ACCOUNT_ACTIVITY_SOURCE_TYPES",
    "account_activity_events",
    "account_activity_events_source_type_check",
  ],
  [
    "ACCOUNT_ACTIVITY_EVENT_KINDS",
    "account_activity_events",
    "account_activity_events_event_kind_check",
  ],
  [
    "ACCOUNT_ACTIVITY_ACTOR_CLASSES",
    "account_activity_events",
    "account_activity_events_actor_class_check",
  ],
  [
    "ACCOUNT_LIQUIDATION_CAUSES",
    "account_liquidation_intents",
    "account_liquidation_intents_cause_check",
  ],
  [
    "ACCOUNT_LIQUIDATION_INTENT_STATES",
    "account_liquidation_intents",
    "account_liquidation_intents_state_check",
  ],
  [
    "ACCOUNT_LIQUIDATION_ATTEMPT_OUTCOMES",
    "account_liquidation_attempts",
    "account_liquidation_attempts_outcome_check",
  ],
  [
    "EVALUATION_QUALIFICATION_STATUSES",
    "evaluation_qualification_reconciliations",
    "evaluation_qualification_reconciliations_status_check",
  ],
  [
    "PAYOUT_SETTLEMENT_MODES",
    "payout_settlement_evidence",
    "payout_settlement_evidence_mode_check",
  ],
  [
    "PAYOUT_PROCEED_PAYOUT_STATUSES",
    "payout_proceed_authorizations",
    "payout_proceed_authorizations_status_check",
  ],
  [
    "ACCOUNT_LIFECYCLE_ADOPTION_DISPOSITIONS",
    "account_lifecycle_adoptions",
    "account_lifecycle_adoptions_disposition_check",
  ],
];

let db: IsolatedTestDatabase;
type Row = Record<string, unknown>;
const q = (text: string, params: readonly unknown[] = []) => db.client.query<Row>(text, params);
const sorted = (values: readonly string[]): string[] => [...values].sort();

beforeAll(async () => {
  db = await createIsolatedTestDatabase({
    authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
    migrationsFolder,
  });
}, 60_000);
afterAll(async () => {
  if (db) {
    await db.close();
    await db.destroy();
  }
});

const rowCounts = async (): Promise<Record<string, number>> => {
  const counts: Record<string, number> = {};
  for (const table of TABLES) {
    counts[table] = Number((await q(`SELECT count(*)::int AS n FROM ${table}`)).rows[0]?.["n"]);
  }
  return counts;
};

/** Constraints of the new tables in the compact expected format (NOT NULL entries excluded). */
async function liveConstraints(): Promise<Row[]> {
  return (
    await q(
      `SELECT c.conrelid::regclass::text AS tbl, c.conname, c.contype::text AS kind,
              c.confdeltype::text AS del, c.confupdtype::text AS upd, c.convalidated AS validated,
              (SELECT string_agg(a.attname, ',' ORDER BY k.ord)
                 FROM unnest(c.conkey) WITH ORDINALITY k(attnum, ord)
                 JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum) AS cols,
              c.confrelid::regclass::text AS reftbl,
              (SELECT string_agg(a.attname, ',' ORDER BY k.ord)
                 FROM unnest(c.confkey) WITH ORDINALITY k(attnum, ord)
                 JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.attnum) AS refcols
         FROM pg_constraint c
        WHERE c.conrelid = ANY(SELECT oid FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relname = ANY($1))
          AND c.contype IN ('c', 'u', 'f', 'p')`,
      [TABLES],
    )
  ).rows;
}
const compact = (c: Row): string =>
  c["kind"] === "f"
    ? `${String(c["tbl"])}|${String(c["conname"])}|f|${String(c["cols"])}>${String(c["reftbl"])}(${String(c["refcols"])})`
    : `${String(c["tbl"])}|${String(c["conname"])}|${String(c["kind"])}`;

describe("account lifecycle schema (migration 0061), clean upgrade", () => {
  it("S1 applies all 65 migrations on an empty database and creates the 11 tables", async () => {
    expect(
      Number(
        (await q("SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations")).rows[0]?.["n"],
      ),
    ).toBe(65);
    expect(
      Number(
        (
          await q(
            `SELECT count(*)::int AS n FROM information_schema.tables
              WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`,
          )
        ).rows[0]?.["n"],
      ),
    ).toBe(177);
    const present = await q(
      "SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND relname = ANY($1)",
      [TABLES],
    );
    expect(sorted(present.rows.map((row) => String(row["relname"])))).toEqual(sorted(TABLES));
  });

  it("S2 leaves every new table empty after the upgrade and after resetDatabaseTables", async () => {
    const empty = Object.fromEntries(TABLES.map((table) => [table, 0]));
    expect(await rowCounts()).toEqual(empty);
    await resetDatabaseTables(db);
    expect(await rowCounts()).toEqual(empty);
  });

  it("S3 matches the column catalog of design section 3 (154 columns)", async () => {
    const live = (
      await q(
        `SELECT table_name, column_name, data_type, is_nullable, column_default IS NOT NULL AS has_default,
                numeric_precision, numeric_scale
           FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = ANY($1)`,
        [TABLES],
      )
    ).rows.map(
      (c) =>
        `${String(c["table_name"])}|${String(c["column_name"])}|${String(c["data_type"])}|${
          c["is_nullable"] === "NO" ? "N" : "Y"
        }|${c["has_default"] === true ? "D" : "-"}|${
          c["data_type"] === "numeric"
            ? `${String(c["numeric_precision"])},${String(c["numeric_scale"])}`
            : ","
        }`,
    );
    expect(EXPECTED_COLUMNS).toHaveLength(154);
    expect(sorted(live)).toEqual(sorted(EXPECTED_COLUMNS));
  });

  it("S4 matches the constraint catalog (71 CHECK, 13 UNIQUE, 29 FK, 11 PK) with validated no-action FKs", async () => {
    const live = await liveConstraints();
    expect(sorted(live.map(compact))).toEqual(sorted(EXPECTED_CONSTRAINTS));
    const kinds = (kind: string) => live.filter((c) => c["kind"] === kind).length;
    expect([kinds("c"), kinds("u"), kinds("f"), kinds("p")]).toEqual([71, 13, 29, 11]);
    for (const fk of live.filter((c) => c["kind"] === "f")) {
      expect(fk["del"], `${String(fk["conname"])} ON DELETE`).toBe("a");
      expect(fk["upd"], `${String(fk["conname"])} ON UPDATE`).toBe("a");
      expect(fk["validated"], `${String(fk["conname"])} validated`).toBe(true);
    }
    const composite = live.filter((c) => c["kind"] === "f" && String(c["cols"]).includes(","));
    expect(composite.map(compact).sort()).toEqual([
      "account_activity_events|account_activity_events_account_lifecycle_fk|f|trading_account_id,lifecycle_id>account_lifecycle_accounts(trading_account_id,lifecycle_id)",
      "account_liquidation_intents|account_liquidation_intents_account_lifecycle_fk|f|trading_account_id,lifecycle_id>account_lifecycle_accounts(trading_account_id,lifecycle_id)",
      "evaluation_qualifications|evaluation_qualifications_account_lifecycle_fk|f|trading_account_id,lifecycle_id>account_lifecycle_accounts(trading_account_id,lifecycle_id)",
    ]);
    expect(
      live.some(
        (c) =>
          c["conname"] === "account_lifecycles_last_activity_event_id_fk" &&
          c["reftbl"] === "account_activity_events",
      ),
    ).toBe(true);
  });

  it("S5 has exactly the 8 stand-alone indexes of design section 3, with predicates", async () => {
    const normalize = (text: string): string =>
      text
        .toLowerCase()
        .replaceAll("public.", "")
        .replace(/::[a-z ]+/g, "")
        .replace(/["();]/g, "")
        .replace(/\s+/g, "");
    const rows = (
      await q(
        `SELECT indexname, indexdef FROM pg_indexes
          WHERE schemaname = 'public' AND tablename = ANY($1)
            AND indexname NOT IN (SELECT conname FROM pg_constraint WHERE contype IN ('p', 'u'))`,
        [TABLES],
      )
    ).rows;
    expect(EXPECTED_INDEXES).toHaveLength(8);
    expect(sorted(rows.map((row) => normalize(String(row["indexdef"]))))).toEqual(
      sorted(EXPECTED_INDEXES.map(normalize)),
    );
  });

  it("S6 has exactly the 23 triggers of design 4.19 and no TRUNCATE trigger", async () => {
    const rows = (
      await q(
        `SELECT t.tgname, c.relname, p.proname, t.tgtype::int AS tgtype, t.tgdeferrable, t.tginitdeferred
           FROM pg_trigger t
           JOIN pg_class c ON c.oid = t.tgrelid
           JOIN pg_proc p ON p.oid = t.tgfoid
          WHERE NOT t.tgisinternal AND c.relnamespace = 'public'::regnamespace AND c.relname = ANY($1)`,
        [TABLES],
      )
    ).rows;
    expect(
      sorted(
        rows.map((r) => `${String(r["tgname"])}|${String(r["relname"])}|${String(r["proname"])}`),
      ),
    ).toEqual(sorted(EXPECTED_TRIGGERS));
    const immutable = rows.filter((r) => String(r["tgname"]).endsWith("_immutable"));
    expect(immutable).toHaveLength(7);
    expect(new Set(immutable.map((r) => r["proname"]))).toEqual(
      new Set(["guard_append_only_audit"]),
    );
    for (const row of rows) {
      expect(Number(row["tgtype"]) & 32, `${String(row["tgname"])} TRUNCATE bit`).toBe(0);
      const deferred = row["tgname"] === "evaluation_qualifications_initial_status";
      expect([row["tgdeferrable"], row["tginitdeferred"]], String(row["tgname"])).toEqual([
        deferred,
        deferred,
      ]);
    }
  });

  it("S7 has the 16 guard functions, invoker rights, a fixed search_path and no PUBLIC EXECUTE", async () => {
    expect(EXPECTED_FUNCTIONS).toHaveLength(16);
    const rows = (
      await q(
        `SELECT p.proname, p.prosecdef, p.proconfig, p.proacl IS NOT NULL AS has_acl,
                EXISTS (SELECT 1 FROM aclexplode(p.proacl) a
                         WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE') AS public_execute
           FROM pg_proc p
          WHERE p.pronamespace = 'public'::regnamespace AND p.proname = ANY($1)`,
        [EXPECTED_FUNCTIONS],
      )
    ).rows;
    expect(sorted(rows.map((r) => String(r["proname"])))).toEqual(sorted(EXPECTED_FUNCTIONS));
    for (const row of rows) {
      const name = String(row["proname"]);
      expect(row["prosecdef"], `${name} SECURITY DEFINER`).toBe(false);
      expect(row["proconfig"], `${name} search_path`).toContain("search_path=pg_catalog, public");
      expect(row["has_acl"], `${name} ACL present`).toBe(true);
      expect(row["public_execute"], `${name} PUBLIC EXECUTE`).toBe(false);
    }
  });

  it("S8 revokes PUBLIC update/delete/truncate on insert-only tables and delete/truncate on guarded tables", async () => {
    const granted = async (table: string, privilege: string): Promise<boolean> =>
      (
        await q(
          `SELECT EXISTS (SELECT 1 FROM pg_class c, aclexplode(c.relacl) a
                           WHERE c.oid = $1::regclass AND a.grantee = 0 AND a.privilege_type = $2) AS yes`,
          [table, privilege],
        )
      ).rows[0]?.["yes"] === true;
    for (const table of INSERT_ONLY) {
      for (const privilege of ["UPDATE", "DELETE", "TRUNCATE"]) {
        expect(await granted(table, privilege), `${table} PUBLIC ${privilege}`).toBe(false);
      }
    }
    for (const table of GUARDED_UPDATE) {
      for (const privilege of ["DELETE", "TRUNCATE"]) {
        expect(await granted(table, privilege), `${table} PUBLIC ${privilege}`).toBe(false);
      }
    }
    expect(INSERT_ONLY.length + GUARDED_UPDATE.length).toBe(TABLES.length);
  });

  it("S9 keeps every CHECK vocabulary equal to the database-schema and contracts arrays", async () => {
    expect(VOCABULARIES).toHaveLength(16);
    for (const [name, table, constraint] of VOCABULARIES) {
      const def = String(
        (
          await q(
            "SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = $1 AND conrelid = $2::regclass",
            [constraint, table],
          )
        ).rows[0]?.["def"],
      );
      const live = [...def.matchAll(/'([A-Z_]+)'/g)].map((match) => String(match[1]));
      expect(live.length, `${name} values in ${constraint}`).toBeGreaterThan(0);
      expect((schema as Record<string, unknown>)[name], `${name} (database schema)`).toEqual(live);
      expect((contracts as Record<string, unknown>)[name], `${name} (contracts)`).toEqual(live);
    }
  });

  it("S10 mirrors the catalog in the 11 Drizzle tables (columns, types, nullability, defaults, names, FKs)", async () => {
    const constraints = await liveConstraints();
    const liveNames = new Set(
      constraints.map((c) => `${String(c["tbl"])}|${String(c["conname"])}`),
    );
    const liveForeignKeys = new Set(
      constraints
        .filter((c) => c["kind"] === "f")
        .map(compact)
        .map((c) => c.replace(/^([^|]+)\|[^|]+\|f\|/, "$1|")),
    );
    const liveIndexes = new Set(
      (
        await q(
          "SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename = ANY($1)",
          [TABLES],
        )
      ).rows.map((row) => String(row["indexname"])),
    );
    for (const table of TABLES) {
      const config = getTableConfig(MIRRORS[table]);
      expect(config.name).toBe(table);
      const catalog = (
        await q(
          `SELECT a.attname, format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull, a.atthasdef
             FROM pg_attribute a WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped`,
          [table],
        )
      ).rows;
      const expected = Object.fromEntries(
        catalog.map((a) => [
          String(a["attname"]),
          `${String(a["type"]).replaceAll(" ", "")}|${String(a["attnotnull"])}|${String(a["atthasdef"])}`,
        ]),
      );
      const mirrored = Object.fromEntries(
        config.columns.map((c) => [
          c.name,
          `${c.getSQLType().replaceAll(" ", "")}|${String(c.notNull)}|${String(c.hasDefault)}`,
        ]),
      );
      expect(mirrored, `${table} columns`).toEqual(expected);
      for (const unique of config.uniqueConstraints) {
        expect(
          liveNames.has(`${table}|${String(unique.name)}`),
          `${table} unique ${String(unique.name)}`,
        ).toBe(true);
      }
      for (const index of config.indexes) {
        expect(
          liveIndexes.has(String(index.config.name)),
          `${table} index ${String(index.config.name)}`,
        ).toBe(true);
      }
      for (const check of config.checks) {
        expect(liveNames.has(`${table}|${check.name}`), `${table} check ${check.name}`).toBe(true);
      }
      for (const foreignKey of config.foreignKeys) {
        const ref = foreignKey.reference();
        const shape = `${table}|${ref.columns.map((c) => c.name).join(",")}>${getTableName(ref.foreignTable)}(${ref.foreignColumns.map((c) => c.name).join(",")})`;
        expect(liveForeignKeys.has(shape), `${table} foreign key ${shape}`).toBe(true);
      }
    }
  });

  it("S11 stores no expiry mirror in any new table", async () => {
    const hits = await q(
      `SELECT table_name, column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = ANY($1)
          AND column_name ~ 'paid_through|expires?_at|expiry|unpaid_deadline|valid_until'`,
      [TABLES],
    );
    expect(hits.rows).toEqual([]);
  });

  it("S12 uses numeric(24,8) except five numeric(12,8) rates, and no timestamp without time zone", async () => {
    const numerics = (
      await q(
        `SELECT table_name || '.' || column_name AS col, numeric_precision || ',' || numeric_scale AS scale
           FROM information_schema.columns
          WHERE table_schema = 'public' AND table_name = ANY($1) AND data_type = 'numeric'`,
        [TABLES],
      )
    ).rows;
    expect(
      sorted(
        numerics
          .filter((r) => r["scale"] !== "24,8")
          .map((r) => `${String(r["col"])}=${String(r["scale"])}`),
      ),
    ).toEqual([
      "evaluation_qualifications.consistency_limit_pct=12,8",
      "evaluation_qualifications.daily_loss_pct=12,8",
      "evaluation_qualifications.max_loss_pct=12,8",
      "evaluation_qualifications.profit_target_pct=12,8",
      "payout_settlement_evidence.trader_split_pct=12,8",
    ]);
    const naive = await q(
      `SELECT table_name, column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = ANY($1) AND data_type = 'timestamp without time zone'`,
      [TABLES],
    );
    expect(naive.rows).toEqual([]);
  });

  it("S13 replaying applyMigrations is a no-op", async () => {
    const history = async () =>
      (await q("SELECT id, hash, created_at FROM drizzle.__drizzle_migrations ORDER BY id")).rows;
    const before = await history();
    expect(before).toHaveLength(65);
    await applyMigrations({ database: db.client.db, migrationsFolder });
    expect(await history()).toEqual(before);
  });

  it("S14 keeps resetDatabaseTables working: the TRUNCATE CASCADE reaches the new tables", async () => {
    await setDatabaseRiskClock(db, T0);
    const userId = randomUUID();
    await plantUsers(db.client, [{ id: userId }], T0);
    const fundedId = await plantFundedAccount(db.client, { userId, size: "10000.00000000" }, T0);
    const challengeId = String(
      (
        await q("SELECT source_challenge_id::text AS id FROM funded_accounts WHERE id = $1", [
          fundedId,
        ])
      ).rows[0]?.["id"],
    );
    const phaseId = randomUUID();
    const accountId = randomUUID();
    await q(
      `INSERT INTO challenge_phases(id,challenge_id,phase_number,rule_snapshot,profit_target_pct,status,created_at)
       VALUES($1,$2,1,'{"version":1}'::jsonb,'8.00000000','ACTIVE',$3)`,
      [phaseId, challengeId, T0],
    );
    await plantTradingAccounts(db.client, [{ id: accountId, userId, purpose: "CHALLENGE" }], T0);
    await q(
      `INSERT INTO challenge_phase_attempts(id,challenge_phase_id,attempt_number,trading_account_id,
         public_account_id,base_public_number,status,created_at,version)
       VALUES($1,$2,1,$3,$4,914,'ACTIVE',$5,0)`,
      [randomUUID(), phaseId, accountId, `PA-${randomUUID().slice(0, 12)}`, T0],
    );
    const lifecycleId = randomUUID();
    await q(
      `INSERT INTO account_lifecycles(id,scope,challenge_id,state,version)
       VALUES($1,'EVALUATION',$2,'PENDING_ACTIVATION',0)`,
      [lifecycleId, challengeId],
    );
    await q(
      "INSERT INTO account_lifecycle_accounts(trading_account_id,lifecycle_id,ordinal) VALUES($1,$2,1)",
      [accountId, lifecycleId],
    );
    await q(
      `UPDATE account_lifecycles SET state='OPEN', activated_at=$2,
         inactivity_deadline_at=$2::timestamptz + interval '240 hours', version = version + 1 WHERE id=$1`,
      [lifecycleId, T0],
    );
    await q(
      `INSERT INTO account_lifecycle_holds(id,lifecycle_id,reason,source_operation_key)
       VALUES(gen_random_uuid(),$1,'SUBSCRIPTION_EXPIRY','coverage-1')`,
      [lifecycleId],
    );
    const filled = await rowCounts();
    expect([
      filled["account_lifecycles"],
      filled["account_lifecycle_accounts"],
      filled["account_lifecycle_holds"],
    ]).toEqual([1, 1, 1]);
    await resetDatabaseTables(db);
    expect(await rowCounts()).toEqual(Object.fromEntries(TABLES.map((table) => [table, 0])));
  });
});
