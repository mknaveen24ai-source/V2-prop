-- Match the allocator's counter-before-user lock order. EXCLUSIVE also blocks
-- SELECT FOR UPDATE before it can hold a counter row while waiting to update.
-- Drizzle runs these statements in the migration transaction.
LOCK TABLE display_id_counters IN EXCLUSIVE MODE;
--> statement-breakpoint
LOCK TABLE users IN SHARE MODE;
--> statement-breakpoint
-- This is a one-time bootstrap/repair, not the runtime allocation algorithm.
-- NUMERIC arithmetic makes exhausted BIGINT identifiers fail without wrapping.
INSERT INTO display_id_counters (namespace, next_value, updated_at)
SELECT 'USER', GREATEST(COALESCE(MAX(display_number)::numeric, 0) + 1, 1)::bigint,
       CURRENT_TIMESTAMP
FROM users
ON CONFLICT (namespace) DO UPDATE
SET next_value = EXCLUDED.next_value,
    updated_at = EXCLUDED.updated_at
WHERE display_id_counters.next_value < EXCLUDED.next_value;
