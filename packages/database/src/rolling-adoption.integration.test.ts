import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { readDatabaseRiskNow } from "./operations/account-lifecycle-authority.js";
import { readAuthorityState } from "./operations/authority-generation.js";
import type { AdoptionRefusedError } from "./operations/rolling-adoption.js";
import {
  AdoptionManifestDriftError,
  adoptAccount,
  applyAdoption,
} from "./operations/rolling-adoption.js";
import {
  buildAdoptionManifest,
  type AdoptionAccountEntry,
  type AdoptionManifest,
} from "./operations/rolling-adoption-manifest.js";
import {
  ROLLING_ADOPTION_IMMUTABLE_TABLES,
  findUncoveredImmutableTables,
  verifyAdoption,
} from "./operations/rolling-adoption-verify.js";
import type { RollingAuthorityRefusedError } from "./operations/rolling-cutover.js";
import {
  ROLLING_ADOPTION_RUNNER_APPLICATION_NAME,
  abortFreeze,
  activateRollingAuthority,
  freezeRollingAuthority,
} from "./operations/rolling-cutover.js";
import {
  lockRollingBillingAuthority,
  grantSubscriptionCoverage,
} from "./operations/subscription-authority.js";
import {
  ADOPTION_NOW,
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  plantLegacyAccount,
  plantLegacyActivityEvent,
  plantLegacyPopulation,
  setDatabaseRiskClock,
  type IsolatedTestDatabase,
  type LegacyAccountFixture,
  type LegacyPopulation,
  withLegacyHistoryFixture,
} from "./test-utils/index.js";
import { withTransaction } from "./transactions/index.js";

/**
 * PV-ROLLING-MODEL-002 Phase 9, unit U2: populated adoption rehearsal P2 to P8, P10 and P11 (design section 10).
 *
 * Four disposable databases, each walked through the real freeze, adoption, verification and activation code:
 *   main  - the standard legacy mix, adopted, gated, activated once, then used for post-cutover journeys;
 *   drift - a small mix for drift, abort-after-k resume, idempotency and the activation refusals that leave residue;
 *   drain - a BREACH_PROCESSING account and an in-flight payment, which must block the freeze.
 * Real triggers only. Rows the adoption runner writes are compared with the rows the manifest promised.
 */

vi.setConfig({ testTimeout: 180_000, hookTimeout: 120_000 });
// Every pool of this file plays the adoption runner (pg reads PGAPPNAME for connections without a name), because the
// freeze and activation session fence refuses any other client session of the database (review R1 H1).
process.env["PGAPPNAME"] = ROLLING_ADOPTION_RUNNER_APPLICATION_NAME;

const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));
type Row = Record<string, unknown>;
const TS = (column: string): string =>
  `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

async function newDatabase(): Promise<IsolatedTestDatabase> {
  return createIsolatedTestDatabase({
    authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
    migrationsFolder,
  });
}
const rows = async (
  db: IsolatedTestDatabase,
  sql: string,
  params: readonly unknown[] = [],
): Promise<Row[]> => (await db.client.query<Row>(sql, params)).rows;
const one = async (
  db: IsolatedTestDatabase,
  sql: string,
  params: readonly unknown[] = [],
): Promise<Row> => {
  const row = (await rows(db, sql, params))[0];
  if (!row) throw new Error("expected a row");
  return row;
};
const countOf = async (db: IsolatedTestDatabase, table: string, where = "true"): Promise<number> =>
  Number((await one(db, `SELECT count(*)::int AS n FROM ${table} WHERE ${where}`))["n"]);
const entryOf = (manifest: AdoptionManifest, accountId: string): AdoptionAccountEntry => {
  const entry = manifest.manifest.accounts.find(
    (candidate) => candidate.tradingAccountId === accountId,
  );
  if (!entry) throw new Error("manifest entry missing");
  return entry;
};
async function refused<T extends Error & { code?: string }>(promise: Promise<unknown>): Promise<T> {
  try {
    await promise;
  } catch (error) {
    return error as T;
  }
  throw new Error("expected a refusal");
}
/** A backend named like an application binary: the freeze and activation must refuse while it exists. */
async function foreignSession(db: IsolatedTestDatabase): Promise<{ close: () => Promise<void> }> {
  const pool = new Pool({
    ...db.client.pool.options,
    application_name: "prop-venturas-api",
    max: 1,
  });
  await pool.query("SELECT 1");
  return { close: () => pool.end() };
}
const accountIds = (population: LegacyPopulation): Record<string, string> =>
  Object.fromEntries(
    Object.entries(population.accounts).map(([key, value]) => [key, value.accountId]),
  );

// ---------------------------------------------------------------------------------------------
// drain: the freeze refuses undrained legacy work
// ---------------------------------------------------------------------------------------------

describe("P4 freeze preconditions (drain database)", () => {
  let db: IsolatedTestDatabase;
  beforeAll(async () => {
    db = await newDatabase();
    await plantLegacyAccount(db, {
      key: "breach",
      createdAt: new Date("2026-11-09T12:20:00.000Z"),
      finalStatus: "BREACH_PROCESSING",
    });
    await setDatabaseRiskClock(db, ADOPTION_NOW);
  });
  afterAll(async () => {
    await db?.close();
    await db?.destroy();
  });

  it("refuses to freeze while an account is in BREACH_PROCESSING and changes nothing", async () => {
    const manifest = await buildAdoptionManifest(db.client.pool);
    expect(manifest.manifest.classCounts.QUARANTINE_BLOCKING).toBe(1);
    expect(manifest.review.breachProcessingAccounts).toHaveLength(1);
    const error = await refused<RollingAuthorityRefusedError>(
      freezeRollingAuthority(db.client.pool),
    );
    expect(error.code).toBe("FREEZE_DRAIN_PRECONDITION");
    expect(error.failures.join(" ")).toContain("BREACH_PROCESSING");
    const state = await readAuthorityState(db.client.pool);
    expect(state.phase).toBe("PREPARING");
    expect(state.watermark).toBeNull();
  });

  it("refuses to freeze while a payment is still in flight", async () => {
    await db.client.query(
      "UPDATE trading_accounts SET status = 'LOCKED', lock_reason = 'ADMIN_LOCK' WHERE status = 'BREACH_PROCESSING'",
      [],
    );
    const manifest = await buildAdoptionManifest(db.client.pool);
    expect(manifest.review.breachProcessingAccounts).toHaveLength(0);
    const fixture = await plantLegacyAccount(db, {
      key: "payer",
      createdAt: new Date("2026-11-09T12:30:00.000Z"),
      obligation: "DUE_ISSUED",
    });
    await db.client.query(
      "UPDATE payments SET status = 'CONFIRMING' WHERE billing_obligation_id = $1",
      [fixture.obligationId],
    );
    await setDatabaseRiskClock(db, ADOPTION_NOW);
    const error = await refused<RollingAuthorityRefusedError>(
      freezeRollingAuthority(db.client.pool),
    );
    expect(error.code).toBe("FREEZE_DRAIN_PRECONDITION");
    expect(error.failures.join(" ")).toContain("payments still in flight");
    expect((await readAuthorityState(db.client.pool)).phase).toBe("PREPARING");
  });
});

// ---------------------------------------------------------------------------------------------
// main: the standard mix
// ---------------------------------------------------------------------------------------------

describe("populated adoption rehearsal (main database)", () => {
  let db: IsolatedTestDatabase;
  let population: LegacyPopulation;
  let ids: Record<string, string>;
  let manifest: AdoptionManifest;
  let subscriptionsBefore: Row[];
  let lockedForActivation: string[] = [];

  beforeAll(async () => {
    db = await newDatabase();
    population = await plantLegacyPopulation(db, { breachProcessing: false });
    ids = accountIds(population);
    manifest = await buildAdoptionManifest(db.client.pool);
    subscriptionsBefore = await rows(
      db,
      `SELECT id::text, user_id::text, evaluation_challenge_id::text AS challenge, paid_through::text, weekly_fee::text, unlock_fee::text,
              renewal_anchor::text, billing_state, scope, plan, price_version_id::text AS price_version, activated_at::text
         FROM weekly_subscriptions ORDER BY id`,
    );
  });
  afterAll(async () => {
    await db?.close();
    await db?.destroy();
  });

  it("P8 refuses to adopt before the freeze, with a wrong sha and with a tampered manifest", async () => {
    expect((await readAuthorityState(db.client.pool)).phase).toBe("PREPARING");
    const error = await refused(
      applyAdoption(db.client.pool, manifest, { expectedSha: manifest.manifestSha256 }),
    );
    expect(error).toMatchObject({ code: "AUTHORITY_GENERATION_MISMATCH" });
    const wrong = await refused<AdoptionRefusedError>(
      applyAdoption(db.client.pool, manifest, { expectedSha: "0".repeat(64) }),
    );
    expect(wrong.code).toBe("ADOPTION_MANIFEST_SHA_MISMATCH");
    const tampered: AdoptionManifest = {
      ...manifest,
      manifest: {
        ...manifest.manifest,
        classCounts: { ...manifest.manifest.classCounts, ADOPT_OPEN: 99 },
      },
    };
    const forged = await refused<AdoptionRefusedError>(
      applyAdoption(db.client.pool, tampered, { expectedSha: manifest.manifestSha256 }),
    );
    expect(forged.code).toBe("ADOPTION_MANIFEST_SHA_MISMATCH");
    expect(await countOf(db, "account_lifecycle_adoptions")).toBe(0);
    const activation = await refused<RollingAuthorityRefusedError>(
      activateRollingAuthority(db.client.pool, { expectedManifestSha256: manifest.manifestSha256 }),
    );
    expect(activation.code).toBe("ACTIVATION_NOT_FROZEN");
  });

  it("P10 refuses to freeze with a foreign application session and freezes without one", async () => {
    const session = await foreignSession(db);
    try {
      const error = await refused<RollingAuthorityRefusedError>(
        freezeRollingAuthority(db.client.pool),
      );
      expect(error.code).toBe("FREEZE_ACTIVE_SESSIONS");
      expect(error.failures).toEqual(["session prop-venturas-api"]);
      expect((await readAuthorityState(db.client.pool)).phase).toBe("PREPARING");
    } finally {
      await session.close();
    }
    const frozen = await freezeRollingAuthority(db.client.pool);
    expect(frozen.state.phase).toBe("FROZEN");
    expect(Object.keys(frozen.watermark.tables).sort()).toEqual(
      Object.keys(ROLLING_ADOPTION_IMMUTABLE_TABLES).sort(),
    );
    expect((await readAuthorityState(db.client.pool)).watermark).toEqual(
      JSON.parse(JSON.stringify(frozen.watermark)),
    );
    const again = await refused<RollingAuthorityRefusedError>(
      freezeRollingAuthority(db.client.pool),
    );
    expect(again.code).toBe("FREEZE_NOT_PREPARING");
  });

  it("P7 the pinned list covers every financial-looking table of the live catalog", async () => {
    const tables = (
      await rows(
        db,
        "SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'",
      )
    ).map((row) => String(row["table_name"]));
    expect(findUncoveredImmutableTables(tables)).toEqual([]);
    for (const table of Object.keys(ROLLING_ADOPTION_IMMUTABLE_TABLES))
      expect(tables, table).toContain(table);
  });

  it("P2 adopts the ADOPT_OPEN accounts, quarantines the rest, writes dispositions and is sha-bound", async () => {
    expect([...(await verifyAdoption(db.client.pool, { manifest })).failures].sort()).toEqual(
      [
        "MANIFEST_COVERAGE: 15 accounts without the expected adoption row",
        "OBLIGATION_DISPOSITIONS: 3 legacy obligations without a disposition",
      ].sort(),
    );
    const result = await applyAdoption(db.client.pool, manifest, {
      expectedSha: manifest.manifestSha256,
    });
    expect(result.complete).toBe(true);
    expect(result.adopted).toHaveLength(7);
    expect(result.quarantined).toHaveLength(8);
    expect(result.already).toHaveLength(0);
    expect(result.dispositionsWritten).toBe(3);
    expect(await countOf(db, "account_lifecycles")).toBe(7);
    expect(await countOf(db, "account_lifecycle_accounts")).toBe(7);
    expect(await countOf(db, "account_lifecycle_adoptions", "disposition = 'ADOPTED'")).toBe(7);
    expect(await countOf(db, "account_lifecycle_adoptions", "disposition = 'QUARANTINED'")).toBe(8);
    // EXCLUDED accounts have no adoption row.
    for (const key of ["competition", "failedAccount", "closedAccount"])
      expect(
        await countOf(db, "account_lifecycle_adoptions", `trading_account_id = '${ids[key]}'`),
        key,
      ).toBe(0);
    expect(await countOf(db, "outbox_messages", "event_type = 'AccountLifecycleAdopted'")).toBe(7);
    const payloads = await rows(
      db,
      "SELECT payload FROM outbox_messages WHERE event_type = 'AccountLifecycleAdopted'",
    );
    for (const row of payloads) {
      const payload = row["payload"] as Record<string, unknown>;
      expect(Object.keys(payload).sort()).toEqual(
        [
          "aggregateId",
          "aggregateVersion",
          "correlationId",
          "eventType",
          "occurredAt",
          "operationId",
          "policyVersion",
          "schemaVersion",
          "subscriptionId",
          "tradingAccountId",
        ].sort(),
      );
    }
  });

  it("P2 derives A and L from the activation fact and the latest qualifying source, never from an update time", async () => {
    for (const [key, accountId] of Object.entries(ids)) {
      const entry = entryOf(manifest, accountId);
      if (entry.class !== "ADOPT_OPEN") continue;
      const adoption = await one(
        db,
        `SELECT disposition, policy_version, previous_account_status, lifecycle_id::text AS lifecycle_id, length(evidence_sha256) AS shalen,
                evidence ->> 'manifestSha256' AS manifest_sha, ${TS("derived_activated_at")} AS a, ${TS("derived_last_qualifying_activity_at")} AS l
           FROM account_lifecycle_adoptions WHERE trading_account_id = $1`,
        [accountId],
      );
      expect(adoption["disposition"], key).toBe("ADOPTED");
      expect(adoption["policy_version"], key).toBe("ROLLING_ADOPTION_V1");
      expect(adoption["manifest_sha"], key).toBe(manifest.manifestSha256);
      expect(adoption["shalen"], key).toBe(64);
      expect(adoption["a"], key).toBe(entry.derived.activatedAtText);
      expect(adoption["l"], key).toBe(entry.derived.lastActivity?.atText ?? null);
      const account = await one(
        db,
        `SELECT ${TS("activated_at")} AS a FROM trading_accounts WHERE id = $1`,
        [accountId],
      );
      expect(account["a"], key).toBe(entry.derived.activatedAtText);
      const lifecycle = await one(
        db,
        `SELECT scope, state, ${TS("activated_at")} AS a, ${TS("last_qualifying_activity_at")} AS l, ${TS("inactivity_deadline_at")} AS deadline
           FROM account_lifecycles WHERE id = $1`,
        [adoption["lifecycle_id"]],
      );
      expect(lifecycle["scope"], key).toBe("EVALUATION");
      expect(lifecycle["a"], key).toBe(entry.derived.activatedAtText);
      expect(lifecycle["l"], key).toBe(entry.derived.lastActivity?.atText ?? null);
      const base = entry.derived.lastActivity?.atText ?? (entry.derived.activatedAtText as string);
      const expected = new Date(Date.parse(base.replace(/\d{3}Z$/, "Z")) + 240 * 3_600_000)
        .toISOString()
        .replace("Z", "000Z");
      expect(lifecycle["deadline"], key).toBe(expected);
      // One historical activity event for the latest qualifying source, none otherwise.
      const events = await rows(
        db,
        `SELECT source_type, source_id::text AS source_id, ${TS("effective_at")} AS at FROM account_activity_events WHERE lifecycle_id = $1`,
        [adoption["lifecycle_id"]],
      );
      if (entry.derived.lastActivity) {
        expect(events, key).toHaveLength(1);
        expect(events[0]?.["source_id"], key).toBe(entry.derived.lastActivity.sourceId);
        expect(events[0]?.["at"], key).toBe(entry.derived.lastActivity.atText);
      } else expect(events, key).toHaveLength(0);
    }
  });

  it("P2 upgrades only the three lifecycle-owned subscription columns and preserves paid_through and fees", async () => {
    const after = await rows(
      db,
      `SELECT id::text, user_id::text, evaluation_challenge_id::text AS challenge, paid_through::text, weekly_fee::text, unlock_fee::text,
              renewal_anchor::text, billing_state, scope, plan, price_version_id::text AS price_version, activated_at::text
         FROM weekly_subscriptions ORDER BY id`,
    );
    expect(after).toHaveLength(subscriptionsBefore.length);
    const adoptedSubscriptions = new Set(
      manifest.manifest.accounts
        .filter((entry) => entry.class === "ADOPT_OPEN")
        .map((entry) => entry.subscription?.id),
    );
    for (const row of after) {
      const was = subscriptionsBefore.find((candidate) => candidate["id"] === row["id"]) as Row;
      for (const column of [
        "user_id",
        "challenge",
        "paid_through",
        "weekly_fee",
        "unlock_fee",
        "renewal_anchor",
        "billing_state",
      ])
        expect(row[column], `${String(row["id"])} ${column}`).toBe(was[column]);
      if (adoptedSubscriptions.has(String(row["id"]))) {
        expect(row["scope"]).toBe("EVALUATION");
        expect(row["plan"]).toBe("ONE_STEP");
        expect(row["price_version"]).toBeNull();
        const first = await one(
          db,
          `SELECT ${TS("min(created_at)")} AS first FROM billing_periods WHERE subscription_id = $1 AND kind IS NULL`,
          [row["id"]],
        );
        const activated = await one(
          db,
          `SELECT ${TS("activated_at")} AS a FROM weekly_subscriptions WHERE id = $1`,
          [row["id"]],
        );
        expect(activated["a"]).toBe(first["first"]);
      } else {
        expect(row["scope"]).toBeNull();
        expect(row["plan"]).toBeNull();
        expect(row["activated_at"]).toBeNull();
      }
    }
  });

  it("P7 leaves every pinned financial table, the paid-time allocation and the balances byte-identical and verification green", async () => {
    const verification = await verifyAdoption(db.client.pool, { manifest });
    expect(verification.failures).toEqual([]);
    expect(verification.ok).toBe(true);
    const ids7 = verification.checks.map((check) => check.id);
    for (const table of Object.keys(ROLLING_ADOPTION_IMMUTABLE_TABLES))
      expect(ids7).toContain(`IMMUTABLE_${table}`);
    for (const id of [
      "PAID_TIME_ALLOCATION",
      "LEDGER_DEBIT_EQUALS_CREDIT",
      "BALANCE_ROLL_FORWARD",
      "NO_ORPHANS",
      "ADOPTED_STATE",
      "QUARANTINED_UNTOUCHED",
      "MANIFEST_COVERAGE",
      "OBLIGATION_DISPOSITIONS",
    ])
      expect(verification.checks.find((check) => check.id === id)?.ok, id).toBe(true);
    expect(verification.newRows).toMatchObject({
      accountLifecycles: 7,
      adoptionsAdopted: 7,
      adoptionsQuarantined: 8,
      legacyBillingDispositions: 3,
      subscriptionUpgrades: 7,
      outboxAdopted: 7,
    });
  });

  it("P7 verification notices tampering with immutable evidence (a changed payment, a deleted-free extra row)", async () => {
    // Prove the watermark is a real tripwire without touching the main database: run the check against a tampered copy of the stored digest.
    const state = await readAuthorityState(db.client.pool);
    const watermark = JSON.parse(JSON.stringify(state.watermark)) as {
      tables: Record<string, { rows: number; digest: string }>;
    };
    (watermark.tables["payments"] as { rows: number; digest: string }).digest = "0".repeat(32);
    (watermark.tables["ledger_entries"] as { rows: number; digest: string }).rows += 1;
    const verification = await verifyAdoption(db.client.pool, { watermark: watermark as never });
    expect(verification.ok).toBe(false);
    expect(
      verification.failures
        .filter((failure) => failure.startsWith("IMMUTABLE_"))
        .map((failure) => failure.split(":")[0])
        .sort(),
    ).toEqual(["IMMUTABLE_ledger_entries", "IMMUTABLE_payments"]);
  });

  it("P3 past-due inactivity terminalizes at the original effective deadline with exposure intents, none extended", async () => {
    const past = await one(
      db,
      `SELECT l.id::text AS id, l.state, l.terminal_reasons, ${TS("l.terminal_effective_at")} AS effective, ${TS("l.inactivity_deadline_at")} AS deadline
         FROM account_lifecycles l JOIN account_lifecycle_accounts m ON m.lifecycle_id = l.id WHERE m.trading_account_id = $1`,
      [ids["pastDueInactivity"]],
    );
    expect(past["state"]).toBe("PERMANENTLY_CLOSED");
    expect(past["terminal_reasons"]).toEqual(["INACTIVITY"]);
    expect(past["effective"]).toBe("2026-11-05T10:00:00.000000Z");
    expect(past["deadline"]).toBe("2026-11-05T10:00:00.000000Z");
    const intents = await rows(
      db,
      "SELECT cause, state FROM account_liquidation_intents WHERE lifecycle_id = $1",
      [past["id"]],
    );
    expect(intents).toEqual([{ cause: "ACCOUNT_TERMINATION", state: "REQUIRED" }]);
    expect(
      await countOf(
        db,
        "outbox_messages",
        `event_type = 'AccountLiquidationRequired' AND aggregate_id = '${String(past["id"])}'`,
      ),
    ).toBe(1);
    // The open position is untouched by adoption; the Engine recovery lane owns the liquidation.
    expect(
      await countOf(
        db,
        "positions",
        `trading_account_id = '${ids["pastDueInactivity"]}' AND status = 'OPEN'`,
      ),
    ).toBe(1);
  });

  it("P3 unpaid expiry only, and both reasons due, sorted with the earliest effective instant", async () => {
    const lifecycleOf = async (key: string): Promise<Row> =>
      one(
        db,
        `SELECT l.state, l.terminal_reasons, ${TS("l.terminal_effective_at")} AS effective, ${TS("l.inactivity_deadline_at")} AS inactivity_deadline
           FROM account_lifecycles l JOIN account_lifecycle_accounts m ON m.lifecycle_id = l.id WHERE m.trading_account_id = $1`,
        [ids[key]],
      );
    const unpaid = await lifecycleOf("unpaidOnly");
    expect(unpaid["state"]).toBe("PERMANENTLY_CLOSED");
    expect(unpaid["terminal_reasons"]).toEqual(["UNPAID_EXPIRY"]);
    // paid_through 2026-10-26 plus the 240 hour window.
    expect(unpaid["effective"]).toBe("2026-11-05T00:00:00.000000Z");
    expect(unpaid["inactivity_deadline"]).toBe("2026-11-12T10:00:00.000000Z");
    const both = await lifecycleOf("inactiveAndUnpaid");
    expect(both["state"]).toBe("PERMANENTLY_CLOSED");
    expect(both["terminal_reasons"]).toEqual(["INACTIVITY", "UNPAID_EXPIRY"]);
    expect(both["effective"]).toBe(both["inactivity_deadline"]);
    expect(both["effective"]).toBe("2026-10-22T08:00:00.000000Z");
  });

  it("P3 an expired-within-window account stays OPEN with its expiry recorded, and nothing was extended", async () => {
    const row = await one(
      db,
      `SELECT l.id::text AS id, l.state FROM account_lifecycles l JOIN account_lifecycle_accounts m ON m.lifecycle_id = l.id WHERE m.trading_account_id = $1`,
      [ids["expiredWithinWindow"]],
    );
    expect(row["state"]).toBe("OPEN");
    const holds = await rows(
      db,
      "SELECT reason, status FROM account_lifecycle_holds WHERE lifecycle_id = $1",
      [row["id"]],
    );
    expect(holds).toEqual([{ reason: "SUBSCRIPTION_EXPIRY", status: "ACTIVE" }]);
    expect(
      (
        await rows(
          db,
          "SELECT cause, state FROM account_liquidation_intents WHERE lifecycle_id = $1",
          [row["id"]],
        )
      ).map((intent) => intent["cause"]),
    ).toEqual(["SUBSCRIPTION_EXPIRY"]);
    const adopted = await one(
      db,
      "SELECT paid_through::text AS p FROM weekly_subscriptions WHERE evaluation_challenge_id = $1",
      [population.accounts["expiredWithinWindow"]?.challengeId],
    );
    const was = subscriptionsBefore.find(
      (candidate) =>
        candidate["challenge"] === population.accounts["expiredWithinWindow"]?.challengeId,
    ) as Row;
    expect(adopted["p"]).toBe(was["paid_through"]);
    // The LOCKED account with exposure is adopted without changing the lock and listed for review.
    expect(manifest.review.lockedWithExposure).toEqual([ids["lockedWithPosition"]]);
    expect(
      (
        await one(db, "SELECT status FROM trading_accounts WHERE id = $1", [
          ids["lockedWithPosition"],
        ])
      )["status"],
    ).toBe("LOCKED");
    const lockedLifecycle = await one(
      db,
      `SELECT l.state FROM account_lifecycles l JOIN account_lifecycle_accounts m ON m.lifecycle_id = l.id WHERE m.trading_account_id = $1`,
      [ids["lockedWithPosition"]],
    );
    expect(lockedLifecycle["state"]).toBe("OPEN");
  });

  it("P4 every refusal shape is quarantined with a reason naming the gap and nothing invented", async () => {
    const expectations: Record<string, string> = {
      sharedEvaluation: "SUBSCRIPTION_SHARED",
      fundedActive: "FUNDED_PURPOSE_NOT_ADOPTABLE",
      noActivation: "ACTIVATED_AT_MISSING",
      noPeriods: "PERIOD_EVIDENCE_MISSING",
      noSubscription: "SUBSCRIPTION_MISSING",
      activityBeforeActivation: "SOURCE_BEFORE_ACTIVATION",
      activityAtActivation: "ACTIVITY_NOT_AFTER_ACTIVATION",
      pendingAccount: "ACCOUNT_PENDING",
    };
    for (const [key, code] of Object.entries(expectations)) {
      const adoption = await one(
        db,
        `SELECT disposition, reason, lifecycle_id, derived_activated_at, derived_last_qualifying_activity_at, previous_account_status
           FROM account_lifecycle_adoptions WHERE trading_account_id = $1`,
        [ids[key]],
      );
      expect(adoption["disposition"], key).toBe("QUARANTINED");
      expect(String(adoption["reason"]), key).toContain(code);
      expect(String(adoption["reason"]).length, key).toBeGreaterThanOrEqual(20);
      expect(String(adoption["reason"]).length, key).toBeLessThanOrEqual(4000);
      expect(adoption["lifecycle_id"], key).toBeNull();
      expect(adoption["derived_activated_at"], key).toBeNull();
      expect(
        await countOf(db, "account_lifecycle_accounts", `trading_account_id = '${ids[key]}'`),
        key,
      ).toBe(0);
    }
    // A subscription of a quarantined account is never upgraded.
    expect(
      await countOf(
        db,
        "weekly_subscriptions",
        `scope IS NOT NULL AND evaluation_challenge_id IN (SELECT challenge_id FROM account_lifecycles) = false`,
      ),
    ).toBe(0);
  });

  it("P5 a funded account and its in-flight payout are untouched and a replayed funded entry stays quarantined", async () => {
    const funded = population.accounts["fundedActive"] as LegacyAccountFixture;
    expect(
      await countOf(db, "account_lifecycle_accounts", `trading_account_id = '${funded.accountId}'`),
    ).toBe(0);
    expect(manifest.review.inFlightPayouts.map((payout) => payout.status)).toEqual(["REQUESTED"]);
    expect(
      (
        await one(db, "SELECT status FROM payout_requests WHERE funded_account_id = $1", [
          funded.fundedAccountId,
        ])
      )["status"],
    ).toBe("REQUESTED");
    expect(
      (await one(db, "SELECT status FROM trading_accounts WHERE id = $1", [funded.accountId]))[
        "status"
      ],
    ).toBe("ACTIVE");
    // A forged ADOPT_OPEN entry for the already-quarantined funded account is a stored-outcome replay and writes nothing.
    const entry = entryOf(manifest, funded.accountId);
    const forged: AdoptionAccountEntry = {
      ...entry,
      class: "ADOPT_OPEN",
      reasons: ["ADOPTABLE"],
      quarantineReason: null,
    };
    const adoptionRows = await countOf(db, "account_lifecycle_adoptions");
    const outcome = await adoptAccount(db.client.pool, forged, {
      manifestSha256: manifest.manifestSha256,
    });
    expect(outcome).toEqual({ kind: "ALREADY", disposition: "QUARANTINED" });
    expect(await countOf(db, "account_lifecycle_adoptions")).toBe(adoptionRows);
    expect(
      await countOf(db, "account_lifecycles", `funded_account_id = '${funded.fundedAccountId}'`),
    ).toBe(0);
  });

  it("P6 writes a disposition for every legacy obligation with the bound amount only for an issued invoice", async () => {
    const dispositions = await rows(
      db,
      `SELECT d.disposition, d.bound_amount::text AS bound, d.invoice_id, o.amount::text AS amount, o.state
         FROM legacy_billing_dispositions d JOIN billing_obligations o ON o.id = d.obligation_id ORDER BY d.disposition`,
    );
    expect(dispositions.map((row) => row["disposition"])).toEqual([
      "ISSUED_UNPAID_RETAIN_IF_PAID",
      "NOT_ISSUED_RETIRED",
      "REVIEW_RETAINED",
    ]);
    const issued = dispositions[0] as Row;
    expect(issued["bound"]).toBe(issued["amount"]);
    expect(issued["invoice_id"]).not.toBeNull();
    expect(dispositions[1]?.["bound"]).toBeNull();
    expect(dispositions[2]?.["bound"]).toBeNull();
    // Immutable money is unchanged: the obligations keep their states.
    expect(
      (
        await rows(
          db,
          "SELECT state FROM billing_obligations WHERE purchased_weeks IS NULL AND state IN ('DUE','REVIEW') ORDER BY state",
        )
      ).map((row) => row["state"]),
    ).toEqual(["DUE", "DUE", "REVIEW"]);
  });

  it("P7 the evidence stored with each adoption carries the previous state, value sources and counts", async () => {
    const row = await one(
      db,
      "SELECT evidence FROM account_lifecycle_adoptions WHERE trading_account_id = $1",
      [ids["activeWithActivity"]],
    );
    const evidence = row["evidence"] as Record<string, unknown>;
    expect(Object.keys(evidence)).toEqual(
      expect.arrayContaining([
        "previousState",
        "valueSources",
        "counts",
        "evidenceGaps",
        "class",
        "reasons",
        "derived",
        "manifestSha256",
        "policyVersion",
      ]),
    );
    expect((evidence["previousState"] as Record<string, unknown>)["status"]).toBe("ACTIVE");
    expect(
      (
        (evidence["previousState"] as Record<string, unknown>)["subscription"] as Record<
          string,
          unknown
        >
      )["weeklyFee"],
    ).toBe("9.00000000");
    expect(evidence["counts"]).toEqual({ executions: 2, legacyPeriods: 1, orders: 1 });
    expect(evidence["evidenceGaps"]).toEqual([]);
    // Adoption evidence is immutable.
    await expect(
      db.client.query(
        "UPDATE account_lifecycle_adoptions SET reason = 'x' WHERE trading_account_id = $1",
        [ids["activeWithActivity"]],
      ),
    ).rejects.toThrow();
    await expect(
      db.client.query("DELETE FROM account_lifecycle_adoptions WHERE trading_account_id = $1", [
        ids["activeWithActivity"],
      ]),
    ).rejects.toThrow();
  });

  it("P8 a second run is a no-op with the same manifest and adoption rows", async () => {
    const again = await buildAdoptionManifest(db.client.pool);
    expect(again.manifestSha256).toBe(manifest.manifestSha256);
    const adoptions = await rows(
      db,
      "SELECT trading_account_id::text AS id, disposition, evidence_sha256 FROM account_lifecycle_adoptions ORDER BY 1",
    );
    const result = await applyAdoption(db.client.pool, again, {
      expectedSha: manifest.manifestSha256,
    });
    expect(result.adopted).toHaveLength(0);
    expect(result.quarantined).toHaveLength(0);
    expect(result.already).toHaveLength(15);
    expect(result.dispositionsWritten).toBe(0);
    expect(
      await rows(
        db,
        "SELECT trading_account_id::text AS id, disposition, evidence_sha256 FROM account_lifecycle_adoptions ORDER BY 1",
      ),
    ).toEqual(adoptions);
    expect(await countOf(db, "outbox_messages", "event_type = 'AccountLifecycleAdopted'")).toBe(7);
  });

  it("P10 activation fails closed for each precondition and leaves the database FROZEN", async () => {
    const frozen = async () => (await readAuthorityState(db.client.pool)).phase;
    const code = async (promise: Promise<unknown>): Promise<string> =>
      (await refused<RollingAuthorityRefusedError>(promise)).code;
    expect(
      await code(activateRollingAuthority(db.client.pool, { expectedManifestSha256: "not-a-sha" })),
    ).toBe("ACTIVATION_MANIFEST_MISMATCH");
    expect(
      await code(
        activateRollingAuthority(db.client.pool, { expectedManifestSha256: "f".repeat(64) }),
      ),
    ).toBe("ACTIVATION_MANIFEST_MISMATCH");
    const session = await foreignSession(db);
    try {
      expect(
        await code(
          activateRollingAuthority(db.client.pool, {
            expectedManifestSha256: manifest.manifestSha256,
          }),
        ),
      ).toBe("ACTIVATION_ACTIVE_SESSIONS");
    } finally {
      await session.close();
    }
    // The ACTIVE quarantined accounts gate activation until they are locked.
    const gate = await refused<RollingAuthorityRefusedError>(
      activateRollingAuthority(db.client.pool, { expectedManifestSha256: manifest.manifestSha256 }),
    );
    expect(gate.code).toBe("ACTIVATION_QUARANTINE_ACTIVE");
    const blocking = manifest.manifest.accounts.filter(
      (entry) => entry.class === "QUARANTINE_BLOCKING" && entry.statusClass === "LIVE",
    );
    expect(blocking).toHaveLength(7);
    expect(gate.failures).toHaveLength(7);
    expect(await frozen()).toBe("FROZEN");
    expect(await countOf(db, "outbox_messages", "event_type = 'RollingAuthorityActivated'")).toBe(
      0,
    );
    lockedForActivation = blocking.map((entry) => entry.tradingAccountId);
  });

  it("P4 abort returns to PREPARING keeping the adoption rows; locking the quarantined accounts then re-freezing passes the gate", async () => {
    const adoptions = await countOf(db, "account_lifecycle_adoptions");
    const state = await abortFreeze(db.client.pool);
    expect(state.phase).toBe("PREPARING");
    expect(state.watermark).toBeNull();
    expect(await countOf(db, "account_lifecycle_adoptions")).toBe(adoptions);
    const second = await refused<RollingAuthorityRefusedError>(abortFreeze(db.client.pool));
    expect(second.code).toBe("ABORT_NOT_FROZEN");
    // The Admin lock service is the only lock path in production; the disposable fixture applies the same status change.
    for (const accountId of lockedForActivation)
      await db.client.query(
        "UPDATE trading_accounts SET status = 'LOCKED', lock_reason = 'ADMIN_LOCK' WHERE id = $1",
        [accountId],
      );
    await setDatabaseRiskClock(db, ADOPTION_NOW);
    const refrozen = await buildAdoptionManifest(db.client.pool);
    expect(refrozen.manifestSha256).toBe(manifest.manifestSha256);
    expect((await freezeRollingAuthority(db.client.pool)).state.phase).toBe("FROZEN");
    // Re-adopting after the abort is idempotent.
    const result = await applyAdoption(db.client.pool, refrozen, {
      expectedSha: manifest.manifestSha256,
    });
    expect(result.adopted).toHaveLength(0);
    expect(result.already).toHaveLength(15);
    expect((await verifyAdoption(db.client.pool, { manifest: refrozen })).failures).toEqual([]);
  });

  it("P10 a lifecycle that becomes due after the review blocks activation", async () => {
    // Moving the clock changes no manifest content, so the due lifecycle is the refusal.
    await setDatabaseRiskClock(db, new Date("2026-12-31T00:00:00.000Z"));
    try {
      const error = await refused<RollingAuthorityRefusedError>(
        activateRollingAuthority(db.client.pool, {
          expectedManifestSha256: manifest.manifestSha256,
        }),
      );
      expect(error.code).toBe("ACTIVATION_DUE_LIFECYCLES");
      expect((await readAuthorityState(db.client.pool)).phase).toBe("FROZEN");
    } finally {
      await setDatabaseRiskClock(db, ADOPTION_NOW);
    }
  });

  it("P10 activates: one transaction flips the catalog to the approved prices, publishes One-Step versions and goes LIVE", async () => {
    const prices = await rows(
      db,
      "SELECT plan, account_size::text AS size, unit_price::text AS price FROM subscription_price_versions WHERE status = 'PUBLISHED' ORDER BY plan, account_size",
    );
    const oneStep = prices.filter((row) => row["plan"] === "ONE_STEP");
    expect(oneStep).toHaveLength(5);
    const before = await rows(
      db,
      "SELECT id::text, product_version, base_price::text AS price, status FROM challenge_products WHERE challenge_type = 'ONE_STEP' AND billing_kind = 'WEEKLY' ORDER BY id",
    );
    const result = await activateRollingAuthority(db.client.pool, {
      expectedManifestSha256: manifest.manifestSha256,
    });
    expect(result.kind).toBe("ACTIVATED");
    expect(result.state).toMatchObject({
      phase: "LIVE",
      generation: 1,
      manifestSha256: manifest.manifestSha256,
    });
    expect(result.catalog?.oneStepPublished).toBeGreaterThan(0);
    const active = await rows(
      db,
      "SELECT account_size::text AS size, base_price::text AS price, product_version FROM challenge_products WHERE challenge_type = 'ONE_STEP' AND billing_kind = 'WEEKLY' AND status = 'ACTIVE' ORDER BY account_size",
    );
    expect(active.map((row) => [Number(row["size"]), Number(row["price"])])).toEqual(
      oneStep.map((row) => [Number(row["size"]), Number(row["price"])]),
    );
    for (const row of active) expect(Number(row["product_version"])).toBeGreaterThanOrEqual(2);
    // Old rows keep their history and are retired, never rewritten.
    for (const row of before) {
      const now = await one(
        db,
        "SELECT product_version, base_price::text AS price, status FROM challenge_products WHERE id = $1",
        [row["id"]],
      );
      expect(now["product_version"]).toBe(row["product_version"]);
      expect(now["price"]).toBe(row["price"]);
      expect(["ACTIVE", "RETIRED"]).toContain(now["status"]);
    }
    expect(
      await countOf(
        db,
        "challenge_models",
        "model_code = 'PROP_VENTURAS_TWO_STEP' AND status = 'ACTIVE'",
      ),
    ).toBe(1);
    expect(
      await countOf(
        db,
        "challenge_products",
        "model_id IN (SELECT id FROM challenge_models WHERE model_code = 'PROP_VENTURAS_TWO_STEP') AND billing_kind = 'WEEKLY' AND status <> 'ACTIVE'",
      ),
    ).toBe(0);
    expect(await countOf(db, "outbox_messages", "event_type = 'RollingAuthorityActivated'")).toBe(
      1,
    );
    const live = await readAuthorityState(db.client.pool);
    expect(live.phase).toBe("LIVE");
    expect(live.switchedAtText).not.toBeNull();
  });

  it("P10 a second activation is a no-op, another manifest is refused, and freeze/abort are closed", async () => {
    const outbox = await countOf(db, "outbox_messages", "event_type = 'RollingAuthorityActivated'");
    const again = await activateRollingAuthority(db.client.pool, {
      expectedManifestSha256: manifest.manifestSha256,
    });
    expect(again.kind).toBe("ALREADY_LIVE");
    expect(again.catalog).toBeNull();
    expect(await countOf(db, "outbox_messages", "event_type = 'RollingAuthorityActivated'")).toBe(
      outbox,
    );
    const other = await refused<RollingAuthorityRefusedError>(
      activateRollingAuthority(db.client.pool, { expectedManifestSha256: "e".repeat(64) }),
    );
    expect(other.code).toBe("ACTIVATION_ALREADY_LIVE_OTHER_MANIFEST");
    expect(
      (await refused<RollingAuthorityRefusedError>(freezeRollingAuthority(db.client.pool))).code,
    ).toBe("FREEZE_NOT_PREPARING");
    expect((await refused<RollingAuthorityRefusedError>(abortFreeze(db.client.pool))).code).toBe(
      "ABORT_NOT_FROZEN",
    );
  });

  it("P6 after LIVE the barriers refuse stale legacy writers and write nothing", async () => {
    const legacyObligation = await one(
      db,
      "SELECT id::text AS id, subscription_id::text AS subscription FROM billing_obligations WHERE purchased_weeks IS NULL AND state = 'DUE' LIMIT 1",
    );
    const obligations = await countOf(db, "billing_obligations");
    // Migration 0068 seals the calendar shape first; the seam lets the same insert reach the 0066 LIVE barrier beneath it.
    const viaSeam = (sql: string, params: readonly unknown[]) =>
      withLegacyHistoryFixture(db, (tx) => tx.query(sql, params));
    await expect(
      db.client.query(
        "INSERT INTO billing_obligations(id,subscription_id,purchased_weeks) VALUES(gen_random_uuid(),$1,NULL)",
        [legacyObligation["subscription"]],
      ),
    ).rejects.toThrow(/LEGACY_BILLING_WRITE_RETIRED: billing_obligations/);
    await expect(
      viaSeam(
        "INSERT INTO billing_obligations(id,subscription_id,purchased_weeks) VALUES(gen_random_uuid(),$1,NULL)",
        [legacyObligation["subscription"]],
      ),
    ).rejects.toThrow(/LEGACY_BILLING_RETIRED: billing_obligations/);
    expect(await countOf(db, "billing_obligations")).toBe(obligations);
    const legacySubscription = await one(
      db,
      "SELECT id::text AS id FROM weekly_subscriptions WHERE scope IS NULL LIMIT 1",
    );
    await expect(
      db.client.query(
        "UPDATE weekly_subscriptions SET paid_through = paid_through + interval '7 days' WHERE id = $1",
        [legacySubscription["id"]],
      ),
    ).rejects.toThrow(/LEGACY_BILLING_RETIRED: weekly_subscriptions/);
    const payments = await countOf(db, "payments");
    await expect(
      db.client.query(
        `INSERT INTO payments(id,public_payment_id,idempotency_key,user_id,purpose,billing_obligation_id,asset,network,status,provider,created_at,updated_at)
         SELECT gen_random_uuid(), 'late-' || o.id::text, 'late-' || o.id::text, s.user_id, 'SUBSCRIPTION_RENEWAL', o.id, 'CRYPTO', 'PLISIO_HOSTED', 'CREATED', 'PLISIO', now(), now()
           FROM billing_obligations o JOIN weekly_subscriptions s ON s.id = o.subscription_id WHERE o.id = $1`,
        [legacyObligation["id"]],
      ),
    ).rejects.toThrow(/LEGACY_BILLING_RETIRED: payments/);
    expect(await countOf(db, "payments")).toBe(payments);
    const periods = await countOf(db, "billing_periods");
    const periodInsert = `INSERT INTO billing_periods(id,subscription_id,obligation_id,payment_id,period_start,period_end,created_at)
         SELECT gen_random_uuid(), $1, o.id, (SELECT id FROM payments LIMIT 1), now(), now() + interval '7 days', now() FROM billing_obligations o WHERE o.id = $2`;
    await expect(
      db.client.query(periodInsert, [legacyObligation["subscription"], legacyObligation["id"]]),
    ).rejects.toThrow(/LEGACY_BILLING_WRITE_RETIRED: billing_periods/);
    await expect(
      viaSeam(periodInsert, [legacyObligation["subscription"], legacyObligation["id"]]),
    ).rejects.toThrow(
      /LEGACY_BILLING_RETIRED: billing_periods|BILLING_PERIOD_AUTHORITY_MISMATCH|violates|duplicate/,
    );
    expect(await countOf(db, "billing_periods")).toBe(periods);
  });
});

// ---------------------------------------------------------------------------------------------
// drift: a small mix for drift, abort-after-k resume and the activation refusals that leave residue
// ---------------------------------------------------------------------------------------------

describe("adoption resume, drift and residue refusals (drift database)", () => {
  let db: IsolatedTestDatabase;
  let population: LegacyPopulation;
  let manifest: AdoptionManifest;

  beforeAll(async () => {
    db = await newDatabase();
    population = await plantLegacyPopulation(db, { breachProcessing: false });
    await freezeRollingAuthority(db.client.pool);
    manifest = await buildAdoptionManifest(db.client.pool);
  });
  afterAll(async () => {
    await db?.close();
    await db?.destroy();
  });

  it("P8 a crash after k accounts leaves whole accounts only, and the resume finishes with the same manifest", async () => {
    expect((await readAuthorityState(db.client.pool)).phase).toBe("FROZEN");
    const first = await applyAdoption(db.client.pool, manifest, {
      expectedSha: manifest.manifestSha256,
      stopAfterAccounts: 3,
    });
    expect(first.complete).toBe(false);
    expect(first.adopted.length + first.quarantined.length).toBe(3);
    expect(first.sweep).toBeNull();
    const done = await countOf(db, "account_lifecycle_adoptions");
    expect(done).toBe(3);
    // Whole accounts only: every adopted row has its lifecycle, mapping and subscription upgrade, no half account exists.
    expect(
      (await verifyAdoption(db.client.pool, {})).checks.find(
        (check) => check.id === "ADOPTED_STATE",
      )?.ok,
    ).toBe(true);
    expect(
      (await verifyAdoption(db.client.pool, {})).checks.find((check) => check.id === "NO_ORPHANS")
        ?.ok,
    ).toBe(true);
    // The manifest is invariant under adoption, so the reviewed sha still binds the resume.
    const rebuilt = await buildAdoptionManifest(db.client.pool);
    expect(rebuilt.manifestSha256).toBe(manifest.manifestSha256);
    const resumed = await applyAdoption(db.client.pool, rebuilt, {
      expectedSha: manifest.manifestSha256,
    });
    expect(resumed.complete).toBe(true);
    expect(resumed.already).toHaveLength(3);
    expect(resumed.adopted.length + resumed.quarantined.length).toBe(12);
    expect(await countOf(db, "account_lifecycle_adoptions")).toBe(15);
    expect((await verifyAdoption(db.client.pool, { manifest })).failures).toEqual([]);
  });

  it("P10 a changed immutable table after the freeze makes activation refuse with ACTIVATION_VERIFY_FAILED and stay FROZEN", async () => {
    const quarantined = manifest.manifest.accounts.filter(
      (entry) => entry.class === "QUARANTINE_BLOCKING" && entry.statusClass === "LIVE",
    );
    for (const entry of quarantined)
      await db.client.query(
        "UPDATE trading_accounts SET status = 'LOCKED', lock_reason = 'ADMIN_LOCK' WHERE id = $1",
        [entry.tradingAccountId],
      );
    // Locking changes trading_accounts after the freeze watermark: the verification is the tripwire.
    await setDatabaseRiskClock(db, ADOPTION_NOW);
    const error = await refused<RollingAuthorityRefusedError>(
      activateRollingAuthority(db.client.pool, { expectedManifestSha256: manifest.manifestSha256 }),
    );
    expect(error.code).toBe("ACTIVATION_VERIFY_FAILED");
    expect(error.failures.join(" ")).toContain("IMMUTABLE_trading_accounts");
    expect((await readAuthorityState(db.client.pool)).phase).toBe("FROZEN");
    // Abort, re-freeze with the locks in place: the new watermark is the reviewed baseline.
    await abortFreeze(db.client.pool);
    await freezeRollingAuthority(db.client.pool);
    expect((await verifyAdoption(db.client.pool, { manifest })).failures).toEqual([]);
  });

  it("P10 a catalog that is not the documented predecessor makes activation refuse and roll everything back", async () => {
    const victim = await one(
      db,
      "SELECT id::text AS id FROM challenge_products WHERE challenge_type = 'ONE_STEP' AND billing_kind = 'WEEKLY' AND status = 'ACTIVE' ORDER BY account_size, id LIMIT 1",
    );
    await db.client.query("UPDATE challenge_products SET status = 'RETIRED' WHERE id = $1", [
      victim["id"],
    ]);
    const before = await rows(
      db,
      "SELECT id::text, product_version, status, base_price::text AS price FROM challenge_products ORDER BY id",
    );
    const modelBefore = await rows(db, "SELECT id::text, status FROM challenge_models ORDER BY id");
    const error = await refused<RollingAuthorityRefusedError>(
      activateRollingAuthority(db.client.pool, { expectedManifestSha256: manifest.manifestSha256 }),
    );
    expect(error.code).toBe("ACTIVATION_CATALOG_PRECONDITION");
    expect((await readAuthorityState(db.client.pool)).phase).toBe("FROZEN");
    expect(
      await rows(
        db,
        "SELECT id::text, product_version, status, base_price::text AS price FROM challenge_products ORDER BY id",
      ),
    ).toEqual(before);
    expect(await rows(db, "SELECT id::text, status FROM challenge_models ORDER BY id")).toEqual(
      modelBefore,
    );
    expect(await countOf(db, "outbox_messages", "event_type = 'RollingAuthorityActivated'")).toBe(
      0,
    );
    await db.client.query("UPDATE challenge_products SET status = 'ACTIVE' WHERE id = $1", [
      victim["id"],
    ]);
  });

  it("P10 a new legacy obligation after the review changes the manifest and activation refuses", async () => {
    const target = population.accounts["activeNoActivity"] as LegacyAccountFixture;
    // A calendar obligation can only appear through the migration 0068 seam (the seal refuses it otherwise).
    await withLegacyHistoryFixture(db, (tx) =>
      tx.query(
        `INSERT INTO billing_obligations(id,subscription_id,purpose,period_start,period_end,deadline,amount,commission_basis,state,idempotency_key,created_at,updated_at)
       SELECT gen_random_uuid(), $1, 'SUBSCRIPTION_RENEWAL', s.paid_through + interval '14 days', s.paid_through + interval '21 days', s.paid_through + interval '14 days', 9, 9, 'DUE', 'late-' || gen_random_uuid()::text, now(), now()
         FROM weekly_subscriptions s WHERE s.id = $1`,
        [target.subscriptionId],
      ),
    );
    const error = await refused<RollingAuthorityRefusedError>(
      activateRollingAuthority(db.client.pool, { expectedManifestSha256: manifest.manifestSha256 }),
    );
    expect(error.code).toBe("ACTIVATION_MANIFEST_MISMATCH");
    expect((await readAuthorityState(db.client.pool)).phase).toBe("FROZEN");
  });
});

// ---------------------------------------------------------------------------------------------
// drift detection: its own database so an aborted run leaves no residue elsewhere
// ---------------------------------------------------------------------------------------------

describe("P8 manifest drift (drift detection database)", () => {
  let db: IsolatedTestDatabase;
  beforeAll(async () => {
    db = await newDatabase();
    await plantLegacyAccount(db, { key: "a", createdAt: new Date("2026-11-09T08:00:00.000Z") });
    await plantLegacyAccount(db, { key: "b", createdAt: new Date("2026-11-09T09:00:00.000Z") });
    await plantLegacyAccount(db, {
      key: "f",
      purpose: "FUNDED",
      createdAt: new Date("2026-11-09T09:30:00.000Z"),
      payoutStatus: "REQUESTED",
    });
    await setDatabaseRiskClock(db, ADOPTION_NOW);
    await freezeRollingAuthority(db.client.pool);
  });
  afterAll(async () => {
    await db?.close();
    await db?.destroy();
  });

  it("P5 a forged ADOPT_OPEN entry for a funded account fails closed and writes nothing", async () => {
    const manifest = await buildAdoptionManifest(db.client.pool);
    const funded = manifest.manifest.accounts.find(
      (entry) => entry.purpose === "FUNDED",
    ) as AdoptionAccountEntry;
    expect(funded.class).toBe("QUARANTINE_BLOCKING");
    expect(manifest.review.inFlightPayouts.map((payout) => payout.status)).toEqual(["REQUESTED"]);
    const forged: AdoptionAccountEntry = {
      ...funded,
      class: "ADOPT_OPEN",
      reasons: ["ADOPTABLE"],
      quarantineReason: null,
    };
    const error = await refused(
      adoptAccount(db.client.pool, forged, { manifestSha256: manifest.manifestSha256 }),
    );
    expect(error).toBeInstanceOf(AdoptionManifestDriftError);
    expect(await countOf(db, "account_lifecycle_adoptions")).toBe(0);
    expect(await countOf(db, "account_lifecycles")).toBe(0);
    expect(await countOf(db, "payout_requests", "status = 'REQUESTED'")).toBe(1);
  });

  it("aborts with ADOPTION_MANIFEST_DRIFT when an account changes after the review and writes nothing for it", async () => {
    const manifest = await buildAdoptionManifest(db.client.pool);
    // applyAdoption walks the non-excluded entries in account-id order and each account commits on its own,
    // so the entries ahead of the drifted one are legitimately written: derive that exact prefix.
    const ordered = manifest.manifest.accounts
      .filter((entry) => entry.class !== "EXCLUDED")
      .sort((x, y) => (x.tradingAccountId < y.tradingAccountId ? -1 : 1));
    const first = ordered.find((entry) => entry.class === "ADOPT_OPEN");
    expect(first).toBeDefined();
    const ahead = ordered.slice(0, ordered.indexOf(first as AdoptionAccountEntry));
    const adoptedAhead = ahead.filter((entry) => entry.class === "ADOPT_OPEN").length;
    await plantLegacyActivityEvent(db, (first as AdoptionAccountEntry).tradingAccountId, {
      kind: "ORDER",
      at: new Date("2026-11-10T11:00:00.000Z"),
    });
    await setDatabaseRiskClock(db, ADOPTION_NOW);
    const error = await refused<AdoptionManifestDriftError>(
      applyAdoption(db.client.pool, manifest, { expectedSha: manifest.manifestSha256 }),
    );
    expect(error).toBeInstanceOf(AdoptionManifestDriftError);
    expect(error.code).toBe("ADOPTION_MANIFEST_DRIFT");
    expect(await countOf(db, "account_lifecycle_adoptions")).toBe(ahead.length);
    expect(
      await countOf(
        db,
        "account_lifecycle_adoptions",
        `trading_account_id = '${(first as AdoptionAccountEntry).tradingAccountId}'`,
      ),
    ).toBe(0);
    expect(await countOf(db, "account_lifecycles")).toBe(adoptedAhead);
    expect(await countOf(db, "weekly_subscriptions", "scope IS NOT NULL")).toBe(adoptedAhead);
    // A fresh review sees the new order and adopts with it.
    const fresh = await buildAdoptionManifest(db.client.pool);
    expect(fresh.manifestSha256).not.toBe(manifest.manifestSha256);
    const result = await applyAdoption(db.client.pool, fresh, {
      expectedSha: fresh.manifestSha256,
    });
    expect(result.adopted).toHaveLength(2 - adoptedAhead);
    expect(result.quarantined).toHaveLength(1 - (ahead.length - adoptedAhead));
    expect(result.already).toHaveLength(ahead.length);
    const adopted = await one(
      db,
      "SELECT to_char(derived_last_qualifying_activity_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') AS l FROM account_lifecycle_adoptions WHERE trading_account_id = $1",
      [(first as AdoptionAccountEntry).tradingAccountId],
    );
    expect(adopted["l"]).toBe("2026-11-10T11:00:00.000000Z");
  });
});

// ---------------------------------------------------------------------------------------------
// journey: post-cutover rolling renewal on adopted accounts (real clock, dates relative to now)
// ---------------------------------------------------------------------------------------------

describe("P11 post-cutover journeys on adopted accounts (journey database)", () => {
  const DAY = 86_400_000;
  let db: IsolatedTestDatabase;
  let renewable: LegacyAccountFixture;
  let expiredWindow: LegacyAccountFixture;
  let terminal: LegacyAccountFixture;

  const makeRefs = async (subscriptionId: string, userId: string) => {
    const price = await one(
      db,
      "SELECT id::text AS id, unit_price::text AS price FROM subscription_price_versions WHERE plan = 'ONE_STEP' AND status = 'PUBLISHED' AND account_size = 10000",
    );
    const obligationId = randomUUID();
    const paymentId = randomUUID();
    const ledgerId = randomUUID();
    await db.client.query(
      `INSERT INTO billing_obligations(id,subscription_id,purpose,amount,commission_basis,discount_amount,state,idempotency_key,created_at,updated_at,version,
         purchased_weeks,duration_seconds,unit_price,price_version_id,discount_source,commission_category,override_state,request_fingerprint)
       VALUES($1,$2,'SUBSCRIPTION_RENEWAL',$3,$3,0,'DUE',$4,now(),now(),0,1,604800,$3,$5,'NONE','ORDINARY_RENEWAL','NONE',$6)`,
      [
        obligationId,
        subscriptionId,
        price["price"],
        `p11:${obligationId}`,
        price["id"],
        "b".repeat(64),
      ],
    );
    await db.client.query(
      `INSERT INTO payments(id,public_payment_id,idempotency_key,user_id,purpose,billing_obligation_id,asset,status,provider,created_at,updated_at)
       VALUES($1,$2,$3,$4,'SUBSCRIPTION_RENEWAL',$5,'USDT','CONFIRMED','plisio',now(),now())`,
      [paymentId, `PAY-${paymentId.slice(0, 12)}`, `p11-pay:${paymentId}`, userId, obligationId],
    );
    await db.client.query(
      `INSERT INTO ledger_transactions(id,transaction_type,source_type,source_id,idempotency_key,status,occurred_at,posted_at,created_at)
       VALUES($1,'WEEKLY_BILLING_RECEIPT','PAYMENT',$2,$3,'POSTED',now(),now(),now())`,
      [ledgerId, paymentId, `p11-ledger:${ledgerId}`],
    );
    return { obligationId, paymentId, ledgerId };
  };
  const grant = (
    subscriptionId: string,
    refs: { obligationId: string; paymentId: string; ledgerId: string },
  ) =>
    withTransaction(db.client.pool, async (tx) => {
      const authority = await lockRollingBillingAuthority(tx, subscriptionId);
      return grantSubscriptionCoverage(tx, {
        subscriptionId,
        obligationId: refs.obligationId,
        paymentId: refs.paymentId,
        couponGrantId: null,
        purchasedWeeks: 1,
        now: await readDatabaseRiskNow(tx),
        ledgerTransactionId: refs.ledgerId,
        locked: authority.subscription,
      });
    });
  const subscriptionOf = async (fixture: LegacyAccountFixture): Promise<Row> =>
    one(
      db,
      `SELECT id::text AS id, user_id::text AS user_id, ${TS("paid_through")} AS paid_through, ${TS("activated_at")} AS activated_at FROM weekly_subscriptions WHERE id = $1`,
      [fixture.subscriptionId],
    );
  const lifecycleOf = async (fixture: LegacyAccountFixture): Promise<Row> =>
    one(
      db,
      `SELECT l.id::text AS id, l.state, ${TS("l.last_qualifying_activity_at")} AS l, ${TS("l.inactivity_deadline_at")} AS deadline, l.version::text AS version
         FROM account_lifecycles l JOIN account_lifecycle_accounts m ON m.lifecycle_id = l.id WHERE m.trading_account_id = $1`,
      [fixture.accountId],
    );

  beforeAll(async () => {
    db = await newDatabase();
    const now = Math.floor(Date.now() / 1000) * 1000;
    renewable = await plantLegacyAccount(db, {
      key: "renewable",
      createdAt: new Date(now - 2 * DAY),
      weeksPaid: 2,
      activity: [{ kind: "ORDER", at: new Date(now - DAY) }],
    });
    expiredWindow = await plantLegacyAccount(db, {
      key: "expiredWindow",
      createdAt: new Date(now - 9 * DAY),
      activity: [{ kind: "ORDER", at: new Date(now - 8 * DAY) }],
    });
    terminal = await plantLegacyAccount(db, {
      key: "terminal",
      createdAt: new Date(now - 20 * DAY),
    });
    // Back to the factory clock: the grant guard compares its instant with the real clock.
    await db.client.query(
      `CREATE OR REPLACE FUNCTION public.prop_venturas_risk_now() RETURNS timestamptz
       LANGUAGE sql VOLATILE SET search_path = pg_catalog, public AS $$ SELECT clock_timestamp() $$`,
      [],
    );
    const manifest = await buildAdoptionManifest(db.client.pool);
    expect(manifest.manifest.classCounts.ADOPT_OPEN).toBe(3);
    await freezeRollingAuthority(db.client.pool);
    const result = await applyAdoption(db.client.pool, manifest, {
      expectedSha: manifest.manifestSha256,
    });
    expect(result.adopted).toHaveLength(3);
    const activation = await activateRollingAuthority(db.client.pool, {
      expectedManifestSha256: manifest.manifestSha256,
    });
    expect(activation.kind).toBe("ACTIVATED");
  });
  afterAll(async () => {
    await db?.close();
    await db?.destroy();
  });

  it("extends from the legacy paid_through, keeps activated_at and does not reset inactivity", async () => {
    const sub = await subscriptionOf(renewable);
    const lifecycleBefore = await lifecycleOf(renewable);
    expect(lifecycleBefore["state"]).toBe("OPEN");
    const result = await grant(
      String(sub["id"]),
      await makeRefs(String(sub["id"]), String(sub["user_id"])),
    );
    expect(result.kind).toBe("ADVANCE");
    expect(result.startText).toBe(sub["paid_through"]);
    expect(result.previousPaidThroughText).toBe(sub["paid_through"]);
    const after = await subscriptionOf(renewable);
    expect(after["paid_through"]).toBe(result.endText);
    expect(after["activated_at"]).toBe(sub["activated_at"]);
    expect(
      await countOf(
        db,
        "billing_periods",
        `subscription_id = '${String(sub["id"])}' AND kind IS NULL`,
      ),
    ).toBe(2);
    expect(
      await countOf(
        db,
        "billing_periods",
        `subscription_id = '${String(sub["id"])}' AND kind = 'ADVANCE'`,
      ),
    ).toBe(1);
    // A renewal is not qualifying activity: the lifecycle row is untouched.
    expect(await lifecycleOf(renewable)).toEqual(lifecycleBefore);
    expect(
      (
        await one(
          db,
          "SELECT coalesce(rule_snapshot ->> 'dailyReferenceMode', 'EOD_CLOSED_BALANCE') AS mode FROM trading_accounts WHERE id = $1",
          [renewable.accountId],
        )
      )["mode"],
    ).toBe("EOD_CLOSED_BALANCE");
  });

  it("refuses a renewal on a terminal adopted account", async () => {
    const lifecycle = await lifecycleOf(terminal);
    expect(lifecycle["state"]).toBe("PERMANENTLY_CLOSED");
    const sub = await subscriptionOf(terminal);
    const error = await refused(
      grant(String(sub["id"]), await makeRefs(String(sub["id"]), String(sub["user_id"]))),
    );
    expect(String((error as Error).message)).toMatch(/ACCOUNT_TERMINAL/);
    expect((await subscriptionOf(terminal))["paid_through"]).toBe(sub["paid_through"]);
  });

  it("materializes the expiry before a late grant and never erases it", async () => {
    const sub = await subscriptionOf(expiredWindow);
    const holdsBefore = await rows(
      db,
      "SELECT reason, status FROM account_lifecycle_holds WHERE lifecycle_id = (SELECT id FROM account_lifecycles l JOIN account_lifecycle_accounts m ON m.lifecycle_id = l.id WHERE m.trading_account_id = $1)",
      [expiredWindow.accountId],
    );
    expect(holdsBefore).toEqual([{ reason: "SUBSCRIPTION_EXPIRY", status: "ACTIVE" }]);
    const result = await grant(
      String(sub["id"]),
      await makeRefs(String(sub["id"]), String(sub["user_id"])),
    );
    expect(result.kind).toBe("LATE");
    expect(result.previousPaidThroughText).toBe(sub["paid_through"]);
    const holdsAfter = await rows(
      db,
      "SELECT reason, status FROM account_lifecycle_holds WHERE lifecycle_id = (SELECT id FROM account_lifecycles l JOIN account_lifecycle_accounts m ON m.lifecycle_id = l.id WHERE m.trading_account_id = $1)",
      [expiredWindow.accountId],
    );
    expect(holdsAfter).toEqual([{ reason: "SUBSCRIPTION_EXPIRY", status: "ACTIVE" }]);
    expect((await lifecycleOf(expiredWindow))["state"]).toBe("OPEN");
  });
});
