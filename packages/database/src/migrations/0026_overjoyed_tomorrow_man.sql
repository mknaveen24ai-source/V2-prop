ALTER TABLE "payout_requests" DROP CONSTRAINT "payout_requests_payout_type_check";--> statement-breakpoint
ALTER TABLE "payout_requests" DROP CONSTRAINT "payout_requests_relation_check";--> statement-breakpoint
DROP INDEX "payout_requests_active_funded_account_unique";--> statement-breakpoint
CREATE UNIQUE INDEX "payout_requests_active_funded_account_unique" ON "payout_requests" USING btree ("funded_account_id") WHERE "payout_requests"."payout_type" IN ('FUNDED_NON_SCALING', 'FUNDED_SCALING', 'FUNDED_UNIVERSAL') AND "payout_requests"."status" IN ('REQUESTED', 'UNDER_REVIEW', 'APPROVED', 'PROCESSING');--> statement-breakpoint
ALTER TABLE "payout_requests" ADD CONSTRAINT "payout_requests_payout_type_check" CHECK ("payout_requests"."payout_type" IN ('FUNDED_NON_SCALING', 'FUNDED_SCALING', 'FUNDED_UNIVERSAL'));--> statement-breakpoint
ALTER TABLE "payout_requests" ADD CONSTRAINT "payout_requests_relation_check" CHECK (("payout_requests"."payout_type" IN ('FUNDED_NON_SCALING', 'FUNDED_UNIVERSAL') AND "payout_requests"."funded_account_id" IS NOT NULL AND "payout_requests"."scaling_cycle_id" IS NULL) OR ("payout_requests"."payout_type" = 'FUNDED_SCALING' AND "payout_requests"."funded_account_id" IS NOT NULL AND "payout_requests"."scaling_cycle_id" IS NOT NULL));
--> statement-breakpoint
INSERT INTO "display_id_counters" ("namespace", "next_value", "updated_at")
VALUES ('PAYOUT', 1, CURRENT_TIMESTAMP)
ON CONFLICT ("namespace") DO NOTHING;
