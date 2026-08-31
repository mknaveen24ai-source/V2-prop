CREATE TABLE "challenge_checkouts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"public_checkout_id" text NOT NULL,
	"user_id" uuid NOT NULL,
	"challenge_product_id" uuid NOT NULL,
	"product_snapshot" jsonb NOT NULL,
	"quantity" integer NOT NULL,
	"unit_base_amount" numeric(24, 8) NOT NULL,
	"unit_discount_amount" numeric(24, 8) NOT NULL,
	"unit_final_amount" numeric(24, 8) NOT NULL,
	"total_base_amount" numeric(24, 8) NOT NULL,
	"total_discount_amount" numeric(24, 8) NOT NULL,
	"total_final_amount" numeric(24, 8) NOT NULL,
	"currency" text NOT NULL,
	"code_application_type" text NOT NULL,
	"status" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_fingerprint" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"completed_at" timestamp with time zone,
	"version" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "challenge_checkouts_public_checkout_id_unique" UNIQUE("public_checkout_id"),
	CONSTRAINT "challenge_checkouts_quantity_check" CHECK ("challenge_checkouts"."quantity" BETWEEN 1 AND 10),
	CONSTRAINT "challenge_checkouts_unit_base_amount_check" CHECK ("challenge_checkouts"."unit_base_amount" >= 0),
	CONSTRAINT "challenge_checkouts_unit_discount_amount_check" CHECK ("challenge_checkouts"."unit_discount_amount" >= 0 AND "challenge_checkouts"."unit_discount_amount" <= "challenge_checkouts"."unit_base_amount"),
	CONSTRAINT "challenge_checkouts_unit_amount_equation_check" CHECK ("challenge_checkouts"."unit_final_amount" = "challenge_checkouts"."unit_base_amount" - "challenge_checkouts"."unit_discount_amount"),
	CONSTRAINT "challenge_checkouts_total_amounts_check" CHECK ("challenge_checkouts"."total_base_amount" = "challenge_checkouts"."unit_base_amount" * "challenge_checkouts"."quantity" AND "challenge_checkouts"."total_discount_amount" = "challenge_checkouts"."unit_discount_amount" * "challenge_checkouts"."quantity" AND "challenge_checkouts"."total_final_amount" = "challenge_checkouts"."unit_final_amount" * "challenge_checkouts"."quantity"),
	CONSTRAINT "challenge_checkouts_currency_check" CHECK ("challenge_checkouts"."currency" = 'USD'),
	CONSTRAINT "challenge_checkouts_code_application_type_check" CHECK ("challenge_checkouts"."code_application_type" IN ('NONE', 'COUPON', 'AFFILIATE')),
	CONSTRAINT "challenge_checkouts_status_check" CHECK ("challenge_checkouts"."status" IN ('AWAITING_PAYMENT', 'COMPLETED', 'CANCELLED', 'EXPIRED', 'REFUNDED')),
	CONSTRAINT "challenge_checkouts_version_check" CHECK ("challenge_checkouts"."version" >= 0)
);
--> statement-breakpoint
CREATE TABLE "platform_limits" (
	"id" smallint PRIMARY KEY NOT NULL,
	"max_active_challenges_per_user" integer NOT NULL,
	"max_funded_accounts_per_user" integer NOT NULL,
	"updated_by_admin_id" uuid,
	"updated_at" timestamp with time zone NOT NULL,
	"version" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "platform_limits_singleton_check" CHECK ("platform_limits"."id" = 1),
	CONSTRAINT "platform_limits_active_challenge_cap_check" CHECK ("platform_limits"."max_active_challenges_per_user" BETWEEN 1 AND 10),
	CONSTRAINT "platform_limits_funded_account_cap_check" CHECK ("platform_limits"."max_funded_accounts_per_user" BETWEEN 1 AND 10),
	CONSTRAINT "platform_limits_version_check" CHECK ("platform_limits"."version" >= 0)
);
--> statement-breakpoint
ALTER TABLE "payments" DROP CONSTRAINT "payments_purpose_relation_check";--> statement-breakpoint
INSERT INTO "platform_limits"
	("id", "max_active_challenges_per_user", "max_funded_accounts_per_user", "updated_by_admin_id", "updated_at", "version")
VALUES (1, 10, 10, NULL, CURRENT_TIMESTAMP, 0);--> statement-breakpoint
ALTER TABLE "challenge_orders" ADD COLUMN "checkout_id" uuid;--> statement-breakpoint
ALTER TABLE "payments" ADD COLUMN "challenge_checkout_id" uuid;--> statement-breakpoint
ALTER TABLE "challenge_checkouts" ADD CONSTRAINT "challenge_checkouts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "challenge_checkouts" ADD CONSTRAINT "challenge_checkouts_challenge_product_id_challenge_products_id_fk" FOREIGN KEY ("challenge_product_id") REFERENCES "public"."challenge_products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_limits" ADD CONSTRAINT "platform_limits_updated_by_admin_id_admin_identities_id_fk" FOREIGN KEY ("updated_by_admin_id") REFERENCES "public"."admin_identities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
INSERT INTO "challenge_checkouts"
	("id", "public_checkout_id", "user_id", "challenge_product_id", "product_snapshot", "quantity",
	 "unit_base_amount", "unit_discount_amount", "unit_final_amount", "total_base_amount",
	 "total_discount_amount", "total_final_amount", "currency", "code_application_type", "status",
	 "idempotency_key", "request_fingerprint", "created_at", "updated_at", "completed_at", "version")
SELECT md5('challenge-checkout:' || o.id::text)::uuid,
	   md5('public-challenge-checkout:' || o.id::text)::uuid::text,
	   o.user_id,
	   o.challenge_product_id,
	   o.product_snapshot,
	   1,
	   o.base_amount,
	   o.discount_amount,
	   o.final_amount,
	   o.base_amount,
	   o.discount_amount,
	   o.final_amount,
	   o.currency,
	   o.code_application_type,
	   CASE o.status
	     WHEN 'COMPLETED' THEN 'COMPLETED'
	     WHEN 'CANCELLED' THEN 'CANCELLED'
	     WHEN 'EXPIRED' THEN 'EXPIRED'
	     WHEN 'REFUNDED' THEN 'REFUNDED'
	     ELSE 'AWAITING_PAYMENT'
	   END,
	   'migration:historical-order:' || o.id::text,
	   md5('historical-order:' || o.id::text),
	   o.created_at,
	   o.updated_at,
	   o.completed_at,
	   o.version
  FROM "challenge_orders" o;--> statement-breakpoint
UPDATE "challenge_orders" o
   SET "checkout_id" = md5('challenge-checkout:' || o.id::text)::uuid;--> statement-breakpoint
UPDATE "payments" p
   SET "challenge_checkout_id" = md5('challenge-checkout:' || p.challenge_order_id::text)::uuid
 WHERE p.purpose = 'CHALLENGE_PURCHASE';--> statement-breakpoint
ALTER TABLE "challenge_orders" ALTER COLUMN "checkout_id" SET NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "challenge_checkouts_user_idempotency_unique" ON "challenge_checkouts" USING btree ("user_id","idempotency_key");--> statement-breakpoint
CREATE INDEX "challenge_checkouts_user_status_idx" ON "challenge_checkouts" USING btree ("user_id","status");--> statement-breakpoint
ALTER TABLE "challenge_orders" ADD CONSTRAINT "challenge_orders_checkout_id_challenge_checkouts_id_fk" FOREIGN KEY ("checkout_id") REFERENCES "public"."challenge_checkouts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_challenge_checkout_id_challenge_checkouts_id_fk" FOREIGN KEY ("challenge_checkout_id") REFERENCES "public"."challenge_checkouts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "payments_challenge_checkout_unique" ON "payments" USING btree ("challenge_checkout_id") WHERE "payments"."purpose" = 'CHALLENGE_PURCHASE';--> statement-breakpoint
ALTER TABLE "payments" DROP CONSTRAINT "payments_challenge_order_id_challenge_orders_id_fk";--> statement-breakpoint
DROP INDEX "payments_challenge_order_idx";--> statement-breakpoint
ALTER TABLE "payments" DROP COLUMN "challenge_order_id";--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_purpose_relation_check" CHECK (("payments"."purpose" = 'CHALLENGE_PURCHASE' AND "payments"."challenge_checkout_id" IS NOT NULL AND "payments"."funded_reset_id" IS NULL) OR ("payments"."purpose" = 'FUNDED_RESET' AND "payments"."challenge_checkout_id" IS NULL AND "payments"."funded_reset_id" IS NOT NULL));
