-- PV-ROLLING-MODEL-002 Phase 4: allow the three server-internal lifecycle liquidation reasons
-- as execution close reasons (P2 handoff N2, Q3). Required before any account_liquidation_attempts
-- row can reach SETTLED or PARTIALLY_SETTLED (migration 0061, guard
-- guard_account_liquidation_attempt requires trade_executions.close_reason = intent cause).
-- Forward-only and widening only: the existing allowed values are unchanged; no table, column,
-- index, function, trigger or row changes. Same drop and re-add shape as 0038.
ALTER TABLE "trade_executions" DROP CONSTRAINT "trade_executions_close_reason_check";
--> statement-breakpoint
ALTER TABLE "trade_executions" ADD CONSTRAINT "trade_executions_close_reason_check" CHECK ("trade_executions"."close_reason" IS NULL OR "trade_executions"."close_reason" IN ('MANUAL', 'STOP_LOSS', 'TAKE_PROFIT', 'BREACH_LIQUIDATION', 'NEWS_WINDOW', 'COMPETITION_END', 'FRIDAY_SESSION_CLOSE', 'SUBSCRIPTION_EXPIRY', 'EVALUATION_QUALIFICATION', 'ACCOUNT_TERMINATION'));
