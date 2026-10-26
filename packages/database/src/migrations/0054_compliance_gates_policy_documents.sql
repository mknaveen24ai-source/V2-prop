-- F-03 / L-03 (D-08, D-09, D-17, D-41, D-42): versioned policy documents with acceptance evidence,
-- and the recorded sanctions/PEP screening attestation. Forward-only and additive: three new
-- tables, their constraints, indexes and guard triggers, plus a one-time backfill. No existing
-- row, column, constraint or historical migration is changed.
--
-- policy_documents: one row per (document type, version). Content is immutable and its SHA-256 is
-- bound to it by a CHECK. A row is created as a draft (published_at NULL) and can be published
-- exactly once (published_at + effective_at set); a published version is never changed or deleted.
-- Drafts may be discarded. effective_at may lie in the future (notice period); "current" is the
-- published version with the latest effective_at that has already passed.
--
-- policy_acceptances: one row per acceptance event (user, document), carrying the document's type,
-- version and hash (bound to the document by a composite foreign key), the time, and the IP and
-- user agent at the time of acceptance. The table is append-only. The only permitted change is the
-- data-subject erasure workflow nulling ip and user_agent while the transaction-scoped setting
-- pipzora.subject_erasure_id holds a uuid (set by public.erase_data_subject, migration 0056);
-- acceptance evidence itself (user, document, version, hash, time) is kept for the retention period.
--
-- kyc_screening_attestations: the founder screens KYC applicants against sanctions and PEP lists
-- manually (D-17, D-42). Each row records who screened, when, which lists were checked and the
-- outcome as codes only (no names, no free text, no personal data). Payout release (APPROVE,
-- MARK_PROCESSING, PAID) requires the latest attestation for the relevant approved KYC case to be
-- NO_MATCH; the table is append-only (a later attestation supersedes an earlier one).
CREATE TABLE "policy_documents" (
	"id" uuid PRIMARY KEY NOT NULL,
	"document_type" text NOT NULL,
	"version" text NOT NULL,
	"title" text NOT NULL,
	"content" text NOT NULL,
	"content_sha256" text NOT NULL,
	"published_at" timestamp with time zone,
	"effective_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"created_by_admin_id" uuid,
	CONSTRAINT "policy_documents_type_version_unique" UNIQUE("document_type", "version"),
	CONSTRAINT "policy_documents_binding_unique" UNIQUE("id", "document_type", "version", "content_sha256"),
	CONSTRAINT "policy_documents_type_check" CHECK ("document_type" IN ('TERMS', 'PRIVACY', 'RISK_DISCLOSURE', 'REFUND', 'PAYOUT')),
	CONSTRAINT "policy_documents_version_check" CHECK ("version" ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$'),
	CONSTRAINT "policy_documents_title_check" CHECK (length("title") BETWEEN 1 AND 200),
	CONSTRAINT "policy_documents_content_check" CHECK (length("content") BETWEEN 1 AND 200000),
	-- The digest is bound to the stored content, so neither can be replaced independently.
	CONSTRAINT "policy_documents_content_sha256_check" CHECK ("content_sha256" = encode(sha256(convert_to("content", 'UTF8')), 'hex')),
	CONSTRAINT "policy_documents_publication_check" CHECK (
		("published_at" IS NULL AND "effective_at" IS NULL)
		OR ("published_at" IS NOT NULL AND "effective_at" IS NOT NULL AND "effective_at" >= "published_at"))
);
--> statement-breakpoint
ALTER TABLE "policy_documents" ADD CONSTRAINT "policy_documents_created_by_admin_id_admin_identities_id_fk" FOREIGN KEY ("created_by_admin_id") REFERENCES "public"."admin_identities"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "policy_documents_current_idx" ON "policy_documents" USING btree ("document_type", "effective_at" DESC, "published_at" DESC) WHERE "published_at" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX "policy_documents_draft_idx" ON "policy_documents" USING btree ("document_type", "created_at" DESC) WHERE "published_at" IS NULL;
--> statement-breakpoint
CREATE FUNCTION public.guard_policy_document() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.published_at IS NOT NULL THEN
      RAISE EXCEPTION 'POLICY_DOCUMENT_IMMUTABLE: a published policy version is never deleted' USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.document_type IS DISTINCT FROM OLD.document_type
     OR NEW.version IS DISTINCT FROM OLD.version OR NEW.title IS DISTINCT FROM OLD.title
     OR NEW.content IS DISTINCT FROM OLD.content OR NEW.content_sha256 IS DISTINCT FROM OLD.content_sha256
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR NEW.created_by_admin_id IS DISTINCT FROM OLD.created_by_admin_id THEN
    RAISE EXCEPTION 'POLICY_DOCUMENT_IMMUTABLE: policy content and identity are immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD.published_at IS NOT NULL THEN
    RAISE EXCEPTION 'POLICY_DOCUMENT_PUBLISHED: a published policy version is final' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER policy_documents_guard BEFORE UPDATE OR DELETE ON "policy_documents"
FOR EACH ROW EXECUTE FUNCTION public.guard_policy_document();
--> statement-breakpoint
CREATE TABLE "policy_acceptances" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"document_type" text NOT NULL,
	"version" text NOT NULL,
	"content_sha256" text NOT NULL,
	"accepted_at" timestamp with time zone NOT NULL,
	"ip" inet,
	"user_agent" text,
	"context" text NOT NULL,
	CONSTRAINT "policy_acceptances_context_check" CHECK ("context" IN ('REGISTER', 'CHECKOUT', 'REACCEPTANCE', 'LEGACY_BACKFILL')),
	CONSTRAINT "policy_acceptances_user_agent_check" CHECK ("user_agent" IS NULL OR length("user_agent") <= 1024)
);
--> statement-breakpoint
ALTER TABLE "policy_acceptances" ADD CONSTRAINT "policy_acceptances_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
-- The acceptance row can only describe the document it points at: type, version and hash are
-- checked against the document row, so they cannot drift from what the user actually accepted.
ALTER TABLE "policy_acceptances" ADD CONSTRAINT "policy_acceptances_document_binding_fk" FOREIGN KEY ("document_id", "document_type", "version", "content_sha256") REFERENCES "public"."policy_documents"("id", "document_type", "version", "content_sha256") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "policy_acceptances_document_idx" ON "policy_acceptances" USING btree ("document_id");
--> statement-breakpoint
CREATE INDEX "policy_acceptances_user_document_idx" ON "policy_acceptances" USING btree ("user_id", "document_id");
--> statement-breakpoint
-- A user accepts a version once at registration, re-acceptance or backfill. Checkout acceptances
-- (D-49) are recorded at every purchase, so they may repeat.
CREATE UNIQUE INDEX "policy_acceptances_once_unique" ON "policy_acceptances" USING btree ("user_id", "document_id") WHERE "context" <> 'CHECKOUT';
--> statement-breakpoint
CREATE INDEX "policy_acceptances_user_type_idx" ON "policy_acceptances" USING btree ("user_id", "document_type", "accepted_at" DESC);
--> statement-breakpoint
CREATE FUNCTION public.guard_policy_acceptance() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  erasure text := nullif(current_setting('pipzora.subject_erasure_id', true), '');
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'POLICY_ACCEPTANCE_IMMUTABLE: acceptance evidence is never deleted' USING ERRCODE = '23514';
  END IF;
  -- Only the data-subject erasure workflow may change a row, and only to clear ip / user_agent.
  IF erasure IS NULL OR erasure !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'POLICY_ACCEPTANCE_IMMUTABLE: acceptance evidence is append-only' USING ERRCODE = '23514';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.document_id IS DISTINCT FROM OLD.document_id
     OR NEW.document_type IS DISTINCT FROM OLD.document_type
     OR NEW.version IS DISTINCT FROM OLD.version
     OR NEW.content_sha256 IS DISTINCT FROM OLD.content_sha256
     OR NEW.accepted_at IS DISTINCT FROM OLD.accepted_at
     OR NEW.context IS DISTINCT FROM OLD.context
     OR NEW.ip IS NOT NULL OR NEW.user_agent IS NOT NULL THEN
    RAISE EXCEPTION 'POLICY_ACCEPTANCE_IMMUTABLE: erasure may only clear ip and user_agent' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER policy_acceptances_guard BEFORE UPDATE OR DELETE ON "policy_acceptances"
FOR EACH ROW EXECUTE FUNCTION public.guard_policy_acceptance();
--> statement-breakpoint
CREATE TABLE "kyc_screening_attestations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"kyc_case_id" uuid NOT NULL,
	"kyc_submission_id" uuid NOT NULL,
	"kyc_review_id" uuid,
	"admin_id" uuid NOT NULL,
	"outcome" text NOT NULL,
	"lists_checked" text[] NOT NULL,
	"reason_codes" text[] DEFAULT '{}'::text[] NOT NULL,
	"attested_at" timestamp with time zone NOT NULL,
	CONSTRAINT "kyc_screening_attestations_outcome_check" CHECK ("outcome" IN ('NO_MATCH', 'SANCTIONS_MATCH', 'PEP_MATCH', 'POSSIBLE_MATCH')),
	CONSTRAINT "kyc_screening_attestations_lists_check" CHECK (
		cardinality("lists_checked") BETWEEN 1 AND 12
		AND "lists_checked" <@ ARRAY['SANCTIONS_OFAC', 'SANCTIONS_UN', 'SANCTIONS_EU', 'SANCTIONS_UK', 'SANCTIONS_OTHER', 'PEP']::text[]),
	-- A "no match" attestation must cover both sanctions and PEP screening.
	CONSTRAINT "kyc_screening_attestations_no_match_coverage_check" CHECK (
		"outcome" <> 'NO_MATCH'
		OR ('PEP' = ANY("lists_checked") AND "lists_checked" && ARRAY['SANCTIONS_OFAC', 'SANCTIONS_UN', 'SANCTIONS_EU', 'SANCTIONS_UK', 'SANCTIONS_OTHER']::text[])),
	CONSTRAINT "kyc_screening_attestations_reason_codes_check" CHECK (
		cardinality("reason_codes") <= 10 AND array_to_string("reason_codes", ',') ~ '^([A-Z][A-Z0-9_]{1,63}(,[A-Z][A-Z0-9_]{1,63})*)?$')
);
--> statement-breakpoint
ALTER TABLE "kyc_screening_attestations" ADD CONSTRAINT "kyc_screening_attestations_kyc_case_id_kyc_cases_id_fk" FOREIGN KEY ("kyc_case_id") REFERENCES "public"."kyc_cases"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "kyc_screening_attestations" ADD CONSTRAINT "kyc_screening_attestations_kyc_submission_id_kyc_submissions_id_fk" FOREIGN KEY ("kyc_submission_id") REFERENCES "public"."kyc_submissions"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "kyc_screening_attestations" ADD CONSTRAINT "kyc_screening_attestations_kyc_review_id_kyc_reviews_id_fk" FOREIGN KEY ("kyc_review_id") REFERENCES "public"."kyc_reviews"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "kyc_screening_attestations" ADD CONSTRAINT "kyc_screening_attestations_admin_id_admin_identities_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."admin_identities"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "kyc_screening_attestations_case_idx" ON "kyc_screening_attestations" USING btree ("kyc_case_id", "attested_at" DESC, "id" DESC);
--> statement-breakpoint
CREATE TRIGGER kyc_screening_attestations_immutable BEFORE UPDATE OR DELETE ON public.kyc_screening_attestations
  FOR EACH ROW EXECUTE FUNCTION public.guard_append_only_audit();
--> statement-breakpoint
-- Same retention convention as the other evidence journals (0035, 0036, 0040, 0048, 0052).
REVOKE DELETE, TRUNCATE ON public.policy_acceptances FROM PUBLIC;
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON public.kyc_screening_attestations FROM PUBLIC;
--> statement-breakpoint
-- L-03 backfill. Acceptances stored before versioning (trader_profiles.*_accepted_at) are linked
-- to a published placeholder version 'legacy-unversioned' per document type. The placeholder holds
-- no policy wording: it only marks "accepted before policy versions existed". The first real
-- version published later supersedes it and triggers re-acceptance (D-09).
INSERT INTO "policy_documents" ("id", "document_type", "version", "title", "content", "content_sha256", "published_at", "effective_at", "created_at", "created_by_admin_id")
SELECT gen_random_uuid(), seed.document_type, 'legacy-unversioned', seed.title, seed.content,
       encode(sha256(convert_to(seed.content, 'UTF8')), 'hex'), now(), now(), now(), NULL
  FROM (VALUES
    ('TERMS', 'Terms (accepted before versioning)', 'Placeholder for Terms acceptances recorded before policy versions existed (L-03). It holds no policy wording.'),
    ('PRIVACY', 'Privacy Notice (accepted before versioning)', 'Placeholder for Privacy Notice acceptances recorded before policy versions existed (L-03). It holds no policy wording.'),
    ('RISK_DISCLOSURE', 'Risk Disclosure (accepted before versioning)', 'Placeholder for Risk Disclosure acceptances recorded before policy versions existed (L-03). It holds no policy wording.')
  ) AS seed("document_type", "title", "content");
--> statement-breakpoint
INSERT INTO "policy_acceptances" ("id", "user_id", "document_id", "document_type", "version", "content_sha256", "accepted_at", "ip", "user_agent", "context")
SELECT gen_random_uuid(), profile."user_id", document."id", document."document_type", document."version", document."content_sha256",
       CASE document."document_type"
         WHEN 'TERMS' THEN profile."terms_accepted_at"
         WHEN 'PRIVACY' THEN profile."privacy_accepted_at"
         ELSE profile."risk_disclosure_accepted_at"
       END,
       NULL, NULL, 'LEGACY_BACKFILL'
  FROM "trader_profiles" profile
  JOIN "policy_documents" document
    ON document."version" = 'legacy-unversioned'
   AND document."document_type" IN ('TERMS', 'PRIVACY', 'RISK_DISCLOSURE');
