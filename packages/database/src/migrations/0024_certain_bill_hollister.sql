CREATE TABLE "kyc_document_access_tokens" (
	"id" uuid PRIMARY KEY NOT NULL,
	"token_hash" text NOT NULL,
	"document_id" uuid NOT NULL,
	"admin_id" uuid NOT NULL,
	"admin_session_id" uuid NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "kyc_document_access_tokens_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "kyc_document_access_tokens_hash_check" CHECK (length("kyc_document_access_tokens"."token_hash") = 64)
);
--> statement-breakpoint
ALTER TABLE "kyc_document_access_tokens" ADD CONSTRAINT "kyc_document_access_tokens_document_id_kyc_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."kyc_documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "kyc_document_access_tokens" ADD CONSTRAINT "kyc_document_access_tokens_admin_id_admin_identities_id_fk" FOREIGN KEY ("admin_id") REFERENCES "public"."admin_identities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "kyc_document_access_tokens_expiry_idx" ON "kyc_document_access_tokens" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "kyc_cases_challenge_source_unique" ON "kyc_cases" USING btree ("source_challenge_id") WHERE "kyc_cases"."trigger_type" = 'CHALLENGE';