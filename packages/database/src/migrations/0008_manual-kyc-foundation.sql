CREATE TABLE "kyc_cases" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"trigger_type" text NOT NULL,
	"source_challenge_id" uuid,
	"status" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"submitted_at" timestamp with time zone,
	"reviewed_at" timestamp with time zone,
	"version" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "kyc_cases_trigger_type_check" CHECK ("kyc_cases"."trigger_type" IN ('CHALLENGE', 'COMPETITION')),
	CONSTRAINT "kyc_cases_trigger_source_check" CHECK (("kyc_cases"."trigger_type" = 'CHALLENGE' AND "kyc_cases"."source_challenge_id" IS NOT NULL) OR ("kyc_cases"."trigger_type" = 'COMPETITION' AND "kyc_cases"."source_challenge_id" IS NULL)),
	CONSTRAINT "kyc_cases_status_check" CHECK ("kyc_cases"."status" IN ('REQUIRED', 'SUBMITTED', 'UNDER_REVIEW', 'RESUBMISSION_REQUIRED', 'APPROVED', 'REJECTED'))
);
--> statement-breakpoint
CREATE TABLE "kyc_documents" (
	"id" uuid PRIMARY KEY NOT NULL,
	"kyc_submission_id" uuid NOT NULL,
	"document_type" text NOT NULL,
	"storage_object_ref" text NOT NULL,
	"content_type" text NOT NULL,
	"size_bytes" bigint NOT NULL,
	"checksum" text,
	"scan_status" text,
	"uploaded_at" timestamp with time zone NOT NULL,
	CONSTRAINT "kyc_documents_document_type_check" CHECK ("kyc_documents"."document_type" IN ('GOVERNMENT_ID', 'SELFIE', 'PROOF_OF_ADDRESS')),
	CONSTRAINT "kyc_documents_size_bytes_check" CHECK ("kyc_documents"."size_bytes" > 0)
);
--> statement-breakpoint
CREATE TABLE "kyc_reviews" (
	"id" uuid PRIMARY KEY NOT NULL,
	"kyc_case_id" uuid NOT NULL,
	"submission_id" uuid NOT NULL,
	"admin_id" uuid NOT NULL,
	"decision" text NOT NULL,
	"reason" text NOT NULL,
	"customer_safe_reason" text,
	"required_corrections" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "kyc_reviews_submission_unique" UNIQUE("submission_id"),
	CONSTRAINT "kyc_reviews_decision_check" CHECK ("kyc_reviews"."decision" IN ('APPROVE', 'REJECT', 'REQUEST_RESUBMISSION'))
);
--> statement-breakpoint
CREATE TABLE "kyc_submissions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"kyc_case_id" uuid NOT NULL,
	"submission_number" integer NOT NULL,
	"first_name_encrypted" text NOT NULL,
	"last_name_encrypted" text NOT NULL,
	"date_of_birth_encrypted" text NOT NULL,
	"residential_address_encrypted" text NOT NULL,
	"country_code" text NOT NULL,
	"phone_encrypted" text NOT NULL,
	"submitted_at" timestamp with time zone NOT NULL,
	CONSTRAINT "kyc_submissions_case_number_unique" UNIQUE("kyc_case_id","submission_number"),
	CONSTRAINT "kyc_submissions_number_check" CHECK ("kyc_submissions"."submission_number" >= 1)
);
--> statement-breakpoint
ALTER TABLE "kyc_cases" ADD CONSTRAINT "kyc_cases_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kyc_cases" ADD CONSTRAINT "kyc_cases_source_challenge_id_challenges_id_fk" FOREIGN KEY ("source_challenge_id") REFERENCES "public"."challenges"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kyc_documents" ADD CONSTRAINT "kyc_documents_kyc_submission_id_kyc_submissions_id_fk" FOREIGN KEY ("kyc_submission_id") REFERENCES "public"."kyc_submissions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kyc_reviews" ADD CONSTRAINT "kyc_reviews_kyc_case_id_kyc_cases_id_fk" FOREIGN KEY ("kyc_case_id") REFERENCES "public"."kyc_cases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kyc_reviews" ADD CONSTRAINT "kyc_reviews_submission_id_kyc_submissions_id_fk" FOREIGN KEY ("submission_id") REFERENCES "public"."kyc_submissions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kyc_reviews" ADD CONSTRAINT "kyc_reviews_admin_id_admin_identities_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."admin_identities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kyc_submissions" ADD CONSTRAINT "kyc_submissions_kyc_case_id_kyc_cases_id_fk" FOREIGN KEY ("kyc_case_id") REFERENCES "public"."kyc_cases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "kyc_cases_status_submitted_idx" ON "kyc_cases" USING btree ("status","submitted_at");--> statement-breakpoint
CREATE INDEX "kyc_cases_user_created_idx" ON "kyc_cases" USING btree ("user_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "kyc_documents_submission_idx" ON "kyc_documents" USING btree ("kyc_submission_id");--> statement-breakpoint
CREATE INDEX "kyc_reviews_case_created_idx" ON "kyc_reviews" USING btree ("kyc_case_id","created_at" DESC NULLS LAST);