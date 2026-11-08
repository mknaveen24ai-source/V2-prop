import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  setDatabaseRiskClock,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { RuntimeClients } from "../../platform/infrastructure/runtime-clients.js";
import { seedRollingPayoutFixture } from "../payouts/infrastructure/payout-rolling-test-fixtures.js";
import { AccountLifecycleReadService } from "./account-lifecycle-read.service.js";

describe("owned lifecycle snapshot reads on PostgreSQL", () => {
  let db: IsolatedTestDatabase;
  let reads: AccountLifecycleReadService;
  let fixture: Awaited<ReturnType<typeof seedRollingPayoutFixture>>;
  let publicId: string;
  beforeAll(async () => {
    db = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder: fileURLToPath(
        new URL("../../../../../packages/database/src/migrations", import.meta.url),
      ),
    });
    reads = new AccountLifecycleReadService({ database: db.client } as unknown as RuntimeClients);
  }, 60_000);
  beforeEach(async () => {
    fixture = await seedRollingPayoutFixture(db);
    publicId = (
      await db.client.query<{ public_account_id: string }>(
        "SELECT public_account_id FROM trading_accounts WHERE id=$1",
        [fixture.tradingAccountId],
      )
    ).rows[0]!.public_account_id;
  }, 30_000);
  afterAll(async () => {
    if (db) {
      await db.close();
      await db.destroy();
    }
  });
  async function state() {
    return (
      await db.client.query(
        `SELECT
      (SELECT row_to_json(l) FROM account_lifecycles l WHERE id=$1) AS lifecycle,
      (SELECT jsonb_agg(h ORDER BY h.id) FROM account_lifecycle_holds h WHERE lifecycle_id=$1) AS holds,
      (SELECT row_to_json(a) FROM trading_accounts a WHERE id=$2) AS account,
      (SELECT count(*)::text FROM outbox_messages) AS events,
      (SELECT count(*)::text FROM admin_audit_events) AS audits`,
        [fixture.lifecycleId, fixture.tradingAccountId],
      )
    ).rows[0];
  }
  it("returns exact versions/prices and the same authoritative time across a bounded read", async () => {
    const before = await state();
    const batch = await reads.readOwnedMany(fixture.userId, [publicId]);
    const result = batch.accounts[0]!.result;
    expect(result.model).toBe("ROLLING");
    if (result.model !== "ROLLING") throw new Error("missing projection");
    expect(result.lifecycle).toMatchObject({
      accountId: fixture.tradingAccountId,
      lifecycleId: fixture.lifecycleId,
      serverNow: batch.asOf,
      state: "OPEN",
      subscription: {
        coverage: "ACTIVE",
        weeklyPrice: "9.00000000",
        currency: "USD",
        canRenew: false,
      },
      permissions: { canOpenExposure: false, canRequestPayout: false },
    });
    expect(result.lifecycle.version).toMatch(/^\d+$/);
    expect(result.lifecycle.subscription).not.toHaveProperty("renewalAnchor");
    expect(result.lifecycle).not.toHaveProperty("userId");
    expect(await state()).toEqual(before);
  });
  it("denies another owner and mixed-owner/missing batches without partial data", async () => {
    await expect(reads.readOwned(randomUUID(), publicId)).rejects.toThrow(
      "TRADING_ACCOUNT_NOT_FOUND",
    );
    await expect(
      reads.readOwnedMany(fixture.userId, [publicId, "PV-DOES-NOT-EXIST"]),
    ).rejects.toThrow("TRADING_ACCOUNT_NOT_FOUND");
  });
  it("rejects duplicate or oversized batches before looking up evidence", () => {
    expect(() => reads.readOwnedMany(fixture.userId, [publicId, publicId])).toThrow(
      "ACCOUNT_LIFECYCLE_BATCH_INVALID",
    );
    expect(() =>
      reads.readOwnedMany(
        fixture.userId,
        Array.from({ length: 101 }, (_, i) => `PV-${i}`),
      ),
    ).toThrow("ACCOUNT_LIFECYCLE_BATCH_INVALID");
  });
  async function unmapped(purpose: "CHALLENGE" | "COMPETITION", id: string) {
    await db.client.query(
      `INSERT INTO trading_accounts
      (id,user_id,public_account_id,purpose,currency,starting_balance,balance,equity_snapshot,floating_pnl_snapshot,
       realized_pnl_snapshot,used_margin_snapshot,status,rule_snapshot,rule_snapshot_version,created_at,updated_at,version)
      VALUES ($1,$2,$3,$4,'USD',10000,10000,10000,0,0,0,'ACTIVE','{}',1,clock_timestamp(),clock_timestamp(),0)`,
      [randomUUID(), fixture.userId, id, purpose],
    );
  }
  it("separates unmapped legacy and competition applicability and preserves requested order", async () => {
    await unmapped("CHALLENGE", "PV-LEGACY");
    await unmapped("COMPETITION", "PV-COMPETITION");
    const batch = await reads.readOwnedMany(fixture.userId, [
      "PV-COMPETITION",
      publicId,
      "PV-LEGACY",
    ]);
    expect(batch.accounts.map((x) => x.publicAccountId)).toEqual([
      "PV-COMPETITION",
      publicId,
      "PV-LEGACY",
    ]);
    expect(batch.accounts.map((x) => x.result.model)).toEqual([
      "NOT_APPLICABLE",
      "ROLLING",
      "LEGACY",
    ]);
    expect(batch.accounts[1]!.result).toMatchObject({ lifecycle: { serverNow: batch.asOf } });
  });
  it("returns expired coverage without materializing a hold or changing balances/clocks", async () => {
    const at = (
      await db.client.query<{ at: Date }>(
        "SELECT paid_through+interval '1 second' AS at FROM weekly_subscriptions WHERE funded_account_id=$1",
        [fixture.fundedAccountId],
      )
    ).rows[0]!.at;
    await setDatabaseRiskClock(db, at);
    const before = await state();
    expect(await reads.readOwned(fixture.userId, publicId)).toMatchObject({
      model: "ROLLING",
      lifecycle: { state: "OPEN", subscription: { coverage: "EXPIRED" } },
    });
    expect(await state()).toEqual(before);
  });
  it("Admin projection matches the owner projection in a frozen snapshot clock", async () => {
    await setDatabaseRiskClock(db, new Date());
    expect(await reads.readAdmin(fixture.tradingAccountId)).toEqual(
      await reads.readOwned(fixture.userId, publicId),
    );
  });
});
