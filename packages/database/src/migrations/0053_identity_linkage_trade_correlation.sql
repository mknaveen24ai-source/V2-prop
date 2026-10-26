-- F-01 / F-02 (D-18, D-37, D-38, D-39): identity linkage signals and fraud-scan watermarks.
-- Forward-only and purely additive: two new tables, their constraints and indexes.
--
-- identity_signals holds one blind-indexed linkage signal per user: the HMAC-SHA256 (keyed with
-- IDENTITY_LINKAGE_HMAC_KEY_BASE64, domain-separated by signal type) of a canonical KYC identity,
-- payout wallet, device id, IP prefix, email or phone. The raw value is never stored, so a leak of
-- this table alone reveals nothing and equal hashes still prove two users share a signal. Rows are
-- plain (no immutability guard): the data-subject erasure function deletes an erased user's
-- signals, and a signal is simply re-observed (last_seen_at) rather than rewritten.
--
-- fraud_scan_state keeps one watermark per detector so scans are incremental and resumable.
CREATE TABLE "identity_signals" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"signal_type" text NOT NULL,
	"signal_hash" text NOT NULL,
	"source" text NOT NULL,
	"first_seen_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	CONSTRAINT "identity_signals_user_type_hash_unique" UNIQUE("user_id","signal_type","signal_hash"),
	CONSTRAINT "identity_signals_type_check" CHECK ("signal_type" IN ('KYC_IDENTITY', 'PAYOUT_WALLET', 'DEVICE', 'IP', 'EMAIL', 'PHONE')),
	CONSTRAINT "identity_signals_hash_check" CHECK ("signal_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "identity_signals_source_check" CHECK (length("source") BETWEEN 1 AND 64),
	CONSTRAINT "identity_signals_seen_check" CHECK ("last_seen_at" >= "first_seen_at")
);
--> statement-breakpoint
ALTER TABLE "identity_signals" ADD CONSTRAINT "identity_signals_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
-- Linkage lookup: every user that shares a signal.
CREATE INDEX "identity_signals_type_hash_idx" ON "identity_signals" USING btree ("signal_type","signal_hash");
--> statement-breakpoint
-- Incremental scans read the signals observed since the watermark.
CREATE INDEX "identity_signals_last_seen_idx" ON "identity_signals" USING btree ("last_seen_at");
--> statement-breakpoint
CREATE TABLE "fraud_scan_state" (
	"scan_name" text PRIMARY KEY NOT NULL,
	"watermark_at" timestamp with time zone NOT NULL,
	"last_started_at" timestamp with time zone NOT NULL,
	"last_completed_at" timestamp with time zone NOT NULL,
	"last_stats" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "fraud_scan_state_name_check" CHECK ("scan_name" IN ('IDENTITY_SIGNAL_SYNC', 'IDENTITY_LINKAGE', 'TRADE_CORRELATION')),
	CONSTRAINT "fraud_scan_state_stats_object_check" CHECK (jsonb_typeof("last_stats") = 'object'),
	CONSTRAINT "fraud_scan_state_order_check" CHECK ("last_completed_at" >= "last_started_at")
);
--> statement-breakpoint
-- Trade-correlation scans look up the flags already recorded for an account pair and type before
-- recording a new one (a first scan over a large history looks up tens of thousands of pairs).
CREATE INDEX "risk_flags_trade_correlation_accounts_idx" ON "risk_flags" USING btree ("flag_type","trading_account_ids") WHERE "detector" = 'TRADE_CORRELATION';
