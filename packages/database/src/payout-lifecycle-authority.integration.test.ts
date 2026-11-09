import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { beforeAll, afterAll, it, expect } from "vitest";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  plantUsers,
  plantTradingAccounts,
  plantFundedAccount,
  setDatabaseRiskClock,
  withLegacyHistoryFixture,
  type IsolatedTestDatabase,
} from "./test-utils/index.js";
import { withTransaction, type DatabaseTransaction } from "./transactions/index.js";
import { createFundedLifecycleForActivation } from "./operations/funded-lifecycle-authority.js";
import {
  openAccountLifecycle,
  lockAccountLifecycle,
  readDatabaseRiskNow,
} from "./operations/account-lifecycle-authority.js";
import {
  readPayoutLifecycleMapping,
  openPayoutProceedHold,
  readPayoutProceedFacts,
  insertPayoutProceedAuthorization,
  releasePayoutProceedHold,
} from "./operations/payout-lifecycle-authority.js";
let db: IsolatedTestDatabase;
const at = new Date("2026-11-02T00:00:00Z");
const q = (sql: string, values: readonly unknown[] = []) => db.client.query(sql, values);
const run = <T>(fn: (tx: DatabaseTransaction) => Promise<T>) => withTransaction(db.client.pool, fn);
beforeAll(async () => {
  db = await createIsolatedTestDatabase({
    authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
    migrationsFolder: fileURLToPath(new URL("./migrations", import.meta.url)),
  });
  await setDatabaseRiskClock(db, at);
}, 60000);
afterAll(async () => {
  if (db) {
    await db.close();
    await db.destroy();
  }
});
async function fixture(open = true) {
  const user = randomUUID(),
    account = randomUUID(),
    payout = randomUUID(),
    admin = randomUUID(),
    audit = randomUUID();
  await plantUsers(db.client, [{ id: user }], at);
  const funded = await plantFundedAccount(db.client, { userId: user, size: "10000.00000000" }, at);
  await plantTradingAccounts(db.client, [{ id: account, userId: user, purpose: "FUNDED" }], at);
  await q(
    `INSERT INTO funded_account_instances(id,funded_account_id,trading_account_id,instance_number,status,started_at) VALUES($1,$2,$3,1,'ACTIVE',$4)`,
    [randomUUID(), funded, account, at],
  );
  const lifecycle = await run(async (tx) => {
    const lc = await createFundedLifecycleForActivation(tx, {
      scope: "FUNDED",
      fundedAccountId: funded,
      tradingAccountId: account,
    });
    if (open) await openAccountLifecycle(tx, lc);
    return (await lockAccountLifecycle(tx, account))!;
  });
  await q(
    `INSERT INTO payout_requests(id,public_payout_id,idempotency_key,user_id,payout_type,funded_account_id,requested_gross_amount,eligible_gross_amount_snapshot,eligibility_snapshot,amount_currency,asset,network,wallet_address_encrypted,wallet_normalized_hash,status,requested_at)
    VALUES($1::uuid,$1::text,$1::text,$2,'FUNDED_UNIVERSAL',$3,600,600,'{}','USD','BTC','mainnet','fixture','fixture','CANCELLED',$4)`,
    [payout, user, funded, at],
  );
  await q(
    `INSERT INTO admin_identities(id,email_normalized,email_original,display_name,role,status,created_at,updated_at) VALUES($1,$2,$2,'Fixture','SUPER_ADMIN','ACTIVE',$3,$3)`,
    [admin, `${admin}@example.test`, at],
  );
  await q(
    `INSERT INTO admin_audit_events(id,surface,actor_id,actor_role,action,target_type,request_id,recorded_in_transaction) VALUES($1::uuid,'ADMIN',$2,'SUPER_ADMIN','PAYOUT_PROCEED','PAYOUT',$1::text,true)`,
    [audit, admin],
  );
  return { user, account, payout, funded, lifecycle, admin, audit };
}
async function held() {
  const f = await fixture();
  const hold = await run((tx) => openPayoutProceedHold(tx, f.lifecycle, f.payout));
  return { ...f, ...hold };
}
type Held = Awaited<ReturnType<typeof held>>;
const authorize = (tx: DatabaseTransaction, f: Held) =>
  insertPayoutProceedAuthorization(tx, {
    id: randomUUID(),
    payoutId: f.payout,
    holdId: f.holdId,
    lifecycleId: f.lifecycle.id,
    adminIdentityId: f.admin,
    idempotencyKey: randomUUID(),
    requestFingerprint: "a".repeat(64),
    expectedPayoutVersion: 0n,
    expectedLifecycleVersion: f.lifecycle.version,
    payoutStatus: "CANCELLED",
    auditEventId: f.audit,
    resultingPermissions: { trading: "ACTIVE" },
  });
const facts = (f: Awaited<ReturnType<typeof fixture>>) =>
  run(async (tx) =>
    readPayoutProceedFacts(tx, f.lifecycle, f.payout, await readDatabaseRiskNow(tx)),
  );
it("PLA-1 opens hold and PLA-2 replays same durable hold", async () => {
  const f = await held();
  expect(f.created).toBe(true);
  expect(await run((tx) => openPayoutProceedHold(tx, f.lifecycle, f.payout))).toEqual({
    holdId: f.holdId,
    created: false,
  });
});
it("PLA-3 refuses non-OPEN lifecycle", async () => {
  const f = await fixture(false);
  await expect(run((tx) => openPayoutProceedHold(tx, f.lifecycle, f.payout))).rejects.toThrow(
    "PAYOUT_PROCEED_LIFECYCLE_NOT_OPEN",
  );
});
it("PLA-4 refuses non-FUNDED lifecycle before writing", async () => {
  const f = await fixture();
  await expect(
    run((tx) => openPayoutProceedHold(tx, { ...f.lifecycle, scope: "EVALUATION" }, f.payout)),
  ).rejects.toThrow("PAYOUT_PROCEED_LIFECYCLE_NOT_OPEN");
});
it("PLA-5 mapping reads without mutation", async () => {
  const f = await fixture();
  expect(await readPayoutLifecycleMapping(db.client, f.account)).toEqual({
    lifecycleId: f.lifecycle.id,
  });
  expect(await readPayoutLifecycleMapping(db.client, randomUUID())).toBeNull();
});
it("PLA-6 reads durable versions and exact coverage boundary", async () => {
  const f = await held();
  expect(await facts(f)).toMatchObject({
    holdId: f.holdId,
    holdVersion: 0n,
    payoutVersion: 0n,
    lifecycleVersion: f.lifecycle.version,
    coverageActive: false,
    payoutStatus: "CANCELLED",
    payoutFundedAccountId: f.funded,
  });
  const checkout = (
    await db.client.query<{ checkout_id: string }>(
      `SELECT o.checkout_id FROM funded_accounts f JOIN challenges c ON c.id=f.source_challenge_id JOIN challenge_orders o ON o.id=c.challenge_order_id WHERE f.id=$1`,
      [f.funded],
    )
  ).rows[0]!["checkout_id"];
  // Legacy Monday-calendar coverage is history; it is seeded through the migration 0068 seam.
  await withLegacyHistoryFixture(db, (tx) =>
    tx.query(
      `INSERT INTO weekly_subscriptions(id,user_id,funded_account_id,initial_checkout_id,account_size,weekly_fee,unlock_fee,renewal_anchor,paid_through,billing_state,created_at,updated_at)
    VALUES($1,$2,$3,$4,10000,49,147,$5,'2026-11-09T00:00:00Z','PAID',$5,$5)`,
      [randomUUID(), f.user, f.funded, checkout, at],
    ),
  );
  expect((await facts(f)).coverageActive).toBe(true);
  await run(async (tx) => {
    const before = await readPayoutProceedFacts(tx, f.lifecycle, f.payout, {
      text: "2026-11-08T23:59:59.999999Z",
      date: new Date("2026-11-08T23:59:59.999Z"),
    });
    const exact = await readPayoutProceedFacts(tx, f.lifecycle, f.payout, {
      text: "2026-11-09T00:00:00.000000Z",
      date: new Date("2026-11-09T00:00:00Z"),
    });
    expect(before.coverageActive).toBe(true);
    expect(exact.coverageActive).toBe(false);
  });
});
it("PLA-7 absent hold and independent hold counted", async () => {
  const f = await fixture();
  await q(
    `INSERT INTO account_lifecycle_holds(id,lifecycle_id,reason,source_operation_key) VALUES($1,$2,'SUBSCRIPTION_EXPIRY','fixture')`,
    [randomUUID(), f.lifecycle.id],
  );
  expect(await facts(f)).toMatchObject({ holdId: null, otherActiveHoldCount: 1 });
});
it("PLA-8 reads exposure and status shape", async () => {
  const f = await held();
  expect(await facts(f)).toMatchObject({
    openPositionCount: 0,
    workingOrderCount: 0,
    unreconciledIntentCount: 0,
    fundedStatus: "ACTIVE",
    instanceStatus: "ACTIVE",
    tradingStatus: "ACTIVE",
    lockReason: null,
  });
  await q(
    `INSERT INTO positions(id,trading_account_id,symbol,side,initial_volume,open_volume,entry_price,opened_at,status,version) VALUES($1,$2,'EURUSD','BUY',1,1,1.1,$3,'OPEN',0)`,
    [randomUUID(), f.account, at],
  );
  await q(
    `INSERT INTO orders(id,trading_account_id,client_command_id,order_type,side,symbol,requested_volume,status,created_at) VALUES($1::uuid,$2,$1::text,'MARKET','BUY','EURUSD',1,'ACCEPTED',$3)`,
    [randomUUID(), f.account, at],
  );
  await q(
    `INSERT INTO account_liquidation_intents(id,lifecycle_id,trading_account_id,cause,source_generation_key,required_at,state,available_at) VALUES($1,$2,$3,'SUBSCRIPTION_EXPIRY','fixture',$4,'REQUIRED',$4)`,
    [randomUUID(), f.lifecycle.id, f.account, at],
  );
  expect(await facts(f)).toMatchObject({
    openPositionCount: 1,
    workingOrderCount: 1,
    unreconciledIntentCount: 1,
  });
});
it("PLA-9 authorization records exact actor and versions", async () => {
  const f = await held();
  const a = await run((tx) => authorize(tx, f));
  expect(a.id).toBeTruthy();
  expect(a.authorizedAt).toMatch(/\.000000Z$/);
  const row = (
    await q(
      `SELECT admin_identity_id,expected_lifecycle_version::text AS version FROM payout_proceed_authorizations WHERE id=$1`,
      [a.id],
    )
  ).rows[0];
  expect(row).toMatchObject({
    admin_identity_id: f.admin,
    version: f.lifecycle.version.toString(),
  });
});
it("PLA-10 releases only with matching authorization", async () => {
  const f = await held();
  await run(async (tx) => {
    const a = await authorize(tx, f);
    await releasePayoutProceedHold(tx, {
      holdId: f.holdId,
      holdVersion: 0n,
      authorizationId: a.id,
      adminIdentityId: f.admin,
      auditEventId: f.audit,
    });
  });
  expect(
    (await q(`SELECT status,version::text FROM account_lifecycle_holds WHERE id=$1`, [f.holdId]))
      .rows[0],
  ).toEqual({ status: "RELEASED", version: "1" });
});
it("PLA-11 G5.6 refuses fabricated release authorization", async () => {
  const f = await held();
  await expect(
    run((tx) =>
      releasePayoutProceedHold(tx, {
        holdId: f.holdId,
        holdVersion: 0n,
        authorizationId: randomUUID(),
        adminIdentityId: f.admin,
        auditEventId: f.audit,
      }),
    ),
  ).rejects.toMatchObject({ code: "23514" });
});
it("PLA-12 G5.7 refuses SYSTEM release", async () => {
  const f = await held();
  await expect(
    q(
      `UPDATE account_lifecycle_holds SET status='RELEASED',release_actor_type='SYSTEM',release_operation_id=$2,version=version+1 WHERE id=$1`,
      [f.holdId, randomUUID()],
    ),
  ).rejects.toMatchObject({ code: "23514" });
});
it("PLA-13 rejects duplicate authorization", async () => {
  const f = await held();
  await run((tx) => authorize(tx, f));
  await expect(run((tx) => authorize(tx, f))).rejects.toMatchObject({ code: "23505" });
});
it("PLA-14 stale release refuses and helpers preserve lifecycle and account statuses", async () => {
  const f = await held();
  const before = await facts(f);
  await expect(
    run((tx) =>
      releasePayoutProceedHold(tx, {
        holdId: f.holdId,
        holdVersion: 1n,
        authorizationId: randomUUID(),
        adminIdentityId: f.admin,
        auditEventId: f.audit,
      }),
    ),
  ).rejects.toThrow("LIFECYCLE_HOLD_VERSION_CONFLICT");
  const after = await facts(f);
  expect(after).toEqual(before);
});
