import type { QueryResultRow } from "pg";

/** The least a fraud scan needs: a transaction, a pool client or the database client. */
export interface FraudExecutor {
  query<Row extends QueryResultRow = QueryResultRow>(
    text: string,
    parameters: readonly unknown[],
  ): Promise<{ readonly rows: Row[]; readonly rowCount: number | null }>;
}

/** Serialises writers of one detector so overlapping workers never race on the same flags.
 * Transaction-scoped: released at commit or rollback. Returns false when another run holds it. */
export async function tryFraudScanLock(
  executor: FraudExecutor,
  scanName: string,
  wait: boolean,
): Promise<boolean> {
  if (wait) {
    await executor.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      `prop-venturas:fraud:${scanName}`,
    ]);
    return true;
  }
  const result = await executor.query<{ locked: boolean } & QueryResultRow>(
    "SELECT pg_try_advisory_xact_lock(hashtext($1)) AS locked",
    [`prop-venturas:fraud:${scanName}`],
  );
  return result.rows[0]?.locked === true;
}

export async function readFraudScanWatermark(
  executor: FraudExecutor,
  scanName: string,
): Promise<Date | null> {
  const result = await executor.query<{ watermark_at: Date } & QueryResultRow>(
    "SELECT watermark_at FROM fraud_scan_state WHERE scan_name=$1",
    [scanName],
  );
  return result.rows[0]?.watermark_at ?? null;
}

export async function writeFraudScanWatermark(
  executor: FraudExecutor,
  scanName: string,
  input: {
    readonly watermarkAt: Date;
    readonly startedAt: Date;
    readonly completedAt: Date;
    readonly stats: Readonly<Record<string, unknown>>;
  },
): Promise<void> {
  await executor.query(
    `INSERT INTO fraud_scan_state(scan_name,watermark_at,last_started_at,last_completed_at,last_stats)
     VALUES ($1,$2,$3,$4,$5::jsonb)
     ON CONFLICT (scan_name) DO UPDATE
       SET watermark_at=EXCLUDED.watermark_at,last_started_at=EXCLUDED.last_started_at,
           last_completed_at=EXCLUDED.last_completed_at,last_stats=EXCLUDED.last_stats`,
    [scanName, input.watermarkAt, input.startedAt, input.completedAt, JSON.stringify(input.stats)],
  );
}

/** Transaction clock: scans stamp watermarks with database time, not the caller's. */
export async function databaseNow(executor: FraudExecutor): Promise<Date> {
  const result = await executor.query<{ now: Date } & QueryResultRow>(
    "SELECT clock_timestamp() AS now",
    [],
  );
  return result.rows[0]!.now;
}
