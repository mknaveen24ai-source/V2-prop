import type { DatabaseClient } from "@propfirm/database";

/** D-84: one run clears at most this many sessions; the Worker calls again on its next tick. */
export const SESSION_NETWORK_RETENTION_BATCH = 5_000;

/**
 * D-84: the internet address, device id and user agent of a TRADER session are kept for 12
 * calendar months after the session ended, then set to NULL. Nothing else on the row changes
 * (no `version` bump, no revocation, `approx_country` and `approx_region` stay).
 *
 * A trader session ends at the earlier of `revoked_at` and `expires_at`. The `idle_expires_at`
 * column is never written or checked for trader sessions, so it does not count. A session that is
 * still valid has neither moment in the past, so it can never match.
 *
 * Admin sessions, support sessions and `security_events` are separate tables and are not touched.
 * Only rows with a value still set are selected, so a second run clears nothing. `SKIP LOCKED`
 * leaves a row that a login or refresh holds for the next run. The 12 months are counted on the
 * UTC calendar, so the connection time zone cannot move the cut-off. Returns the rows cleared.
 */
export async function clearEndedSessionNetworkData(
  database: DatabaseClient,
  now: Date,
  batchLimit: number = SESSION_NETWORK_RETENTION_BATCH,
): Promise<number> {
  const result = await database.query(
    `WITH due AS (
       SELECT id FROM trader_sessions
        WHERE (created_ip IS NOT NULL OR last_ip IS NOT NULL OR device_id IS NOT NULL
               OR user_agent IS NOT NULL)
          AND LEAST(revoked_at, expires_at)
              < ($1::timestamptz AT TIME ZONE 'UTC' - interval '12 months') AT TIME ZONE 'UTC'
        ORDER BY id
        LIMIT $2
        FOR UPDATE SKIP LOCKED
     )
     UPDATE trader_sessions session
        SET created_ip = NULL, last_ip = NULL, device_id = NULL, user_agent = NULL
      WHERE session.id = ANY (ARRAY(SELECT id FROM due))`,
    [now, batchLimit],
  );
  return result.rowCount ?? 0;
}
