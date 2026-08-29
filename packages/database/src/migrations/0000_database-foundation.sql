CREATE TABLE "display_id_counters" (
	"namespace" text PRIMARY KEY NOT NULL,
	"next_value" bigint NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "idempotency_records" (
	"scope" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"actor_type" text,
	"actor_id" uuid,
	"request_fingerprint" text NOT NULL,
	"status" text NOT NULL,
	"result_reference_type" text,
	"result_reference_id" uuid,
	"response_snapshot" jsonb,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone,
	CONSTRAINT "idempotency_records_scope_idempotency_key_pk" PRIMARY KEY("scope","idempotency_key"),
	CONSTRAINT "idempotency_records_status_check" CHECK ("idempotency_records"."status" IN ('IN_PROGRESS', 'COMPLETED', 'FAILED_RETRYABLE', 'FAILED_FINAL'))
);
--> statement-breakpoint
CREATE TABLE "outbox_messages" (
	"id" uuid PRIMARY KEY NOT NULL,
	"event_type" text NOT NULL,
	"aggregate_type" text NOT NULL,
	"aggregate_id" uuid NOT NULL,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"available_at" timestamp with time zone NOT NULL,
	"published_at" timestamp with time zone,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"last_error_code" text,
	"locked_by" text,
	"locked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX "outbox_messages_unpublished_idx" ON "outbox_messages" USING btree ("available_at","created_at") WHERE "outbox_messages"."published_at" IS NULL;