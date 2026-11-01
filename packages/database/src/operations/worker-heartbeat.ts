import type { DatabaseClient } from "../client/index.js";
export async function recordWorkerHeartbeat(
  database: DatabaseClient,
  name: string,
  status: "PROCESSING" | "COMPLETED" | "FAILED",
  details: Readonly<Record<string, unknown>> = {},
): Promise<void> {
  await database.query(
    `INSERT INTO worker_heartbeats(name,status,last_seen_at,last_completed_at,details) VALUES($1,$2,public.prop_venturas_risk_now(),CASE WHEN $2='COMPLETED' THEN public.prop_venturas_risk_now() ELSE NULL END,$3::jsonb)
 ON CONFLICT(name) DO UPDATE SET status=EXCLUDED.status,last_seen_at=EXCLUDED.last_seen_at,last_completed_at=COALESCE(EXCLUDED.last_completed_at,worker_heartbeats.last_completed_at),details=EXCLUDED.details`,
    [name, status, JSON.stringify(details)],
  );
}
