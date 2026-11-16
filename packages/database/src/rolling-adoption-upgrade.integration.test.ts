import { randomUUID } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { buildAdoptionManifest } from "./operations/rolling-adoption-manifest.js";
import { applyMigrations } from "./migrations/migrate.js";
import {
  ADOPTION_NOW,
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  plantLegacyPopulation,
  plantUsers,
  setDatabaseRiskClock,
  type IsolatedTestDatabase,
  type LegacyPopulation,
} from "./test-utils/index.js";

/**
 * PV-ROLLING-MODEL-002 Phase 9, unit U2: populated upgrade rehearsal P1 and P12 (design section 10).
 *
 * A database is built from the journal entries idx 0 to 58 (the development database state: 0000-0058, so the
 * 0059 and 0060 migrations are unapplied), populated with the synthetic legacy mix through the real triggers,
 * and upgraded with the full folder. The cases share one database and run in file order.
 */

vi.setConfig({ testTimeout: 120_000 });

const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));
type Row = Record<string, unknown>;
let db: IsolatedTestDatabase;
let checkpointFolder: string;
let population: LegacyPopulation;
const q = (text: string, params: readonly unknown[] = []) => db.client.query<Row>(text, params);

async function createChainFolder(lastIdx: number, prefix: string): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), prefix));
  await mkdir(join(folder, "meta"));
  const journal = JSON.parse(
    await readFile(join(migrationsFolder, "meta/_journal.json"), "utf8"),
  ) as {
    entries: { idx: number; tag: string }[];
  };
  const entries = journal.entries.filter(({ idx }) => idx <= lastIdx);
  await writeFile(join(folder, "meta/_journal.json"), JSON.stringify({ ...journal, entries }));
  await Promise.all(
    entries.map(({ tag }) =>
      copyFile(join(migrationsFolder, `${tag}.sql`), join(folder, `${tag}.sql`)),
    ),
  );
  return folder;
}

const publicTables = async (): Promise<string[]> =>
  (
    await q(
      `SELECT table_name FROM information_schema.tables
        WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name`,
    )
  ).rows.map((row) => String(row["table_name"]));
const exists = async (relation: string): Promise<boolean> =>
  (await q("SELECT to_regclass($1) IS NOT NULL AS present", [`public.${relation}`])).rows[0]?.[
    "present"
  ] === true;

/** Row count and digest of the columns a table had BEFORE the upgrade (later migrations add columns). */
async function snapshot(
  columnsByTable: Readonly<Record<string, string[]>>,
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const [table, columns] of Object.entries(columnsByTable)) {
    const row = (
      await q(
        `SELECT count(*)::int AS n,
                md5(coalesce(string_agg(r.txt, '' ORDER BY r.txt), '')) AS h
           FROM (SELECT (SELECT jsonb_object_agg(k, v) FROM jsonb_each(to_jsonb(t)) e(k, v) WHERE k = ANY($1::text[]))::text AS txt
                   FROM public."${table}" t) r`,
        [columns],
      )
    ).rows[0] as Row;
    out[table] = `${String(row["n"])}:${String(row["h"])}`;
  }
  return out;
}

const EVIDENCE_TABLES = [
  "users",
  "trading_accounts",
  "orders",
  "positions",
  "trade_executions",
  "balance_mutations",
  "payments",
  "billing_obligations",
  "billing_periods",
  "weekly_subscriptions",
  "challenges",
  "challenge_phase_attempts",
  "funded_accounts",
  "funded_account_instances",
  "payout_requests",
  "daily_risk_states",
  "account_day_authorities",
  "affiliate_profiles",
];

let oldTables: string[] = [];
const beforeColumns: Record<string, string[]> = {};
let before: Record<string, string> = {};
const overrideProfiles: Record<string, string> = {};

beforeAll(async () => {
  checkpointFolder = await createChainFolder(58, "rolling-adoption-pre59-");
  db = await createIsolatedTestDatabase({
    authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
    migrationsFolder: checkpointFolder,
  });
}, 120_000);
afterAll(async () => {
  if (db) {
    await db.close();
    await db.destroy();
  }
  await rm(checkpointFolder, { recursive: true, force: true });
});

describe("rolling adoption populated upgrade 0058 to latest (P1, P12)", () => {
  it("P1 builds the development-database chain: 59 history rows and none of 0059 to 0066", async () => {
    expect(
      Number(
        (await q("SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations")).rows[0]?.["n"],
      ),
    ).toBe(59);
    for (const relation of [
      "account_day_boundary_releases",
      "account_lifecycles",
      "account_lifecycle_adoptions",
      "weekly_subscriptions_rolling_marker",
      "lifecycle_authority_state",
      "legacy_billing_dispositions",
      "subscription_price_versions",
    ])
      expect(await exists(relation), relation).toBe(false);
    const rule4 = await q(
      `SELECT count(*)::int AS n FROM challenge_model_rule_versions WHERE rule_version = 4`,
    ).catch(() => null);
    expect(Number(rule4?.rows[0]?.["n"] ?? 0)).toBe(0);
  });

  it("P1 populates the legacy mix and an affiliate with profile overrides through the real triggers", async () => {
    await setDatabaseRiskClock(db, new Date("2026-10-01T00:00:00.000Z"));
    // Affiliate profiles: counters set by a trigger-free path are not inferred later; overrides in and out of 0-100.
    const owners = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    await plantUsers(
      db.client,
      owners.map((id) => ({ id })),
      new Date("2026-10-01T00:00:00.000Z"),
    );
    const rows: [string, string | null][] = [
      ["inRange", "25.00000000"],
      ["zero", "0.00000000"],
      ["hundred", "100.00000000"],
      ["outOfRange", "101.00000000"],
    ];
    for (const [index, [key, pct]] of rows.entries()) {
      const profileId = randomUUID();
      overrideProfiles[key] = profileId;
      await q(
        `INSERT INTO affiliate_profiles(id,user_id,status,commission_override_pct,qualifying_purchase_count_projection,created_at,updated_at)
         VALUES($1,$2,'ACTIVE',$3,7,$4,$4)`,
        [profileId, owners[index], pct, new Date("2026-10-01T00:00:00.000Z")],
      );
      await q(
        `INSERT INTO affiliate_codes(id,affiliate_id,code_normalized,code_display,code_source,status,created_at,updated_at)
         VALUES($1,$2,$3,$4,'SYSTEM_GENERATED','ACTIVE',$5,$5)`,
        [
          randomUUID(),
          profileId,
          `U2${key.toUpperCase()}`,
          `u2${key}`,
          new Date("2026-10-01T00:00:00.000Z"),
        ],
      );
    }
    population = await plantLegacyPopulation(db);
    expect(Object.keys(population.accounts)).toHaveLength(19);
    oldTables = await publicTables();
    for (const table of EVIDENCE_TABLES)
      beforeColumns[table] = (
        await q(
          `SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 ORDER BY ordinal_position`,
          [table],
        )
      ).rows.map((row) => String(row["column_name"]));
    before = await snapshot(beforeColumns);
    for (const table of [
      "users",
      "trading_accounts",
      "orders",
      "weekly_subscriptions",
      "payments",
      "billing_periods",
      "payout_requests",
    ])
      expect(Number(String(before[table]).split(":")[0]), table).toBeGreaterThan(0);
  });

  it("P1 upgrades with the full folder: 70 history rows, 0059 to 0068 present, populated rows unchanged", async () => {
    await applyMigrations({ database: db.client.db, migrationsFolder });
    expect(
      Number(
        (await q("SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations")).rows[0]?.["n"],
      ),
    ).toBe(70);
    for (const relation of [
      "account_day_boundary_releases",
      "account_lifecycles",
      "account_lifecycle_adoptions",
      "lifecycle_authority_state",
      "legacy_billing_dispositions",
      "subscription_price_versions",
    ])
      expect(await exists(relation), relation).toBe(true);
    const phase = (
      await q("SELECT phase, generation FROM lifecycle_authority_state WHERE singleton")
    ).rows[0] as Row;
    expect(phase["phase"]).toBe("PREPARING");
    // Every pre-upgrade column of every populated evidence table is byte-identical.
    expect(await snapshot(beforeColumns)).toEqual(before);
    // Applying 0066 is inert: no lifecycle, adoption or disposition row exists yet.
    for (const table of [
      "account_lifecycles",
      "account_lifecycle_adoptions",
      "legacy_billing_dispositions",
      "account_activity_events",
    ])
      expect(
        Number((await q(`SELECT count(*)::int AS n FROM ${table}`)).rows[0]?.["n"]),
        table,
      ).toBe(0);
    for (const table of oldTables) expect(await publicTables()).toContain(table);
  });

  it("P1 keeps every populated account on its snapshot rule mode (0059 switches no existing account)", async () => {
    const modes = (
      await q(
        `SELECT coalesce(rule_snapshot ->> 'dailyReferenceMode', 'EOD_CLOSED_BALANCE') AS mode, count(*)::int AS n
           FROM trading_accounts GROUP BY 1 ORDER BY 1`,
      )
    ).rows;
    expect(modes.map((row) => row["mode"])).toEqual(["EOD_CLOSED_BALANCE"]);
  });

  it("P1 classifies the fixture mix, deterministically and exactly once per account", async () => {
    await setDatabaseRiskClock(db, ADOPTION_NOW);
    const first = await buildAdoptionManifest(db.client.pool);
    const second = await buildAdoptionManifest(db.client.pool);
    expect(second.manifestSha256).toBe(first.manifestSha256);
    expect(first.manifestSha256).toMatch(/^[0-9a-f]{64}$/);
    const entries = first.manifest.accounts;
    const total = Number(
      (await q("SELECT count(*)::int AS n FROM trading_accounts")).rows[0]?.["n"],
    );
    expect(entries).toHaveLength(total);
    expect(new Set(entries.map((entry) => entry.tradingAccountId)).size).toBe(total);
    expect(entries.map((entry) => entry.tradingAccountId)).toEqual(
      [...entries.map((entry) => entry.tradingAccountId)].sort(),
    );
    const classOf = (key: string): string | undefined =>
      entries.find((entry) => entry.tradingAccountId === population.accounts[key]?.accountId)
        ?.class;
    const expected: Record<string, string> = {
      activeWithActivity: "ADOPT_OPEN",
      activeNoActivity: "ADOPT_OPEN",
      lockedWithPosition: "ADOPT_OPEN",
      pastDueInactivity: "ADOPT_OPEN",
      unpaidOnly: "ADOPT_OPEN",
      inactiveAndUnpaid: "ADOPT_OPEN",
      expiredWithinWindow: "ADOPT_OPEN",
      sharedEvaluation: "QUARANTINE_BLOCKING",
      fundedActive: "QUARANTINE_BLOCKING",
      noActivation: "QUARANTINE_BLOCKING",
      noPeriods: "QUARANTINE_BLOCKING",
      noSubscription: "QUARANTINE_BLOCKING",
      activityBeforeActivation: "QUARANTINE_BLOCKING",
      activityAtActivation: "QUARANTINE_BLOCKING",
      breachProcessing: "QUARANTINE_BLOCKING",
      pendingAccount: "QUARANTINE_NONBLOCKING",
      competition: "EXCLUDED",
      failedAccount: "EXCLUDED",
      closedAccount: "EXCLUDED",
    };
    for (const [key, klass] of Object.entries(expected)) expect(classOf(key), key).toBe(klass);
    expect(first.manifest.classCounts).toEqual({
      ADOPT_OPEN: 7,
      QUARANTINE_BLOCKING: 8,
      QUARANTINE_NONBLOCKING: 1,
      EXCLUDED: 3,
    });
    // Derived values: A is the activation fact, L the latest qualifying source, never an update time.
    const entry = (key: string) =>
      entries.find((e) => e.tradingAccountId === population.accounts[key]?.accountId);
    expect(entry("activeWithActivity")?.derived.lastActivity?.atText).toBe(
      "2026-11-09T11:00:00.000000Z",
    );
    expect(entry("activeNoActivity")?.derived.lastActivity).toBeNull();
    expect(entry("sharedEvaluation")?.reasons).toContain("SUBSCRIPTION_SHARED");
    expect(entry("fundedActive")?.reasons).toContain("FUNDED_PURPOSE_NOT_ADOPTABLE");
    expect(entry("noActivation")?.evidenceGaps).toContain("ACTIVATED_AT_MISSING");
    // Review lists: LOCKED with exposure, the in-flight payout and BREACH_PROCESSING are reported, not changed.
    expect(first.review.lockedWithExposure).toEqual([
      population.accounts["lockedWithPosition"]?.accountId,
    ]);
    expect(first.review.inFlightPayouts.map((payout) => payout.status)).toEqual(["REQUESTED"]);
    expect(first.review.breachProcessingAccounts).toEqual([
      population.accounts["breachProcessing"]?.accountId,
    ]);
    // Legacy obligations are inventoried with their dispositions.
    expect(first.manifest.obligations.map((obligation) => obligation.disposition).sort()).toEqual([
      "ISSUED_UNPAID_RETAIN_IF_PAID",
      "NOT_ISSUED_RETIRED",
      "REVIEW_RETAINED",
    ]);
    // Reading changes nothing.
    expect(await snapshot(beforeColumns)).toEqual(before);
  });

  it("P12 0059 and 0060 are applied on the populated chain without rewriting a daily risk state", async () => {
    expect(await exists("account_day_boundary_releases")).toBe(true);
    expect(
      Number(
        (
          await q(
            "SELECT count(*)::int AS n FROM challenge_model_rule_versions WHERE rule_version = 4",
          )
        ).rows[0]?.["n"],
      ),
    ).toBeGreaterThan(0);
    // The fixture rolls account-day authorities (no verified daily state exists on a 0058 chain): all stay as they were.
    expect(Number(String(before["account_day_authorities"]).split(":")[0])).toBeGreaterThan(0);
    const after = await snapshot(beforeColumns);
    expect(after["account_day_authorities"]).toBe(before["account_day_authorities"]);
    expect(after["daily_risk_states"]).toBe(before["daily_risk_states"]);
    expect(
      Number(
        (await q("SELECT count(*)::int AS n FROM account_day_boundary_releases")).rows[0]?.["n"],
      ),
    ).toBe(0);
  });

  it("P12 adopts each profile override in 0-100 onto its codes, infers no counter and fabricates no event", async () => {
    const overrides = (
      await q(
        `SELECT p.id::text AS profile_id, o.rate_pct::text AS rate, o.version_number, o.source, o.active
           FROM affiliate_commission_overrides o
           JOIN affiliate_codes c ON c.id = o.affiliate_code_id
           JOIN affiliate_profiles p ON p.id = c.affiliate_id ORDER BY o.rate_pct`,
      )
    ).rows;
    expect(overrides.map((row) => [row["profile_id"], row["rate"]])).toEqual([
      [overrideProfiles["zero"], "0.00000000"],
      [overrideProfiles["inRange"], "25.00000000"],
      [overrideProfiles["hundred"], "100.00000000"],
    ]);
    for (const row of overrides) {
      expect(row["version_number"]).toBe(1);
      expect(row["source"]).toBe("PROFILE_ADOPTION");
      expect(row["active"]).toBe(true);
    }
    // The out-of-range profile is not adopted; the legacy column and counter are untouched.
    const profiles = (
      await q(
        `SELECT id::text AS id, commission_override_pct::text AS pct, qualifying_purchase_count_projection::text AS counter
           FROM affiliate_profiles ORDER BY commission_override_pct`,
      )
    ).rows;
    expect(profiles.map((row) => row["counter"])).toEqual(["7", "7", "7", "7"]);
    expect(profiles.map((row) => row["pct"])).toEqual([
      "0.00000000",
      "25.00000000",
      "100.00000000",
      "101.00000000",
    ]);
    for (const table of [
      "affiliate_renewal_progress",
      "affiliate_commission_events",
      "affiliate_withdrawal_requests",
    ])
      expect(
        Number((await q(`SELECT count(*)::int AS n FROM ${table}`)).rows[0]?.["n"]),
        table,
      ).toBe(0);
  });
});
