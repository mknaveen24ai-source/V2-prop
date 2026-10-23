-- DB-05: a fresh install had no CHALLENGE_1S/2S/3S or FUNDED counters, so the first
-- paid evaluation (and the first funded account) failed in allocateDisplayNumber.
-- Match the allocator's counter-before-row lock order. EXCLUSIVE also blocks
-- SELECT FOR UPDATE before it can hold a counter row while waiting to insert.
-- Drizzle runs these statements in the migration transaction.
LOCK TABLE display_id_counters IN EXCLUSIVE MODE;
--> statement-breakpoint
LOCK TABLE challenges, challenge_phases, challenge_phase_attempts, funded_accounts IN SHARE MODE;
--> statement-breakpoint
-- This is a one-time bootstrap/repair, not the runtime allocation algorithm.
-- Every namespace starts above its highest persisted number; a lagging counter is
-- raised and a valid one is kept unchanged. NUMERIC arithmetic makes exhausted
-- BIGINT identifiers fail without wrapping.
INSERT INTO display_id_counters (namespace, next_value, updated_at)
SELECT counter.namespace,
       GREATEST(COALESCE(MAX(a.base_public_number)::numeric, 0) + 1, 1)::bigint,
       CURRENT_TIMESTAMP
FROM (VALUES ('CHALLENGE_1S', 'ONE_STEP'),
             ('CHALLENGE_2S', 'TWO_STEP'),
             ('CHALLENGE_3S', 'THREE_STEP')) AS counter(namespace, challenge_type)
LEFT JOIN challenges c ON c.challenge_type = counter.challenge_type
LEFT JOIN challenge_phases p ON p.challenge_id = c.id
LEFT JOIN challenge_phase_attempts a ON a.challenge_phase_id = p.id
GROUP BY counter.namespace
UNION ALL
SELECT 'FUNDED', GREATEST(COALESCE(MAX(public_number)::numeric, 0) + 1, 1)::bigint,
       CURRENT_TIMESTAMP
FROM funded_accounts
ON CONFLICT (namespace) DO UPDATE
SET next_value = EXCLUDED.next_value,
    updated_at = EXCLUDED.updated_at
WHERE display_id_counters.next_value < EXCLUDED.next_value;
