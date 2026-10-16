import type { Pool } from "pg";
import type { DatabaseClient } from "../client/index.js";

export type DatabaseOperation = "query" | "acquisition" | "transaction" | "order" | "settlement";
interface Timing {
  count: number;
  failures: number;
  totalMilliseconds: number;
  maximumMilliseconds: number;
}
const timings = new WeakMap<Pool, Partial<Record<DatabaseOperation, Timing>>>();
export function recordDatabaseTiming(
  pool: Pool,
  operation: DatabaseOperation,
  milliseconds: number,
  failed: boolean,
): void {
  let operations = timings.get(pool);
  if (!operations) {
    operations = {};
    timings.set(pool, operations);
  }
  const metric = (operations[operation] ??= {
    count: 0,
    failures: 0,
    totalMilliseconds: 0,
    maximumMilliseconds: 0,
  });
  metric.count++;
  metric.failures += Number(failed);
  metric.totalMilliseconds += milliseconds;
  metric.maximumMilliseconds = Math.max(metric.maximumMilliseconds, milliseconds);
}
export function databaseOperationalMetrics(pool: Pool) {
  return {
    pool: {
      maximum: pool.options.max ?? 10,
      total: pool.totalCount,
      idle: pool.idleCount,
      waiting: pool.waitingCount,
    },
    timings: structuredClone(timings.get(pool) ?? {}),
  };
}
/** Aggregate operational counts only. No account, user, wallet or provider payload labels. */
export async function readOperationalBacklogs(database: DatabaseClient) {
  return (
    await database.query<{
      pending_orders: number;
      funded_news_intents: number;
      funded_news_calendar_unavailable: boolean;
      close_intents: number;
      unresolved_close_intents: number;
      stale_worker_heartbeats: number;
      failed_worker_heartbeats: number;
      retrying_worker_jobs: number;
      failed_payment_reconciliations: number;
    }>(
      `SELECT
    (SELECT count(*)::int FROM funded_news_intents WHERE state<>'COMPLETED') AS funded_news_intents,
    NOT EXISTS(SELECT 1 FROM calendar_authority WHERE provider='FOREX_FACTORY' AND verified AND last_verified_at<=public.pipzora_risk_now() AND last_verified_at>=public.pipzora_risk_now()-interval '30 minutes' AND coverage_from<=public.pipzora_risk_now()-interval '3 minutes' AND coverage_until>public.pipzora_risk_now()+interval '3 minutes') AS funded_news_calendar_unavailable,
    (SELECT count(*)::int FROM orders WHERE status IN ('PENDING','ACCEPTED','TRIGGERED')) AS pending_orders,
    (SELECT count(*)::int FROM friday_close_intents WHERE state<>'CLOSED') AS close_intents,
    (SELECT count(*)::int FROM friday_close_intents WHERE state='UNRESOLVED') AS unresolved_close_intents,
    (SELECT count(*)::int FROM worker_heartbeats WHERE last_seen_at<public.pipzora_risk_now()-interval '90 seconds') AS stale_worker_heartbeats,
    (SELECT count(*)::int FROM worker_heartbeats WHERE status='FAILED') AS failed_worker_heartbeats,
    (SELECT count(*)::int FROM competition_operations WHERE status='RETRYABLE_FAILURE') AS retrying_worker_jobs,
    (SELECT count(*)::int FROM payment_reconciliation_attempts WHERE outcome='FAILED') AS failed_payment_reconciliations`,
      [],
    )
  ).rows[0]!;
}
