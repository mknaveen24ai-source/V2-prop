CREATE TABLE "funded_account_instances" (
	"id" uuid PRIMARY KEY NOT NULL,
	"funded_account_id" uuid NOT NULL,
	"trading_account_id" uuid NOT NULL,
	"instance_number" integer NOT NULL,
	"status" text NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	CONSTRAINT "funded_account_instances_trading_account_id_unique" UNIQUE("trading_account_id"),
	CONSTRAINT "funded_account_instances_funded_account_id_instance_number_unique" UNIQUE("funded_account_id","instance_number"),
	CONSTRAINT "funded_account_instances_instance_number_check" CHECK ("funded_account_instances"."instance_number" >= 1)
);
--> statement-breakpoint
CREATE TABLE "funded_accounts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"source_challenge_id" uuid NOT NULL,
	"public_account_id" text NOT NULL,
	"public_number" bigint NOT NULL,
	"mode" text,
	"original_funded_size" numeric(24, 8) NOT NULL,
	"current_funded_size" numeric(24, 8) NOT NULL,
	"status" text NOT NULL,
	"activated_at" timestamp with time zone,
	"failed_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"version" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "funded_accounts_source_challenge_id_unique" UNIQUE("source_challenge_id"),
	CONSTRAINT "funded_accounts_public_account_id_unique" UNIQUE("public_account_id"),
	CONSTRAINT "funded_accounts_public_number_unique" UNIQUE("public_number"),
	CONSTRAINT "funded_accounts_public_number_check" CHECK ("funded_accounts"."public_number" > 0),
	CONSTRAINT "funded_accounts_original_funded_size_check" CHECK ("funded_accounts"."original_funded_size" > 0),
	CONSTRAINT "funded_accounts_current_funded_size_check" CHECK ("funded_accounts"."current_funded_size" > 0),
	CONSTRAINT "funded_accounts_version_check" CHECK ("funded_accounts"."version" >= 0),
	CONSTRAINT "funded_accounts_mode_check" CHECK ("funded_accounts"."mode" IS NULL OR "funded_accounts"."mode" IN ('NON_SCALING', 'SCALING')),
	CONSTRAINT "funded_accounts_status_check" CHECK ("funded_accounts"."status" IN ('PENDING_MODE_SELECTION', 'PENDING_ACTIVATION', 'ACTIVE', 'PAYOUT_LOCKED', 'SCALING_REVIEW', 'HELD', 'FAILED', 'RESET_PENDING', 'CLOSED'))
);
--> statement-breakpoint
CREATE TABLE "funded_mode_selections" (
	"funded_account_id" uuid PRIMARY KEY NOT NULL,
	"mode" text NOT NULL,
	"selected_by_user_id" uuid NOT NULL,
	"selected_at" timestamp with time zone NOT NULL,
	CONSTRAINT "funded_mode_selections_mode_check" CHECK ("funded_mode_selections"."mode" IN ('NON_SCALING', 'SCALING'))
);
--> statement-breakpoint
CREATE TABLE "scaling_cycles" (
	"id" uuid PRIMARY KEY NOT NULL,
	"scaling_generation_id" uuid NOT NULL,
	"cycle_number" integer NOT NULL,
	"baseline" numeric(24, 8) NOT NULL,
	"target_profit_pct" numeric(12, 8) DEFAULT '2' NOT NULL,
	"target_profit_amount" numeric(24, 8) NOT NULL,
	"target_equity" numeric(24, 8) NOT NULL,
	"status" text NOT NULL,
	"reached_at" timestamp with time zone,
	"settled_at" timestamp with time zone,
	"qualifying_gross_amount" numeric(24, 8),
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "scaling_cycles_scaling_generation_id_cycle_number_unique" UNIQUE("scaling_generation_id","cycle_number"),
	CONSTRAINT "scaling_cycles_cycle_number_check" CHECK ("scaling_cycles"."cycle_number" >= 1),
	CONSTRAINT "scaling_cycles_baseline_check" CHECK ("scaling_cycles"."baseline" > 0),
	CONSTRAINT "scaling_cycles_target_profit_pct_check" CHECK ("scaling_cycles"."target_profit_pct" > 0),
	CONSTRAINT "scaling_cycles_target_profit_amount_check" CHECK ("scaling_cycles"."target_profit_amount" > 0),
	CONSTRAINT "scaling_cycles_target_equity_check" CHECK ("scaling_cycles"."target_equity" > 0),
	CONSTRAINT "scaling_cycles_qualifying_gross_amount_check" CHECK ("scaling_cycles"."qualifying_gross_amount" IS NULL OR "scaling_cycles"."qualifying_gross_amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "scaling_generations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"funded_account_id" uuid NOT NULL,
	"scale_level" smallint NOT NULL,
	"generation_number" integer NOT NULL,
	"baseline" numeric(24, 8) NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	"end_reason" text,
	CONSTRAINT "scaling_generations_funded_account_id_scale_level_generation_number_unique" UNIQUE("funded_account_id","scale_level","generation_number"),
	CONSTRAINT "scaling_generations_scale_level_check" CHECK ("scaling_generations"."scale_level" BETWEEN 0 AND 5),
	CONSTRAINT "scaling_generations_generation_number_check" CHECK ("scaling_generations"."generation_number" >= 1),
	CONSTRAINT "scaling_generations_baseline_check" CHECK ("scaling_generations"."baseline" > 0)
);
--> statement-breakpoint
CREATE TABLE "scaling_progress" (
	"funded_account_id" uuid PRIMARY KEY NOT NULL,
	"current_scale_level" smallint NOT NULL,
	"current_baseline" numeric(24, 8) NOT NULL,
	"generation_number" integer DEFAULT 1 NOT NULL,
	"paid_qualifying_payout_count" smallint DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"version" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "scaling_progress_current_scale_level_check" CHECK ("scaling_progress"."current_scale_level" BETWEEN 0 AND 5),
	CONSTRAINT "scaling_progress_current_baseline_check" CHECK ("scaling_progress"."current_baseline" > 0),
	CONSTRAINT "scaling_progress_generation_number_check" CHECK ("scaling_progress"."generation_number" >= 1),
	CONSTRAINT "scaling_progress_paid_qualifying_payout_count_check" CHECK ("scaling_progress"."paid_qualifying_payout_count" BETWEEN 0 AND 2),
	CONSTRAINT "scaling_progress_version_check" CHECK ("scaling_progress"."version" >= 0)
);
--> statement-breakpoint
CREATE TABLE "scaling_reviews" (
	"id" uuid PRIMARY KEY NOT NULL,
	"funded_account_id" uuid NOT NULL,
	"generation_id" uuid NOT NULL,
	"from_level" smallint NOT NULL,
	"from_size" numeric(24, 8) NOT NULL,
	"proposed_level" smallint NOT NULL,
	"proposed_size" numeric(24, 8) NOT NULL,
	"decision" text NOT NULL,
	"admin_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"risk_snapshot" jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "scaling_reviews_from_level_check" CHECK ("scaling_reviews"."from_level" BETWEEN 0 AND 4),
	CONSTRAINT "scaling_reviews_proposed_level_check" CHECK ("scaling_reviews"."proposed_level" BETWEEN 1 AND 5),
	CONSTRAINT "scaling_reviews_from_size_check" CHECK ("scaling_reviews"."from_size" > 0),
	CONSTRAINT "scaling_reviews_proposed_size_check" CHECK ("scaling_reviews"."proposed_size" > 0),
	CONSTRAINT "scaling_reviews_decision_check" CHECK ("scaling_reviews"."decision" IN ('APPROVE', 'HOLD', 'REJECT_CONTINUE', 'REJECT_BREACH'))
);
--> statement-breakpoint
CREATE TABLE "scaling_target_operations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"funded_account_id" uuid NOT NULL,
	"scaling_cycle_id" uuid NOT NULL,
	"operation_key" text NOT NULL,
	"trigger_equity" numeric(24, 8) NOT NULL,
	"target_equity" numeric(24, 8) NOT NULL,
	"status" text NOT NULL,
	"triggered_at" timestamp with time zone NOT NULL,
	"completed_at" timestamp with time zone,
	"last_error_code" text,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"version" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "scaling_target_operations_scaling_cycle_id_unique" UNIQUE("scaling_cycle_id"),
	CONSTRAINT "scaling_target_operations_operation_key_unique" UNIQUE("operation_key"),
	CONSTRAINT "scaling_target_operations_trigger_equity_check" CHECK ("scaling_target_operations"."trigger_equity" > 0),
	CONSTRAINT "scaling_target_operations_target_equity_check" CHECK ("scaling_target_operations"."target_equity" > 0),
	CONSTRAINT "scaling_target_operations_version_check" CHECK ("scaling_target_operations"."version" >= 0),
	CONSTRAINT "scaling_target_operations_status_check" CHECK ("scaling_target_operations"."status" IN ('CLAIMED', 'CANCELLING_ORDERS', 'CLOSING_POSITIONS', 'SETTLING', 'LOCKED', 'COMPLETED', 'FAILED'))
);
--> statement-breakpoint
ALTER TABLE "funded_account_instances" ADD CONSTRAINT "funded_account_instances_funded_account_id_funded_accounts_id_fk" FOREIGN KEY ("funded_account_id") REFERENCES "public"."funded_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "funded_account_instances" ADD CONSTRAINT "funded_account_instances_trading_account_id_trading_accounts_id_fk" FOREIGN KEY ("trading_account_id") REFERENCES "public"."trading_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "funded_accounts" ADD CONSTRAINT "funded_accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "funded_accounts" ADD CONSTRAINT "funded_accounts_source_challenge_id_challenges_id_fk" FOREIGN KEY ("source_challenge_id") REFERENCES "public"."challenges"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "funded_mode_selections" ADD CONSTRAINT "funded_mode_selections_funded_account_id_funded_accounts_id_fk" FOREIGN KEY ("funded_account_id") REFERENCES "public"."funded_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "funded_mode_selections" ADD CONSTRAINT "funded_mode_selections_selected_by_user_id_users_id_fk" FOREIGN KEY ("selected_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scaling_cycles" ADD CONSTRAINT "scaling_cycles_scaling_generation_id_scaling_generations_id_fk" FOREIGN KEY ("scaling_generation_id") REFERENCES "public"."scaling_generations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scaling_generations" ADD CONSTRAINT "scaling_generations_funded_account_id_funded_accounts_id_fk" FOREIGN KEY ("funded_account_id") REFERENCES "public"."funded_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scaling_progress" ADD CONSTRAINT "scaling_progress_funded_account_id_funded_accounts_id_fk" FOREIGN KEY ("funded_account_id") REFERENCES "public"."funded_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scaling_reviews" ADD CONSTRAINT "scaling_reviews_funded_account_id_funded_accounts_id_fk" FOREIGN KEY ("funded_account_id") REFERENCES "public"."funded_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scaling_reviews" ADD CONSTRAINT "scaling_reviews_generation_id_scaling_generations_id_fk" FOREIGN KEY ("generation_id") REFERENCES "public"."scaling_generations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scaling_reviews" ADD CONSTRAINT "scaling_reviews_admin_id_admin_identities_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."admin_identities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scaling_target_operations" ADD CONSTRAINT "scaling_target_operations_funded_account_id_funded_accounts_id_fk" FOREIGN KEY ("funded_account_id") REFERENCES "public"."funded_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scaling_target_operations" ADD CONSTRAINT "scaling_target_operations_scaling_cycle_id_scaling_cycles_id_fk" FOREIGN KEY ("scaling_cycle_id") REFERENCES "public"."scaling_cycles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "funded_accounts_user_status_idx" ON "funded_accounts" USING btree ("user_id","status");--> statement-breakpoint
CREATE INDEX "funded_accounts_mode_status_idx" ON "funded_accounts" USING btree ("mode","status");--> statement-breakpoint
CREATE INDEX "scaling_reviews_funded_created_idx" ON "scaling_reviews" USING btree ("funded_account_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "scaling_target_operations_status_triggered_idx" ON "scaling_target_operations" USING btree ("status","triggered_at");