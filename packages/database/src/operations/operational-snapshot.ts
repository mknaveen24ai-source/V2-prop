import type { DatabaseClient } from "../client/index.js";
import { withTransaction } from "../transactions/index.js";
import { readOperationalBacklogs } from "./operational-metrics.js";

/** O-01: outbox event types that a running service consumes (and marks published). Other types
 * are append-only records nobody drains, so counting them as a backlog would alert forever.
 * Keep in sync with AuthEmailWorker, ChallengeCompletionWorker, EngineAccountLifecycleService
 * and ChallengeRuleReevaluationService. */
export const CONSUMED_OUTBOX_EVENT_TYPES: readonly string[] = Object.freeze([
  "TraderEmailVerificationRequested",
  "TraderPasswordResetRequested",
  "AdminInvitationRequested",
  "TraderRegistrationAttempted",
  "ChallengeSettlementEvaluated",
  "ChallengeOrderTerminalized",
  "ChallengeRuleReevaluationRequested",
  "ChallengePhaseActivated",
  "FundedAccountActivated",
  "ChallengeFailed",
  "FundedFailed",
  "UniversalFundedFailed",
  "UniversalFundedInactivityFailed",
  "ChallengePhaseReviewRequested",
  "UniversalPayoutRequested",
  "UniversalPayoutREJECTED",
  "UniversalPayoutCANCELLED",
  "UniversalPayoutPaid",
  "AdminAccountLocked",
  "AdminAccountUnlocked",
  "DailyRiskRolledOver",
  "FridayWorkingOrderCancelled",
]);

/** Terminal payout statuses never appear in the open-payout gauges. */
export const OPEN_PAYOUT_STATUSES = [
  "REQUESTED",
  "UNDER_REVIEW",
  "APPROVED",
  "PROCESSING",
] as const;

/** Aggregate operational facts for the metrics endpoint. Counts and ages only: no account, user,
 * wallet or provider payload ever appears in it. */
export interface OperationalSnapshot {
  readonly backlog: Readonly<Record<string, number>>;
  readonly outbox: Readonly<{
    pending: number;
    retrying: number;
    oldestPendingAgeSeconds: number;
    unconsumed: number;
  }>;
  readonly paymentReconciliation: Readonly<{ failures24Hours: number }>;
  /** P-02: payouts whose on-chain check contradicted the PAID record and no admin reviewed the
   * risk flag yet (`mismatches`), and checks still waiting on a failing chain data source. */
  readonly payoutReconciliation: Readonly<{ mismatches: number; sourceUnavailable: number }>;
  readonly riskHolds: Readonly<{ active: number; oldestAgeSeconds: number }>;
  readonly payouts: readonly Readonly<{
    status: string;
    count: number;
    oldestAgeSeconds: number;
  }>[];
  readonly heartbeats: readonly Readonly<{
    name: string;
    status: string;
    ageSeconds: number;
    lastCompletedAtEpochSeconds: number | null;
  }>[];
}

export interface OperationalSnapshotOptions {
  readonly statementTimeoutMilliseconds?: number;
}

const NOW = "public.prop_venturas_risk_now()";

/** Reads the snapshot in one short read-only transaction with a statement timeout, reusing
 * `readOperationalBacklogs` for the existing backlog counters. */
export function readOperationalSnapshot(
  database: DatabaseClient,
  options: OperationalSnapshotOptions = {},
): Promise<OperationalSnapshot> {
  return withTransaction(
    database.pool,
    async (transaction) => {
      const outbox = (
        await transaction.query<{
          pending: number;
          retrying: number;
          oldest_age: number;
          unconsumed: number;
        }>(
          `SELECT
             count(*) FILTER (WHERE event_type = ANY($1::text[]) AND available_at <= ${NOW})::int AS pending,
             count(*) FILTER (WHERE event_type = ANY($1::text[]) AND last_error_code IS NOT NULL)::int AS retrying,
             COALESCE(EXTRACT(EPOCH FROM ${NOW} - min(available_at)
               FILTER (WHERE event_type = ANY($1::text[]) AND available_at <= ${NOW})), 0)::float8 AS oldest_age,
             count(*) FILTER (WHERE NOT event_type = ANY($1::text[]))::int AS unconsumed
           FROM outbox_messages WHERE published_at IS NULL`,
          [CONSUMED_OUTBOX_EVENT_TYPES],
        )
      ).rows[0]!;
      const reconciliation = (
        await transaction.query<{ failures: number }>(
          `SELECT count(*)::int AS failures FROM payment_reconciliation_attempts
            WHERE outcome='FAILED' AND started_at > ${NOW} - interval '24 hours'`,
          [],
        )
      ).rows[0]!;
      const chainReconciliation = (
        await transaction.query<{ mismatches: number; source_unavailable: number }>(
          `SELECT count(*) FILTER (WHERE transfer.reconciliation_status = 'RECONCILIATION_MISMATCH'
                    AND EXISTS (SELECT 1 FROM risk_flags flag
                                 WHERE flag.payout_id = transfer.payout_id
                                   AND flag.flag_type = 'PAYOUT_RECONCILIATION_MISMATCH'
                                   AND flag.status = 'OPEN'))::int AS mismatches,
                  count(*) FILTER (WHERE transfer.reconciliation_status = 'SOURCE_UNAVAILABLE')::int AS source_unavailable
             FROM payout_provider_transfers transfer
            WHERE transfer.reconciliation_status IN ('RECONCILIATION_MISMATCH', 'SOURCE_UNAVAILABLE')`,
          [],
        )
      ).rows[0]!;
      const holds = (
        await transaction.query<{ active: number; oldest_age: number }>(
          `SELECT count(*)::int AS active,
                  COALESCE(EXTRACT(EPOCH FROM ${NOW} - min(created_at)), 0)::float8 AS oldest_age
             FROM account_risk_holds WHERE status='PENDING_RECONCILIATION'`,
          [],
        )
      ).rows[0]!;
      const payouts = await transaction.query<{
        status: string;
        count: number;
        oldest_age: number;
      }>(
        `SELECT status, count(*)::int AS count,
                COALESCE(EXTRACT(EPOCH FROM ${NOW} - min(requested_at)), 0)::float8 AS oldest_age
           FROM payout_requests WHERE status = ANY($1::text[]) GROUP BY status`,
        [OPEN_PAYOUT_STATUSES],
      );
      const heartbeats = await transaction.query<{
        name: string;
        status: string;
        age: number;
        completed_at: number | null;
      }>(
        `SELECT name, status,
                EXTRACT(EPOCH FROM ${NOW} - last_seen_at)::float8 AS age,
                EXTRACT(EPOCH FROM last_completed_at)::float8 AS completed_at
           FROM worker_heartbeats ORDER BY name`,
        [],
      );
      const backlogRow = await readOperationalBacklogs(transaction);
      const byStatus = new Map(payouts.rows.map((row) => [row.status, row]));
      return Object.freeze({
        backlog: Object.freeze(
          Object.fromEntries(
            Object.entries(backlogRow).filter(
              (entry): entry is [string, number] => typeof entry[1] === "number",
            ),
          ),
        ),
        outbox: Object.freeze({
          pending: outbox.pending,
          retrying: outbox.retrying,
          oldestPendingAgeSeconds: outbox.oldest_age,
          unconsumed: outbox.unconsumed,
        }),
        paymentReconciliation: Object.freeze({ failures24Hours: reconciliation.failures }),
        payoutReconciliation: Object.freeze({
          mismatches: chainReconciliation.mismatches,
          sourceUnavailable: chainReconciliation.source_unavailable,
        }),
        riskHolds: Object.freeze({ active: holds.active, oldestAgeSeconds: holds.oldest_age }),
        payouts: Object.freeze(
          OPEN_PAYOUT_STATUSES.map((status) =>
            Object.freeze({
              status,
              count: byStatus.get(status)?.count ?? 0,
              oldestAgeSeconds: byStatus.get(status)?.oldest_age ?? 0,
            }),
          ),
        ),
        heartbeats: Object.freeze(
          heartbeats.rows.map((row) =>
            Object.freeze({
              name: row.name,
              status: row.status,
              ageSeconds: Math.max(0, row.age),
              lastCompletedAtEpochSeconds: row.completed_at,
            }),
          ),
        ),
      });
    },
    {
      statementTimeoutMilliseconds: options.statementTimeoutMilliseconds ?? 2_000,
      lockTimeoutMilliseconds: 500,
    },
  );
}
