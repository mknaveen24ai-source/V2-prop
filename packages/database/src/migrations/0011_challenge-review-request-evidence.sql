CREATE TABLE "challenge_review_requests" (
	"challenge_phase_attempt_id" uuid PRIMARY KEY NOT NULL,
	"eligibility_snapshot" jsonb NOT NULL,
	"requested_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "challenge_review_requests" ADD CONSTRAINT "challenge_review_requests_challenge_phase_attempt_id_challenge_phase_attempts_id_fk" FOREIGN KEY ("challenge_phase_attempt_id") REFERENCES "public"."challenge_phase_attempts"("id") ON DELETE no action ON UPDATE no action;