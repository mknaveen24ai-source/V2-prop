import { loadWorkerConfig } from "@propfirm/config/server";
import { createDatabaseClient } from "@propfirm/database";

// DV-01 container HEALTHCHECK: the Worker has no HTTP listener, so it is healthy while its
// operational reporter keeps writing the WORKER_PROCESS heartbeat (every 15 s).
const HEARTBEAT_MAX_AGE_SECONDS = 60;

const config = loadWorkerConfig();
const database = createDatabaseClient({
  databaseUrl: config.database.url,
  pool: { max: 1, connectionTimeoutMillis: 4_000 },
});
let healthy: boolean;
try {
  const result = await database.query<{ fresh: boolean }>(
    `SELECT last_seen_at > public.pipzora_risk_now() - make_interval(secs => $1) AS fresh
       FROM worker_heartbeats WHERE name = 'WORKER_PROCESS'`,
    [HEARTBEAT_MAX_AGE_SECONDS],
  );
  healthy = result.rows[0]?.fresh === true;
} catch {
  healthy = false;
} finally {
  await database.close().catch(() => undefined);
}
process.exitCode = healthy ? 0 : 1;
