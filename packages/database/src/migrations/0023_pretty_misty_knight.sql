CREATE TABLE "challenge_checkout_items" (
	"id" uuid PRIMARY KEY NOT NULL,
	"checkout_id" uuid NOT NULL,
	"line_index" integer NOT NULL,
	"challenge_product_id" uuid NOT NULL,
	"product_snapshot" jsonb NOT NULL,
	"quantity" integer NOT NULL,
	"unit_base_amount" numeric(24, 8) NOT NULL,
	"unit_discount_amount" numeric(24, 8) NOT NULL,
	"unit_final_amount" numeric(24, 8) NOT NULL,
	"line_base_amount" numeric(24, 8) NOT NULL,
	"line_discount_amount" numeric(24, 8) NOT NULL,
	"line_final_amount" numeric(24, 8) NOT NULL,
	CONSTRAINT "challenge_checkout_items_line_unique" UNIQUE("checkout_id","line_index"),
	CONSTRAINT "challenge_checkout_items_product_unique" UNIQUE("checkout_id","challenge_product_id"),
	CONSTRAINT "challenge_checkout_items_line_index_check" CHECK ("challenge_checkout_items"."line_index" >= 1),
	CONSTRAINT "challenge_checkout_items_quantity_check" CHECK ("challenge_checkout_items"."quantity" BETWEEN 1 AND 10),
	CONSTRAINT "challenge_checkout_items_unit_amount_check" CHECK ("challenge_checkout_items"."unit_base_amount" >= 0 AND "challenge_checkout_items"."unit_discount_amount" >= 0 AND "challenge_checkout_items"."unit_final_amount" = "challenge_checkout_items"."unit_base_amount" - "challenge_checkout_items"."unit_discount_amount"),
	CONSTRAINT "challenge_checkout_items_line_amount_check" CHECK ("challenge_checkout_items"."line_base_amount" = "challenge_checkout_items"."unit_base_amount" * "challenge_checkout_items"."quantity" AND "challenge_checkout_items"."line_discount_amount" = "challenge_checkout_items"."unit_discount_amount" * "challenge_checkout_items"."quantity" AND "challenge_checkout_items"."line_final_amount" = "challenge_checkout_items"."unit_final_amount" * "challenge_checkout_items"."quantity")
);
--> statement-breakpoint
CREATE TABLE "challenge_order_items" (
	"id" uuid PRIMARY KEY NOT NULL,
	"order_id" uuid NOT NULL,
	"checkout_item_id" uuid NOT NULL,
	"item_index" integer NOT NULL,
	"challenge_product_id" uuid NOT NULL,
	"product_snapshot" jsonb NOT NULL,
	"unit_base_amount" numeric(24, 8) NOT NULL,
	"unit_discount_amount" numeric(24, 8) NOT NULL,
	"unit_final_amount" numeric(24, 8) NOT NULL,
	"status" text NOT NULL,
	CONSTRAINT "challenge_order_items_index_unique" UNIQUE("order_id","item_index"),
	CONSTRAINT "challenge_order_items_index_check" CHECK ("challenge_order_items"."item_index" >= 1),
	CONSTRAINT "challenge_order_items_amount_check" CHECK ("challenge_order_items"."unit_base_amount" >= 0 AND "challenge_order_items"."unit_discount_amount" >= 0 AND "challenge_order_items"."unit_final_amount" = "challenge_order_items"."unit_base_amount" - "challenge_order_items"."unit_discount_amount"),
	CONSTRAINT "challenge_order_items_status_check" CHECK ("challenge_order_items"."status" IN ('PENDING','FULFILLED'))
);
--> statement-breakpoint
ALTER TABLE "challenges" DROP CONSTRAINT "challenges_challenge_order_id_unique";--> statement-breakpoint
ALTER TABLE "challenge_checkouts" DROP CONSTRAINT "challenge_checkouts_total_amounts_check";--> statement-breakpoint
ALTER TABLE "challenge_checkouts" DROP CONSTRAINT "challenge_checkouts_status_check";--> statement-breakpoint
ALTER TABLE "challenge_orders" DROP CONSTRAINT "challenge_orders_status_check";--> statement-breakpoint
ALTER TABLE "payments" DROP CONSTRAINT "payments_status_check";--> statement-breakpoint
ALTER TABLE "challenges" ADD COLUMN "challenge_order_item_id" uuid;--> statement-breakpoint
ALTER TABLE "challenge_checkouts" ADD COLUMN "inventory_reservation_id" uuid;--> statement-breakpoint
ALTER TABLE "challenge_checkouts" ADD COLUMN "checkout_kind" text DEFAULT 'SINGLE' NOT NULL;--> statement-breakpoint
ALTER TABLE "challenge_checkout_items" ADD CONSTRAINT "challenge_checkout_items_checkout_id_challenge_checkouts_id_fk" FOREIGN KEY ("checkout_id") REFERENCES "public"."challenge_checkouts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "challenge_checkout_items" ADD CONSTRAINT "challenge_checkout_items_challenge_product_id_challenge_products_id_fk" FOREIGN KEY ("challenge_product_id") REFERENCES "public"."challenge_products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "challenge_order_items" ADD CONSTRAINT "challenge_order_items_order_id_challenge_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."challenge_orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "challenge_order_items" ADD CONSTRAINT "challenge_order_items_checkout_item_id_challenge_checkout_items_id_fk" FOREIGN KEY ("checkout_item_id") REFERENCES "public"."challenge_checkout_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "challenge_order_items" ADD CONSTRAINT "challenge_order_items_challenge_product_id_challenge_products_id_fk" FOREIGN KEY ("challenge_product_id") REFERENCES "public"."challenge_products"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "challenge_checkout_items_checkout_idx" ON "challenge_checkout_items" USING btree ("checkout_id");--> statement-breakpoint
CREATE INDEX "challenge_order_items_order_status_idx" ON "challenge_order_items" USING btree ("order_id","status");--> statement-breakpoint
ALTER TABLE "challenges" ADD CONSTRAINT "challenges_challenge_order_item_id_challenge_order_items_id_fk" FOREIGN KEY ("challenge_order_item_id") REFERENCES "public"."challenge_order_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "challenge_checkouts" ADD CONSTRAINT "challenge_checkouts_inventory_reservation_id_challenge_inventory_reservations_id_fk" FOREIGN KEY ("inventory_reservation_id") REFERENCES "public"."challenge_inventory_reservations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "challenges_legacy_order_unique" ON "challenges" USING btree ("challenge_order_id") WHERE "challenges"."challenge_order_item_id" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "challenges_order_item_unique" ON "challenges" USING btree ("challenge_order_item_id") WHERE "challenges"."challenge_order_item_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "challenge_checkouts" ADD CONSTRAINT "challenge_checkouts_kind_check" CHECK ("challenge_checkouts"."checkout_kind" IN ('SINGLE','BUNDLE'));--> statement-breakpoint
ALTER TABLE "challenge_checkouts" ADD CONSTRAINT "challenge_checkouts_total_amounts_check" CHECK (("challenge_checkouts"."checkout_kind"='SINGLE' AND "challenge_checkouts"."total_base_amount" = "challenge_checkouts"."unit_base_amount" * "challenge_checkouts"."quantity" AND "challenge_checkouts"."total_discount_amount" = "challenge_checkouts"."unit_discount_amount" * "challenge_checkouts"."quantity" AND "challenge_checkouts"."total_final_amount" = "challenge_checkouts"."unit_final_amount" * "challenge_checkouts"."quantity") OR ("challenge_checkouts"."checkout_kind"='BUNDLE' AND "challenge_checkouts"."total_base_amount" >= 0 AND "challenge_checkouts"."total_discount_amount" >= 0 AND "challenge_checkouts"."total_final_amount" = "challenge_checkouts"."total_base_amount" - "challenge_checkouts"."total_discount_amount"));--> statement-breakpoint
ALTER TABLE "challenge_checkouts" ADD CONSTRAINT "challenge_checkouts_status_check" CHECK ("challenge_checkouts"."status" IN ('AWAITING_PAYMENT', 'COMPLETED', 'CANCELLED', 'EXPIRED', 'MANUAL_REVIEW', 'REFUNDED'));--> statement-breakpoint
ALTER TABLE "challenge_orders" ADD CONSTRAINT "challenge_orders_status_check" CHECK ("challenge_orders"."status" IN ('CREATED', 'AWAITING_PAYMENT', 'PAYMENT_CONFIRMED', 'MISMATCH_REVIEW', 'MANUAL_REVIEW', 'COMPLETED', 'CANCELLED', 'EXPIRED', 'REFUNDED'));--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_status_check" CHECK ("payments"."status" IN ('CREATED', 'AWAITING_PAYMENT', 'DETECTED', 'CONFIRMING', 'CONFIRMED', 'MISMATCH_REVIEW', 'MANUAL_REVIEW', 'EXPIRED', 'FAILED', 'REFUNDED'));