import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import type { PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { processDueLifecycle } from "./operations/account-lifecycle-authority.js";
import {
  AdoptionManifestDriftError,
  adoptAccount,
  type AdoptAccountOutcome,
} from "./operations/rolling-adoption.js";
import {
  buildAdoptionManifest,
  type AdoptionAccountEntry,
  type AdoptionManifest,
} from "./operations/rolling-adoption-manifest.js";
import {
  ROLLING_ADOPTION_RUNNER_APPLICATION_NAME,
  freezeRollingAuthority,
} from "./operations/rolling-cutover.js";
import {
  ADOPTION_NOW,
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  plantLegacyAccount,
  setDatabaseRiskClock,
  type IsolatedTestDatabase,
  type LegacyAccountFixture,
} from "./test-utils/index.js";

/**
 * PV-ROLLING-MODEL-002 Phase 9, unit U2: barrier races P9 (design section 10).
 *
 * A holder transaction takes the locks a concurrent legacy writer would hold (order accept, renewal, payout
 * approval, sweep); the adoption transaction is started against it and observed waiting in pg_stat_activity;
 * the holder then commits. There are no sleeps for ordering: every step waits for an observed lock wait or a
 * promise. The assertions prove the lock order (parent first: trading account, user, subscription), that the
 * adoption re-derives under its locks and fails closed with ADOPTION_MANIFEST_DRIFT, that a duplicate adopter
 * or sweeper converges on one outcome, and that no deadlock occurs.
 */

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });
// Every pool of this file plays the adoption runner (pg reads PGAPPNAME for connections without a name), because the
// freeze and activation session fence refuses any other client session of the database (review R1 H1).
process.env["PGAPPNAME"] = ROLLING_ADOPTION_RUNNER_APPLICATION_NAME;

const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));
type Row = Record<string, unknown>;
let db: IsolatedTestDatabase;
let manifest: AdoptionManifest;
const fixtures: Record<string, LegacyAccountFixture> = {};
const rows = async (sql: string, params: readonly unknown[] = []): Promise<Row[]> =>
  (await db.client.query<Row>(sql, params)).rows;
const countOf = async (table: string, where = "true"): Promise<number> =>
  Number((await rows(`SELECT count(*)::int AS n FROM ${table} WHERE ${where}`))[0]?.["n"]);
const entryOf = (key: string): AdoptionAccountEntry => {
  const entry = manifest.manifest.accounts.find(
    (candidate) => candidate.tradingAccountId === fixtures[key]?.accountId,
  );
  if (!entry) throw new Error("entry missing");
  return entry;
};
const adopt = (key: string): Promise<AdoptAccountOutcome> =>
  adoptAccount(db.client.pool, entryOf(key), { manifestSha256: manifest.manifestSha256 });

/** Waits (polling an observed condition, never a timed guess) until `count` backends wait on a lock. */
async function waitForLockWaiters(count: number): Promise<void> {
  const limit = Date.now() + 15_000;
  for (;;) {
    const waiting = Number(
      (
        await rows(
          `SELECT count(*)::int AS n FROM pg_stat_activity
            WHERE datname = current_database() AND pid <> pg_backend_pid() AND wait_event_type = 'Lock' AND state = 'active'`,
        )
      )[0]?.["n"],
    );
    if (waiting >= count) return;
    if (Date.now() > limit) throw new Error(`NO_LOCK_WAIT_OBSERVED (${waiting} of ${count})`);
    await new Promise((resolve) => setImmediate(resolve));
  }
}

interface Holder {
  readonly client: PoolClient;
  release(): Promise<void>;
}
async function hold(
  statements: readonly { sql: string; params?: readonly unknown[] }[],
): Promise<Holder> {
  const client = await db.client.pool.connect();
  await client.query("BEGIN");
  for (const statement of statements)
    await client.query(statement.sql, [...(statement.params ?? [])]);
  return {
    client,
    release: async () => {
      try {
        await client.query("COMMIT");
      } finally {
        client.release();
      }
    },
  };
}

beforeAll(async () => {
  db = await createIsolatedTestDatabase({
    authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
    migrationsFolder,
  });
  fixtures["order"] = await plantLegacyAccount(db, {
    key: "order",
    createdAt: new Date("2026-11-09T08:00:00.000Z"),
    activity: [{ kind: "ORDER", at: new Date("2026-11-09T09:00:00.000Z") }],
  });
  fixtures["renewal"] = await plantLegacyAccount(db, {
    key: "renewal",
    createdAt: new Date("2026-11-09T09:00:00.000Z"),
  });
  fixtures["payout"] = await plantLegacyAccount(db, {
    key: "payout",
    purpose: "FUNDED",
    createdAt: new Date("2026-11-09T09:30:00.000Z"),
    payoutStatus: "REQUESTED",
  });
  fixtures["dup"] = await plantLegacyAccount(db, {
    key: "dup",
    createdAt: new Date("2026-10-12T08:00:00.000Z"),
  });
  await setDatabaseRiskClock(db, ADOPTION_NOW);
  await freezeRollingAuthority(db.client.pool);
  manifest = await buildAdoptionManifest(db.client.pool);
});
afterAll(async () => {
  await db?.close();
  await db?.destroy();
});

describe("P9 adoption barrier races", () => {
  it("an order writer queues behind the adoption's parent-first locks and then sees the committed adoption (no deadlock)", async () => {
    const account = fixtures["order"] as LegacyAccountFixture;
    // The user row is the second lock of the adoption chain; holding it parks the adoption after it took the account lock.
    const holder = await hold([
      { sql: "SELECT id FROM users WHERE id = $1 FOR UPDATE", params: [account.userId] },
    ]);
    const adopting = adopt("order");
    await waitForLockWaiters(1);
    const writer = await db.client.pool.connect();
    await writer.query("BEGIN");
    const writerLocked = writer.query("SELECT id FROM trading_accounts WHERE id = $1 FOR UPDATE", [
      account.accountId,
    ]);
    await waitForLockWaiters(2);
    await holder.release();
    const outcome = await adopting;
    expect(outcome.kind).toBe("ADOPTED");
    await writerLocked;
    // Read committed: the writer got the account lock only after the adoption committed, so it sees it whole.
    const seen = await writer.query<{ adopted: number; lifecycles: number }>(
      `SELECT (SELECT count(*)::int FROM account_lifecycle_adoptions WHERE trading_account_id = $1 AND disposition = 'ADOPTED') AS adopted,
              (SELECT count(*)::int FROM account_lifecycle_accounts WHERE trading_account_id = $1) AS lifecycles`,
      [account.accountId],
    );
    expect(seen.rows[0]).toEqual({ adopted: 1, lifecycles: 1 });
    await writer.query("COMMIT");
    writer.release();
    expect(await countOf("account_lifecycles")).toBe(1);
  });

  it("a legacy renewal committed while the adoption waits is detected under the locks: ADOPTION_MANIFEST_DRIFT, nothing written", async () => {
    const account = fixtures["renewal"] as LegacyAccountFixture;
    const holder = await hold([
      {
        sql: "SELECT id FROM weekly_subscriptions WHERE id = $1 FOR UPDATE",
        params: [account.subscriptionId],
      },
      {
        sql: "UPDATE weekly_subscriptions SET paid_through = paid_through + interval '7 days' WHERE id = $1",
        params: [account.subscriptionId],
      },
    ]);
    const adopting = adopt("renewal").then(
      (value) => ({ value }),
      (error: unknown) => ({ error }),
    );
    await waitForLockWaiters(1);
    await holder.release();
    const result = await adopting;
    expect("error" in result && result.error).toBeInstanceOf(AdoptionManifestDriftError);
    expect(
      await countOf("account_lifecycle_adoptions", `trading_account_id = '${account.accountId}'`),
    ).toBe(0);
    expect(
      await countOf("account_lifecycle_accounts", `trading_account_id = '${account.accountId}'`),
    ).toBe(0);
    expect(
      await countOf(
        "weekly_subscriptions",
        `id = '${String(account.subscriptionId)}' AND scope IS NOT NULL`,
      ),
    ).toBe(0);
    expect(
      await countOf(
        "outbox_messages",
        `event_type = 'AccountLifecycleAdopted' AND payload ->> 'tradingAccountId' = '${account.accountId}'`,
      ),
    ).toBe(0);
  });

  it("a payout approval holding the funded account and payout rows queues the quarantine and leaves the payout untouched", async () => {
    const account = fixtures["payout"] as LegacyAccountFixture;
    const before = await rows(
      "SELECT status, version::text AS version FROM payout_requests WHERE funded_account_id = $1",
      [account.fundedAccountId],
    );
    const holder = await hold([
      {
        sql: "SELECT id FROM trading_accounts WHERE id = $1 FOR UPDATE",
        params: [account.accountId],
      },
      {
        sql: "SELECT id FROM payout_requests WHERE funded_account_id = $1 FOR UPDATE",
        params: [account.fundedAccountId],
      },
    ]);
    const adopting = adopt("payout");
    await waitForLockWaiters(1);
    await holder.release();
    expect((await adopting).kind).toBe("QUARANTINED");
    expect(
      await rows(
        "SELECT status, version::text AS version FROM payout_requests WHERE funded_account_id = $1",
        [account.fundedAccountId],
      ),
    ).toEqual(before);
    expect(
      await countOf("account_lifecycle_accounts", `trading_account_id = '${account.accountId}'`),
    ).toBe(0);
    expect(
      await countOf(
        "account_lifecycle_adoptions",
        `trading_account_id = '${account.accountId}' AND disposition = 'QUARANTINED'`,
      ),
    ).toBe(1);
  });

  it("two concurrent adopters of one account converge on one lifecycle and one outbox message", async () => {
    const account = fixtures["dup"] as LegacyAccountFixture;
    const holder = await hold([
      {
        sql: "SELECT id FROM trading_accounts WHERE id = $1 FOR UPDATE",
        params: [account.accountId],
      },
    ]);
    const first = adopt("dup");
    const second = adopt("dup");
    await waitForLockWaiters(2);
    await holder.release();
    const outcomes = await Promise.all([first, second]);
    expect(outcomes.map((outcome) => outcome.kind).sort()).toEqual(["ADOPTED", "ALREADY"]);
    expect(
      await countOf("account_lifecycle_accounts", `trading_account_id = '${account.accountId}'`),
    ).toBe(1);
    expect(
      await countOf("account_lifecycle_adoptions", `trading_account_id = '${account.accountId}'`),
    ).toBe(1);
    expect(
      await countOf(
        "outbox_messages",
        `event_type = 'AccountLifecycleAdopted' AND payload ->> 'tradingAccountId' = '${account.accountId}'`,
      ),
    ).toBe(1);
  });

  it("two concurrent sweepers of a due adopted lifecycle terminalize it once with one liquidation duty", async () => {
    const account = fixtures["dup"] as LegacyAccountFixture;
    const lifecycle = (
      await rows(
        "SELECT lifecycle_id::text AS id FROM account_lifecycle_adoptions WHERE trading_account_id = $1",
        [account.accountId],
      )
    )[0]?.["id"] as string;
    expect(
      (await rows("SELECT state FROM account_lifecycles WHERE id = $1", [lifecycle]))[0]?.["state"],
    ).toBe("OPEN");
    const holder = await hold([
      {
        sql: "SELECT id FROM trading_accounts WHERE id = $1 FOR UPDATE",
        params: [account.accountId],
      },
    ]);
    const sweeps = [
      processDueLifecycle(db.client.pool, lifecycle),
      processDueLifecycle(db.client.pool, lifecycle),
    ];
    await waitForLockWaiters(1);
    await holder.release();
    const results = (await Promise.all(sweeps)).map((outcome) => outcome.result).sort();
    expect(results.filter((result) => result === "TERMINALIZED")).toHaveLength(1);
    expect(
      results.every((result) => result === "TERMINALIZED" || result === "ALREADY_TERMINAL"),
    ).toBe(true);
    expect(
      (
        await rows("SELECT state, terminal_reasons FROM account_lifecycles WHERE id = $1", [
          lifecycle,
        ])
      )[0],
    ).toEqual({
      state: "PERMANENTLY_CLOSED",
      terminal_reasons: ["INACTIVITY", "UNPAID_EXPIRY"],
    });
    expect(await countOf("account_liquidation_intents", `lifecycle_id = '${lifecycle}'`)).toBe(1);
    expect(
      await countOf(
        "outbox_messages",
        `event_type = 'AccountPermanentlyClosed' AND aggregate_id = '${lifecycle}'`,
      ),
    ).toBe(1);
  });

  it("no deadlock was recorded and every backend finished", async () => {
    // Only client backends count: PostgreSQL's own workers (autovacuum, parallel workers) carry this datname and may be
    // active for a moment, but they hold no test transaction. A client backend that is still finishing a statement
    // settles within milliseconds, so poll to a bounded deadline; a transaction that is really stuck still fails.
    const openBackends = async (): Promise<Row[]> =>
      rows(
        `SELECT pid, state, wait_event_type, wait_event, xact_start, left(query, 200) AS query FROM pg_stat_activity
          WHERE datname = current_database() AND pid <> pg_backend_pid() AND backend_type = 'client backend'
            AND state IN ('active', 'idle in transaction')`,
      );
    const deadline = Date.now() + 2_000;
    let open = await openBackends();
    while (open.length > 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      open = await openBackends();
    }
    expect(open).toEqual([]);
    const deadlocks = await rows(
      "SELECT deadlocks FROM pg_stat_database WHERE datname = current_database()",
    );
    expect(Number(deadlocks[0]?.["deadlocks"])).toBe(0);
  });
});
