import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { assertAuthorityLive } from "@propfirm/database";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  setAuthorityStateForTest,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PostgresSingleEngineOwnership } from "./postgres-engine-ownership.js";

// PV-ROLLING-MODEL-002 Phase 9 (T6): the Engine takes the advisory lock only while the database is
// LIVE at the rolling owner generation, proven against the real generation row and its guards.

const migrationsFolder = fileURLToPath(
  new URL("../../../../../../packages/database/src/migrations", import.meta.url),
);
const LOCK_PROBE = `SELECT count(*)::int AS holders FROM pg_locks
   WHERE locktype = 'advisory' AND granted
     AND classid = hashtext(current_database())::oid
     AND objid = hashtext('propfirm-v2-single-engine-owner')::oid`;

describe("single-Engine ownership generation gate against PostgreSQL (Phase 9)", () => {
  let testDatabase: IsolatedTestDatabase;

  beforeAll(async () => {
    testDatabase = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
  }, 60_000);

  afterAll(async () => {
    if (testDatabase !== undefined) {
      await testDatabase.close();
      await testDatabase.destroy();
    }
  }, 30_000);

  const holders = async (): Promise<number> =>
    (await testDatabase.client.query<{ holders: number }>(LOCK_PROBE, [])).rows[0]?.holders ?? -1;

  it("leaves the lock untaken in PREPARING and FROZEN, takes it at LIVE, and loses it never while LIVE", async () => {
    const gate = () => assertAuthorityLive(testDatabase.client);
    const ownership = new PostgresSingleEngineOwnership(testDatabase.client, 1_000, 5_000, {
      generationGate: gate,
    });

    await expect(ownership.acquire()).rejects.toMatchObject({
      code: "AUTHORITY_GENERATION_MISMATCH",
    });
    expect(await holders()).toBe(0);

    await setAuthorityStateForTest(testDatabase, "FROZEN");
    await expect(ownership.acquire()).rejects.toMatchObject({
      code: "AUTHORITY_GENERATION_MISMATCH",
    });
    expect(await holders()).toBe(0);

    await setAuthorityStateForTest(testDatabase, "LIVE");
    let lost = false;
    ownership.onLoss(() => {
      lost = true;
    });
    await expect(ownership.acquire()).resolves.toBe(true);
    expect(await holders()).toBe(1);
    expect(lost).toBe(false);
    await ownership.release();
    expect(await holders()).toBe(0);
  });
});
