CREATE TABLE "funded_resets" (
	"id" uuid PRIMARY KEY NOT NULL,
	"funded_account_id" uuid NOT NULL,
	"previous_instance_id" uuid NOT NULL,
	"new_instance_id" uuid,
	"reset_price" numeric(24, 8) NOT NULL,
	"price_currency" text NOT NULL,
	"status" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"applied_at" timestamp with time zone,
	"version" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "funded_resets_idempotency_key_unique" UNIQUE("idempotency_key"),
	CONSTRAINT "funded_resets_reset_price_check" CHECK ("funded_resets"."reset_price" > 0),
	CONSTRAINT "funded_resets_price_currency_check" CHECK ("funded_resets"."price_currency" = 'USD'),
	CONSTRAINT "funded_resets_version_check" CHECK ("funded_resets"."version" >= 0)
);
--> statement-breakpoint
CREATE TABLE "payment_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"payment_id" uuid,
	"provider" text NOT NULL,
	"provider_event_id" text NOT NULL,
	"normalized_status" text NOT NULL,
	"payload_hash" text NOT NULL,
	"safe_metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"received_at" timestamp with time zone NOT NULL,
	"processed_at" timestamp with time zone,
	CONSTRAINT "payment_events_provider_event_unique" UNIQUE("provider","provider_event_id")
);
--> statement-breakpoint
CREATE TABLE "payment_mismatch_reviews" (
	"id" uuid PRIMARY KEY NOT NULL,
	"payment_id" uuid NOT NULL,
	"admin_id" uuid NOT NULL,
	"decision" text NOT NULL,
	"reason" text NOT NULL,
	"expected_asset_quantity" numeric(24, 8) NOT NULL,
	"received_asset_quantity" numeric(24, 8) NOT NULL,
	"asset" text NOT NULL,
	"network" text,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "payment_mismatch_reviews_expected_asset_quantity_check" CHECK ("payment_mismatch_reviews"."expected_asset_quantity" > 0),
	CONSTRAINT "payment_mismatch_reviews_received_asset_quantity_check" CHECK ("payment_mismatch_reviews"."received_asset_quantity" >= 0),
	CONSTRAINT "payment_mismatch_reviews_asset_check" CHECK ("payment_mismatch_reviews"."asset" IN ('BTC', 'USDT'))
);
--> statement-breakpoint
CREATE TABLE "payments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"public_payment_id" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"user_id" uuid NOT NULL,
	"purpose" text NOT NULL,
	"challenge_order_id" uuid,
	"funded_reset_id" uuid,
	"asset" text NOT NULL,
	"network" text,
	"expected_asset_quantity" numeric(24, 8),
	"received_asset_quantity" numeric(24, 8),
	"status" text NOT NULL,
	"provider" text NOT NULL,
	"provider_reference" text,
	"provider_status" text,
	"provider_metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"expires_at" timestamp with time zone,
	"detected_at" timestamp with time zone,
	"confirmed_at" timestamp with time zone,
	"reconciled_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"version" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "payments_public_payment_id_unique" UNIQUE("public_payment_id"),
	CONSTRAINT "payments_idempotency_key_unique" UNIQUE("idempotency_key"),
	CONSTRAINT "payments_asset_check" CHECK ("payments"."asset" IN ('BTC', 'USDT')),
	CONSTRAINT "payments_purpose_check" CHECK ("payments"."purpose" IN ('CHALLENGE_PURCHASE', 'FUNDED_RESET')),
	CONSTRAINT "payments_status_check" CHECK ("payments"."status" IN ('CREATED', 'AWAITING_PAYMENT', 'DETECTED', 'CONFIRMING', 'CONFIRMED', 'MISMATCH_REVIEW', 'EXPIRED', 'FAILED', 'REFUNDED')),
	CONSTRAINT "payments_expected_asset_quantity_check" CHECK ("payments"."expected_asset_quantity" IS NULL OR "payments"."expected_asset_quantity" > 0),
	CONSTRAINT "payments_received_asset_quantity_check" CHECK ("payments"."received_asset_quantity" IS NULL OR "payments"."received_asset_quantity" >= 0),
	CONSTRAINT "payments_version_check" CHECK ("payments"."version" >= 0),
	CONSTRAINT "payments_purpose_relation_check" CHECK (("payments"."purpose" = 'CHALLENGE_PURCHASE' AND "payments"."challenge_order_id" IS NOT NULL AND "payments"."funded_reset_id" IS NULL) OR ("payments"."purpose" = 'FUNDED_RESET' AND "payments"."challenge_order_id" IS NULL AND "payments"."funded_reset_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "refunds" (
	"id" uuid PRIMARY KEY NOT NULL,
	"payment_id" uuid NOT NULL,
	"asset_quantity" numeric(24, 8) NOT NULL,
	"asset" text NOT NULL,
	"network" text NOT NULL,
	"status" text NOT NULL,
	"reason" text NOT NULL,
	"admin_id" uuid NOT NULL,
	"provider" text,
	"provider_reference" text,
	"provider_outcome_state" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"completed_at" timestamp with time zone,
	"last_reconciled_at" timestamp with time zone,
	"version" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "refunds_idempotency_key_unique" UNIQUE("idempotency_key"),
	CONSTRAINT "refunds_asset_quantity_check" CHECK ("refunds"."asset_quantity" > 0),
	CONSTRAINT "refunds_asset_check" CHECK ("refunds"."asset" IN ('BTC', 'USDT')),
	CONSTRAINT "refunds_provider_outcome_state_check" CHECK ("refunds"."provider_outcome_state" IN ('PENDING', 'CONFIRMED', 'REJECTED', 'UNKNOWN')),
	CONSTRAINT "refunds_version_check" CHECK ("refunds"."version" >= 0)
);
--> statement-breakpoint
CREATE TABLE "balance_adjustments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"trading_account_id" uuid NOT NULL,
	"ledger_transaction_id" uuid NOT NULL,
	"direction" text NOT NULL,
	"amount" numeric(24, 8) NOT NULL,
	"before_balance" numeric(24, 8) NOT NULL,
	"after_balance" numeric(24, 8) NOT NULL,
	"reason" text NOT NULL,
	"admin_id" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "balance_adjustments_ledger_transaction_id_unique" UNIQUE("ledger_transaction_id"),
	CONSTRAINT "balance_adjustments_direction_check" CHECK ("balance_adjustments"."direction" IN ('DEBIT', 'CREDIT')),
	CONSTRAINT "balance_adjustments_amount_check" CHECK ("balance_adjustments"."amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "ledger_entries" (
	"id" uuid PRIMARY KEY NOT NULL,
	"ledger_transaction_id" uuid NOT NULL,
	"ledger_scope" text NOT NULL,
	"account_id" uuid,
	"user_id" uuid,
	"entry_type" text NOT NULL,
	"direction" text NOT NULL,
	"amount" numeric(24, 8) NOT NULL,
	"currency" text NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "ledger_entries_direction_check" CHECK ("ledger_entries"."direction" IN ('DEBIT', 'CREDIT')),
	CONSTRAINT "ledger_entries_amount_check" CHECK ("ledger_entries"."amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "ledger_transactions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"transaction_type" text NOT NULL,
	"source_type" text NOT NULL,
	"source_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"status" text NOT NULL,
	"description" text,
	"occurred_at" timestamp with time zone NOT NULL,
	"posted_at" timestamp with time zone,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "ledger_transactions_idempotency_key_unique" UNIQUE("idempotency_key"),
	CONSTRAINT "ledger_transactions_status_check" CHECK ("ledger_transactions"."status" IN ('PENDING', 'POSTED', 'REVERSED', 'FAILED'))
);
--> statement-breakpoint
CREATE TABLE "payout_provider_transfers" (
	"id" uuid PRIMARY KEY NOT NULL,
	"payout_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"provider_idempotency_key" text NOT NULL,
	"provider_reference" text,
	"status" text NOT NULL,
	"outcome_state" text NOT NULL,
	"request_fingerprint" text NOT NULL,
	"asset_quantity" numeric(24, 8) NOT NULL,
	"asset" text NOT NULL,
	"network" text NOT NULL,
	"network_fee_quantity" numeric(24, 8),
	"network_fee_asset" text,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"last_reconciled_at" timestamp with time zone,
	"version" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "payout_provider_transfers_payout_id_unique" UNIQUE("payout_id"),
	CONSTRAINT "payout_provider_transfers_provider_idempotency_key_unique" UNIQUE("provider_idempotency_key"),
	CONSTRAINT "payout_provider_transfers_asset_quantity_check" CHECK ("payout_provider_transfers"."asset_quantity" > 0),
	CONSTRAINT "payout_provider_transfers_asset_check" CHECK ("payout_provider_transfers"."asset" IN ('BTC', 'USDT')),
	CONSTRAINT "payout_provider_transfers_outcome_state_check" CHECK ("payout_provider_transfers"."outcome_state" IN ('CONFIRMED', 'REJECTED', 'UNKNOWN', 'PENDING')),
	CONSTRAINT "payout_provider_transfers_network_fee_quantity_check" CHECK ("payout_provider_transfers"."network_fee_quantity" IS NULL OR "payout_provider_transfers"."network_fee_quantity" >= 0),
	CONSTRAINT "payout_provider_transfers_network_fee_asset_check" CHECK ("payout_provider_transfers"."network_fee_asset" IS NULL OR "payout_provider_transfers"."network_fee_asset" IN ('BTC', 'USDT')),
	CONSTRAINT "payout_provider_transfers_network_fee_pair_check" CHECK (("payout_provider_transfers"."network_fee_quantity" IS NULL AND "payout_provider_transfers"."network_fee_asset" IS NULL) OR ("payout_provider_transfers"."network_fee_quantity" IS NOT NULL AND "payout_provider_transfers"."network_fee_asset" IS NOT NULL)),
	CONSTRAINT "payout_provider_transfers_version_check" CHECK ("payout_provider_transfers"."version" >= 0)
);
--> statement-breakpoint
CREATE TABLE "payout_requests" (
	"id" uuid PRIMARY KEY NOT NULL,
	"public_payout_id" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"user_id" uuid NOT NULL,
	"payout_type" text NOT NULL,
	"funded_account_id" uuid NOT NULL,
	"scaling_cycle_id" uuid,
	"requested_gross_amount" numeric(24, 8) NOT NULL,
	"eligible_gross_amount_snapshot" numeric(24, 8) NOT NULL,
	"eligibility_snapshot" jsonb NOT NULL,
	"reserved_gross_amount" numeric(24, 8) DEFAULT 0 NOT NULL,
	"approved_gross_amount" numeric(24, 8),
	"trader_net_amount" numeric(24, 8),
	"firm_share" numeric(24, 8),
	"forfeited_amount" numeric(24, 8) DEFAULT 0 NOT NULL,
	"amount_currency" text NOT NULL,
	"split_trader_pct" numeric(12, 8),
	"split_firm_pct" numeric(12, 8),
	"asset" text NOT NULL,
	"network" text NOT NULL,
	"wallet_address_encrypted" text NOT NULL,
	"wallet_normalized_hash" text NOT NULL,
	"status" text NOT NULL,
	"requested_at" timestamp with time zone NOT NULL,
	"review_started_at" timestamp with time zone,
	"approved_at" timestamp with time zone,
	"processing_at" timestamp with time zone,
	"paid_at" timestamp with time zone,
	"rejected_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"version" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "payout_requests_public_payout_id_unique" UNIQUE("public_payout_id"),
	CONSTRAINT "payout_requests_idempotency_key_unique" UNIQUE("idempotency_key"),
	CONSTRAINT "payout_requests_payout_type_check" CHECK ("payout_requests"."payout_type" IN ('FUNDED_NON_SCALING', 'FUNDED_SCALING')),
	CONSTRAINT "payout_requests_relation_check" CHECK (("payout_requests"."payout_type" = 'FUNDED_NON_SCALING' AND "payout_requests"."funded_account_id" IS NOT NULL AND "payout_requests"."scaling_cycle_id" IS NULL) OR ("payout_requests"."payout_type" = 'FUNDED_SCALING' AND "payout_requests"."funded_account_id" IS NOT NULL AND "payout_requests"."scaling_cycle_id" IS NOT NULL)),
	CONSTRAINT "payout_requests_status_check" CHECK ("payout_requests"."status" IN ('REQUESTED', 'UNDER_REVIEW', 'APPROVED', 'PROCESSING', 'PAID', 'REJECTED', 'CANCELLED')),
	CONSTRAINT "payout_requests_amount_currency_check" CHECK ("payout_requests"."amount_currency" = 'USD'),
	CONSTRAINT "payout_requests_asset_check" CHECK ("payout_requests"."asset" IN ('BTC', 'USDT')),
	CONSTRAINT "payout_requests_requested_gross_amount_check" CHECK ("payout_requests"."requested_gross_amount" > 0),
	CONSTRAINT "payout_requests_eligible_gross_amount_snapshot_check" CHECK ("payout_requests"."eligible_gross_amount_snapshot" >= 0),
	CONSTRAINT "payout_requests_requested_not_above_eligible_check" CHECK ("payout_requests"."requested_gross_amount" <= "payout_requests"."eligible_gross_amount_snapshot"),
	CONSTRAINT "payout_requests_reserved_gross_amount_check" CHECK ("payout_requests"."reserved_gross_amount" >= 0 AND "payout_requests"."reserved_gross_amount" <= "payout_requests"."requested_gross_amount"),
	CONSTRAINT "payout_requests_approved_gross_amount_check" CHECK ("payout_requests"."approved_gross_amount" IS NULL OR ("payout_requests"."approved_gross_amount" >= 0 AND "payout_requests"."approved_gross_amount" <= "payout_requests"."requested_gross_amount" AND "payout_requests"."approved_gross_amount" <= "payout_requests"."eligible_gross_amount_snapshot")),
	CONSTRAINT "payout_requests_trader_net_amount_check" CHECK ("payout_requests"."trader_net_amount" IS NULL OR "payout_requests"."trader_net_amount" >= 0),
	CONSTRAINT "payout_requests_firm_share_check" CHECK ("payout_requests"."firm_share" IS NULL OR "payout_requests"."firm_share" >= 0),
	CONSTRAINT "payout_requests_forfeited_amount_check" CHECK ("payout_requests"."forfeited_amount" >= 0 AND "payout_requests"."forfeited_amount" <= "payout_requests"."requested_gross_amount"),
	CONSTRAINT "payout_requests_split_trader_pct_check" CHECK ("payout_requests"."split_trader_pct" IS NULL OR "payout_requests"."split_trader_pct" BETWEEN 0 AND 100),
	CONSTRAINT "payout_requests_split_firm_pct_check" CHECK ("payout_requests"."split_firm_pct" IS NULL OR "payout_requests"."split_firm_pct" BETWEEN 0 AND 100),
	CONSTRAINT "payout_requests_version_check" CHECK ("payout_requests"."version" >= 0)
);
--> statement-breakpoint
CREATE TABLE "payout_reviews" (
	"id" uuid PRIMARY KEY NOT NULL,
	"payout_id" uuid NOT NULL,
	"admin_id" uuid NOT NULL,
	"decision" text NOT NULL,
	"original_requested_amount" numeric(24, 8) NOT NULL,
	"eligible_amount_snapshot" numeric(24, 8) NOT NULL,
	"approved_amount" numeric(24, 8),
	"forfeited_amount" numeric(24, 8),
	"profit_treatment" text,
	"internal_reason" text NOT NULL,
	"customer_safe_reason" text,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "payout_reviews_decision_check" CHECK ("payout_reviews"."decision" IN ('APPROVE_EXACT', 'APPROVE_REDUCED', 'REJECT_KEEP', 'REJECT_FORFEIT', 'CANCEL')),
	CONSTRAINT "payout_reviews_profit_treatment_check" CHECK ("payout_reviews"."profit_treatment" IS NULL OR "payout_reviews"."profit_treatment" IN ('KEEP', 'FORFEIT')),
	CONSTRAINT "payout_reviews_original_requested_amount_check" CHECK ("payout_reviews"."original_requested_amount" > 0),
	CONSTRAINT "payout_reviews_eligible_amount_snapshot_check" CHECK ("payout_reviews"."eligible_amount_snapshot" >= 0),
	CONSTRAINT "payout_reviews_approved_amount_check" CHECK ("payout_reviews"."approved_amount" IS NULL OR "payout_reviews"."approved_amount" >= 0),
	CONSTRAINT "payout_reviews_forfeited_amount_check" CHECK ("payout_reviews"."forfeited_amount" IS NULL OR "payout_reviews"."forfeited_amount" >= 0)
);
--> statement-breakpoint
CREATE TABLE "payout_status_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"payout_id" uuid NOT NULL,
	"from_status" text,
	"to_status" text NOT NULL,
	"actor_type" text NOT NULL,
	"actor_id" uuid,
	"reason" text,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "payout_status_events_from_status_check" CHECK ("payout_status_events"."from_status" IS NULL OR "payout_status_events"."from_status" IN ('REQUESTED', 'UNDER_REVIEW', 'APPROVED', 'PROCESSING', 'PAID', 'REJECTED', 'CANCELLED')),
	CONSTRAINT "payout_status_events_to_status_check" CHECK ("payout_status_events"."to_status" IN ('REQUESTED', 'UNDER_REVIEW', 'APPROVED', 'PROCESSING', 'PAID', 'REJECTED', 'CANCELLED'))
);
--> statement-breakpoint
ALTER TABLE "payment_events" ADD CONSTRAINT "payment_events_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_mismatch_reviews" ADD CONSTRAINT "payment_mismatch_reviews_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_mismatch_reviews" ADD CONSTRAINT "payment_mismatch_reviews_admin_id_admin_identities_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."admin_identities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_challenge_order_id_challenge_orders_id_fk" FOREIGN KEY ("challenge_order_id") REFERENCES "public"."challenge_orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_funded_reset_id_funded_resets_id_fk" FOREIGN KEY ("funded_reset_id") REFERENCES "public"."funded_resets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_admin_id_admin_identities_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."admin_identities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "funded_resets" ADD CONSTRAINT "funded_resets_funded_account_id_funded_accounts_id_fk" FOREIGN KEY ("funded_account_id") REFERENCES "public"."funded_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "funded_resets" ADD CONSTRAINT "funded_resets_previous_instance_id_funded_account_instances_id_fk" FOREIGN KEY ("previous_instance_id") REFERENCES "public"."funded_account_instances"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "funded_resets" ADD CONSTRAINT "funded_resets_new_instance_id_funded_account_instances_id_fk" FOREIGN KEY ("new_instance_id") REFERENCES "public"."funded_account_instances"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "balance_adjustments" ADD CONSTRAINT "balance_adjustments_trading_account_id_trading_accounts_id_fk" FOREIGN KEY ("trading_account_id") REFERENCES "public"."trading_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "balance_adjustments" ADD CONSTRAINT "balance_adjustments_ledger_transaction_id_ledger_transactions_id_fk" FOREIGN KEY ("ledger_transaction_id") REFERENCES "public"."ledger_transactions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "balance_adjustments" ADD CONSTRAINT "balance_adjustments_admin_id_admin_identities_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."admin_identities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_ledger_transaction_id_ledger_transactions_id_fk" FOREIGN KEY ("ledger_transaction_id") REFERENCES "public"."ledger_transactions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD CONSTRAINT "ledger_entries_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payout_provider_transfers" ADD CONSTRAINT "payout_provider_transfers_payout_id_payout_requests_id_fk" FOREIGN KEY ("payout_id") REFERENCES "public"."payout_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payout_requests" ADD CONSTRAINT "payout_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payout_requests" ADD CONSTRAINT "payout_requests_funded_account_id_funded_accounts_id_fk" FOREIGN KEY ("funded_account_id") REFERENCES "public"."funded_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payout_requests" ADD CONSTRAINT "payout_requests_scaling_cycle_id_scaling_cycles_id_fk" FOREIGN KEY ("scaling_cycle_id") REFERENCES "public"."scaling_cycles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payout_reviews" ADD CONSTRAINT "payout_reviews_payout_id_payout_requests_id_fk" FOREIGN KEY ("payout_id") REFERENCES "public"."payout_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payout_reviews" ADD CONSTRAINT "payout_reviews_admin_id_admin_identities_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."admin_identities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payout_status_events" ADD CONSTRAINT "payout_status_events_payout_id_payout_requests_id_fk" FOREIGN KEY ("payout_id") REFERENCES "public"."payout_requests"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payment_events_payment_idx" ON "payment_events" USING btree ("payment_id");--> statement-breakpoint
CREATE INDEX "payment_mismatch_reviews_payment_created_idx" ON "payment_mismatch_reviews" USING btree ("payment_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "payments_provider_reference_unique" ON "payments" USING btree ("provider","provider_reference") WHERE "payments"."provider_reference" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "payments_user_created_idx" ON "payments" USING btree ("user_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "payments_status_created_idx" ON "payments" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "payments_challenge_order_idx" ON "payments" USING btree ("challenge_order_id");--> statement-breakpoint
CREATE INDEX "payments_funded_reset_idx" ON "payments" USING btree ("funded_reset_id");--> statement-breakpoint
CREATE INDEX "refunds_payment_created_idx" ON "refunds" USING btree ("payment_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "refunds_outcome_reconcile_idx" ON "refunds" USING btree ("provider_outcome_state","last_reconciled_at");--> statement-breakpoint
CREATE INDEX "funded_resets_account_created_idx" ON "funded_resets" USING btree ("funded_account_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "balance_adjustments_account_created_idx" ON "balance_adjustments" USING btree ("trading_account_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "ledger_entries_transaction_idx" ON "ledger_entries" USING btree ("ledger_transaction_id");--> statement-breakpoint
CREATE INDEX "ledger_entries_scope_account_created_idx" ON "ledger_entries" USING btree ("ledger_scope","account_id","created_at");--> statement-breakpoint
CREATE INDEX "ledger_entries_user_created_idx" ON "ledger_entries" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "ledger_transactions_source_idx" ON "ledger_transactions" USING btree ("source_type","source_id");--> statement-breakpoint
CREATE INDEX "ledger_transactions_status_created_idx" ON "ledger_transactions" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "payout_provider_transfers_outcome_reconcile_idx" ON "payout_provider_transfers" USING btree ("outcome_state","last_reconciled_at");--> statement-breakpoint
CREATE UNIQUE INDEX "payout_requests_active_funded_account_unique" ON "payout_requests" USING btree ("funded_account_id") WHERE "payout_requests"."payout_type" IN ('FUNDED_NON_SCALING', 'FUNDED_SCALING') AND "payout_requests"."status" IN ('REQUESTED', 'UNDER_REVIEW', 'APPROVED', 'PROCESSING');--> statement-breakpoint
CREATE UNIQUE INDEX "payout_requests_active_paid_scaling_cycle_unique" ON "payout_requests" USING btree ("scaling_cycle_id") WHERE "payout_requests"."scaling_cycle_id" IS NOT NULL AND "payout_requests"."status" IN ('REQUESTED', 'UNDER_REVIEW', 'APPROVED', 'PROCESSING', 'PAID');--> statement-breakpoint
CREATE INDEX "payout_requests_user_requested_idx" ON "payout_requests" USING btree ("user_id","requested_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "payout_requests_status_requested_idx" ON "payout_requests" USING btree ("status","requested_at");--> statement-breakpoint
CREATE INDEX "payout_requests_funded_requested_idx" ON "payout_requests" USING btree ("funded_account_id","requested_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "payout_requests_scaling_cycle_idx" ON "payout_requests" USING btree ("scaling_cycle_id");--> statement-breakpoint
CREATE INDEX "payout_reviews_payout_created_idx" ON "payout_reviews" USING btree ("payout_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "payout_status_events_payout_created_idx" ON "payout_status_events" USING btree ("payout_id","created_at");
