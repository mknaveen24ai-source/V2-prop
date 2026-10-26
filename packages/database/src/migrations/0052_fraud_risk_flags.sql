-- F-01 / F-02 / P-02 (D-07, D-18, D-37, D-38, D-44): durable fraud and payout-integrity risk flags.
-- Forward-only and purely additive: one new table, its constraints, indexes and guard triggers.
--
-- A flag records what a detector found (type, score, evidence) about one subject user and any
-- related users. When holds_payouts is true, an OPEN or CONFIRMED flag blocks every payout of
-- every user it names from progressing toward money leaving (approve, mark processing, paid).
-- Only an admin review moves OPEN to CLEARED (hold released) or CONFIRMED (violation confirmed,
-- hold kept); both are final. Evidence is immutable and content-addressed; rows are never
-- deleted. dedupe_key makes every detector idempotent: re-running it never duplicates a flag
-- and never reopens one an admin already reviewed.
CREATE TABLE "risk_flags" (
	"id" uuid PRIMARY KEY NOT NULL,
	"flag_type" text NOT NULL,
	"detector" text NOT NULL,
	"dedupe_key" text NOT NULL,
	"subject_user_id" uuid NOT NULL,
	"related_user_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"trading_account_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"payout_id" uuid,
	"score" integer NOT NULL,
	"holds_payouts" boolean NOT NULL,
	"evidence" jsonb NOT NULL,
	"evidence_sha256" text NOT NULL,
	"status" text DEFAULT 'OPEN' NOT NULL,
	"detected_at" timestamp with time zone NOT NULL,
	"reviewed_by_admin_id" uuid,
	"review_reason" text,
	"reviewed_at" timestamp with time zone,
	"version" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "risk_flags_dedupe_key_unique" UNIQUE("dedupe_key"),
	CONSTRAINT "risk_flags_type_check" CHECK ("flag_type" IN ('IDENTITY_LINK', 'LINKED_CAPITAL_LIMIT',
		'OWN_ACCOUNT_HEDGING', 'CROSS_ACCOUNT_HEDGING', 'CROSS_ACCOUNT_COPY', 'PAYOUT_RECONCILIATION_MISMATCH')),
	CONSTRAINT "risk_flags_detector_check" CHECK ("detector" IN ('IDENTITY_LINKAGE', 'TRADE_CORRELATION', 'PAYOUT_RECONCILIATION')),
	CONSTRAINT "risk_flags_dedupe_key_check" CHECK (length("dedupe_key") BETWEEN 1 AND 300),
	CONSTRAINT "risk_flags_score_check" CHECK ("score" BETWEEN 0 AND 100),
	CONSTRAINT "risk_flags_subject_not_related_check" CHECK (NOT ("subject_user_id" = ANY("related_user_ids"))),
	CONSTRAINT "risk_flags_evidence_object_check" CHECK (jsonb_typeof("evidence") = 'object'),
	-- The digest is bound to the stored content, so neither can be replaced independently.
	CONSTRAINT "risk_flags_evidence_sha256_check" CHECK ("evidence_sha256" = encode(sha256(convert_to("evidence"::text, 'UTF8')), 'hex')),
	CONSTRAINT "risk_flags_status_check" CHECK ("status" IN ('OPEN', 'CLEARED', 'CONFIRMED')),
	CONSTRAINT "risk_flags_version_check" CHECK ("version" >= 0),
	CONSTRAINT "risk_flags_review_reason_check" CHECK ("review_reason" IS NULL OR length("review_reason") BETWEEN 20 AND 4000),
	CONSTRAINT "risk_flags_review_check" CHECK (
		("status" = 'OPEN' AND "reviewed_by_admin_id" IS NULL AND "review_reason" IS NULL AND "reviewed_at" IS NULL)
		OR ("status" IN ('CLEARED', 'CONFIRMED') AND "reviewed_by_admin_id" IS NOT NULL
			AND "review_reason" IS NOT NULL AND "reviewed_at" IS NOT NULL AND "reviewed_at" >= "detected_at")),
	CONSTRAINT "risk_flags_payout_type_check" CHECK (
		("flag_type" = 'PAYOUT_RECONCILIATION_MISMATCH') = ("payout_id" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "risk_flags" ADD CONSTRAINT "risk_flags_subject_user_id_users_id_fk" FOREIGN KEY ("subject_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "risk_flags" ADD CONSTRAINT "risk_flags_payout_id_payout_requests_id_fk" FOREIGN KEY ("payout_id") REFERENCES "public"."payout_requests"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "risk_flags" ADD CONSTRAINT "risk_flags_reviewed_by_admin_id_admin_identities_id_fk" FOREIGN KEY ("reviewed_by_admin_id") REFERENCES "public"."admin_identities"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
-- Payout gate: one user's holding flags, by subject or by membership in a related group.
CREATE INDEX "risk_flags_subject_hold_idx" ON "risk_flags" USING btree ("subject_user_id") WHERE "holds_payouts" AND "status" IN ('OPEN', 'CONFIRMED');
--> statement-breakpoint
CREATE INDEX "risk_flags_related_hold_idx" ON "risk_flags" USING gin ("related_user_ids") WHERE "holds_payouts" AND "status" IN ('OPEN', 'CONFIRMED');
--> statement-breakpoint
-- Keyset-paged Admin review queue and per-user history.
CREATE INDEX "risk_flags_open_queue_idx" ON "risk_flags" USING btree ("detected_at" DESC, "id" DESC) WHERE "status" = 'OPEN';
--> statement-breakpoint
CREATE INDEX "risk_flags_subject_history_idx" ON "risk_flags" USING btree ("subject_user_id", "detected_at" DESC, "id" DESC);
--> statement-breakpoint
CREATE INDEX "risk_flags_related_users_idx" ON "risk_flags" USING gin ("related_user_ids");
--> statement-breakpoint
CREATE FUNCTION public.guard_risk_flag() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'RISK_FLAG_IMMUTABLE: risk flags are never deleted' USING ERRCODE = '23514';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.flag_type IS DISTINCT FROM OLD.flag_type
     OR NEW.detector IS DISTINCT FROM OLD.detector OR NEW.dedupe_key IS DISTINCT FROM OLD.dedupe_key
     OR NEW.subject_user_id IS DISTINCT FROM OLD.subject_user_id
     OR NEW.related_user_ids IS DISTINCT FROM OLD.related_user_ids
     OR NEW.trading_account_ids IS DISTINCT FROM OLD.trading_account_ids
     OR NEW.payout_id IS DISTINCT FROM OLD.payout_id OR NEW.score IS DISTINCT FROM OLD.score
     OR NEW.holds_payouts IS DISTINCT FROM OLD.holds_payouts
     OR NEW.evidence IS DISTINCT FROM OLD.evidence OR NEW.evidence_sha256 IS DISTINCT FROM OLD.evidence_sha256
     OR NEW.detected_at IS DISTINCT FROM OLD.detected_at THEN
    RAISE EXCEPTION 'RISK_FLAG_IMMUTABLE: detection evidence is immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD.status <> 'OPEN' THEN
    RAISE EXCEPTION 'RISK_FLAG_FINAL: a reviewed flag is final' USING ERRCODE = '23514';
  END IF;
  IF NEW.version <> OLD.version + 1 THEN
    RAISE EXCEPTION 'RISK_FLAG_VERSION: version must advance by one' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER risk_flags_guard BEFORE UPDATE OR DELETE ON "risk_flags"
FOR EACH ROW EXECUTE FUNCTION public.guard_risk_flag();
--> statement-breakpoint
-- New flags always begin open; review is a separate audited transition.
CREATE FUNCTION public.guard_risk_flag_insert() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.status <> 'OPEN' OR NEW.version <> 0 THEN
    RAISE EXCEPTION 'RISK_FLAG_INSERT: flags are created open at version 0' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER risk_flags_insert_guard BEFORE INSERT ON "risk_flags"
FOR EACH ROW EXECUTE FUNCTION public.guard_risk_flag_insert();
--> statement-breakpoint
-- Same retention convention as the other evidence journals (0035, 0036, 0040, 0048).
REVOKE DELETE, TRUNCATE ON public.risk_flags FROM PUBLIC;
