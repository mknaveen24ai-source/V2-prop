import { randomUUID } from "node:crypto";
import { withTransaction, type DatabaseClient, type QueryResultRow } from "@propfirm/database";
import type { EquityTargetWitnessInput, EquityTargetWitnessPort } from "../application/ports.js";

export const EQUITY_TARGET_WITNESSED_EVENT = "ChallengeEquityTargetWitnessed";

/**
 * Spec D1 to D3 / T08 trigger (design 4 item 6, OI-5). The Engine is the only holder of live
 * equity with open exposure, so it witnesses a mapped EOD-equity account that has reached its
 * profit target and the API can later prove the qualification. One statement checks the gate and
 * upserts the witness; the coalesced outbox row is added only when none is unpublished.
 *
 * Gate (all in SQL, no inference): lifecycle-mapped account in EOD_EQUITY mode, ACTIVE attempt,
 * no qualification row, durable balance equal to the evaluated hot balance, balance and equity
 * both at or above `round(S * (100 + target) * 0.01, 8)`.
 */
const UPSERT_WITNESS = `
WITH gate AS (
  SELECT a.id AS attempt_id, t.id AS account_id, t.balance_version, t.version AS account_version
    FROM trading_accounts t
    JOIN account_lifecycle_accounts mapped ON mapped.trading_account_id = t.id
    JOIN challenge_phase_attempts a ON a.trading_account_id = t.id AND a.status = 'ACTIVE'
    JOIN challenge_phases p ON p.id = a.challenge_phase_id
   WHERE t.id = $1 AND t.purpose = 'CHALLENGE' AND t.status = 'ACTIVE'
     AND t.rule_snapshot->>'dailyReferenceMode' = 'EOD_EQUITY'
     AND t.balance = $3::numeric
     AND t.version = $7::bigint
     AND COALESCE((SELECT jsonb_agg(jsonb_build_object('id', pos.id::text, 'version', pos.version::text)
                                   ORDER BY pos.id)
                     FROM positions pos WHERE pos.trading_account_id = t.id
                       AND pos.status IN ('OPEN', 'CLOSING')), '[]'::jsonb) = $8::jsonb
     AND t.balance >= round(t.starting_balance * (100 + p.profit_target_pct) * 0.01, 8)
     AND $2::numeric >= round(t.starting_balance * (100 + p.profit_target_pct) * 0.01, 8)
     AND NOT EXISTS (SELECT 1 FROM evaluation_qualifications q
                      WHERE q.challenge_phase_attempt_id = a.id)
)
INSERT INTO evaluation_equity_witnesses
  (challenge_phase_attempt_id, trading_account_id, balance_version, account_version, position_versions, equity,
   quotes, schedules, observed_at, valid_until, sequence)
SELECT attempt_id, account_id, balance_version, account_version, $8::jsonb, $2::numeric,
       $4::jsonb, '[]'::jsonb, $5::timestamptz, $6::timestamptz, 1
  FROM gate
ON CONFLICT (challenge_phase_attempt_id) DO UPDATE
   SET trading_account_id = EXCLUDED.trading_account_id,
       balance_version = EXCLUDED.balance_version,
       account_version = EXCLUDED.account_version,
       position_versions = EXCLUDED.position_versions,
       equity = EXCLUDED.equity,
       quotes = EXCLUDED.quotes,
       schedules = EXCLUDED.schedules,
       observed_at = EXCLUDED.observed_at,
       valid_until = EXCLUDED.valid_until,
       sequence = evaluation_equity_witnesses.sequence + 1
 WHERE evaluation_equity_witnesses.observed_at <= EXCLUDED.observed_at
RETURNING challenge_phase_attempt_id::text AS attempt_id`;

export class PostgresEquityWitnessPersistence implements EquityTargetWitnessPort {
  constructor(private readonly database: DatabaseClient) {}

  observe(input: EquityTargetWitnessInput): Promise<"EMITTED" | "NOT_APPLICABLE"> {
    return withTransaction(this.database.pool, async (transaction) => {
      const upserted = await transaction.query<{ attempt_id: string } & QueryResultRow>(
        UPSERT_WITNESS,
        [
          input.accountId,
          input.equity,
          input.balance,
          JSON.stringify(input.quotes),
          input.observedAt,
          input.validUntil,
          input.accountVersion,
          JSON.stringify([...input.positionVersions].sort((a, b) => a.id.localeCompare(b.id))),
        ],
      );
      const attemptId = upserted.rows[0]?.attempt_id;
      if (attemptId === undefined) return "NOT_APPLICABLE";
      // One unpublished trigger per attempt: concurrent observers serialize on the attempt key.
      await transaction.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
        `${EQUITY_TARGET_WITNESSED_EVENT}:${attemptId}`,
      ]);
      await transaction.query(
        `INSERT INTO outbox_messages
           (id, event_type, aggregate_type, aggregate_id, payload, created_at, available_at,
            published_at, attempt_count)
         SELECT $1, $2, 'ChallengePhaseAttempt', $3::uuid, $4::jsonb, $5, $5, NULL, 0
          WHERE NOT EXISTS (
            SELECT 1 FROM outbox_messages
             WHERE event_type = $2 AND aggregate_id = $3::uuid AND published_at IS NULL)`,
        [
          randomUUID(),
          EQUITY_TARGET_WITNESSED_EVENT,
          attemptId,
          JSON.stringify({ attemptId }),
          input.observedAt,
        ],
      );
      return "EMITTED";
    });
  }
}
