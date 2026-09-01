CREATE TABLE "challenge_reset_orders" (
	"id" uuid PRIMARY KEY NOT NULL,
	"failed_attempt_id" uuid NOT NULL,
	"new_attempt_id" uuid,
	"reset_pnl" numeric(24, 8) NOT NULL,
	"reset_price" numeric(24, 8) NOT NULL,
	"price_currency" text NOT NULL,
	"status" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"applied_at" timestamp with time zone,
	"version" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "challenge_reset_orders_idempotency_key_unique" UNIQUE("idempotency_key"),
	CONSTRAINT "challenge_reset_orders_reset_price_check" CHECK ("challenge_reset_orders"."reset_price" > 0),
	CONSTRAINT "challenge_reset_orders_price_currency_check" CHECK ("challenge_reset_orders"."price_currency" = 'USD'),
	CONSTRAINT "challenge_reset_orders_status_check" CHECK ("challenge_reset_orders"."status" IN ('CREATED', 'AWAITING_PAYMENT', 'PAYMENT_CONFIRMED', 'MISMATCH_REVIEW', 'COMPLETED', 'CANCELLED', 'EXPIRED', 'REFUNDED')),
	CONSTRAINT "challenge_reset_orders_version_check" CHECK ("challenge_reset_orders"."version" >= 0)
);
--> statement-breakpoint
ALTER TABLE "payments" DROP CONSTRAINT "payments_purpose_check";--> statement-breakpoint
ALTER TABLE "payments" DROP CONSTRAINT "payments_purpose_relation_check";--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "challenge_reset_order_id" uuid;--> statement-breakpoint
ALTER TABLE "challenge_reset_orders" ADD CONSTRAINT "challenge_reset_orders_failed_attempt_id_challenge_phase_attempts_id_fk" FOREIGN KEY ("failed_attempt_id") REFERENCES "public"."challenge_phase_attempts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "challenge_reset_orders" ADD CONSTRAINT "challenge_reset_orders_new_attempt_id_challenge_phase_attempts_id_fk" FOREIGN KEY ("new_attempt_id") REFERENCES "public"."challenge_phase_attempts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "challenge_reset_orders_attempt_created_idx" ON "challenge_reset_orders" USING btree ("failed_attempt_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "challenge_reset_orders_valid_attempt_unique" ON "challenge_reset_orders" USING btree ("failed_attempt_id") WHERE "challenge_reset_orders"."status" IN ('CREATED', 'AWAITING_PAYMENT', 'PAYMENT_CONFIRMED', 'MISMATCH_REVIEW', 'COMPLETED');--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_challenge_reset_order_id_challenge_reset_orders_id_fk" FOREIGN KEY ("challenge_reset_order_id") REFERENCES "public"."challenge_reset_orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "payments_challenge_reset_order_unique" ON "payments" USING btree ("challenge_reset_order_id") WHERE "payments"."purpose" = 'CHALLENGE_RESET';--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_purpose_check" CHECK ("payments"."purpose" IN ('CHALLENGE_PURCHASE', 'CHALLENGE_RESET', 'FUNDED_RESET'));--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_purpose_relation_check" CHECK (("payments"."purpose" = 'CHALLENGE_PURCHASE' AND "payments"."challenge_checkout_id" IS NOT NULL AND "payments"."challenge_reset_order_id" IS NULL AND "payments"."funded_reset_id" IS NULL) OR ("payments"."purpose" = 'CHALLENGE_RESET' AND "payments"."challenge_checkout_id" IS NULL AND "payments"."challenge_reset_order_id" IS NOT NULL AND "payments"."funded_reset_id" IS NULL) OR ("payments"."purpose" = 'FUNDED_RESET' AND "payments"."challenge_checkout_id" IS NULL AND "payments"."challenge_reset_order_id" IS NULL AND "payments"."funded_reset_id" IS NOT NULL));