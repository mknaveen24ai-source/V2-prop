CREATE TABLE "affiliate_attributions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"affiliate_id" uuid NOT NULL,
	"affiliate_code_id" uuid NOT NULL,
	"challenge_order_id" uuid NOT NULL,
	"buyer_user_id" uuid NOT NULL,
	"code_used" text NOT NULL,
	"attributed_at" timestamp with time zone NOT NULL,
	CONSTRAINT "affiliate_attributions_challenge_order_id_unique" UNIQUE("challenge_order_id")
);
--> statement-breakpoint
CREATE TABLE "affiliate_codes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"affiliate_id" uuid NOT NULL,
	"code_normalized" text NOT NULL,
	"code_display" text NOT NULL,
	"code_source" text NOT NULL,
	"status" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"retired_at" timestamp with time zone,
	"version" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "affiliate_codes_code_normalized_unique" UNIQUE("code_normalized"),
	CONSTRAINT "affiliate_codes_code_source_check" CHECK ("affiliate_codes"."code_source" IN ('SYSTEM_GENERATED', 'CUSTOM')),
	CONSTRAINT "affiliate_codes_status_check" CHECK ("affiliate_codes"."status" IN ('ACTIVE', 'INACTIVE')),
	CONSTRAINT "affiliate_codes_version_check" CHECK ("affiliate_codes"."version" >= 0)
);
--> statement-breakpoint
CREATE TABLE "affiliate_commissions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"affiliate_id" uuid NOT NULL,
	"challenge_order_id" uuid NOT NULL,
	"attribution_id" uuid NOT NULL,
	"source_payment_id" uuid NOT NULL,
	"source_challenge_id" uuid NOT NULL,
	"qualifying_purchase_count_snapshot" bigint NOT NULL,
	"tier_rate" numeric(12, 8) NOT NULL,
	"override_rate_snapshot" numeric(12, 8),
	"applied_rate" numeric(12, 8) NOT NULL,
	"commission_basis" numeric(24, 8) NOT NULL,
	"commission_amount" numeric(24, 8) NOT NULL,
	"currency" text NOT NULL,
	"recognized_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "affiliate_commissions_attribution_id_unique" UNIQUE("attribution_id"),
	CONSTRAINT "affiliate_commissions_qualifying_purchase_count_check" CHECK ("affiliate_commissions"."qualifying_purchase_count_snapshot" >= 1),
	CONSTRAINT "affiliate_commissions_tier_rate_check" CHECK ("affiliate_commissions"."tier_rate" >= 0),
	CONSTRAINT "affiliate_commissions_override_rate_check" CHECK ("affiliate_commissions"."override_rate_snapshot" IS NULL OR "affiliate_commissions"."override_rate_snapshot" >= 0),
	CONSTRAINT "affiliate_commissions_applied_rate_check" CHECK ("affiliate_commissions"."applied_rate" >= 0),
	CONSTRAINT "affiliate_commissions_basis_check" CHECK ("affiliate_commissions"."commission_basis" >= 0),
	CONSTRAINT "affiliate_commissions_amount_check" CHECK ("affiliate_commissions"."commission_amount" >= 0),
	CONSTRAINT "affiliate_commissions_currency_check" CHECK ("affiliate_commissions"."currency" = 'USD')
);
--> statement-breakpoint
CREATE TABLE "affiliate_profiles" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"status" text NOT NULL,
	"qualifying_purchase_count_projection" bigint DEFAULT 0 NOT NULL,
	"commission_override_pct" numeric(12, 8),
	"override_effective_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"version" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "affiliate_profiles_user_id_unique" UNIQUE("user_id"),
	CONSTRAINT "affiliate_profiles_status_check" CHECK ("affiliate_profiles"."status" IN ('ACTIVE', 'INACTIVE')),
	CONSTRAINT "affiliate_profiles_qualifying_purchase_count_check" CHECK ("affiliate_profiles"."qualifying_purchase_count_projection" >= 0),
	CONSTRAINT "affiliate_profiles_commission_override_pct_check" CHECK ("affiliate_profiles"."commission_override_pct" IS NULL OR "affiliate_profiles"."commission_override_pct" >= 0),
	CONSTRAINT "affiliate_profiles_version_check" CHECK ("affiliate_profiles"."version" >= 0)
);
--> statement-breakpoint
CREATE TABLE "coupon_account_sizes" (
	"coupon_id" uuid NOT NULL,
	"account_size" numeric(24, 8) NOT NULL,
	CONSTRAINT "coupon_account_sizes_coupon_id_account_size_pk" PRIMARY KEY("coupon_id","account_size"),
	CONSTRAINT "coupon_account_sizes_account_size_check" CHECK ("coupon_account_sizes"."account_size" IN (1000, 2000, 4000, 8000, 16000, 32000, 64000, 128000, 256000, 512000))
);
--> statement-breakpoint
CREATE TABLE "coupon_challenge_types" (
	"coupon_id" uuid NOT NULL,
	"challenge_type" text NOT NULL,
	CONSTRAINT "coupon_challenge_types_coupon_id_challenge_type_pk" PRIMARY KEY("coupon_id","challenge_type"),
	CONSTRAINT "coupon_challenge_types_challenge_type_check" CHECK ("coupon_challenge_types"."challenge_type" IN ('ONE_STEP', 'TWO_STEP', 'THREE_STEP'))
);
--> statement-breakpoint
CREATE TABLE "coupon_redemptions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"coupon_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"challenge_order_id" uuid NOT NULL,
	"base_amount" numeric(24, 8) NOT NULL,
	"discount_amount" numeric(24, 8) NOT NULL,
	"final_amount" numeric(24, 8) NOT NULL,
	"coupon_snapshot" jsonb NOT NULL,
	"redeemed_at" timestamp with time zone NOT NULL,
	CONSTRAINT "coupon_redemptions_challenge_order_id_unique" UNIQUE("challenge_order_id"),
	CONSTRAINT "coupon_redemptions_base_amount_check" CHECK ("coupon_redemptions"."base_amount" >= 0),
	CONSTRAINT "coupon_redemptions_discount_amount_check" CHECK ("coupon_redemptions"."discount_amount" >= 0),
	CONSTRAINT "coupon_redemptions_final_amount_check" CHECK ("coupon_redemptions"."final_amount" >= 0),
	CONSTRAINT "coupon_redemptions_discount_not_above_base_check" CHECK ("coupon_redemptions"."discount_amount" <= "coupon_redemptions"."base_amount"),
	CONSTRAINT "coupon_redemptions_amount_equation_check" CHECK ("coupon_redemptions"."final_amount" = "coupon_redemptions"."base_amount" - "coupon_redemptions"."discount_amount")
);
--> statement-breakpoint
CREATE TABLE "coupons" (
	"id" uuid PRIMARY KEY NOT NULL,
	"code_normalized" text NOT NULL,
	"code_display" text NOT NULL,
	"discount_type" text NOT NULL,
	"discount_value" numeric(24, 8) NOT NULL,
	"minimum_purchase_amount" numeric(24, 8),
	"active" boolean NOT NULL,
	"starts_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"global_usage_limit" bigint,
	"usage_count" bigint DEFAULT 0 NOT NULL,
	"reuse_policy" text NOT NULL,
	"created_by_admin_id" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"version" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "coupons_code_normalized_unique" UNIQUE("code_normalized"),
	CONSTRAINT "coupons_discount_type_check" CHECK ("coupons"."discount_type" IN ('PERCENTAGE', 'FIXED')),
	CONSTRAINT "coupons_discount_value_check" CHECK ("coupons"."discount_value" >= 0),
	CONSTRAINT "coupons_minimum_purchase_amount_check" CHECK ("coupons"."minimum_purchase_amount" IS NULL OR "coupons"."minimum_purchase_amount" >= 0),
	CONSTRAINT "coupons_global_usage_limit_check" CHECK ("coupons"."global_usage_limit" IS NULL OR "coupons"."global_usage_limit" >= 0),
	CONSTRAINT "coupons_usage_count_check" CHECK ("coupons"."usage_count" >= 0),
	CONSTRAINT "coupons_reuse_policy_check" CHECK ("coupons"."reuse_policy" IN ('ONE_TIME_PER_USER', 'REUSABLE')),
	CONSTRAINT "coupons_validity_window_check" CHECK ("coupons"."starts_at" IS NULL OR "coupons"."expires_at" IS NULL OR "coupons"."expires_at" > "coupons"."starts_at"),
	CONSTRAINT "coupons_usage_within_limit_check" CHECK ("coupons"."global_usage_limit" IS NULL OR "coupons"."usage_count" <= "coupons"."global_usage_limit"),
	CONSTRAINT "coupons_version_check" CHECK ("coupons"."version" >= 0)
);
--> statement-breakpoint
ALTER TABLE "affiliate_attributions" ADD CONSTRAINT "affiliate_attributions_affiliate_id_affiliate_profiles_id_fk" FOREIGN KEY ("affiliate_id") REFERENCES "public"."affiliate_profiles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "affiliate_attributions" ADD CONSTRAINT "affiliate_attributions_affiliate_code_id_affiliate_codes_id_fk" FOREIGN KEY ("affiliate_code_id") REFERENCES "public"."affiliate_codes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "affiliate_attributions" ADD CONSTRAINT "affiliate_attributions_challenge_order_id_challenge_orders_id_fk" FOREIGN KEY ("challenge_order_id") REFERENCES "public"."challenge_orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "affiliate_attributions" ADD CONSTRAINT "affiliate_attributions_buyer_user_id_users_id_fk" FOREIGN KEY ("buyer_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "affiliate_codes" ADD CONSTRAINT "affiliate_codes_affiliate_id_affiliate_profiles_id_fk" FOREIGN KEY ("affiliate_id") REFERENCES "public"."affiliate_profiles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "affiliate_commissions" ADD CONSTRAINT "affiliate_commissions_affiliate_id_affiliate_profiles_id_fk" FOREIGN KEY ("affiliate_id") REFERENCES "public"."affiliate_profiles"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "affiliate_commissions" ADD CONSTRAINT "affiliate_commissions_challenge_order_id_challenge_orders_id_fk" FOREIGN KEY ("challenge_order_id") REFERENCES "public"."challenge_orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "affiliate_commissions" ADD CONSTRAINT "affiliate_commissions_attribution_id_affiliate_attributions_id_fk" FOREIGN KEY ("attribution_id") REFERENCES "public"."affiliate_attributions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "affiliate_commissions" ADD CONSTRAINT "affiliate_commissions_source_payment_id_payments_id_fk" FOREIGN KEY ("source_payment_id") REFERENCES "public"."payments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "affiliate_commissions" ADD CONSTRAINT "affiliate_commissions_source_challenge_id_challenges_id_fk" FOREIGN KEY ("source_challenge_id") REFERENCES "public"."challenges"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "affiliate_profiles" ADD CONSTRAINT "affiliate_profiles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coupon_account_sizes" ADD CONSTRAINT "coupon_account_sizes_coupon_id_coupons_id_fk" FOREIGN KEY ("coupon_id") REFERENCES "public"."coupons"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coupon_challenge_types" ADD CONSTRAINT "coupon_challenge_types_coupon_id_coupons_id_fk" FOREIGN KEY ("coupon_id") REFERENCES "public"."coupons"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_coupon_id_coupons_id_fk" FOREIGN KEY ("coupon_id") REFERENCES "public"."coupons"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_challenge_order_id_challenge_orders_id_fk" FOREIGN KEY ("challenge_order_id") REFERENCES "public"."challenge_orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "coupons" ADD CONSTRAINT "coupons_created_by_admin_id_admin_identities_id_fk" FOREIGN KEY ("created_by_admin_id") REFERENCES "public"."admin_identities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "affiliate_attributions_affiliate_attributed_idx" ON "affiliate_attributions" USING btree ("affiliate_id","attributed_at");--> statement-breakpoint
CREATE INDEX "affiliate_codes_affiliate_idx" ON "affiliate_codes" USING btree ("affiliate_id");--> statement-breakpoint
CREATE INDEX "coupon_redemptions_coupon_user_redeemed_idx" ON "coupon_redemptions" USING btree ("coupon_id","user_id","redeemed_at");