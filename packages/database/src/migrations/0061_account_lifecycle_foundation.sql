-- PV-ROLLING-MODEL-002 Phase 2: account lifecycle foundation. Additive schema and database
-- guards for the single lifecycle authority (inactivity deadline, activity events, holds,
-- liquidation intents and attempts, evaluation qualification, payout settlement evidence,
-- payout Proceed authorization and the Phase 9 adoption record).
-- Forward-only and purely additive: eleven new tables, their constraints, indexes and guard
-- triggers. No existing table, row, constraint, trigger, function, index or historical
-- migration is changed. The tables are empty and inert until later phases write to them.
--
-- Database time is public.prop_venturas_risk_now(), never now(): trigger-owned instants are
-- sampled when the guarded INSERT or UPDATE executes, after the caller has taken its locks.
-- The deadline is 240 hours (exactly 864000 seconds). No subscription expiry is mirrored here.
--
-- Lock-order contract for writers: take the existing financial parents first, then the
-- account_lifecycles row FOR UPDATE, and only then insert or update children. The guards read
-- but never lock. Insert-only tables reuse guard_append_only_audit() (migration 0051); no
-- statement-level TRUNCATE trigger exists on any new table so that a full-table test reset can clear them.
CREATE TABLE "account_lifecycles" (
	"id" uuid PRIMARY KEY NOT NULL,
	"scope" text NOT NULL,
	"challenge_id" uuid,
	"funded_account_id" uuid,
	"state" text NOT NULL,
	"activated_at" timestamp with time zone,
	"last_qualifying_activity_at" timestamp with time zone,
	"last_qualifying_activity_event_id" uuid,
	"inactivity_deadline_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"terminal_effective_at" timestamp with time zone,
	"terminal_recorded_at" timestamp with time zone,
	"terminal_reasons" text[],
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"version" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "account_lifecycles_challenge_unique" UNIQUE("challenge_id"),
	CONSTRAINT "account_lifecycles_funded_account_unique" UNIQUE("funded_account_id"),
	CONSTRAINT "account_lifecycles_scope_check" CHECK ("scope" IN ('EVALUATION', 'FUNDED')),
	CONSTRAINT "account_lifecycles_target_check" CHECK (
		("scope" = 'EVALUATION' AND "challenge_id" IS NOT NULL AND "funded_account_id" IS NULL)
		OR ("scope" = 'FUNDED' AND "funded_account_id" IS NOT NULL AND "challenge_id" IS NULL)),
	CONSTRAINT "account_lifecycles_state_check" CHECK ("state" IN ('PENDING_ACTIVATION', 'OPEN', 'COMPLETED', 'PERMANENTLY_CLOSED')),
	CONSTRAINT "account_lifecycles_deadline_check" CHECK (
		("state" = 'PENDING_ACTIVATION' AND "activated_at" IS NULL AND "inactivity_deadline_at" IS NULL)
		OR ("state" <> 'PENDING_ACTIVATION' AND "activated_at" IS NOT NULL AND "inactivity_deadline_at" IS NOT NULL
			AND "inactivity_deadline_at" = COALESCE("last_qualifying_activity_at", "activated_at") + interval '240 hours')),
	CONSTRAINT "account_lifecycles_activity_check" CHECK (
		("last_qualifying_activity_at" IS NULL AND "last_qualifying_activity_event_id" IS NULL)
		OR ("last_qualifying_activity_at" IS NOT NULL AND "last_qualifying_activity_event_id" IS NOT NULL
			AND "activated_at" IS NOT NULL AND "last_qualifying_activity_at" > "activated_at")),
	CONSTRAINT "account_lifecycles_completed_check" CHECK (
		("state" = 'COMPLETED' AND "scope" = 'EVALUATION' AND "completed_at" IS NOT NULL AND "activated_at" IS NOT NULL
			AND "completed_at" >= "activated_at")
		OR ("state" <> 'COMPLETED' AND "completed_at" IS NULL)),
	CONSTRAINT "account_lifecycles_terminal_check" CHECK (
		("state" = 'PERMANENTLY_CLOSED' AND "terminal_effective_at" IS NOT NULL AND "terminal_recorded_at" IS NOT NULL
			AND "terminal_reasons" IS NOT NULL AND "activated_at" IS NOT NULL
			AND "terminal_effective_at" >= "activated_at" AND "terminal_effective_at" <= "terminal_recorded_at")
		OR ("state" <> 'PERMANENTLY_CLOSED' AND "terminal_effective_at" IS NULL AND "terminal_recorded_at" IS NULL
			AND "terminal_reasons" IS NULL)),
	CONSTRAINT "account_lifecycles_terminal_reasons_check" CHECK (
		"terminal_reasons" IS NULL
		OR (cardinality("terminal_reasons") BETWEEN 1 AND 3
			AND "terminal_reasons" <@ ARRAY['INACTIVITY', 'UNPAID_EXPIRY', 'RISK_BREACH']::text[])),
	CONSTRAINT "account_lifecycles_version_check" CHECK ("version" >= 0)
);
--> statement-breakpoint
CREATE TABLE "account_lifecycle_accounts" (
	"trading_account_id" uuid PRIMARY KEY NOT NULL,
	"lifecycle_id" uuid NOT NULL,
	"ordinal" integer NOT NULL,
	"mapped_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "account_lifecycle_accounts_lifecycle_ordinal_unique" UNIQUE("lifecycle_id", "ordinal"),
	CONSTRAINT "account_lifecycle_accounts_account_lifecycle_unique" UNIQUE("trading_account_id", "lifecycle_id"),
	CONSTRAINT "account_lifecycle_accounts_ordinal_check" CHECK ("ordinal" >= 1)
);
--> statement-breakpoint
CREATE TABLE "account_lifecycle_holds" (
	"id" uuid PRIMARY KEY NOT NULL,
	"lifecycle_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"source_operation_key" text NOT NULL,
	"status" text DEFAULT 'ACTIVE' NOT NULL,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"released_at" timestamp with time zone,
	"release_actor_type" text,
	"released_by_admin_id" uuid,
	"release_operation_id" uuid,
	"release_audit_event_id" uuid,
	"version" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "account_lifecycle_holds_reason_check" CHECK ("reason" IN ('SUBSCRIPTION_EXPIRY', 'EVALUATION_QUALIFICATION', 'PAYOUT_PROCEED_REQUIRED')),
	CONSTRAINT "account_lifecycle_holds_status_check" CHECK ("status" IN ('ACTIVE', 'RELEASED')),
	CONSTRAINT "account_lifecycle_holds_source_key_check" CHECK (length("source_operation_key") BETWEEN 1 AND 300),
	CONSTRAINT "account_lifecycle_holds_release_actor_check" CHECK ("release_actor_type" IS NULL OR "release_actor_type" IN ('ADMIN', 'SYSTEM')),
	CONSTRAINT "account_lifecycle_holds_release_check" CHECK (
		("status" = 'ACTIVE' AND "released_at" IS NULL AND "release_actor_type" IS NULL AND "released_by_admin_id" IS NULL
			AND "release_operation_id" IS NULL AND "release_audit_event_id" IS NULL)
		OR ("status" = 'RELEASED' AND "released_at" IS NOT NULL AND "released_at" >= "created_at"
			AND "release_operation_id" IS NOT NULL
			AND (("reason" = 'PAYOUT_PROCEED_REQUIRED' AND "release_actor_type" = 'ADMIN'
					AND "released_by_admin_id" IS NOT NULL AND "release_audit_event_id" IS NOT NULL)
				OR ("reason" <> 'PAYOUT_PROCEED_REQUIRED' AND "release_actor_type" = 'SYSTEM'
					AND "released_by_admin_id" IS NULL AND "release_audit_event_id" IS NULL)))),
	CONSTRAINT "account_lifecycle_holds_version_check" CHECK ("version" >= 0)
);
--> statement-breakpoint
CREATE TABLE "account_activity_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"lifecycle_id" uuid NOT NULL,
	"trading_account_id" uuid NOT NULL,
	"source_type" text NOT NULL,
	"source_id" uuid NOT NULL,
	"event_kind" text NOT NULL,
	"actor_class" text NOT NULL,
	"reason_code" text NOT NULL,
	"source_version" bigint NOT NULL,
	"effective_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "account_activity_events_source_unique" UNIQUE("trading_account_id", "source_type", "source_id", "event_kind"),
	CONSTRAINT "account_activity_events_source_type_check" CHECK ("source_type" IN ('ORDER', 'TRADE_EXECUTION')),
	CONSTRAINT "account_activity_events_event_kind_check" CHECK ("event_kind" IN ('ORDER_ACCEPTED', 'TRADE_OPENED', 'TRADE_CLOSED')),
	CONSTRAINT "account_activity_events_actor_class_check" CHECK ("actor_class" IN ('TRADER', 'TRADER_AUTOMATION')),
	CONSTRAINT "account_activity_events_kind_source_check" CHECK (("event_kind" = 'ORDER_ACCEPTED') = ("source_type" = 'ORDER')),
	CONSTRAINT "account_activity_events_reason_code_check" CHECK ("reason_code" ~ '^[A-Z][A-Z0-9_]{0,63}$'),
	CONSTRAINT "account_activity_events_source_version_check" CHECK ("source_version" >= 0)
);
--> statement-breakpoint
CREATE TABLE "account_liquidation_intents" (
	"id" uuid PRIMARY KEY NOT NULL,
	"lifecycle_id" uuid NOT NULL,
	"trading_account_id" uuid NOT NULL,
	"cause" text NOT NULL,
	"source_generation_key" text NOT NULL,
	"required_at" timestamp with time zone NOT NULL,
	"state" text DEFAULT 'REQUIRED' NOT NULL,
	"available_at" timestamp with time zone NOT NULL,
	"lease_owner" text,
	"lease_token" uuid,
	"lease_until" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error_code" text,
	"completion_proof" jsonb,
	"completion_proof_sha256" text,
	"reconciled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"version" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "account_liquidation_intents_source_unique" UNIQUE("lifecycle_id", "cause", "source_generation_key"),
	CONSTRAINT "account_liquidation_intents_cause_check" CHECK ("cause" IN ('SUBSCRIPTION_EXPIRY', 'EVALUATION_QUALIFICATION', 'ACCOUNT_TERMINATION')),
	CONSTRAINT "account_liquidation_intents_state_check" CHECK ("state" IN ('REQUIRED', 'CANCELLING', 'CLOSING', 'WAITING_EXECUTABLE_MARKET', 'RETRY_REQUIRED', 'RECONCILED')),
	CONSTRAINT "account_liquidation_intents_source_key_check" CHECK (length("source_generation_key") BETWEEN 1 AND 300),
	CONSTRAINT "account_liquidation_intents_required_check" CHECK ("required_at" <= "created_at"),
	CONSTRAINT "account_liquidation_intents_lease_check" CHECK (
		("lease_owner" IS NULL) = ("lease_token" IS NULL) AND ("lease_token" IS NULL) = ("lease_until" IS NULL)),
	CONSTRAINT "account_liquidation_intents_lease_owner_check" CHECK ("lease_owner" IS NULL OR length("lease_owner") BETWEEN 1 AND 200),
	CONSTRAINT "account_liquidation_intents_lease_state_check" CHECK (
		("state" IN ('CANCELLING', 'CLOSING') AND "lease_token" IS NOT NULL)
		OR ("state" NOT IN ('CANCELLING', 'CLOSING') AND "lease_token" IS NULL)),
	CONSTRAINT "account_liquidation_intents_attempts_check" CHECK ("attempts" >= 0),
	CONSTRAINT "account_liquidation_intents_error_code_check" CHECK ("last_error_code" IS NULL OR "last_error_code" ~ '^[A-Z][A-Z0-9_]{0,63}$'),
	CONSTRAINT "account_liquidation_intents_completion_check" CHECK (
		("state" = 'RECONCILED' AND "reconciled_at" IS NOT NULL AND "reconciled_at" >= "created_at"
			AND "completion_proof" IS NOT NULL AND "completion_proof_sha256" IS NOT NULL
			AND jsonb_typeof("completion_proof") = 'object'
			AND "completion_proof_sha256" = encode(sha256(convert_to("completion_proof"::text, 'UTF8')), 'hex'))
		OR ("state" <> 'RECONCILED' AND "reconciled_at" IS NULL AND "completion_proof" IS NULL
			AND "completion_proof_sha256" IS NULL)),
	CONSTRAINT "account_liquidation_intents_version_check" CHECK ("version" >= 0)
);
--> statement-breakpoint
CREATE TABLE "account_liquidation_attempts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"intent_id" uuid NOT NULL,
	"position_id" uuid NOT NULL,
	"position_version" bigint NOT NULL,
	"requested_volume" numeric(24, 8) NOT NULL,
	"close_command_id" text NOT NULL,
	"outcome" text DEFAULT 'PENDING' NOT NULL,
	"trade_execution_id" uuid,
	"executed_volume" numeric(24, 8),
	"error_code" text,
	"evidence" jsonb,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"resolved_at" timestamp with time zone,
	CONSTRAINT "account_liquidation_attempts_position_unique" UNIQUE("intent_id", "position_id", "position_version"),
	CONSTRAINT "account_liquidation_attempts_command_unique" UNIQUE("close_command_id"),
	CONSTRAINT "account_liquidation_attempts_position_version_check" CHECK ("position_version" >= 0),
	CONSTRAINT "account_liquidation_attempts_volume_check" CHECK ("requested_volume" > 0 AND "requested_volume" <> 'NaN'::numeric
		AND ("executed_volume" IS NULL OR "executed_volume" <> 'NaN'::numeric)),
	CONSTRAINT "account_liquidation_attempts_command_check" CHECK (length("close_command_id") BETWEEN 1 AND 200),
	CONSTRAINT "account_liquidation_attempts_outcome_check" CHECK ("outcome" IN ('PENDING', 'SETTLED', 'PARTIALLY_SETTLED', 'FAILED')),
	CONSTRAINT "account_liquidation_attempts_error_code_check" CHECK ("error_code" IS NULL OR "error_code" ~ '^[A-Z][A-Z0-9_]{0,63}$'),
	CONSTRAINT "account_liquidation_attempts_evidence_check" CHECK ("evidence" IS NULL OR jsonb_typeof("evidence") = 'object'),
	CONSTRAINT "account_liquidation_attempts_resolution_check" CHECK (
		("outcome" = 'PENDING' AND "trade_execution_id" IS NULL AND "executed_volume" IS NULL
			AND "error_code" IS NULL AND "resolved_at" IS NULL)
		OR ("outcome" = 'SETTLED' AND "trade_execution_id" IS NOT NULL AND "executed_volume" IS NOT NULL
			AND "executed_volume" = "requested_volume" AND "error_code" IS NULL
			AND "resolved_at" IS NOT NULL AND "resolved_at" >= "created_at")
		OR ("outcome" = 'PARTIALLY_SETTLED' AND "trade_execution_id" IS NOT NULL AND "executed_volume" IS NOT NULL
			AND "executed_volume" > 0 AND "executed_volume" < "requested_volume" AND "error_code" IS NULL
			AND "resolved_at" IS NOT NULL AND "resolved_at" >= "created_at")
		OR ("outcome" = 'FAILED' AND "trade_execution_id" IS NULL AND "executed_volume" IS NULL
			AND "error_code" IS NOT NULL AND "resolved_at" IS NOT NULL AND "resolved_at" >= "created_at"))
);
--> statement-breakpoint
CREATE TABLE "evaluation_qualifications" (
	"id" uuid PRIMARY KEY NOT NULL,
	"challenge_phase_attempt_id" uuid NOT NULL,
	"lifecycle_id" uuid NOT NULL,
	"trading_account_id" uuid NOT NULL,
	"model_rule_version_id" uuid NOT NULL,
	"rule_snapshot_version" integer NOT NULL,
	"account_version" bigint NOT NULL,
	"balance_version" bigint NOT NULL,
	"baseline_balance" numeric(24, 8) NOT NULL,
	"profit_target_pct" numeric(12, 8) NOT NULL,
	"target_balance" numeric(24, 8) NOT NULL,
	"realized_balance" numeric(24, 8) NOT NULL,
	"equity" numeric(24, 8) NOT NULL,
	"net_realized_profit" numeric(24, 8) NOT NULL,
	"highest_profitable_day_profit" numeric(24, 8) NOT NULL,
	"consistency_limit_pct" numeric(12, 8) NOT NULL,
	"daily_risk_state_id" uuid NOT NULL,
	"daily_reference" numeric(24, 8) NOT NULL,
	"daily_loss_pct" numeric(12, 8) NOT NULL,
	"daily_floor" numeric(24, 8) NOT NULL,
	"highest_closed_balance" numeric(24, 8) NOT NULL,
	"max_loss_pct" numeric(12, 8) NOT NULL,
	"maximum_floor" numeric(24, 8) NOT NULL,
	"execution_watermark_execution_id" uuid NOT NULL,
	"execution_watermark_at" timestamp with time zone NOT NULL,
	"provenance" jsonb NOT NULL,
	"provenance_sha256" text NOT NULL,
	"qualified_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "evaluation_qualifications_attempt_unique" UNIQUE("challenge_phase_attempt_id"),
	CONSTRAINT "evaluation_qualifications_versions_check" CHECK ("rule_snapshot_version" >= 1 AND "account_version" >= 0 AND "balance_version" >= 0),
	CONSTRAINT "evaluation_qualifications_finite_check" CHECK (
		"baseline_balance" <> 'NaN'::numeric AND "profit_target_pct" <> 'NaN'::numeric AND "target_balance" <> 'NaN'::numeric
		AND "realized_balance" <> 'NaN'::numeric AND "equity" <> 'NaN'::numeric AND "net_realized_profit" <> 'NaN'::numeric
		AND "highest_profitable_day_profit" <> 'NaN'::numeric AND "consistency_limit_pct" <> 'NaN'::numeric
		AND "daily_reference" <> 'NaN'::numeric AND "daily_loss_pct" <> 'NaN'::numeric AND "daily_floor" <> 'NaN'::numeric
		AND "highest_closed_balance" <> 'NaN'::numeric AND "max_loss_pct" <> 'NaN'::numeric AND "maximum_floor" <> 'NaN'::numeric),
	CONSTRAINT "evaluation_qualifications_target_check" CHECK (
		"baseline_balance" > 0 AND "profit_target_pct" > 0 AND "profit_target_pct" <= 100
		AND "target_balance" = round("baseline_balance" * (100 + "profit_target_pct") * 0.01, 8)),
	CONSTRAINT "evaluation_qualifications_attained_check" CHECK ("realized_balance" >= "target_balance" AND "equity" >= "target_balance"),
	CONSTRAINT "evaluation_qualifications_consistency_check" CHECK (
		"net_realized_profit" > 0 AND "highest_profitable_day_profit" > 0
		AND "consistency_limit_pct" > 0 AND "consistency_limit_pct" <= 100
		AND "highest_profitable_day_profit" * 100 <= "consistency_limit_pct" * "net_realized_profit"),
	CONSTRAINT "evaluation_qualifications_risk_check" CHECK (
		"daily_reference" > 0 AND "daily_loss_pct" > 0 AND "daily_loss_pct" <= 100
		AND "max_loss_pct" > 0 AND "max_loss_pct" <= 100
		AND "daily_floor" = round("daily_reference" - "baseline_balance" * "daily_loss_pct" * 0.01, 8)
		AND "maximum_floor" = round("highest_closed_balance" - "baseline_balance" * "max_loss_pct" * 0.01, 8)
		AND "highest_closed_balance" >= "realized_balance"
		AND "equity" > "daily_floor" AND "equity" > "maximum_floor"),
	CONSTRAINT "evaluation_qualifications_watermark_check" CHECK ("execution_watermark_at" <= "qualified_at"),
	CONSTRAINT "evaluation_qualifications_provenance_check" CHECK (
		jsonb_typeof("provenance") = 'object'
		AND COALESCE(jsonb_typeof("provenance" -> 'quotes'), '') = 'array'
		AND COALESCE(jsonb_typeof("provenance" -> 'schedules'), '') = 'array'
		AND COALESCE(jsonb_typeof("provenance" -> 'safetyGates'), '') = 'object'
		AND "provenance_sha256" = encode(sha256(convert_to("provenance"::text, 'UTF8')), 'hex'))
);
--> statement-breakpoint
CREATE TABLE "evaluation_qualification_reconciliations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"qualification_id" uuid NOT NULL,
	"sequence" integer NOT NULL,
	"status" text NOT NULL,
	"liquidation_intent_id" uuid NOT NULL,
	"reason_code" text,
	"pre_liquidation_balance" numeric(24, 8),
	"post_liquidation_balance" numeric(24, 8),
	"attribution_evidence" jsonb,
	"recorded_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "evaluation_qualification_reconciliations_sequence_unique" UNIQUE("qualification_id", "sequence"),
	CONSTRAINT "evaluation_qualification_reconciliations_sequence_check" CHECK (
		"sequence" >= 1 AND ("sequence" = 1) = ("status" = 'QUALIFIED_PENDING_LIQUIDATION')),
	CONSTRAINT "evaluation_qualification_reconciliations_status_check" CHECK ("status" IN ('QUALIFIED_PENDING_LIQUIDATION', 'RECONCILED', 'REVIEW_REQUIRED', 'RISK_BLOCKED')),
	CONSTRAINT "evaluation_qualification_reconciliations_reason_check" CHECK ("reason_code" IS NULL OR "reason_code" ~ '^[A-Z][A-Z0-9_]{0,63}$'),
	CONSTRAINT "evaluation_qualification_reconciliations_finite_check" CHECK (
		COALESCE("pre_liquidation_balance" <> 'NaN'::numeric, true) AND COALESCE("post_liquidation_balance" <> 'NaN'::numeric, true)),
	CONSTRAINT "evaluation_qualification_reconciliations_shape_check" CHECK (
		("status" = 'QUALIFIED_PENDING_LIQUIDATION' AND "reason_code" IS NULL AND "pre_liquidation_balance" IS NULL
			AND "post_liquidation_balance" IS NULL AND "attribution_evidence" IS NULL)
		OR ("status" = 'RECONCILED' AND "reason_code" IS NULL AND "pre_liquidation_balance" IS NOT NULL
			AND "post_liquidation_balance" IS NOT NULL AND "attribution_evidence" IS NOT NULL
			AND jsonb_typeof("attribution_evidence") = 'object')
		OR ("status" IN ('REVIEW_REQUIRED', 'RISK_BLOCKED') AND "reason_code" IS NOT NULL AND "pre_liquidation_balance" IS NULL
			AND "post_liquidation_balance" IS NULL AND "attribution_evidence" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "payout_settlement_evidence" (
	"id" uuid PRIMARY KEY NOT NULL,
	"payout_request_id" uuid NOT NULL,
	"funded_account_id" uuid NOT NULL,
	"lifecycle_id" uuid NOT NULL,
	"settlement_mode" text NOT NULL,
	"original_principal" numeric(24, 8) NOT NULL,
	"balance_at_approval" numeric(24, 8) NOT NULL,
	"eligible_gross_amount" numeric(24, 8) NOT NULL,
	"gross_amount" numeric(24, 8) NOT NULL,
	"trader_net_amount" numeric(24, 8) NOT NULL,
	"firm_share_amount" numeric(24, 8) NOT NULL,
	"trader_split_pct" numeric(12, 8) NOT NULL,
	"paid_count_before" integer NOT NULL,
	"request_policy_version" text NOT NULL,
	"approval_policy_version" text NOT NULL,
	"reserved_gross_amount" numeric(24, 8) NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "payout_settlement_evidence_payout_unique" UNIQUE("payout_request_id"),
	CONSTRAINT "payout_settlement_evidence_mode_check" CHECK ("settlement_mode" IN ('FULL', 'PARTIAL')),
	CONSTRAINT "payout_settlement_evidence_finite_check" CHECK (
		"original_principal" <> 'NaN'::numeric AND "balance_at_approval" <> 'NaN'::numeric AND "eligible_gross_amount" <> 'NaN'::numeric
		AND "gross_amount" <> 'NaN'::numeric AND "trader_net_amount" <> 'NaN'::numeric AND "firm_share_amount" <> 'NaN'::numeric
		AND "trader_split_pct" <> 'NaN'::numeric AND "reserved_gross_amount" <> 'NaN'::numeric),
	CONSTRAINT "payout_settlement_evidence_amounts_check" CHECK (
		"original_principal" > 0
		AND "eligible_gross_amount" = "balance_at_approval" - "original_principal"
		AND "eligible_gross_amount" > 0
		AND "gross_amount" > 0 AND "gross_amount" <= "eligible_gross_amount"
		AND "trader_net_amount" >= 0 AND "firm_share_amount" >= 0
		AND "trader_net_amount" + "firm_share_amount" = "gross_amount"
		AND "reserved_gross_amount" = "gross_amount"
		AND "trader_split_pct" BETWEEN 0 AND 100),
	CONSTRAINT "payout_settlement_evidence_mode_amount_check" CHECK (
		("settlement_mode" = 'FULL') = ("gross_amount" = "eligible_gross_amount")),
	CONSTRAINT "payout_settlement_evidence_first_five_check" CHECK ("settlement_mode" = 'FULL' OR "paid_count_before" >= 5),
	CONSTRAINT "payout_settlement_evidence_count_check" CHECK ("paid_count_before" >= 0),
	CONSTRAINT "payout_settlement_evidence_policy_check" CHECK (
		length("request_policy_version") BETWEEN 1 AND 120 AND length("approval_policy_version") BETWEEN 1 AND 120)
);
--> statement-breakpoint
CREATE TABLE "payout_proceed_authorizations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"payout_request_id" uuid NOT NULL,
	"hold_id" uuid NOT NULL,
	"lifecycle_id" uuid NOT NULL,
	"admin_identity_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_fingerprint" text NOT NULL,
	"expected_payout_version" bigint NOT NULL,
	"expected_lifecycle_version" bigint NOT NULL,
	"payout_status_at_authorization" text NOT NULL,
	"audit_event_id" uuid NOT NULL,
	"resulting_permissions" jsonb NOT NULL,
	"authorized_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "payout_proceed_authorizations_hold_unique" UNIQUE("hold_id"),
	CONSTRAINT "payout_proceed_authorizations_idempotency_unique" UNIQUE("idempotency_key"),
	CONSTRAINT "payout_proceed_authorizations_key_check" CHECK (length("idempotency_key") BETWEEN 1 AND 200),
	CONSTRAINT "payout_proceed_authorizations_fingerprint_check" CHECK ("request_fingerprint" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "payout_proceed_authorizations_versions_check" CHECK ("expected_payout_version" >= 0 AND "expected_lifecycle_version" >= 0),
	CONSTRAINT "payout_proceed_authorizations_status_check" CHECK ("payout_status_at_authorization" IN ('PAID', 'REJECTED', 'CANCELLED')),
	CONSTRAINT "payout_proceed_authorizations_permissions_check" CHECK (jsonb_typeof("resulting_permissions") = 'object')
);
--> statement-breakpoint
CREATE TABLE "account_lifecycle_adoptions" (
	"trading_account_id" uuid PRIMARY KEY NOT NULL,
	"lifecycle_id" uuid,
	"subscription_id" uuid,
	"policy_version" text NOT NULL,
	"previous_account_status" text NOT NULL,
	"derived_activated_at" timestamp with time zone,
	"derived_last_qualifying_activity_at" timestamp with time zone,
	"disposition" text NOT NULL,
	"reason" text,
	"evidence" jsonb NOT NULL,
	"evidence_sha256" text NOT NULL,
	"adopted_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "account_lifecycle_adoptions_policy_check" CHECK (length("policy_version") BETWEEN 1 AND 120),
	CONSTRAINT "account_lifecycle_adoptions_status_check" CHECK ("previous_account_status" IN ('PENDING', 'ACTIVE', 'LOCKED', 'BREACH_PROCESSING', 'FAILED', 'CLOSED', 'ARCHIVED')),
	CONSTRAINT "account_lifecycle_adoptions_disposition_check" CHECK ("disposition" IN ('ADOPTED', 'QUARANTINED')),
	CONSTRAINT "account_lifecycle_adoptions_evidence_check" CHECK (
		jsonb_typeof("evidence") = 'object'
		AND COALESCE(jsonb_typeof("evidence" -> 'previousState'), '') = 'object'
		AND COALESCE(jsonb_typeof("evidence" -> 'valueSources'), '') = 'object'
		AND "evidence_sha256" = encode(sha256(convert_to("evidence"::text, 'UTF8')), 'hex')),
	CONSTRAINT "account_lifecycle_adoptions_outcome_check" CHECK (
		("disposition" = 'ADOPTED' AND "lifecycle_id" IS NOT NULL AND "reason" IS NULL)
		OR ("disposition" = 'QUARANTINED' AND "lifecycle_id" IS NULL AND "reason" IS NOT NULL
			AND length("reason") BETWEEN 20 AND 4000)),
	CONSTRAINT "account_lifecycle_adoptions_activity_check" CHECK (
		"derived_last_qualifying_activity_at" IS NULL
		OR ("derived_activated_at" IS NOT NULL AND "derived_last_qualifying_activity_at" > "derived_activated_at"))
);
--> statement-breakpoint
ALTER TABLE "account_lifecycles" ADD CONSTRAINT "account_lifecycles_challenge_id_fk" FOREIGN KEY ("challenge_id") REFERENCES "public"."challenges"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "account_lifecycles" ADD CONSTRAINT "account_lifecycles_funded_account_id_fk" FOREIGN KEY ("funded_account_id") REFERENCES "public"."funded_accounts"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "account_lifecycles" ADD CONSTRAINT "account_lifecycles_last_activity_event_id_fk" FOREIGN KEY ("last_qualifying_activity_event_id") REFERENCES "public"."account_activity_events"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "account_lifecycle_accounts" ADD CONSTRAINT "account_lifecycle_accounts_trading_account_id_fk" FOREIGN KEY ("trading_account_id") REFERENCES "public"."trading_accounts"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "account_lifecycle_accounts" ADD CONSTRAINT "account_lifecycle_accounts_lifecycle_id_fk" FOREIGN KEY ("lifecycle_id") REFERENCES "public"."account_lifecycles"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "account_lifecycle_holds" ADD CONSTRAINT "account_lifecycle_holds_lifecycle_id_fk" FOREIGN KEY ("lifecycle_id") REFERENCES "public"."account_lifecycles"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "account_lifecycle_holds" ADD CONSTRAINT "account_lifecycle_holds_released_by_admin_id_fk" FOREIGN KEY ("released_by_admin_id") REFERENCES "public"."admin_identities"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "account_activity_events" ADD CONSTRAINT "account_activity_events_account_lifecycle_fk" FOREIGN KEY ("trading_account_id", "lifecycle_id") REFERENCES "public"."account_lifecycle_accounts"("trading_account_id", "lifecycle_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "account_liquidation_intents" ADD CONSTRAINT "account_liquidation_intents_account_lifecycle_fk" FOREIGN KEY ("trading_account_id", "lifecycle_id") REFERENCES "public"."account_lifecycle_accounts"("trading_account_id", "lifecycle_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "account_liquidation_attempts" ADD CONSTRAINT "account_liquidation_attempts_intent_id_fk" FOREIGN KEY ("intent_id") REFERENCES "public"."account_liquidation_intents"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "account_liquidation_attempts" ADD CONSTRAINT "account_liquidation_attempts_position_id_fk" FOREIGN KEY ("position_id") REFERENCES "public"."positions"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "account_liquidation_attempts" ADD CONSTRAINT "account_liquidation_attempts_trade_execution_id_fk" FOREIGN KEY ("trade_execution_id") REFERENCES "public"."trade_executions"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "evaluation_qualifications" ADD CONSTRAINT "evaluation_qualifications_attempt_id_fk" FOREIGN KEY ("challenge_phase_attempt_id") REFERENCES "public"."challenge_phase_attempts"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "evaluation_qualifications" ADD CONSTRAINT "evaluation_qualifications_account_lifecycle_fk" FOREIGN KEY ("trading_account_id", "lifecycle_id") REFERENCES "public"."account_lifecycle_accounts"("trading_account_id", "lifecycle_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "evaluation_qualifications" ADD CONSTRAINT "evaluation_qualifications_rule_version_id_fk" FOREIGN KEY ("model_rule_version_id") REFERENCES "public"."challenge_model_rule_versions"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "evaluation_qualifications" ADD CONSTRAINT "evaluation_qualifications_daily_risk_state_id_fk" FOREIGN KEY ("daily_risk_state_id") REFERENCES "public"."daily_risk_states"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "evaluation_qualifications" ADD CONSTRAINT "evaluation_qualifications_watermark_execution_id_fk" FOREIGN KEY ("execution_watermark_execution_id") REFERENCES "public"."trade_executions"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "evaluation_qualification_reconciliations" ADD CONSTRAINT "evaluation_qualification_reconciliations_qualification_id_fk" FOREIGN KEY ("qualification_id") REFERENCES "public"."evaluation_qualifications"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "evaluation_qualification_reconciliations" ADD CONSTRAINT "evaluation_qualification_reconciliations_intent_id_fk" FOREIGN KEY ("liquidation_intent_id") REFERENCES "public"."account_liquidation_intents"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "payout_settlement_evidence" ADD CONSTRAINT "payout_settlement_evidence_payout_request_id_fk" FOREIGN KEY ("payout_request_id") REFERENCES "public"."payout_requests"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "payout_settlement_evidence" ADD CONSTRAINT "payout_settlement_evidence_funded_account_id_fk" FOREIGN KEY ("funded_account_id") REFERENCES "public"."funded_accounts"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "payout_settlement_evidence" ADD CONSTRAINT "payout_settlement_evidence_lifecycle_id_fk" FOREIGN KEY ("lifecycle_id") REFERENCES "public"."account_lifecycles"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "payout_proceed_authorizations" ADD CONSTRAINT "payout_proceed_authorizations_payout_request_id_fk" FOREIGN KEY ("payout_request_id") REFERENCES "public"."payout_requests"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "payout_proceed_authorizations" ADD CONSTRAINT "payout_proceed_authorizations_hold_id_fk" FOREIGN KEY ("hold_id") REFERENCES "public"."account_lifecycle_holds"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "payout_proceed_authorizations" ADD CONSTRAINT "payout_proceed_authorizations_lifecycle_id_fk" FOREIGN KEY ("lifecycle_id") REFERENCES "public"."account_lifecycles"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "payout_proceed_authorizations" ADD CONSTRAINT "payout_proceed_authorizations_admin_identity_id_fk" FOREIGN KEY ("admin_identity_id") REFERENCES "public"."admin_identities"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "account_lifecycle_adoptions" ADD CONSTRAINT "account_lifecycle_adoptions_trading_account_id_fk" FOREIGN KEY ("trading_account_id") REFERENCES "public"."trading_accounts"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "account_lifecycle_adoptions" ADD CONSTRAINT "account_lifecycle_adoptions_lifecycle_id_fk" FOREIGN KEY ("lifecycle_id") REFERENCES "public"."account_lifecycles"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "account_lifecycle_adoptions" ADD CONSTRAINT "account_lifecycle_adoptions_subscription_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."weekly_subscriptions"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "account_lifecycles_inactivity_due_idx" ON "account_lifecycles" USING btree ("inactivity_deadline_at", "id") WHERE "state" = 'OPEN';
--> statement-breakpoint
CREATE UNIQUE INDEX "account_lifecycle_holds_active_unique" ON "account_lifecycle_holds" USING btree ("lifecycle_id", "reason", "source_operation_key") WHERE "status" = 'ACTIVE';
--> statement-breakpoint
CREATE INDEX "account_activity_events_lifecycle_effective_idx" ON "account_activity_events" USING btree ("lifecycle_id", "effective_at" DESC, "id" DESC);
--> statement-breakpoint
CREATE INDEX "account_liquidation_intents_recoverable_idx" ON "account_liquidation_intents" USING btree ("available_at", "id") WHERE "state" <> 'RECONCILED';
--> statement-breakpoint
CREATE INDEX "account_liquidation_intents_open_account_idx" ON "account_liquidation_intents" USING btree ("trading_account_id") WHERE "state" <> 'RECONCILED';
--> statement-breakpoint
CREATE UNIQUE INDEX "account_liquidation_attempts_execution_unique" ON "account_liquidation_attempts" USING btree ("trade_execution_id") WHERE "trade_execution_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX "evaluation_qualifications_lifecycle_idx" ON "evaluation_qualifications" USING btree ("lifecycle_id", "qualified_at" DESC, "id" DESC);
--> statement-breakpoint
CREATE INDEX "payout_proceed_authorizations_payout_idx" ON "payout_proceed_authorizations" USING btree ("payout_request_id");
--> statement-breakpoint
CREATE FUNCTION public.guard_account_lifecycle_insert() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE observed timestamptz := public.prop_venturas_risk_now();
BEGIN
  IF NEW.state <> 'PENDING_ACTIVATION' OR NEW.version <> 0 THEN
    RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_INSERT: lifecycles are created PENDING_ACTIVATION at version 0' USING ERRCODE = '23514';
  END IF;
  NEW.created_at := observed;
  NEW.updated_at := observed;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.guard_account_lifecycle_insert() FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.guard_account_lifecycle() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  observed timestamptz := public.prop_venturas_risk_now();
  ev public.account_activity_events%ROWTYPE;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_IMMUTABLE: lifecycles are never deleted' USING ERRCODE = '23514';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.scope IS DISTINCT FROM OLD.scope
     OR NEW.challenge_id IS DISTINCT FROM OLD.challenge_id
     OR NEW.funded_account_id IS DISTINCT FROM OLD.funded_account_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_IMMUTABLE: lifecycle identity is immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD.state IN ('COMPLETED', 'PERMANENTLY_CLOSED') THEN
    RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_FINAL: a % lifecycle is final', OLD.state USING ERRCODE = '23514';
  END IF;
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_VERSION: version must advance by one' USING ERRCODE = '23514';
  END IF;
  IF NOT ((OLD.state = 'PENDING_ACTIVATION' AND NEW.state IN ('PENDING_ACTIVATION', 'OPEN'))
       OR (OLD.state = 'OPEN' AND NEW.state IN ('OPEN', 'COMPLETED', 'PERMANENTLY_CLOSED'))) THEN
    RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_TRANSITION: % -> % is not allowed', OLD.state, NEW.state USING ERRCODE = '23514';
  END IF;
  IF OLD.activated_at IS NOT NULL AND NEW.activated_at IS DISTINCT FROM OLD.activated_at THEN
    RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_IMMUTABLE: the activation instant is write-once' USING ERRCODE = '23514';
  END IF;
  -- Activity facts move only through an OPEN -> OPEN update that names a newer event of this lifecycle.
  IF NOT (OLD.state = 'OPEN' AND NEW.state = 'OPEN')
     AND (NEW.last_qualifying_activity_event_id IS DISTINCT FROM OLD.last_qualifying_activity_event_id
          OR NEW.last_qualifying_activity_at IS DISTINCT FROM OLD.last_qualifying_activity_at) THEN
    RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_ACTIVITY: only an OPEN lifecycle records qualifying activity' USING ERRCODE = '23514';
  END IF;
  IF OLD.state = 'PENDING_ACTIVATION' AND NEW.state = 'OPEN' THEN
    IF NEW.activated_at IS NULL OR NEW.activated_at > observed THEN
      RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_ACTIVATION: the activation instant must be set and not in the future' USING ERRCODE = '23514';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.account_lifecycle_accounts m WHERE m.lifecycle_id = NEW.id) THEN
      RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_ACTIVATION: activation requires a mapped trading account' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF OLD.state = 'OPEN' AND NEW.state = 'OPEN' THEN
    IF NEW.last_qualifying_activity_event_id IS DISTINCT FROM OLD.last_qualifying_activity_event_id THEN
      SELECT * INTO ev FROM public.account_activity_events WHERE id = NEW.last_qualifying_activity_event_id;
      IF NOT FOUND OR ev.lifecycle_id <> NEW.id OR ev.effective_at IS DISTINCT FROM NEW.last_qualifying_activity_at THEN
        RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_ACTIVITY: activity must name an event of this lifecycle at its exact instant' USING ERRCODE = '23514';
      END IF;
      IF ev.effective_at <= COALESCE(OLD.last_qualifying_activity_at, OLD.activated_at) THEN
        RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_ACTIVITY_REGRESSION: activity must be later than the recorded activity' USING ERRCODE = '23514';
      END IF;
      IF ev.effective_at >= OLD.inactivity_deadline_at THEN
        RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_ACTIVITY_LATE: activity at or after the deadline cannot move it' USING ERRCODE = '23514';
      END IF;
      IF EXISTS (SELECT 1 FROM public.account_activity_events later
                  WHERE later.lifecycle_id = NEW.id AND later.effective_at > ev.effective_at) THEN
        RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_ACTIVITY_STALE: a later activity event exists' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW.last_qualifying_activity_at IS DISTINCT FROM OLD.last_qualifying_activity_at THEN
      RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_ACTIVITY: the activity instant cannot change without its event' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW.state = 'COMPLETED' THEN
    IF NEW.completed_at IS NULL OR NEW.completed_at > observed THEN
      RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_COMPLETION: the completion instant must be set and not in the future' USING ERRCODE = '23514';
    END IF;
    IF EXISTS (SELECT 1 FROM public.account_liquidation_intents i WHERE i.lifecycle_id = NEW.id AND i.state <> 'RECONCILED') THEN
      RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_COMPLETION: an unreconciled liquidation remains' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW.state = 'PERMANENTLY_CLOSED' THEN
    IF NEW.terminal_effective_at IS NULL OR NEW.terminal_reasons IS NULL THEN
      RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_TERMINAL: a terminal instant and reasons are required' USING ERRCODE = '23514';
    END IF;
    IF NEW.terminal_effective_at > observed THEN
      RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_TERMINAL: the terminal instant cannot be in the future' USING ERRCODE = '23514';
    END IF;
    IF NEW.terminal_reasons IS DISTINCT FROM ARRAY(
         SELECT d.reason FROM (SELECT DISTINCT r AS reason FROM unnest(NEW.terminal_reasons) AS r) d
          ORDER BY d.reason COLLATE "C") THEN
      RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_TERMINAL_REASONS: reasons must be distinct and sorted' USING ERRCODE = '23514';
    END IF;
    IF 'INACTIVITY' = ANY (NEW.terminal_reasons) THEN
      IF OLD.inactivity_deadline_at > observed THEN
        RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_INACTIVITY_NOT_DUE: the inactivity deadline has not been reached' USING ERRCODE = '23514';
      END IF;
      IF NEW.terminal_effective_at > OLD.inactivity_deadline_at THEN
        RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_TERMINAL: inactivity cannot be effective after its deadline' USING ERRCODE = '23514';
      END IF;
      IF cardinality(NEW.terminal_reasons) = 1 AND NEW.terminal_effective_at <> OLD.inactivity_deadline_at THEN
        RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_TERMINAL: an inactivity-only closure is effective exactly at its deadline' USING ERRCODE = '23514';
      END IF;
    END IF;
    NEW.terminal_recorded_at := observed;
  END IF;
  NEW.updated_at := observed;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.guard_account_lifecycle() FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.guard_account_lifecycle_account() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  acct public.trading_accounts%ROWTYPE;
  lc public.account_lifecycles%ROWTYPE;
  next_ordinal integer;
BEGIN
  IF EXISTS (SELECT 1 FROM public.account_lifecycle_accounts m WHERE m.trading_account_id = NEW.trading_account_id) THEN
    RETURN NEW;
  END IF;
  SELECT * INTO acct FROM public.trading_accounts WHERE id = NEW.trading_account_id;
  IF NOT FOUND THEN RETURN NEW; END IF;
  IF acct.purpose = 'COMPETITION' THEN
    RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_COMPETITION_EXCLUDED: competition accounts are outside the lifecycle model' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO lc FROM public.account_lifecycles WHERE id = NEW.lifecycle_id;
  IF NOT FOUND THEN RETURN NEW; END IF;
  IF lc.state NOT IN ('PENDING_ACTIVATION', 'OPEN') THEN
    RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_MAPPING_TERMINAL: accounts cannot be mapped to a % lifecycle', lc.state USING ERRCODE = '23514';
  END IF;
  IF NOT ((lc.scope = 'EVALUATION' AND acct.purpose = 'CHALLENGE') OR (lc.scope = 'FUNDED' AND acct.purpose = 'FUNDED')) THEN
    RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_MAPPING_SCOPE: % account purpose does not match a % lifecycle', acct.purpose, lc.scope USING ERRCODE = '23514';
  END IF;
  IF lc.scope = 'EVALUATION' THEN
    IF NOT EXISTS (SELECT 1
                     FROM public.challenge_phase_attempts a
                     JOIN public.challenge_phases p ON p.id = a.challenge_phase_id
                     JOIN public.challenges c ON c.id = p.challenge_id
                    WHERE a.trading_account_id = acct.id AND c.id = lc.challenge_id AND c.user_id = acct.user_id) THEN
      RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_MAPPING_LINEAGE: the account is not an attempt of this journey for the same user' USING ERRCODE = '23514';
    END IF;
  ELSE
    IF NOT EXISTS (SELECT 1
                     FROM public.funded_account_instances i
                     JOIN public.funded_accounts f ON f.id = i.funded_account_id
                    WHERE i.trading_account_id = acct.id AND f.id = lc.funded_account_id AND f.user_id = acct.user_id) THEN
      RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_MAPPING_LINEAGE: the account is not an instance of this funded account for the same user' USING ERRCODE = '23514';
    END IF;
  END IF;
  SELECT COALESCE(MAX(m.ordinal), 0) + 1 INTO next_ordinal FROM public.account_lifecycle_accounts m WHERE m.lifecycle_id = NEW.lifecycle_id;
  IF NEW.ordinal <> next_ordinal THEN
    RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_MAPPING_ORDINAL: the next ordinal for this lifecycle is %', next_ordinal USING ERRCODE = '23514';
  END IF;
  NEW.mapped_at := public.prop_venturas_risk_now();
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.guard_account_lifecycle_account() FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.guard_account_lifecycle_hold_insert() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE lc public.account_lifecycles%ROWTYPE;
BEGIN
  IF EXISTS (SELECT 1 FROM public.account_lifecycle_holds h
              WHERE h.lifecycle_id = NEW.lifecycle_id AND h.reason = NEW.reason
                AND h.source_operation_key = NEW.source_operation_key AND h.status = 'ACTIVE') THEN
    RETURN NEW;
  END IF;
  IF NEW.status <> 'ACTIVE' OR NEW.version <> 0 THEN
    RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_HOLD_INSERT: holds are created ACTIVE at version 0' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO lc FROM public.account_lifecycles WHERE id = NEW.lifecycle_id;
  IF NOT FOUND THEN RETURN NEW; END IF;
  IF lc.state <> 'OPEN' THEN
    RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_HOLD_LIFECYCLE_STATE: holds are created only on an OPEN lifecycle' USING ERRCODE = '23514';
  END IF;
  IF NEW.reason = 'PAYOUT_PROCEED_REQUIRED' THEN
    IF lc.scope <> 'FUNDED' OR NEW.source_operation_key !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_HOLD_SOURCE: a payout hold names a payout request of a funded lifecycle' USING ERRCODE = '23514';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.payout_requests p
                    WHERE p.id = NEW.source_operation_key::uuid AND p.payout_type = 'FUNDED_UNIVERSAL'
                      AND p.funded_account_id = lc.funded_account_id) THEN
      RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_HOLD_SOURCE: a payout hold names a payout request of a funded lifecycle' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.reason = 'EVALUATION_QUALIFICATION' THEN
    IF lc.scope <> 'EVALUATION' OR NEW.source_operation_key !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_HOLD_SOURCE: a qualification hold names a qualification of an evaluation lifecycle' USING ERRCODE = '23514';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.evaluation_qualifications q
                    WHERE q.id = NEW.source_operation_key::uuid AND q.lifecycle_id = NEW.lifecycle_id) THEN
      RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_HOLD_SOURCE: a qualification hold names a qualification of an evaluation lifecycle' USING ERRCODE = '23514';
    END IF;
  END IF;
  NEW.created_at := public.prop_venturas_risk_now();
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.guard_account_lifecycle_hold_insert() FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.guard_account_lifecycle_hold() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_HOLD_IMMUTABLE: holds are never deleted' USING ERRCODE = '23514';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.lifecycle_id IS DISTINCT FROM OLD.lifecycle_id
     OR NEW.reason IS DISTINCT FROM OLD.reason OR NEW.source_operation_key IS DISTINCT FROM OLD.source_operation_key
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_HOLD_IMMUTABLE: hold identity is immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD.status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_HOLD_FINAL: release proof is write-once' USING ERRCODE = '23514';
  END IF;
  IF NEW.status <> 'RELEASED' THEN
    RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_HOLD_TRANSITION: an active hold can only be released' USING ERRCODE = '23514';
  END IF;
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_HOLD_VERSION: version must advance by one' USING ERRCODE = '23514';
  END IF;
  IF NEW.reason = 'PAYOUT_PROCEED_REQUIRED' THEN
    -- A SYSTEM release carries no Admin proof and is refused by CHECK account_lifecycle_holds_release_check (G5.7).
    IF NEW.release_actor_type IS DISTINCT FROM 'SYSTEM' AND NOT EXISTS (SELECT 1 FROM public.payout_proceed_authorizations a
                    WHERE a.hold_id = NEW.id AND a.id = NEW.release_operation_id
                      AND a.admin_identity_id = NEW.released_by_admin_id AND a.audit_event_id = NEW.release_audit_event_id) THEN
      RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_HOLD_RELEASE_PROOF: a payout hold is released only by its recorded Proceed authorization' USING ERRCODE = '23514';
    END IF;
  ELSE
    IF NOT EXISTS (SELECT 1 FROM public.account_liquidation_intents i
                    WHERE i.lifecycle_id = NEW.lifecycle_id AND i.cause = NEW.reason
                      AND i.source_generation_key = NEW.source_operation_key AND i.state = 'RECONCILED') THEN
      RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_HOLD_DUTY_UNRECONCILED: the matching liquidation duty is not reconciled' USING ERRCODE = '23514';
    END IF;
  END IF;
  NEW.released_at := public.prop_venturas_risk_now();
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.guard_account_lifecycle_hold() FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.guard_account_activity_event() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  observed timestamptz := public.prop_venturas_risk_now();
  lc public.account_lifecycles%ROWTYPE;
  src_order public.orders%ROWTYPE;
  src_exec public.trade_executions%ROWTYPE;
BEGIN
  NEW.effective_at := observed;
  IF EXISTS (SELECT 1 FROM public.account_activity_events e
              WHERE e.trading_account_id = NEW.trading_account_id AND e.source_type = NEW.source_type
                AND e.source_id = NEW.source_id AND e.event_kind = NEW.event_kind) THEN
    RETURN NEW;
  END IF;
  SELECT * INTO lc FROM public.account_lifecycles WHERE id = NEW.lifecycle_id;
  IF NOT FOUND THEN RETURN NEW; END IF;
  IF lc.state <> 'OPEN' THEN
    RAISE EXCEPTION 'ACCOUNT_ACTIVITY_LIFECYCLE_NOT_OPEN: activity is recorded only on an OPEN lifecycle' USING ERRCODE = '23514';
  END IF;
  IF observed < lc.activated_at THEN
    RAISE EXCEPTION 'ACCOUNT_ACTIVITY_BEFORE_ACTIVATION: activity cannot precede activation' USING ERRCODE = '23514';
  END IF;
  IF observed >= lc.inactivity_deadline_at THEN
    RAISE EXCEPTION 'ACCOUNT_ACTIVITY_AFTER_DEADLINE: activity at or after the deadline never revives' USING ERRCODE = '23514';
  END IF;
  IF NEW.source_type = 'ORDER' THEN
    SELECT * INTO src_order FROM public.orders WHERE id = NEW.source_id;
    IF NOT FOUND OR src_order.trading_account_id <> NEW.trading_account_id
       OR src_order.status = 'REJECTED' OR NEW.reason_code <> src_order.order_type THEN
      RAISE EXCEPTION 'ACCOUNT_ACTIVITY_SOURCE: the order is missing, foreign, rejected or mislabelled' USING ERRCODE = '23514';
    END IF;
  ELSE
    SELECT * INTO src_exec FROM public.trade_executions WHERE id = NEW.source_id;
    IF NOT FOUND OR src_exec.trading_account_id <> NEW.trading_account_id THEN
      RAISE EXCEPTION 'ACCOUNT_ACTIVITY_SOURCE: the execution is missing or foreign' USING ERRCODE = '23514';
    END IF;
    IF NEW.event_kind = 'TRADE_OPENED' THEN
      IF src_exec.execution_type <> 'OPEN' OR src_exec.close_reason IS NOT NULL OR NEW.reason_code <> 'OPEN' THEN
        RAISE EXCEPTION 'ACCOUNT_ACTIVITY_SOURCE: the execution is not a trader opening fill' USING ERRCODE = '23514';
      END IF;
    ELSIF src_exec.execution_type NOT IN ('CLOSE', 'PARTIAL_CLOSE', 'SL', 'TP')
       OR COALESCE(src_exec.close_reason, '') NOT IN ('MANUAL', 'STOP_LOSS', 'TAKE_PROFIT')
       OR NEW.reason_code <> src_exec.close_reason THEN
      RAISE EXCEPTION 'ACCOUNT_ACTIVITY_SOURCE: the execution is not a trader-authored close' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.guard_account_activity_event() FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.guard_account_liquidation_intent_insert() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  observed timestamptz := public.prop_venturas_risk_now();
  lc public.account_lifecycles%ROWTYPE;
BEGIN
  IF EXISTS (SELECT 1 FROM public.account_liquidation_intents i
              WHERE i.lifecycle_id = NEW.lifecycle_id AND i.cause = NEW.cause
                AND i.source_generation_key = NEW.source_generation_key) THEN
    RETURN NEW;
  END IF;
  IF NEW.state <> 'REQUIRED' OR NEW.version <> 0 OR NEW.attempts <> 0
     OR NEW.lease_token IS NOT NULL OR NEW.last_error_code IS NOT NULL THEN
    RAISE EXCEPTION 'ACCOUNT_LIQUIDATION_INTENT_INSERT: intents are created REQUIRED at version 0, unleased, with no attempts' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO lc FROM public.account_lifecycles WHERE id = NEW.lifecycle_id;
  IF NOT FOUND THEN RETURN NEW; END IF;
  IF lc.state NOT IN ('OPEN', 'PERMANENTLY_CLOSED') THEN
    RAISE EXCEPTION 'ACCOUNT_LIQUIDATION_LIFECYCLE_STATE: a duty is created only for an OPEN or PERMANENTLY_CLOSED lifecycle' USING ERRCODE = '23514';
  END IF;
  IF NEW.cause = 'ACCOUNT_TERMINATION' AND lc.state <> 'PERMANENTLY_CLOSED' THEN
    RAISE EXCEPTION 'ACCOUNT_LIQUIDATION_CAUSE: ACCOUNT_TERMINATION requires a permanently closed lifecycle' USING ERRCODE = '23514';
  END IF;
  NEW.created_at := observed;
  NEW.updated_at := observed;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.guard_account_liquidation_intent_insert() FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.guard_account_liquidation_intent() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE observed timestamptz := public.prop_venturas_risk_now();
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ACCOUNT_LIQUIDATION_INTENT_IMMUTABLE: intents are never deleted' USING ERRCODE = '23514';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.lifecycle_id IS DISTINCT FROM OLD.lifecycle_id
     OR NEW.trading_account_id IS DISTINCT FROM OLD.trading_account_id OR NEW.cause IS DISTINCT FROM OLD.cause
     OR NEW.source_generation_key IS DISTINCT FROM OLD.source_generation_key
     OR NEW.required_at IS DISTINCT FROM OLD.required_at OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'ACCOUNT_LIQUIDATION_INTENT_IMMUTABLE: intent identity is immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD.state = 'RECONCILED' THEN
    RAISE EXCEPTION 'ACCOUNT_LIQUIDATION_INTENT_FINAL: a reconciled intent is final' USING ERRCODE = '23514';
  END IF;
  IF NEW.version <> OLD.version + 1 OR NEW.attempts < OLD.attempts THEN
    RAISE EXCEPTION 'ACCOUNT_LIQUIDATION_INTENT_VERSION: version advances by one and attempts never regress' USING ERRCODE = '23514';
  END IF;
  IF NOT (OLD.state = NEW.state
       OR (OLD.state = 'REQUIRED' AND NEW.state = 'CANCELLING')
       OR (OLD.state = 'CANCELLING' AND NEW.state IN ('CLOSING', 'WAITING_EXECUTABLE_MARKET', 'RETRY_REQUIRED', 'RECONCILED'))
       OR (OLD.state = 'CLOSING' AND NEW.state IN ('WAITING_EXECUTABLE_MARKET', 'RETRY_REQUIRED', 'RECONCILED'))
       OR (OLD.state = 'WAITING_EXECUTABLE_MARKET' AND NEW.state IN ('CLOSING', 'RETRY_REQUIRED', 'RECONCILED'))
       OR (OLD.state = 'RETRY_REQUIRED' AND NEW.state IN ('CANCELLING', 'CLOSING', 'WAITING_EXECUTABLE_MARKET', 'RECONCILED'))) THEN
    RAISE EXCEPTION 'ACCOUNT_LIQUIDATION_TRANSITION: % -> % is not allowed', OLD.state, NEW.state USING ERRCODE = '23514';
  END IF;
  IF NEW.lease_token IS NOT NULL AND NEW.lease_token IS DISTINCT FROM OLD.lease_token THEN
    IF OLD.lease_token IS NOT NULL AND OLD.lease_until > observed THEN
      RAISE EXCEPTION 'ACCOUNT_LIQUIDATION_LEASE_HELD: another owner holds an unexpired lease' USING ERRCODE = '23514';
    END IF;
    IF NEW.lease_until <= observed THEN
      RAISE EXCEPTION 'ACCOUNT_LIQUIDATION_LEASE_INVALID: a lease must expire in the future' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.lease_token IS NOT NULL THEN
    IF OLD.lease_until <= observed THEN
      RAISE EXCEPTION 'ACCOUNT_LIQUIDATION_LEASE_EXPIRED: the holder lost authority; claim a new lease' USING ERRCODE = '23514';
    END IF;
    IF NEW.lease_owner IS DISTINCT FROM OLD.lease_owner OR NEW.lease_until < OLD.lease_until THEN
      RAISE EXCEPTION 'ACCOUNT_LIQUIDATION_LEASE_INVALID: a holder renews only forward and keeps its owner' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW.state = 'RECONCILED' THEN
    IF EXISTS (SELECT 1 FROM public.account_liquidation_attempts a WHERE a.intent_id = NEW.id AND a.outcome = 'PENDING') THEN
      RAISE EXCEPTION 'ACCOUNT_LIQUIDATION_PENDING_ATTEMPT: a close attempt is still pending' USING ERRCODE = '23514';
    END IF;
    IF EXISTS (SELECT 1 FROM public.positions p WHERE p.trading_account_id = NEW.trading_account_id AND p.status IN ('OPEN', 'CLOSING'))
       OR EXISTS (SELECT 1 FROM public.orders o WHERE o.trading_account_id = NEW.trading_account_id AND o.status IN ('PENDING', 'ACCEPTED', 'TRIGGERED')) THEN
      RAISE EXCEPTION 'ACCOUNT_LIQUIDATION_EXPOSURE_REMAINS: open exposure or working orders remain' USING ERRCODE = '23514';
    END IF;
    NEW.reconciled_at := observed;
  END IF;
  NEW.updated_at := observed;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.guard_account_liquidation_intent() FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.guard_account_liquidation_attempt_insert() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  intent public.account_liquidation_intents%ROWTYPE;
  pos public.positions%ROWTYPE;
BEGIN
  IF EXISTS (SELECT 1 FROM public.account_liquidation_attempts a
              WHERE (a.intent_id = NEW.intent_id AND a.position_id = NEW.position_id AND a.position_version = NEW.position_version)
                 OR a.close_command_id = NEW.close_command_id) THEN
    RETURN NEW;
  END IF;
  IF NEW.outcome <> 'PENDING' THEN
    RAISE EXCEPTION 'ACCOUNT_LIQUIDATION_ATTEMPT_INSERT: attempts are created PENDING' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO intent FROM public.account_liquidation_intents WHERE id = NEW.intent_id;
  IF NOT FOUND THEN RETURN NEW; END IF;
  SELECT * INTO pos FROM public.positions WHERE id = NEW.position_id;
  IF NOT FOUND THEN RETURN NEW; END IF;
  IF intent.state <> 'CLOSING' THEN
    RAISE EXCEPTION 'ACCOUNT_LIQUIDATION_ATTEMPT_STATE: attempts are recorded only while the intent is CLOSING' USING ERRCODE = '23514';
  END IF;
  IF pos.trading_account_id <> intent.trading_account_id OR pos.status NOT IN ('OPEN', 'CLOSING')
     OR pos.version <> NEW.position_version OR NEW.requested_volume > pos.open_volume THEN
    RAISE EXCEPTION 'ACCOUNT_LIQUIDATION_ATTEMPT_POSITION: the position is foreign, closed, at another version or smaller than the request' USING ERRCODE = '23514';
  END IF;
  NEW.created_at := public.prop_venturas_risk_now();
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.guard_account_liquidation_attempt_insert() FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.guard_account_liquidation_attempt() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  intent public.account_liquidation_intents%ROWTYPE;
  ex public.trade_executions%ROWTYPE;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ACCOUNT_LIQUIDATION_ATTEMPT_IMMUTABLE: attempts are never deleted' USING ERRCODE = '23514';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.intent_id IS DISTINCT FROM OLD.intent_id
     OR NEW.position_id IS DISTINCT FROM OLD.position_id OR NEW.position_version IS DISTINCT FROM OLD.position_version
     OR NEW.requested_volume IS DISTINCT FROM OLD.requested_volume
     OR NEW.close_command_id IS DISTINCT FROM OLD.close_command_id OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'ACCOUNT_LIQUIDATION_ATTEMPT_IMMUTABLE: close request identity is immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD.outcome <> 'PENDING' THEN
    RAISE EXCEPTION 'ACCOUNT_LIQUIDATION_ATTEMPT_FINAL: a resolved attempt is final' USING ERRCODE = '23514';
  END IF;
  IF NEW.outcome = 'PENDING' THEN
    RAISE EXCEPTION 'ACCOUNT_LIQUIDATION_ATTEMPT_TRANSITION: a pending attempt can only be resolved' USING ERRCODE = '23514';
  END IF;
  IF NEW.outcome IN ('SETTLED', 'PARTIALLY_SETTLED') THEN
    SELECT * INTO intent FROM public.account_liquidation_intents WHERE id = NEW.intent_id;
    SELECT * INTO ex FROM public.trade_executions WHERE id = NEW.trade_execution_id;
    IF NOT FOUND OR ex.trading_account_id <> intent.trading_account_id OR ex.position_id IS DISTINCT FROM NEW.position_id
       OR ex.provider_reference IS DISTINCT FROM NEW.close_command_id OR ex.volume <> NEW.executed_volume
       OR ex.close_reason IS DISTINCT FROM intent.cause THEN
      RAISE EXCEPTION 'ACCOUNT_LIQUIDATION_ATTEMPT_EXECUTION: the execution does not match the close command' USING ERRCODE = '23514';
    END IF;
  END IF;
  NEW.resolved_at := public.prop_venturas_risk_now();
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.guard_account_liquidation_attempt() FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.guard_evaluation_qualification_insert() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  att public.challenge_phase_attempts%ROWTYPE;
  acct public.trading_accounts%ROWTYPE;
  lc public.account_lifecycles%ROWTYPE;
  chal public.challenges%ROWTYPE;
BEGIN
  IF EXISTS (SELECT 1 FROM public.evaluation_qualifications q WHERE q.challenge_phase_attempt_id = NEW.challenge_phase_attempt_id) THEN
    RETURN NEW;
  END IF;
  SELECT * INTO att FROM public.challenge_phase_attempts WHERE id = NEW.challenge_phase_attempt_id;
  IF NOT FOUND THEN RETURN NEW; END IF;
  SELECT * INTO acct FROM public.trading_accounts WHERE id = NEW.trading_account_id;
  IF NOT FOUND THEN RETURN NEW; END IF;
  SELECT * INTO lc FROM public.account_lifecycles WHERE id = NEW.lifecycle_id;
  IF NOT FOUND THEN RETURN NEW; END IF;
  SELECT c.* INTO chal FROM public.challenges c JOIN public.challenge_phases p ON p.challenge_id = c.id WHERE p.id = att.challenge_phase_id;
  IF att.trading_account_id <> NEW.trading_account_id OR lc.scope <> 'EVALUATION' OR lc.challenge_id IS DISTINCT FROM chal.id THEN
    RAISE EXCEPTION 'EVALUATION_QUALIFICATION_LINEAGE: the attempt, account and lifecycle do not describe one evaluation journey' USING ERRCODE = '23514';
  END IF;
  IF lc.state <> 'OPEN' THEN
    RAISE EXCEPTION 'EVALUATION_QUALIFICATION_LIFECYCLE: only an OPEN lifecycle can qualify' USING ERRCODE = '23514';
  END IF;
  IF NEW.model_rule_version_id IS DISTINCT FROM chal.model_rule_version_id OR NEW.rule_snapshot_version <> acct.rule_snapshot_version
     OR NEW.baseline_balance <> acct.starting_balance OR NEW.realized_balance <> acct.balance
     OR NEW.balance_version <> acct.balance_version THEN
    RAISE EXCEPTION 'EVALUATION_QUALIFICATION_BINDING: the snapshot disagrees with the account balance, baseline or rule version' USING ERRCODE = '23514';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.daily_risk_states d WHERE d.id = NEW.daily_risk_state_id AND d.trading_account_id = NEW.trading_account_id) THEN
    RAISE EXCEPTION 'EVALUATION_QUALIFICATION_BINDING: the daily risk evidence belongs to another account' USING ERRCODE = '23514';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.trade_executions e
                  WHERE e.id = NEW.execution_watermark_execution_id AND e.trading_account_id = NEW.trading_account_id
                    AND e.executed_at = NEW.execution_watermark_at) THEN
    RAISE EXCEPTION 'EVALUATION_QUALIFICATION_WATERMARK: the execution watermark does not match an execution of the account' USING ERRCODE = '23514';
  END IF;
  NEW.qualified_at := public.prop_venturas_risk_now();
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.guard_evaluation_qualification_insert() FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.guard_evaluation_qualification_initial_status() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.evaluation_qualification_reconciliations r
                  WHERE r.qualification_id = NEW.id AND r.sequence = 1 AND r.status = 'QUALIFIED_PENDING_LIQUIDATION') THEN
    RAISE EXCEPTION 'EVALUATION_QUALIFICATION_STATUS_MISSING: a qualification commits with its first status row' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.guard_evaluation_qualification_initial_status() FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.guard_evaluation_qualification_reconciliation_insert() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  q public.evaluation_qualifications%ROWTYPE;
  prev public.evaluation_qualification_reconciliations%ROWTYPE;
  intent public.account_liquidation_intents%ROWTYPE;
BEGIN
  IF EXISTS (SELECT 1 FROM public.evaluation_qualification_reconciliations r
              WHERE r.qualification_id = NEW.qualification_id AND r.sequence = NEW.sequence) THEN
    RETURN NEW;
  END IF;
  SELECT * INTO q FROM public.evaluation_qualifications WHERE id = NEW.qualification_id;
  IF NOT FOUND THEN RETURN NEW; END IF;
  SELECT * INTO prev FROM public.evaluation_qualification_reconciliations
   WHERE qualification_id = NEW.qualification_id ORDER BY sequence DESC LIMIT 1;
  IF NOT FOUND THEN
    IF NEW.sequence <> 1 THEN
      RAISE EXCEPTION 'EVALUATION_QUALIFICATION_SEQUENCE: the progression starts at sequence 1' USING ERRCODE = '23514';
    END IF;
  ELSE
    IF NEW.sequence <> prev.sequence + 1 THEN
      RAISE EXCEPTION 'EVALUATION_QUALIFICATION_SEQUENCE: the next sequence is %', prev.sequence + 1 USING ERRCODE = '23514';
    END IF;
    IF NOT ((prev.status = 'QUALIFIED_PENDING_LIQUIDATION' AND NEW.status IN ('RECONCILED', 'REVIEW_REQUIRED', 'RISK_BLOCKED'))
         OR (prev.status = 'REVIEW_REQUIRED' AND NEW.status IN ('RECONCILED', 'RISK_BLOCKED'))) THEN
      RAISE EXCEPTION 'EVALUATION_QUALIFICATION_TRANSITION: % -> % is not allowed', prev.status, NEW.status USING ERRCODE = '23514';
    END IF;
    IF NEW.liquidation_intent_id <> prev.liquidation_intent_id THEN
      RAISE EXCEPTION 'EVALUATION_QUALIFICATION_INTENT: one liquidation duty serves the whole progression' USING ERRCODE = '23514';
    END IF;
  END IF;
  SELECT * INTO intent FROM public.account_liquidation_intents WHERE id = NEW.liquidation_intent_id;
  IF NOT FOUND THEN RETURN NEW; END IF;
  IF intent.cause <> 'EVALUATION_QUALIFICATION' OR intent.lifecycle_id <> q.lifecycle_id
     OR intent.trading_account_id <> q.trading_account_id OR intent.source_generation_key <> q.id::text THEN
    RAISE EXCEPTION 'EVALUATION_QUALIFICATION_INTENT: the duty must be this qualification''s EVALUATION_QUALIFICATION intent' USING ERRCODE = '23514';
  END IF;
  IF NEW.status = 'RECONCILED' AND intent.state <> 'RECONCILED' THEN
    RAISE EXCEPTION 'EVALUATION_QUALIFICATION_INTENT_UNRECONCILED: reconciliation needs the liquidation duty reconciled' USING ERRCODE = '23514';
  END IF;
  NEW.recorded_at := public.prop_venturas_risk_now();
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.guard_evaluation_qualification_reconciliation_insert() FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.guard_payout_settlement_evidence_insert() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  payout public.payout_requests%ROWTYPE;
  funded public.funded_accounts%ROWTYPE;
  lc public.account_lifecycles%ROWTYPE;
  paid integer;
BEGIN
  IF EXISTS (SELECT 1 FROM public.payout_settlement_evidence e WHERE e.payout_request_id = NEW.payout_request_id) THEN
    RETURN NEW;
  END IF;
  SELECT * INTO payout FROM public.payout_requests WHERE id = NEW.payout_request_id;
  IF NOT FOUND THEN RETURN NEW; END IF;
  SELECT * INTO funded FROM public.funded_accounts WHERE id = NEW.funded_account_id;
  IF NOT FOUND THEN RETURN NEW; END IF;
  SELECT * INTO lc FROM public.account_lifecycles WHERE id = NEW.lifecycle_id;
  IF NOT FOUND THEN RETURN NEW; END IF;
  IF payout.payout_type <> 'FUNDED_UNIVERSAL' OR payout.funded_account_id IS DISTINCT FROM NEW.funded_account_id
     OR lc.scope <> 'FUNDED' OR lc.funded_account_id IS DISTINCT FROM NEW.funded_account_id THEN
    RAISE EXCEPTION 'PAYOUT_SETTLEMENT_EVIDENCE_LINEAGE: the payout, funded account and lifecycle do not describe one account' USING ERRCODE = '23514';
  END IF;
  IF payout.status NOT IN ('APPROVED', 'PROCESSING') THEN
    RAISE EXCEPTION 'PAYOUT_SETTLEMENT_EVIDENCE_STATUS: evidence is recorded for an approved payout that is not yet paid' USING ERRCODE = '23514';
  END IF;
  IF payout.approved_gross_amount IS DISTINCT FROM NEW.gross_amount OR payout.trader_net_amount IS DISTINCT FROM NEW.trader_net_amount
     OR payout.firm_share IS DISTINCT FROM NEW.firm_share_amount OR payout.split_trader_pct IS DISTINCT FROM NEW.trader_split_pct
     OR funded.original_funded_size IS DISTINCT FROM NEW.original_principal THEN
    RAISE EXCEPTION 'PAYOUT_SETTLEMENT_EVIDENCE_MISMATCH: amounts or principal differ from the approved request' USING ERRCODE = '23514';
  END IF;
  SELECT count(*)::integer INTO paid FROM public.payout_requests p
   WHERE p.funded_account_id = NEW.funded_account_id AND p.payout_type = 'FUNDED_UNIVERSAL' AND p.status = 'PAID';
  IF NEW.paid_count_before <> paid THEN
    RAISE EXCEPTION 'PAYOUT_SETTLEMENT_EVIDENCE_PAID_COUNT: the PAID count before is derived, not supplied (expected %)', paid USING ERRCODE = '23514';
  END IF;
  NEW.recorded_at := public.prop_venturas_risk_now();
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.guard_payout_settlement_evidence_insert() FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.guard_payout_proceed_authorization_insert() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  hold public.account_lifecycle_holds%ROWTYPE;
  payout public.payout_requests%ROWTYPE;
  lc public.account_lifecycles%ROWTYPE;
BEGIN
  IF EXISTS (SELECT 1 FROM public.payout_proceed_authorizations a
              WHERE a.hold_id = NEW.hold_id OR a.idempotency_key = NEW.idempotency_key) THEN
    RETURN NEW;
  END IF;
  SELECT * INTO hold FROM public.account_lifecycle_holds WHERE id = NEW.hold_id;
  IF NOT FOUND THEN RETURN NEW; END IF;
  SELECT * INTO payout FROM public.payout_requests WHERE id = NEW.payout_request_id;
  IF NOT FOUND THEN RETURN NEW; END IF;
  SELECT * INTO lc FROM public.account_lifecycles WHERE id = NEW.lifecycle_id;
  IF NOT FOUND THEN RETURN NEW; END IF;
  IF hold.reason <> 'PAYOUT_PROCEED_REQUIRED' OR hold.lifecycle_id <> NEW.lifecycle_id
     OR hold.source_operation_key <> NEW.payout_request_id::text THEN
    RAISE EXCEPTION 'PAYOUT_PROCEED_HOLD: the hold is not this payout''s PAYOUT_PROCEED_REQUIRED hold' USING ERRCODE = '23514';
  END IF;
  IF hold.status <> 'ACTIVE' THEN
    RAISE EXCEPTION 'PAYOUT_PROCEED_HOLD_NOT_ACTIVE: the hold is already released' USING ERRCODE = '23514';
  END IF;
  IF lc.scope <> 'FUNDED' OR lc.funded_account_id IS DISTINCT FROM payout.funded_account_id THEN
    RAISE EXCEPTION 'PAYOUT_PROCEED_LINEAGE: the payout does not belong to this funded lifecycle' USING ERRCODE = '23514';
  END IF;
  IF lc.state <> 'OPEN' THEN
    RAISE EXCEPTION 'PAYOUT_PROCEED_LIFECYCLE_NOT_OPEN: Proceed never acts on a terminal or pending lifecycle' USING ERRCODE = '23514';
  END IF;
  IF payout.status NOT IN ('PAID', 'REJECTED', 'CANCELLED') OR payout.status <> NEW.payout_status_at_authorization THEN
    RAISE EXCEPTION 'PAYOUT_PROCEED_PAYOUT_STATE: the payout must be settled (PAID, REJECTED or CANCELLED) as recorded' USING ERRCODE = '23514';
  END IF;
  IF NEW.expected_payout_version <> payout.version OR NEW.expected_lifecycle_version <> lc.version THEN
    RAISE EXCEPTION 'PAYOUT_PROCEED_VERSION: the expected versions are stale' USING ERRCODE = '23514';
  END IF;
  IF EXISTS (SELECT 1 FROM public.account_liquidation_intents i WHERE i.lifecycle_id = NEW.lifecycle_id AND i.state <> 'RECONCILED') THEN
    RAISE EXCEPTION 'PAYOUT_PROCEED_LIQUIDATION_PENDING: an unreconciled liquidation blocks Proceed' USING ERRCODE = '23514';
  END IF;
  IF EXISTS (SELECT 1 FROM public.account_lifecycle_accounts m
               JOIN public.positions p ON p.trading_account_id = m.trading_account_id AND p.status IN ('OPEN', 'CLOSING')
              WHERE m.lifecycle_id = NEW.lifecycle_id)
     OR EXISTS (SELECT 1 FROM public.account_lifecycle_accounts m
                  JOIN public.orders o ON o.trading_account_id = m.trading_account_id AND o.status IN ('PENDING', 'ACCEPTED', 'TRIGGERED')
                 WHERE m.lifecycle_id = NEW.lifecycle_id) THEN
    RAISE EXCEPTION 'PAYOUT_PROCEED_EXPOSURE: open exposure or working orders block Proceed' USING ERRCODE = '23514';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.admin_identities a WHERE a.id = NEW.admin_identity_id AND a.status = 'ACTIVE') THEN
    RAISE EXCEPTION 'PAYOUT_PROCEED_ADMIN: the authorizing admin identity is not active' USING ERRCODE = '23514';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.admin_audit_events e WHERE e.id = NEW.audit_event_id AND e.actor_id = NEW.admin_identity_id) THEN
    RAISE EXCEPTION 'PAYOUT_PROCEED_AUDIT: the audit event is missing or belongs to another actor' USING ERRCODE = '23514';
  END IF;
  NEW.authorized_at := public.prop_venturas_risk_now();
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.guard_payout_proceed_authorization_insert() FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION public.guard_account_lifecycle_adoption_insert() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.account_lifecycle_adoptions a WHERE a.trading_account_id = NEW.trading_account_id) THEN
    RETURN NEW;
  END IF;
  IF NEW.disposition = 'ADOPTED' AND NOT EXISTS (
       SELECT 1 FROM public.account_lifecycle_accounts m
        WHERE m.trading_account_id = NEW.trading_account_id AND m.lifecycle_id = NEW.lifecycle_id) THEN
    RAISE EXCEPTION 'ACCOUNT_LIFECYCLE_ADOPTION_MAPPING: an adopted account must already be mapped to the named lifecycle' USING ERRCODE = '23514';
  END IF;
  NEW.adopted_at := public.prop_venturas_risk_now();
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.guard_account_lifecycle_adoption_insert() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER account_lifecycles_insert_guard BEFORE INSERT ON "account_lifecycles"
FOR EACH ROW EXECUTE FUNCTION public.guard_account_lifecycle_insert();
--> statement-breakpoint
CREATE TRIGGER account_lifecycles_guard BEFORE UPDATE OR DELETE ON "account_lifecycles"
FOR EACH ROW EXECUTE FUNCTION public.guard_account_lifecycle();
--> statement-breakpoint
CREATE TRIGGER account_lifecycle_accounts_insert_guard BEFORE INSERT ON "account_lifecycle_accounts"
FOR EACH ROW EXECUTE FUNCTION public.guard_account_lifecycle_account();
--> statement-breakpoint
CREATE TRIGGER account_lifecycle_accounts_immutable BEFORE UPDATE OR DELETE ON "account_lifecycle_accounts"
FOR EACH ROW EXECUTE FUNCTION public.guard_append_only_audit();
--> statement-breakpoint
CREATE TRIGGER account_lifecycle_holds_insert_guard BEFORE INSERT ON "account_lifecycle_holds"
FOR EACH ROW EXECUTE FUNCTION public.guard_account_lifecycle_hold_insert();
--> statement-breakpoint
CREATE TRIGGER account_lifecycle_holds_guard BEFORE UPDATE OR DELETE ON "account_lifecycle_holds"
FOR EACH ROW EXECUTE FUNCTION public.guard_account_lifecycle_hold();
--> statement-breakpoint
CREATE TRIGGER account_activity_events_insert_guard BEFORE INSERT ON "account_activity_events"
FOR EACH ROW EXECUTE FUNCTION public.guard_account_activity_event();
--> statement-breakpoint
CREATE TRIGGER account_activity_events_immutable BEFORE UPDATE OR DELETE ON "account_activity_events"
FOR EACH ROW EXECUTE FUNCTION public.guard_append_only_audit();
--> statement-breakpoint
CREATE TRIGGER account_liquidation_intents_insert_guard BEFORE INSERT ON "account_liquidation_intents"
FOR EACH ROW EXECUTE FUNCTION public.guard_account_liquidation_intent_insert();
--> statement-breakpoint
CREATE TRIGGER account_liquidation_intents_guard BEFORE UPDATE OR DELETE ON "account_liquidation_intents"
FOR EACH ROW EXECUTE FUNCTION public.guard_account_liquidation_intent();
--> statement-breakpoint
CREATE TRIGGER account_liquidation_attempts_insert_guard BEFORE INSERT ON "account_liquidation_attempts"
FOR EACH ROW EXECUTE FUNCTION public.guard_account_liquidation_attempt_insert();
--> statement-breakpoint
CREATE TRIGGER account_liquidation_attempts_guard BEFORE UPDATE OR DELETE ON "account_liquidation_attempts"
FOR EACH ROW EXECUTE FUNCTION public.guard_account_liquidation_attempt();
--> statement-breakpoint
CREATE TRIGGER evaluation_qualifications_insert_guard BEFORE INSERT ON "evaluation_qualifications"
FOR EACH ROW EXECUTE FUNCTION public.guard_evaluation_qualification_insert();
--> statement-breakpoint
CREATE TRIGGER evaluation_qualifications_immutable BEFORE UPDATE OR DELETE ON "evaluation_qualifications"
FOR EACH ROW EXECUTE FUNCTION public.guard_append_only_audit();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER evaluation_qualifications_initial_status AFTER INSERT ON "evaluation_qualifications"
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.guard_evaluation_qualification_initial_status();
--> statement-breakpoint
CREATE TRIGGER evaluation_qualification_reconciliations_insert_guard BEFORE INSERT ON "evaluation_qualification_reconciliations"
FOR EACH ROW EXECUTE FUNCTION public.guard_evaluation_qualification_reconciliation_insert();
--> statement-breakpoint
CREATE TRIGGER evaluation_qualification_reconciliations_immutable BEFORE UPDATE OR DELETE ON "evaluation_qualification_reconciliations"
FOR EACH ROW EXECUTE FUNCTION public.guard_append_only_audit();
--> statement-breakpoint
CREATE TRIGGER payout_settlement_evidence_insert_guard BEFORE INSERT ON "payout_settlement_evidence"
FOR EACH ROW EXECUTE FUNCTION public.guard_payout_settlement_evidence_insert();
--> statement-breakpoint
CREATE TRIGGER payout_settlement_evidence_immutable BEFORE UPDATE OR DELETE ON "payout_settlement_evidence"
FOR EACH ROW EXECUTE FUNCTION public.guard_append_only_audit();
--> statement-breakpoint
CREATE TRIGGER payout_proceed_authorizations_insert_guard BEFORE INSERT ON "payout_proceed_authorizations"
FOR EACH ROW EXECUTE FUNCTION public.guard_payout_proceed_authorization_insert();
--> statement-breakpoint
CREATE TRIGGER payout_proceed_authorizations_immutable BEFORE UPDATE OR DELETE ON "payout_proceed_authorizations"
FOR EACH ROW EXECUTE FUNCTION public.guard_append_only_audit();
--> statement-breakpoint
CREATE TRIGGER account_lifecycle_adoptions_insert_guard BEFORE INSERT ON "account_lifecycle_adoptions"
FOR EACH ROW EXECUTE FUNCTION public.guard_account_lifecycle_adoption_insert();
--> statement-breakpoint
CREATE TRIGGER account_lifecycle_adoptions_immutable BEFORE UPDATE OR DELETE ON "account_lifecycle_adoptions"
FOR EACH ROW EXECUTE FUNCTION public.guard_append_only_audit();
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON public.account_lifecycles, public.account_lifecycle_holds, public.account_liquidation_intents, public.account_liquidation_attempts FROM PUBLIC;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON public.account_lifecycle_accounts, public.account_activity_events, public.evaluation_qualifications, public.evaluation_qualification_reconciliations, public.payout_settlement_evidence, public.payout_proceed_authorizations, public.account_lifecycle_adoptions FROM PUBLIC;
