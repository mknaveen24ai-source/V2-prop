import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { readAuthorityState } from "./operations/authority-generation.js";
import {
  ROLLING_ADOPTION_RUNNER_APPLICATION_NAME,
  ROLLING_BOOTSTRAP_PROBED_TABLES,
  ROLLING_CUTOVER_RUNBOOK,
  abortFreeze,
  bootstrapEmptyRollingAuthority,
  freezeRollingAuthority,
  runRollingBootstrapJob,
} from "./operations/index.js";
import {
  ADOPTION_NOW,
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  plantLegacyAccount,
  setDatabaseRiskClock,
  type IsolatedTestDatabase,
} from "./test-utils/index.js";

/**
 * PV-ROLLING-MODEL-002 DEPLOY-BOOT design A and C: activation of an EMPTY database by the migrate job.
 *
 * A fresh migrated database starts PREPARING; `bootstrapEmptyRollingAuthority` and the job step that wraps it take it to
 * LIVE (freeze, adopt, verify, activate), are a no-op when LIVE, refuse without a single write when the database holds
 * data (design C: the job logs ROLLING_CUTOVER_REQUIRED and still succeeds), resume or abort a freeze left behind and
 * serialize two concurrent jobs. Every database is disposable.
 */

vi.setConfig({ testTimeout: 180_000, hookTimeout: 120_000 });
// Every pool of this file is the adoption runner unless a test names it otherwise (pg reads PGAPPNAME).
process.env["PGAPPNAME"] = ROLLING_ADOPTION_RUNNER_APPLICATION_NAME;

const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));
type Row = Record<string, unknown>;

const newDatabase = (): Promise<IsolatedTestDatabase> =>
  createIsolatedTestDatabase({
    authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
    migrationsFolder,
  });
const rows = async (db: IsolatedTestDatabase, sql: string): Promise<Row[]> =>
  (await db.client.query<Row>(sql, [])).rows;
const countOf = async (db: IsolatedTestDatabase, table: string, where = "true"): Promise<number> =>
  Number((await rows(db, `SELECT count(*)::int AS n FROM ${table} WHERE ${where}`))[0]?.["n"]);
const urlOf = (db: IsolatedTestDatabase): string => {
  const url = db.client.pool.options.connectionString;
  if (url === undefined) throw new Error("the isolated pool has no connection string");
  return url;
};
/** A session on the database under another application name; `null` is an unnamed session. */
async function connectSession(
  db: IsolatedTestDatabase,
  name: string | null,
): Promise<{ close(): Promise<void> }> {
  const pool = new Pool({
    ...db.client.pool.options,
    ...(name === null ? {} : { application_name: name }),
    max: 1,
  });
  await pool.query("SELECT 1");
  if (name === null) await pool.query("SET application_name TO ''");
  return { close: () => pool.end() };
}
/** Everything the bootstrap or an adoption could write, to prove a refusal wrote nothing. */
async function writeFingerprint(db: IsolatedTestDatabase): Promise<string> {
  const state = (await readAuthorityState(db.client.pool)).version.toString();
  const counts = await Promise.all(
    [
      "account_lifecycle_adoptions",
      "account_lifecycles",
      "legacy_billing_dispositions",
      "outbox_messages",
      "challenge_products",
    ].map(async (table) => `${table}=${await countOf(db, table)}`),
  );
  return [`version=${state}`, ...counts].join(",");
}
const activatedEvents = (db: IsolatedTestDatabase): Promise<number> =>
  countOf(db, "outbox_messages", "event_type = 'RollingAuthorityActivated'");

describe("bootstrap of an empty database", () => {
  let db: IsolatedTestDatabase;
  beforeAll(async () => {
    db = await newDatabase();
  });
  afterAll(async () => {
    await db?.close();
    await db?.destroy();
  });

  it("starts PREPARING generation 0 with every probed table empty", async () => {
    const state = await readAuthorityState(db.client.pool);
    expect([state.phase, state.generation]).toEqual(["PREPARING", 0]);
    for (const table of ROLLING_BOOTSTRAP_PROBED_TABLES)
      expect([table, await countOf(db, table)]).toEqual([table, 0]);
  });

  it("freezes, adopts nothing, verifies and activates to LIVE", async () => {
    const result = await bootstrapEmptyRollingAuthority(db.client.pool);
    expect(result.kind).toBe("ACTIVATED");
    if (result.kind !== "ACTIVATED") return;
    expect(result.resumedFrozen).toBe(false);
    expect(result.state.phase).toBe("LIVE");
    expect(result.state.generation).toBe(1);
    expect(result.state.manifestSha256).toBe(result.manifestSha256);
    expect(await activatedEvents(db)).toBe(1);
    // Nothing was adopted and no legacy disposition was written: the database was empty.
    expect(await countOf(db, "account_lifecycle_adoptions")).toBe(0);
    expect(await countOf(db, "legacy_billing_dispositions")).toBe(0);
  });

  it("is a no-op when already LIVE (no new version, no second event)", async () => {
    const before = await writeFingerprint(db);
    const result = await bootstrapEmptyRollingAuthority(db.client.pool);
    expect(result.kind).toBe("ALREADY_LIVE");
    expect(await writeFingerprint(db)).toBe(before);
    expect(await activatedEvents(db)).toBe(1);
  });

  it("the job step is a no-op on LIVE and reports database, migrations and result only", async () => {
    const before = await writeFingerprint(db);
    const outcome = await runRollingBootstrapJob({ databaseUrl: urlOf(db), appEnv: "production" });
    expect(outcome.ok).toBe(true);
    expect(outcome.record).toMatchObject({
      event: "ROLLING_BOOTSTRAP",
      database: db.databaseName,
      appEnv: "production",
      result: "ALREADY_LIVE",
      phase: "LIVE",
      generation: 1,
    });
    expect(Number(outcome.record["migrations"])).toBeGreaterThanOrEqual(69);
    const text = JSON.stringify(outcome.record);
    expect(text).not.toContain("postgres://");
    expect(text).not.toMatch(/password|secret/i);
    expect(await writeFingerprint(db)).toBe(before);
  });
});

describe("the migrate job step on a fresh database", () => {
  let db: IsolatedTestDatabase;
  beforeAll(async () => {
    db = await newDatabase();
  });
  afterAll(async () => {
    await db?.close();
    await db?.destroy();
  });

  it("activates the empty database in the runner's own named session and leaves no session behind", async () => {
    const outcome = await runRollingBootstrapJob({ databaseUrl: urlOf(db), appEnv: "staging" });
    expect(outcome.ok).toBe(true);
    expect(outcome.record).toMatchObject({
      event: "ROLLING_BOOTSTRAP",
      result: "ACTIVATED",
      phase: "LIVE",
      appEnv: "staging",
    });
    expect((await readAuthorityState(db.client.pool)).phase).toBe("LIVE");
    const leftBehind = await rows(
      db,
      `SELECT application_name FROM pg_stat_activity
        WHERE datname = current_database() AND pid <> pg_backend_pid() AND backend_type = 'client backend'
          AND application_name = '${ROLLING_ADOPTION_RUNNER_APPLICATION_NAME}'`,
    );
    // The test pool also plays the runner (PGAPPNAME); the job's own pool must be closed again.
    expect(leftBehind.length).toBeLessThanOrEqual(db.client.pool.totalCount);
  });
});

describe("a database that holds data is never touched", () => {
  let db: IsolatedTestDatabase;
  beforeAll(async () => {
    db = await newDatabase();
    await plantLegacyAccount(db, { key: "a", createdAt: new Date("2026-11-09T08:00:00.000Z") });
    await setDatabaseRiskClock(db, ADOPTION_NOW);
  });
  afterAll(async () => {
    await db?.close();
    await db?.destroy();
  });

  it("returns CUTOVER_REQUIRED and writes nothing (phase PREPARING)", async () => {
    const before = await writeFingerprint(db);
    const result = await bootstrapEmptyRollingAuthority(db.client.pool);
    expect(result.kind).toBe("CUTOVER_REQUIRED");
    if (result.kind !== "CUTOVER_REQUIRED") return;
    expect(result.phase).toBe("PREPARING");
    expect(result.reasons.length).toBeGreaterThan(0);
    expect(Object.values(result.classCounts).reduce((sum, n) => sum + n, 0)).toBeGreaterThan(0);
    expect(await writeFingerprint(db)).toBe(before);
    expect((await readAuthorityState(db.client.pool)).phase).toBe("PREPARING");
  });

  it("the job step exits ok and logs one ROLLING_CUTOVER_REQUIRED record pointing at the runbook", async () => {
    const before = await writeFingerprint(db);
    const outcome = await runRollingBootstrapJob({ databaseUrl: urlOf(db), appEnv: "production" });
    expect(outcome.ok).toBe(true);
    expect(outcome.record["event"]).toBe("ROLLING_CUTOVER_REQUIRED");
    expect(outcome.record["database"]).toBe(db.databaseName);
    expect(String(outcome.record["message"])).toContain("ROLLING_CUTOVER_REQUIRED");
    expect(String(outcome.record["message"])).toContain(ROLLING_CUTOVER_RUNBOOK);
    expect(JSON.stringify(outcome.record)).not.toContain("postgres://");
    expect(await writeFingerprint(db)).toBe(before);
  });

  it("also refuses a FROZEN database that holds data and leaves it FROZEN", async () => {
    await freezeRollingAuthority(db.client.pool);
    try {
      const before = await writeFingerprint(db);
      const result = await bootstrapEmptyRollingAuthority(db.client.pool);
      expect(result.kind).toBe("CUTOVER_REQUIRED");
      if (result.kind === "CUTOVER_REQUIRED") expect(result.phase).toBe("FROZEN");
      expect(await writeFingerprint(db)).toBe(before);
      expect((await readAuthorityState(db.client.pool)).phase).toBe("FROZEN");
    } finally {
      await abortFreeze(db.client.pool);
    }
  });
});

describe("a purchase with no trading account is data too", () => {
  let db: IsolatedTestDatabase;
  beforeAll(async () => {
    db = await newDatabase();
  });
  afterAll(async () => {
    await db?.close();
    await db?.destroy();
  });

  it("refuses when a pinned evidence table holds a row the manifest cannot see", async () => {
    const probe = ROLLING_BOOTSTRAP_PROBED_TABLES.includes("risk_warnings") ? "risk_warnings" : "";
    expect(probe).not.toBe("");
    // The probe is a plain EXISTS; a row is planted with triggers and foreign keys skipped (checks still apply).
    const client = await db.client.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL session_replication_role = replica");
      const columns = (
        await client.query<{ column_name: string; data_type: string }>(
          `SELECT column_name, data_type FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = $1 AND is_nullable = 'NO' AND column_default IS NULL`,
          [probe],
        )
      ).rows;
      const values = columns.map(({ data_type }) => {
        if (data_type === "uuid") return "gen_random_uuid()";
        if (data_type.startsWith("timestamp")) return "now()";
        if (["integer", "numeric", "bigint", "smallint"].includes(data_type)) return "1";
        if (data_type === "jsonb" || data_type === "json") return "'{}'";
        if (data_type === "boolean") return "false";
        return "'X'";
      });
      await client.query(
        `INSERT INTO ${probe} (${columns.map((c) => c.column_name).join(", ")}) VALUES (${values.join(", ")})`,
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    const before = await writeFingerprint(db);
    const result = await bootstrapEmptyRollingAuthority(db.client.pool);
    expect(result.kind).toBe("CUTOVER_REQUIRED");
    if (result.kind === "CUTOVER_REQUIRED")
      expect(result.reasons).toContain(`table ${probe} has rows`);
    expect(await writeFingerprint(db)).toBe(before);
  });
});

describe("a freeze left behind and a refused step", () => {
  let db: IsolatedTestDatabase;
  beforeAll(async () => {
    db = await newDatabase();
  });
  afterAll(async () => {
    await db?.close();
    await db?.destroy();
  });

  it("refuses at freeze while another client session exists and stays PREPARING", async () => {
    const stranger = await connectSession(db, null);
    try {
      const outcome = await runRollingBootstrapJob({ databaseUrl: urlOf(db), appEnv: "staging" });
      expect(outcome.ok).toBe(false);
      expect(outcome.record["event"]).toBe("ROLLING_BOOTSTRAP_FAILED");
      expect(outcome.record["code"]).toBe("FREEZE_ACTIVE_SESSIONS");
      expect((await readAuthorityState(db.client.pool)).phase).toBe("PREPARING");
    } finally {
      await stranger.close();
    }
  });

  it("aborts a resumed freeze back to PREPARING when activation is refused, then a rerun activates", async () => {
    await freezeRollingAuthority(db.client.pool); // as a crashed earlier run would have left it
    expect((await readAuthorityState(db.client.pool)).phase).toBe("FROZEN");
    const stranger = await connectSession(db, "prop-venturas-api");
    try {
      await expect(bootstrapEmptyRollingAuthority(db.client.pool)).rejects.toMatchObject({
        code: "ACTIVATION_ACTIVE_SESSIONS",
      });
      expect((await readAuthorityState(db.client.pool)).phase).toBe("PREPARING");
    } finally {
      await stranger.close();
    }
    const rerun = await bootstrapEmptyRollingAuthority(db.client.pool);
    expect(rerun.kind).toBe("ACTIVATED");
  });
});

describe("a freeze left by a crash on an empty database", () => {
  let db: IsolatedTestDatabase;
  beforeAll(async () => {
    db = await newDatabase();
  });
  afterAll(async () => {
    await db?.close();
    await db?.destroy();
  });

  it("is resumed and activated", async () => {
    await freezeRollingAuthority(db.client.pool);
    const result = await bootstrapEmptyRollingAuthority(db.client.pool);
    expect(result.kind).toBe("ACTIVATED");
    if (result.kind === "ACTIVATED") expect(result.resumedFrozen).toBe(true);
    expect((await readAuthorityState(db.client.pool)).phase).toBe("LIVE");
    expect(await activatedEvents(db)).toBe(1);
  });
});

describe("two migrate jobs at once", () => {
  let db: IsolatedTestDatabase;
  beforeAll(async () => {
    db = await newDatabase();
  });
  afterAll(async () => {
    await db?.close();
    await db?.destroy();
  });

  it("serialize on the bootstrap lock: one activates, the other is a no-op, one event", async () => {
    const results = await Promise.all([
      bootstrapEmptyRollingAuthority(db.client.pool),
      bootstrapEmptyRollingAuthority(db.client.pool),
    ]);
    expect(results.map((result) => result.kind).sort()).toEqual(["ACTIVATED", "ALREADY_LIVE"]);
    expect(await activatedEvents(db)).toBe(1);
    expect((await readAuthorityState(db.client.pool)).phase).toBe("LIVE");
  });
});

// ---------------------------------------------------------------------------------------------
// The real migrate image entry (src/migrations/cli.ts), run as the deploy `migrate` job runs it
// ---------------------------------------------------------------------------------------------

const execFileAsync = promisify(execFile);
const packageRoot = fileURLToPath(new URL("..", import.meta.url));

interface JobRun {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}
/** Runs `cli.ts` against the database as a fresh process: no runner name, the way the compose job connects. */
async function runMigrateJob(
  db: IsolatedTestDatabase,
  appEnv: "staging" | "production",
  mode: "apply" | "check",
): Promise<JobRun> {
  const env: Record<string, string | undefined> = {
    ...process.env,
    APP_ENV: appEnv,
    MIGRATION_DEPLOYMENT_CONTEXT: appEnv,
    MIGRATION_MODE: mode,
    DATABASE_URL: urlOf(db),
  };
  delete env["PGAPPNAME"];
  try {
    const out = await execFileAsync("pnpm", ["exec", "tsx", "src/migrations/cli.ts"], {
      cwd: packageRoot,
      env,
    });
    return { code: 0, stdout: out.stdout, stderr: out.stderr };
  } catch (error) {
    const failed = error as { code?: number; stdout?: string; stderr?: string };
    return { code: failed.code ?? 1, stdout: failed.stdout ?? "", stderr: failed.stderr ?? "" };
  }
}

describe("the migrate image entry (cli.ts as a process)", () => {
  let fresh: IsolatedTestDatabase;
  let populated: IsolatedTestDatabase;
  beforeAll(async () => {
    fresh = await newDatabase();
    populated = await newDatabase();
    await plantLegacyAccount(populated, {
      key: "a",
      createdAt: new Date("2026-11-09T08:00:00.000Z"),
    });
    await setDatabaseRiskClock(populated, ADOPTION_NOW);
  });
  afterAll(async () => {
    await fresh?.close();
    await populated?.close();
    await fresh?.destroy();
    await populated?.destroy();
  });

  it("check mode never activates anything", async () => {
    const run = await runMigrateJob(fresh, "production", "check");
    expect(run.code).toBe(0);
    expect(run.stdout).toContain('"result":"checked"');
    expect(run.stdout).not.toContain("ROLLING_BOOTSTRAP");
    expect((await readAuthorityState(fresh.client.pool)).phase).toBe("PREPARING");
  });

  it("a database with data: exit 0, one ROLLING_CUTOVER_REQUIRED line, nothing written", async () => {
    const before = await writeFingerprint(populated);
    const run = await runMigrateJob(populated, "production", "apply");
    expect(run.code).toBe(0);
    expect(run.stdout).toContain('"result":"applied"');
    const lines = `${run.stdout}\n${run.stderr}`
      .split("\n")
      .filter((line) => line.includes("ROLLING_CUTOVER_REQUIRED") && line.startsWith("{"));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(ROLLING_CUTOVER_RUNBOOK);
    expect(`${run.stdout}${run.stderr}`).not.toContain("postgres://");
    expect(await writeFingerprint(populated)).toBe(before);
    expect((await readAuthorityState(populated.client.pool)).phase).toBe("PREPARING");
  });

  it("a fresh database: exit 0 and LIVE, then the second run is a no-op", async () => {
    const first = await runMigrateJob(fresh, "staging", "apply");
    expect(first.code).toBe(0);
    expect(first.stdout).toContain('"event":"ROLLING_BOOTSTRAP"');
    expect(first.stdout).toContain('"result":"ACTIVATED"');
    expect((await readAuthorityState(fresh.client.pool)).phase).toBe("LIVE");
    const before = await writeFingerprint(fresh);
    const second = await runMigrateJob(fresh, "staging", "apply");
    expect(second.code).toBe(0);
    expect(second.stdout).toContain('"result":"ALREADY_LIVE"');
    expect(await writeFingerprint(fresh)).toBe(before);
    expect(await activatedEvents(fresh)).toBe(1);
  });
});

describe("the migrate image entry fails closed", () => {
  let db: IsolatedTestDatabase;
  beforeAll(async () => {
    db = await newDatabase();
  });
  afterAll(async () => {
    await db?.close();
    await db?.destroy();
  });

  it("exits non-zero with ROLLING_BOOTSTRAP_FAILED while another program is connected", async () => {
    const stranger = await connectSession(db, "psql");
    try {
      const run = await runMigrateJob(db, "production", "apply");
      expect(run.code).not.toBe(0);
      expect(run.stderr).toContain("ROLLING_BOOTSTRAP_FAILED");
      expect(run.stderr).toContain("FREEZE_ACTIVE_SESSIONS");
      expect((await readAuthorityState(db.client.pool)).phase).toBe("PREPARING");
    } finally {
      await stranger.close();
    }
  });
});
