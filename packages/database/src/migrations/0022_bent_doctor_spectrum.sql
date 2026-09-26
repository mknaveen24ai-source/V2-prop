CREATE TABLE "challenge_inventory_reservation_items" (
	"id" uuid PRIMARY KEY NOT NULL,
	"reservation_id" uuid NOT NULL,
	"window_id" uuid NOT NULL,
	"model_id" uuid NOT NULL,
	"account_size" numeric(24, 8) NOT NULL,
	"quantity" integer NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "challenge_inventory_reservation_items_window_unique" UNIQUE("reservation_id","window_id"),
	CONSTRAINT "challenge_inventory_reservation_items_size_check" CHECK ("challenge_inventory_reservation_items"."account_size" IN (5000,10000)),
	CONSTRAINT "challenge_inventory_reservation_items_quantity_check" CHECK ("challenge_inventory_reservation_items"."quantity" > 0)
);
--> statement-breakpoint
CREATE TABLE "challenge_inventory_reservations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_fingerprint" text NOT NULL,
	"status" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"released_at" timestamp with time zone,
	CONSTRAINT "challenge_inventory_reservations_user_idempotency_unique" UNIQUE("user_id","idempotency_key"),
	CONSTRAINT "challenge_inventory_reservations_status_check" CHECK ("challenge_inventory_reservations"."status" IN ('ACTIVE','CONSUMED','EXPIRED','RELEASED')),
	CONSTRAINT "challenge_inventory_reservations_terminal_time_check" CHECK (("challenge_inventory_reservations"."status"='ACTIVE' AND "challenge_inventory_reservations"."consumed_at" IS NULL AND "challenge_inventory_reservations"."released_at" IS NULL) OR ("challenge_inventory_reservations"."status"='CONSUMED' AND "challenge_inventory_reservations"."consumed_at" IS NOT NULL AND "challenge_inventory_reservations"."released_at" IS NULL) OR ("challenge_inventory_reservations"."status" IN ('EXPIRED','RELEASED') AND "challenge_inventory_reservations"."consumed_at" IS NULL AND "challenge_inventory_reservations"."released_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "challenge_inventory_windows" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"model_id" uuid NOT NULL,
	"account_size" numeric(24, 8) NOT NULL,
	"mode" text NOT NULL,
	"overlap_mode" text NOT NULL,
	"priority_rank" integer,
	"allocated_quantity" integer,
	"sold_quantity" integer DEFAULT 0 NOT NULL,
	"reserved_quantity" integer DEFAULT 0 NOT NULL,
	"start_at" timestamp with time zone NOT NULL,
	"end_at" timestamp with time zone,
	"reservation_duration_minutes" integer DEFAULT 10 NOT NULL,
	"low_stock_threshold_percent" numeric(5, 2) DEFAULT '10' NOT NULL,
	"status" text NOT NULL,
	"visibility" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"version" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "challenge_inventory_windows_id_model_size_unique" UNIQUE("id","model_id","account_size"),
	CONSTRAINT "challenge_inventory_windows_name_check" CHECK (length(trim("challenge_inventory_windows"."name")) BETWEEN 1 AND 160),
	CONSTRAINT "challenge_inventory_windows_size_check" CHECK ("challenge_inventory_windows"."account_size" IN (5000,10000)),
	CONSTRAINT "challenge_inventory_windows_mode_check" CHECK ("challenge_inventory_windows"."mode" IN ('LIMITED','UNLIMITED')),
	CONSTRAINT "challenge_inventory_windows_overlap_check" CHECK ("challenge_inventory_windows"."overlap_mode" IN ('ADDITIVE','EXCLUSIVE')),
	CONSTRAINT "challenge_inventory_windows_priority_check" CHECK (("challenge_inventory_windows"."overlap_mode"='EXCLUSIVE' AND "challenge_inventory_windows"."priority_rank" IS NOT NULL AND "challenge_inventory_windows"."priority_rank" >= 0) OR ("challenge_inventory_windows"."overlap_mode"='ADDITIVE' AND "challenge_inventory_windows"."priority_rank" IS NULL)),
	CONSTRAINT "challenge_inventory_windows_allocation_check" CHECK (("challenge_inventory_windows"."mode"='LIMITED' AND "challenge_inventory_windows"."allocated_quantity" IS NOT NULL AND "challenge_inventory_windows"."allocated_quantity" >= 0 AND "challenge_inventory_windows"."sold_quantity"+"challenge_inventory_windows"."reserved_quantity" <= "challenge_inventory_windows"."allocated_quantity") OR ("challenge_inventory_windows"."mode"='UNLIMITED' AND "challenge_inventory_windows"."allocated_quantity" IS NULL)),
	CONSTRAINT "challenge_inventory_windows_counters_check" CHECK ("challenge_inventory_windows"."sold_quantity" >= 0 AND "challenge_inventory_windows"."reserved_quantity" >= 0),
	CONSTRAINT "challenge_inventory_windows_time_check" CHECK ("challenge_inventory_windows"."end_at" IS NULL OR "challenge_inventory_windows"."end_at" > "challenge_inventory_windows"."start_at"),
	CONSTRAINT "challenge_inventory_windows_reservation_duration_check" CHECK ("challenge_inventory_windows"."reservation_duration_minutes" BETWEEN 5 AND 60),
	CONSTRAINT "challenge_inventory_windows_low_stock_check" CHECK ("challenge_inventory_windows"."low_stock_threshold_percent" BETWEEN 0 AND 100),
	CONSTRAINT "challenge_inventory_windows_status_check" CHECK ("challenge_inventory_windows"."status" IN ('SCHEDULED','ACTIVE','PAUSED','ENDED','SOLD_OUT')),
	CONSTRAINT "challenge_inventory_windows_visibility_check" CHECK ("challenge_inventory_windows"."visibility" IN ('DISPLAYED','HIDDEN')),
	CONSTRAINT "challenge_inventory_windows_version_check" CHECK ("challenge_inventory_windows"."version" >= 0)
);
--> statement-breakpoint
ALTER TABLE "challenge_inventory_reservation_items" ADD CONSTRAINT "challenge_inventory_reservation_items_reservation_id_challenge_inventory_reservations_id_fk" FOREIGN KEY ("reservation_id") REFERENCES "public"."challenge_inventory_reservations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "challenge_inventory_reservation_items" ADD CONSTRAINT "challenge_inventory_reservation_items_window_id_challenge_inventory_windows_id_fk" FOREIGN KEY ("window_id") REFERENCES "public"."challenge_inventory_windows"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "challenge_inventory_reservation_items" ADD CONSTRAINT "challenge_inventory_reservation_items_model_id_challenge_models_id_fk" FOREIGN KEY ("model_id") REFERENCES "public"."challenge_models"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "challenge_inventory_reservations" ADD CONSTRAINT "challenge_inventory_reservations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "challenge_inventory_windows" ADD CONSTRAINT "challenge_inventory_windows_model_id_challenge_models_id_fk" FOREIGN KEY ("model_id") REFERENCES "public"."challenge_models"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "challenge_inventory_reservation_items_reservation_idx" ON "challenge_inventory_reservation_items" USING btree ("reservation_id");--> statement-breakpoint
CREATE INDEX "challenge_inventory_reservations_reaper_idx" ON "challenge_inventory_reservations" USING btree ("status","expires_at");--> statement-breakpoint
CREATE INDEX "challenge_inventory_windows_lookup_idx" ON "challenge_inventory_windows" USING btree ("model_id","account_size","status","start_at");--> statement-breakpoint
CREATE INDEX "challenge_inventory_windows_expiry_idx" ON "challenge_inventory_windows" USING btree ("status","end_at");--> statement-breakpoint
