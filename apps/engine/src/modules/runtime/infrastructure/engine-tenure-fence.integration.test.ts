import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  createDatabaseClient,
  registerTransactionFence,
  withTransaction,
  type DatabaseClient,
} from "@propfirm/database";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  resetDatabaseTables,
  setDatabaseRiskClock,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PostgresRiskContinuityPersistence } from "../../risk/infrastructure/postgres-risk-continuity-persistence.js";
import {
  assertEngineTenure,
  ENGINE_TENURE_FENCE_LOCK,
  engineTenureFence,
} from "./postgres-engine-tenure-fence.js";

// ENG-FENCE against a real PostgreSQL. Each Engine tenure is modelled as main.ts composes it: its
// own pool, with the tenure fence registered before its continuity epoch opens. The fence makes a
// stale tenure's write either commit before the successor's `open()` (and so before its
// hydration) or fail with ENGINE_TENURE_FENCED; it never commits unseen afterwards.

const NOW = new Date("2026-10-14T12:00:00.000Z");
const EARLIER = new Date("2026-10-13T12:00:00.000Z");

function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { open, opened };
}

async function waitFor(check: () => Promise<boolean> | boolean, what: string): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe("ENG-FENCE engine tenure fence", () => {
  let db: IsolatedTestDatabase;
  let accountId: string;
  const clients: DatabaseClient[] = [];

  beforeAll(async () => {
    db = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder: fileURLToPath(
        new URL("../../../../../../packages/database/src/migrations", import.meta.url),
      ),
    });
  }, 30_000);

  afterAll(async () => {
    if (db !== undefined) {
      await db.close();
      await db.destroy();
    }
  }, 30_000);

  beforeEach(async () => {
    await resetDatabaseTables(db);
    await setDatabaseRiskClock(db, NOW);
    const userId = randomUUID();
    accountId = randomUUID();
    await db.client.query(
      "INSERT INTO users(id,display_number,email_normalized,email_original,status,created_at,updated_at) VALUES($1,996301,$2,$2,'ACTIVE',$3,$3)",
      [userId, `${userId}@tenure-fence.test`, EARLIER],
    );
    // No exposure and no change since EARLIER: a successor holds it only if a write lands in
    // the unproven interval.
    await db.client.query(
      `INSERT INTO trading_accounts(id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,floating_pnl_snapshot,realized_pnl_snapshot,used_margin_snapshot,status,rule_snapshot,rule_snapshot_version,created_at,updated_at,activated_at)
       VALUES($1::uuid,$2,$1::text,'CHALLENGE','USD',100000,100000,100000,0,0,0,'ACTIVE','{"dailyLossPercent":"2","overallLossPercent":"4"}',1,$3,$3,$3)`,
      [accountId, userId, EARLIER],
    );
  });

  afterEach(async () => {
    await Promise.all(clients.splice(0).map((client) => client.close()));
  });

  /** One Engine tenure: its own pool with the fence registered, then its epoch opened. */
  function tenure(engineInstanceId: string) {
    const url = new URL(loadDatabaseToolingConfig().databaseUrl);
    url.pathname = `/${db.databaseName}`;
    const database = createDatabaseClient({ databaseUrl: url.toString(), pool: { max: 4 } });
    clients.push(database);
    let epochId: string | null = null;
    registerTransactionFence(
      database.pool,
      engineTenureFence(() => epochId),
    );
    const persistence = new PostgresRiskContinuityPersistence(database);
    const id = randomUUID();
    return {
      database,
      persistence,
      id,
      open: async () => {
        const opening = await persistence.open(id, engineInstanceId);
        epochId = opening.epochId;
        return opening;
      },
    };
  }

  const touchAccount = (database: DatabaseClient) =>
    withTransaction(database.pool, async (transaction) => {
      await transaction.query("SELECT id FROM trading_accounts WHERE id=$1 FOR UPDATE", [
        accountId,
      ]);
      await transaction.query(
        "UPDATE trading_accounts SET updated_at=public.prop_venturas_risk_now() WHERE id=$1",
        [accountId],
      );
    });

  async function accountUpdatedAt(): Promise<string> {
    return (
      await db.client.query<{ updated_at: Date }>(
        "SELECT updated_at FROM trading_accounts WHERE id=$1",
        [accountId],
      )
    ).rows[0]!.updated_at.toISOString();
  }

  async function holdsFor(epochId: string): Promise<string[]> {
    return (
      await db.client.query<{ trading_account_id: string }>(
        "SELECT trading_account_id FROM account_risk_holds WHERE continuity_epoch_id=$1",
        [epochId],
      )
    ).rows.map((row) => row.trading_account_id);
  }

  async function fenceWaiters(): Promise<number> {
    const { rows } = await db.client.query<{ waiting: number }>(
      `SELECT count(*)::int AS waiting FROM pg_locks
        WHERE locktype='advisory' AND NOT granted AND objsubid=1
          AND objid=(hashtext($1)::bigint & 4294967295)::oid`,
      [ENGINE_TENURE_FENCE_LOCK],
    );
    return rows[0]!.waiting;
  }

  it("a reconciled tenure's write is refused with ENGINE_TENURE_FENCED and commits nothing; the open tenure and unfenced pools still write", async () => {
    const a = tenure("engine-a");
    const b = tenure("engine-b");
    await a.open();
    await touchAccount(a.database);
    const opening = await b.open();
    expect(opening).toMatchObject({ predecessorEpochId: a.id, predecessorState: "UNCLEAN" });
    await setDatabaseRiskClock(db, new Date(NOW.getTime() + 60_000));
    const before = await accountUpdatedAt();

    await expect(touchAccount(a.database)).rejects.toMatchObject({
      code: "ENGINE_TENURE_FENCED",
    });
    expect(await accountUpdatedAt()).toBe(before);
    await expect(
      withTransaction(db.client.pool, (transaction) => assertEngineTenure(transaction, a.id)),
    ).rejects.toMatchObject({ code: "ENGINE_TENURE_FENCED", epochId: a.id });
    await expect(
      withTransaction(db.client.pool, (transaction) => assertEngineTenure(transaction, b.id)),
    ).resolves.toBeUndefined();

    await touchAccount(b.database);
    const successorWrite = await accountUpdatedAt();
    expect(successorWrite).not.toBe(before);
    // A pool with no fence (API, Worker, tooling) is unchanged.
    await db.client.query("UPDATE trading_accounts SET updated_at=$2 WHERE id=$1", [
      accountId,
      EARLIER,
    ]);
    await touchAccount(db.client);
    expect(await accountUpdatedAt()).toBe(successorWrite);
  });

  it("a successor's open() waits for a stale write already inside its transaction, then holds the account that write changed", async () => {
    const a = tenure("engine-a");
    const b = tenure("engine-b");
    await a.open();
    const entered = gate();
    const release = gate();
    const stale = withTransaction(a.database.pool, async (transaction) => {
      await transaction.query("SELECT id FROM trading_accounts WHERE id=$1 FOR UPDATE", [
        accountId,
      ]);
      await transaction.query(
        "UPDATE trading_accounts SET updated_at=public.prop_venturas_risk_now() WHERE id=$1",
        [accountId],
      );
      entered.open();
      await release.opened;
    });
    await entered.opened;

    let opened = false;
    const opening = b.open().finally(() => {
      opened = true;
    });
    try {
      await waitFor(async () => (await fenceWaiters()) === 1, "open() to wait on the tenure fence");
      expect(opened).toBe(false);
    } finally {
      release.open();
      await stale;
    }
    const result = await opening;
    expect(result).toMatchObject({ predecessorEpochId: a.id, heldAccounts: 1 });
    // Holds are keyed on the uncertain (predecessor) epoch.
    expect(await holdsFor(a.id)).toEqual([accountId]);
    await expect(touchAccount(a.database)).rejects.toMatchObject({
      code: "ENGINE_TENURE_FENCED",
    });
  }, 15_000);

  it("the owner's checkpoint and a second write do not wait for a fenced write in progress", async () => {
    const a = tenure("engine-a");
    await a.open();
    const entered = gate();
    const release = gate();
    const inProgress = withTransaction(a.database.pool, async (transaction) => {
      await transaction.query("SELECT 1", []);
      entered.open();
      await release.opened;
    });
    await entered.opened;
    try {
      await expect(a.persistence.checkpoint(a.id, 0)).resolves.toBe(true);
      await expect(touchAccount(a.database)).resolves.toBeUndefined();
      expect(await fenceWaiters()).toBe(0);
    } finally {
      release.open();
      await inProgress;
    }
  });

  it("a superseded tenure's checkpoint and clean close still report false (authority lost), not an error", async () => {
    const a = tenure("engine-a");
    const b = tenure("engine-b");
    await a.open();
    await b.open();

    await expect(a.persistence.checkpoint(a.id, 0)).resolves.toBe(false);
    await expect(a.persistence.closeClean(a.id, 0, { engineInstanceId: "engine-a" })).resolves.toBe(
      false,
    );
    await expect(b.persistence.checkpoint(b.id, 0)).resolves.toBe(true);
  });
});
