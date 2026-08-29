CREATE TABLE "challenge_phases" (
	"id" uuid PRIMARY KEY NOT NULL,
	"challenge_id" uuid NOT NULL,
	"phase_number" smallint NOT NULL,
	"rule_snapshot" jsonb NOT NULL,
	"profit_target_pct" numeric(12, 8) NOT NULL,
	"status" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "challenge_phases_challenge_phase_unique" UNIQUE("challenge_id","phase_number"),
	CONSTRAINT "challenge_phases_phase_number_check" CHECK ("challenge_phases"."phase_number" BETWEEN 1 AND 3),
	CONSTRAINT "challenge_phases_status_check" CHECK ("challenge_phases"."status" IN ('PENDING', 'ACTIVE', 'PENDING_ADMIN_REVIEW', 'HELD', 'RESET_PENDING', 'PASSED', 'FAILED', 'EXPIRED'))
);
--> statement-breakpoint
CREATE TABLE "challenge_products" (
	"id" uuid PRIMARY KEY NOT NULL,
	"product_version" integer NOT NULL,
	"challenge_type" text NOT NULL,
	"account_size" numeric(24, 8) NOT NULL,
	"base_price" numeric(24, 8) NOT NULL,
	"currency" text NOT NULL,
	"status" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "challenge_products_type_size_version_unique" UNIQUE("challenge_type","account_size","product_version"),
	CONSTRAINT "challenge_products_product_version_check" CHECK ("challenge_products"."product_version" >= 1),
	CONSTRAINT "challenge_products_challenge_type_check" CHECK ("challenge_products"."challenge_type" IN ('ONE_STEP', 'TWO_STEP', 'THREE_STEP')),
	CONSTRAINT "challenge_products_account_size_check" CHECK ("challenge_products"."account_size" > 0),
	CONSTRAINT "challenge_products_base_price_check" CHECK ("challenge_products"."base_price" >= 0),
	CONSTRAINT "challenge_products_currency_check" CHECK ("challenge_products"."currency" = 'USD'),
	CONSTRAINT "challenge_products_status_check" CHECK ("challenge_products"."status" IN ('ACTIVE', 'INACTIVE', 'RETIRED'))
);
--> statement-breakpoint
CREATE TABLE "challenges" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"challenge_order_id" uuid NOT NULL,
	"challenge_type" text NOT NULL,
	"original_account_size" numeric(24, 8) NOT NULL,
	"product_version" integer NOT NULL,
	"current_phase_number" smallint NOT NULL,
	"status" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"completed_at" timestamp with time zone,
	"failed_at" timestamp with time zone,
	"version" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "challenges_challenge_order_id_unique" UNIQUE("challenge_order_id"),
	CONSTRAINT "challenges_challenge_type_check" CHECK ("challenges"."challenge_type" IN ('ONE_STEP', 'TWO_STEP', 'THREE_STEP')),
	CONSTRAINT "challenges_product_version_check" CHECK ("challenges"."product_version" >= 1),
	CONSTRAINT "challenges_current_phase_number_check" CHECK ("challenges"."current_phase_number" BETWEEN 1 AND 3),
	CONSTRAINT "challenges_status_check" CHECK ("challenges"."status" IN ('PENDING_ACTIVATION', 'ACTIVE', 'PENDING_ADMIN_REVIEW', 'HELD', 'RESET_PENDING', 'PASSED', 'FAILED', 'EXPIRED'))
);
--> statement-breakpoint
CREATE TABLE "challenge_orders" (
	"id" uuid PRIMARY KEY NOT NULL,
	"public_order_id" text NOT NULL,
	"user_id" uuid NOT NULL,
	"challenge_product_id" uuid NOT NULL,
	"product_snapshot" jsonb NOT NULL,
	"base_amount" numeric(24, 8) NOT NULL,
	"discount_amount" numeric(24, 8) DEFAULT 0 NOT NULL,
	"final_amount" numeric(24, 8) NOT NULL,
	"currency" text NOT NULL,
	"code_application_type" text NOT NULL,
	"status" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"completed_at" timestamp with time zone,
	"version" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "challenge_orders_public_order_id_unique" UNIQUE("public_order_id"),
	CONSTRAINT "challenge_orders_base_amount_check" CHECK ("challenge_orders"."base_amount" >= 0),
	CONSTRAINT "challenge_orders_discount_amount_check" CHECK ("challenge_orders"."discount_amount" >= 0),
	CONSTRAINT "challenge_orders_final_amount_check" CHECK ("challenge_orders"."final_amount" >= 0),
	CONSTRAINT "challenge_orders_discount_not_above_base_check" CHECK ("challenge_orders"."discount_amount" <= "challenge_orders"."base_amount"),
	CONSTRAINT "challenge_orders_amount_equation_check" CHECK ("challenge_orders"."final_amount" = "challenge_orders"."base_amount" - "challenge_orders"."discount_amount"),
	CONSTRAINT "challenge_orders_currency_check" CHECK ("challenge_orders"."currency" = 'USD'),
	CONSTRAINT "challenge_orders_code_application_type_check" CHECK ("challenge_orders"."code_application_type" IN ('NONE', 'COUPON', 'AFFILIATE')),
	CONSTRAINT "challenge_orders_status_check" CHECK ("challenge_orders"."status" IN ('CREATED', 'AWAITING_PAYMENT', 'PAYMENT_CONFIRMED', 'MISMATCH_REVIEW', 'COMPLETED', 'CANCELLED', 'EXPIRED', 'REFUNDED'))
);
--> statement-breakpoint
ALTER TABLE "challenge_phases" ADD CONSTRAINT "challenge_phases_challenge_id_challenges_id_fk" FOREIGN KEY ("challenge_id") REFERENCES "public"."challenges"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "challenges" ADD CONSTRAINT "challenges_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "challenges" ADD CONSTRAINT "challenges_challenge_order_id_challenge_orders_id_fk" FOREIGN KEY ("challenge_order_id") REFERENCES "public"."challenge_orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "challenge_orders" ADD CONSTRAINT "challenge_orders_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "challenge_orders" ADD CONSTRAINT "challenge_orders_challenge_product_id_challenge_products_id_fk" FOREIGN KEY ("challenge_product_id") REFERENCES "public"."challenge_products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "challenge_phases_challenge_phase_idx" ON "challenge_phases" USING btree ("challenge_id","phase_number");--> statement-breakpoint
CREATE INDEX "challenges_user_status_idx" ON "challenges" USING btree ("user_id","status");