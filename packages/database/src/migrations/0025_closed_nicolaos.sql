ALTER TABLE "funded_accounts" DROP CONSTRAINT "funded_accounts_mode_check";--> statement-breakpoint
ALTER TABLE "funded_accounts" DROP CONSTRAINT "funded_accounts_status_check";--> statement-breakpoint
ALTER TABLE "funded_accounts" ADD COLUMN "last_closed_trade_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "funded_accounts" ADD COLUMN "inactivity_deadline_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "funded_accounts" ADD CONSTRAINT "funded_accounts_mode_check" CHECK ("funded_accounts"."mode" IS NULL OR "funded_accounts"."mode" IN ('NON_SCALING', 'SCALING', 'UNIVERSAL'));--> statement-breakpoint
ALTER TABLE "funded_accounts" ADD CONSTRAINT "funded_accounts_status_check" CHECK ("funded_accounts"."status" IN ('PENDING_MODE_SELECTION', 'PENDING_ACTIVATION', 'FUNDED_ACTIVATION_PENDING', 'ACTIVE', 'PAYOUT_LOCKED', 'SCALING_REVIEW', 'HELD', 'FAILED', 'RESET_PENDING', 'CLOSED'));