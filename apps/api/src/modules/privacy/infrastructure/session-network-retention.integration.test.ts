import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadApiConfig } from "@propfirm/config/server";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  plantUsers,
  resetDatabaseTables,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { clearEndedSessionNetworkData } from "./session-network-retention.js";
import { PrivacyService } from "./privacy.service.js";

/**
 * IP-RETENTION (D-84): the address, device id and user agent of a TRADER session are cleared
 * 12 months after the session ended. Real PostgreSQL; the clock is passed in.
 */

const migrationsFolder = fileURLToPath(
  new URL("../../../../../../packages/database/src/migrations", import.meta.url),
);
const USER_ID = "84000000-0000-4000-8000-000000000001";
const ADMIN_ID = "84000000-0000-4000-8000-000000000002";
const AGENT_ID = "84000000-0000-4000-8000-000000000003";
const NOW = new Date("2026-11-16T12:00:00.000Z");
/** The part of a pooled connection these tests use (the `pg` types are not a direct dependency). */
interface PoolClient {
  query(text: string, parameters?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
  release(): void;
}
const DAY = 86_400_000;
/** Calendar months, as the database counts them: 2025-11-16 12:00 is exactly 12 months back. */
const TWELVE_MONTHS_AGO = new Date("2025-11-16T12:00:00.000Z");
const before = (date: Date, days: number) => new Date(date.getTime() - days * DAY);

describe("IP-RETENTION trader session network data", () => {
  let database: IsolatedTestDatabase;

  beforeAll(async () => {
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
  }, 60_000);
  afterAll(async () => {
    if (database !== undefined) {
      await database.close();
      await database.destroy();
    }
  });
  beforeEach(async () => {
    await resetDatabaseTables(database);
    await plantUsers(database.client, [{ id: USER_ID, email: "ip.retention@example.test" }], NOW);
  }, 30_000);

  const query = <Row extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    parameters: readonly unknown[] = [],
  ) => database.client.query<Row>(text, parameters);

  async function session(input: {
    readonly expiresAt: Date;
    readonly revokedAt?: Date | null;
    readonly idleExpiresAt?: Date | null;
    readonly network?: boolean;
  }): Promise<string> {
    const id = randomUUID();
    const network = input.network ?? true;
    await query(
      `INSERT INTO trader_sessions
         (id,user_id,device_id,refresh_family_id,refresh_secret_hash,token_version,created_ip,last_ip,
          user_agent,approx_country,approx_region,created_at,last_active_at,expires_at,idle_expires_at,
          revoked_at,revoke_reason,version)
       VALUES ($1,$2,$3,$4,'hash',1,$5::inet,$6::inet,$7,'IN','Kerala',$8,$8,$9,$10,$11,$12,0)`,
      [
        id,
        USER_ID,
        network ? "device-1" : null,
        randomUUID(),
        network ? "203.0.113.5" : null,
        network ? "203.0.113.6" : null,
        network ? "Test Browser/1.0" : null,
        before(input.expiresAt, 30),
        input.expiresAt,
        input.idleExpiresAt ?? null,
        input.revokedAt ?? null,
        input.revokedAt === undefined || input.revokedAt === null ? null : "LOGOUT",
      ],
    );
    return id;
  }

  const row = async (id: string) =>
    (
      await query(
        `SELECT device_id,host(created_ip) AS created_ip,host(last_ip) AS last_ip,user_agent,approx_country,approx_region,
                refresh_secret_hash,token_version::text,created_at,last_active_at,expires_at,
                idle_expires_at,revoked_at,revoke_reason,version::text,user_id
           FROM trader_sessions WHERE id=$1`,
        [id],
      )
    ).rows[0] as Record<string, unknown>;

  it("clears the four columns of a session that ended 12 months and a day ago and changes nothing else", async () => {
    const id = await session({
      expiresAt: before(TWELVE_MONTHS_AGO, 1),
      revokedAt: before(TWELVE_MONTHS_AGO, 1),
    });
    const beforeRow = await row(id);
    expect(await clearEndedSessionNetworkData(database.client, NOW)).toBe(1);
    const after = await row(id);
    expect(after).toMatchObject({
      device_id: null,
      created_ip: null,
      last_ip: null,
      user_agent: null,
    });
    expect({
      ...after,
      device_id: beforeRow["device_id"],
      created_ip: beforeRow["created_ip"],
      last_ip: beforeRow["last_ip"],
      user_agent: beforeRow["user_agent"],
    }).toEqual(beforeRow);
    expect(after["approx_country"]).toBe("IN");
  });

  it("leaves a session that ended 12 months minus a day ago untouched", async () => {
    const id = await session({
      expiresAt: new Date(TWELVE_MONTHS_AGO.getTime() + DAY),
      revokedAt: new Date(TWELVE_MONTHS_AGO.getTime() + DAY),
    });
    expect(await clearEndedSessionNetworkData(database.client, NOW)).toBe(0);
    expect(await row(id)).toMatchObject({ device_id: "device-1", created_ip: "203.0.113.5" });
  });

  it("counts a session as ended by revocation, even while its absolute expiry is still ahead", async () => {
    const id = await session({
      expiresAt: new Date(NOW.getTime() + 30 * DAY),
      revokedAt: before(TWELVE_MONTHS_AGO, 2),
    });
    expect(await clearEndedSessionNetworkData(database.client, NOW)).toBe(1);
    expect(await row(id)).toMatchObject({ device_id: null, user_agent: null });
  });

  it("counts a session as ended by absolute expiry when it was never revoked", async () => {
    const id = await session({ expiresAt: before(TWELVE_MONTHS_AGO, 2) });
    expect(await clearEndedSessionNetworkData(database.client, NOW)).toBe(1);
    expect(await row(id)).toMatchObject({ last_ip: null });
  });

  it("does not treat a stored idle time as the end: trader sessions are only ended by revocation or absolute expiry", async () => {
    const id = await session({
      expiresAt: new Date(NOW.getTime() + 30 * DAY),
      idleExpiresAt: before(TWELVE_MONTHS_AGO, 30),
    });
    expect(await clearEndedSessionNetworkData(database.client, NOW)).toBe(0);
    expect(await row(id)).toMatchObject({ device_id: "device-1" });
  });

  it("never touches a session that is still valid, whatever its age", async () => {
    const id = await session({ expiresAt: new Date(NOW.getTime() + 5 * DAY) });
    await query(`UPDATE trader_sessions SET created_at=$2 WHERE id=$1`, [id, before(NOW, 3 * 365)]);
    expect(await clearEndedSessionNetworkData(database.client, NOW)).toBe(0);
    expect(await row(id)).toMatchObject({ device_id: "device-1", user_agent: "Test Browser/1.0" });
  });

  it("selects only rows with a value left: a second run clears nothing, and cleared rows are not rewritten", async () => {
    await session({ expiresAt: before(TWELVE_MONTHS_AGO, 5) });
    const cleared = await session({
      expiresAt: before(TWELVE_MONTHS_AGO, 5),
      network: false,
    });
    expect(await clearEndedSessionNetworkData(database.client, NOW)).toBe(1);
    expect(await clearEndedSessionNetworkData(database.client, NOW)).toBe(0);
    expect((await row(cleared))["version"]).toBe("0");
  });

  it("clears a row where only one of the four columns is still set", async () => {
    const id = await session({ expiresAt: before(TWELVE_MONTHS_AGO, 5), network: false });
    await query(`UPDATE trader_sessions SET user_agent='Leftover/1' WHERE id=$1`, [id]);
    expect(await clearEndedSessionNetworkData(database.client, NOW)).toBe(1);
    expect((await row(id))["user_agent"]).toBeNull();
  });

  it("clears at most one batch per run", async () => {
    for (let index = 0; index < 3; index += 1) {
      await session({ expiresAt: before(TWELVE_MONTHS_AGO, 5 + index) });
    }
    expect(await clearEndedSessionNetworkData(database.client, NOW, 2)).toBe(2);
    expect(await clearEndedSessionNetworkData(database.client, NOW, 2)).toBe(1);
    expect(await clearEndedSessionNetworkData(database.client, NOW, 2)).toBe(0);
  });

  it("leaves admin sessions, support sessions and security events alone", async () => {
    const old = before(TWELVE_MONTHS_AGO, 30);
    await query(
      `INSERT INTO admin_identities(id,email_normalized,email_original,display_name,role,status,created_at,updated_at)
       VALUES ($1,'ip-admin@example.test','ip-admin@example.test','Admin','SUPER_ADMIN','ACTIVE',$2,$2)`,
      [ADMIN_ID, old],
    );
    await query(
      `INSERT INTO admin_sessions
         (id,admin_id,device_id,refresh_family_id,refresh_secret_hash,token_version,created_ip,last_ip,
          user_agent,created_at,last_active_at,expires_at,idle_expires_at,revoked_at,version)
       VALUES ($1,$2,'admin-device',$3,'hash',1,'198.51.100.1'::inet,'198.51.100.2'::inet,'Admin UA',
               $4,$4,$4,$4,$4,0)`,
      [randomUUID(), ADMIN_ID, randomUUID(), old],
    );
    await query(
      `INSERT INTO support_agents(id,email_normalized,email_original,display_name,status,token_version,created_at,updated_at,version)
       VALUES ($1,'ip-agent@example.test','ip-agent@example.test','Agent','ACTIVE',1,$2,$2,0)`,
      [AGENT_ID, old],
    );
    await query(
      `INSERT INTO support_sessions
         (id,support_agent_id,device_id,refresh_family_id,refresh_secret_hash,token_version,created_ip,
          last_ip,user_agent,created_at,last_active_at,expires_at,revoked_at,version)
       VALUES ($1,$2,'support-device',$3,'hash',1,'198.51.100.3'::inet,'198.51.100.4'::inet,'Support UA',
               $4,$4,$4,$4,0)`,
      [randomUUID(), AGENT_ID, randomUUID(), old],
    );
    await query(
      `INSERT INTO security_events(id,principal_type,principal_id,event_type,success,ip,device_id,
         user_agent,metadata,created_at)
       VALUES ($1,'TRADER',$2,'LOGIN',true,'203.0.113.9'::inet,'event-device','Event UA','{}'::jsonb,$3)`,
      [randomUUID(), USER_ID, old],
    );
    await session({ expiresAt: before(TWELVE_MONTHS_AGO, 3) });
    expect(await clearEndedSessionNetworkData(database.client, NOW)).toBe(1);
    expect(
      (
        await query(
          `SELECT host(created_ip) AS created_ip,device_id,user_agent FROM admin_sessions`,
        )
      ).rows,
    ).toEqual([{ created_ip: "198.51.100.1", device_id: "admin-device", user_agent: "Admin UA" }]);
    expect(
      (await query(`SELECT host(last_ip) AS last_ip,device_id,user_agent FROM support_sessions`))
        .rows,
    ).toEqual([{ last_ip: "198.51.100.4", device_id: "support-device", user_agent: "Support UA" }]);
    expect(
      (await query(`SELECT host(ip) AS ip,device_id,user_agent FROM security_events`)).rows,
    ).toEqual([{ ip: "203.0.113.9", device_id: "event-device", user_agent: "Event UA" }]);
  });

  it("is run by processBatch, which reports the count and survives a failing step", async () => {
    await session({ expiresAt: before(TWELVE_MONTHS_AGO, 4) });
    await session({ expiresAt: before(TWELVE_MONTHS_AGO, 6) });
    const privacy = new PrivacyService(database.client, loadApiConfig(), () => NOW);
    expect(await privacy.processBatch()).toMatchObject({
      sessionNetworkDataCleared: 2,
      sessionNetworkClearFailed: 0,
    });
    expect(await privacy.processBatch()).toMatchObject({ sessionNetworkDataCleared: 0 });

    const failing = {
      ...database.client,
      query: (text: string, parameters?: readonly unknown[]) =>
        text.includes("UPDATE trader_sessions")
          ? Promise.reject(new Error("session table unavailable 203.0.113.5"))
          : database.client.query(text, parameters ?? []),
    } as typeof database.client;
    await session({ expiresAt: before(TWELVE_MONTHS_AGO, 4) });
    const broken = new PrivacyService(failing, loadApiConfig(), () => NOW);
    expect(await broken.processBatch()).toMatchObject({
      exportsBuilt: 0,
      kycPurged: 0,
      sessionNetworkDataCleared: 0,
      sessionNetworkClearFailed: 1,
    });
  });

  /** Runs the query text on one dedicated connection so session settings hold for the run. */
  async function onOneConnection<T>(
    work: (client: typeof database.client, connection: PoolClient) => Promise<T>,
  ): Promise<T> {
    const connection = (await database.client.pool.connect()) as unknown as PoolClient;
    try {
      const pinned = {
        ...database.client,
        query: (text: string, parameters: readonly unknown[]) =>
          connection.query(text, parameters as unknown[]),
      } as typeof database.client;
      return await work(pinned, connection);
    } finally {
      try {
        await connection.query("RESET TIME ZONE");
      } catch {
        // the connection is released either way
      }
      connection.release();
    }
  }

  it("runs the real clearing query through the primary-key index in id order, with no sort step, when a full scan is not allowed", async () => {
    let plan = "";
    await onOneConnection(async (_client, connection) => {
      await connection.query("BEGIN");
      try {
        await connection.query("SET LOCAL enable_seqscan = off");
        const explaining = {
          ...database.client,
          query: async (text: string, parameters: readonly unknown[]) => {
            const result = await connection.query(
              `EXPLAIN (COSTS OFF) ${text}`,
              parameters as unknown[],
            );
            plan = result.rows.map((planRow) => String(Object.values(planRow)[0])).join("\n");
            return { rowCount: 0, rows: [] };
          },
        } as unknown as typeof database.client;
        await clearEndedSessionNetworkData(explaining, NOW);
      } finally {
        await connection.query("ROLLBACK");
      }
    });
    expect(plan).toMatch(/Index Scan using trader_sessions_pkey on trader_sessions/);
    expect(plan).not.toMatch(/Seq Scan/);
    expect(plan).not.toMatch(/\bSort\b/);
  });

  it("holds the 12-month boundary in UTC whatever the connection time zone (zone with a daylight saving change inside the year)", async () => {
    // Local calendar months differ from UTC months here: New York changed its clock on 2026-03-08,
    // but its clock was still on winter time on 2025-03-08.
    const now = new Date("2026-03-08T12:00:00.000Z");
    const boundary = new Date("2025-03-08T12:00:00.000Z");
    const due = await session({ expiresAt: new Date(boundary.getTime() - 30 * 60_000) });
    const notDue = await session({ expiresAt: new Date(boundary.getTime() + 30 * 60_000) });
    const cleared = await onOneConnection(async (client, connection) => {
      await connection.query("SET TIME ZONE 'America/New_York'");
      expect((await connection.query("SHOW TIME ZONE")).rows[0]).toEqual({
        TimeZone: "America/New_York",
      });
      return clearEndedSessionNetworkData(client, now);
    });
    expect(cleared).toBe(1);
    expect((await row(due))["device_id"]).toBeNull();
    expect((await row(notDue))["device_id"]).toBe("device-1");
  });

  it("holds the same boundary on a connection at UTC+14", async () => {
    const boundary = TWELVE_MONTHS_AGO;
    const due = await session({ expiresAt: new Date(boundary.getTime() - 30 * 60_000) });
    const notDue = await session({ expiresAt: new Date(boundary.getTime() + 30 * 60_000) });
    const cleared = await onOneConnection(async (client, connection) => {
      await connection.query("SET TIME ZONE 'Pacific/Kiritimati'");
      return clearEndedSessionNetworkData(client, NOW);
    });
    expect(cleared).toBe(1);
    expect((await row(due))["device_id"]).toBeNull();
    expect((await row(notDue))["device_id"]).toBe("device-1");
  });

  it("skips a row that another connection holds locked and clears it on the next run", async () => {
    const locked = await session({ expiresAt: before(TWELVE_MONTHS_AGO, 5) });
    const free = await session({ expiresAt: before(TWELVE_MONTHS_AGO, 6) });
    const holder = (await database.client.pool.connect()) as unknown as PoolClient;
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT id FROM trader_sessions WHERE id=$1 FOR UPDATE", [locked]);
      expect(await clearEndedSessionNetworkData(database.client, NOW)).toBe(1);
      expect((await row(locked))["device_id"]).toBe("device-1");
      expect((await row(free))["device_id"]).toBeNull();
      await holder.query("ROLLBACK");
    } finally {
      try {
        await holder.query("ROLLBACK");
      } catch {
        // already rolled back or connection gone
      }
      holder.release();
    }
    expect(await clearEndedSessionNetworkData(database.client, NOW)).toBe(1);
    expect((await row(locked))["device_id"]).toBeNull();
  });

  it("logs a failed step with the error name and SQLSTATE only: no address, no message text", async () => {
    await session({ expiresAt: before(TWELVE_MONTHS_AGO, 4) });
    const logged: string[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    });
    try {
      const failing = {
        ...database.client,
        query: (text: string, parameters?: readonly unknown[]) =>
          text.includes("UPDATE trader_sessions")
            ? Promise.reject(
                Object.assign(new Error("could not write 203.0.113.5 for 198.51.100.7"), {
                  code: "40001",
                }),
              )
            : database.client.query(text, parameters ?? []),
      } as typeof database.client;
      const privacy = new PrivacyService(failing, loadApiConfig(), () => NOW);
      expect(await privacy.processBatch()).toMatchObject({ sessionNetworkClearFailed: 1 });
    } finally {
      spy.mockRestore();
    }
    const line = logged.find((entry) => entry.includes("privacy_session_network_clear_failed"));
    expect(line).toBeDefined();
    expect(JSON.parse(line as string)).toEqual({
      event: "privacy_session_network_clear_failed",
      error: "Error",
      sqlstate: "40001",
    });
    expect(logged.join("\n")).not.toMatch(/\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}/);
  });
});
