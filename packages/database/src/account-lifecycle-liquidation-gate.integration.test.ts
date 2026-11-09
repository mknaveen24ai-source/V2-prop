import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  gateLifecycleForCommand,
  lockLifecycleAuthority,
  type LifecycleCommand,
} from "./operations/account-lifecycle-authority.js";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  insertChallengeCheckoutFixture,
  plantFundedAccount,
  plantTradingAccounts,
  plantUsers,
  setDatabaseRiskClock,
  withLegacyHistoryFixture,
  type IsolatedTestDatabase,
} from "./test-utils/index.js";
import { withTransaction, type DatabaseTransaction } from "./transactions/index.js";

/**
 * PV-ROLLING-MODEL-002 Phase 4, unit U1: the liquidation-duty entry block added to
 * `gateLifecycleForCommand` (design 5.2). An account with an unreconciled
 * `account_liquidation_intents` row cannot open new exposure, even with active coverage; every
 * other command is unaffected. Cases LG-1 .. LG-6. The fixtures are re-implemented here from the
 * Phase 3 suite (no test file is imported).
 */

vi.setConfig({ testTimeout: 60_000 });

const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));
const T0 = new Date("2026-11-02T00:00:00.000Z");
const ACT_PAST = new Date("2026-10-23T12:00:00.000Z");
const MIN = 60_000;

let db: IsolatedTestDatabase;
type Row = Record<string, unknown>;
const q = (sql: string, params: readonly unknown[] = []) => db.client.query<Row>(sql, params);
const inTx = <T>(work: (tx: DatabaseTransaction) => Promise<T>): Promise<T> =>
  withTransaction(db.client.pool, work);
const must = <T>(value: T | null | undefined): T => {
  if (value === null || value === undefined) throw new Error("expected a value");
  return value;
};

async function insert(table: string, row: Row): Promise<void> {
  const keys = Object.keys(row);
  await q(
    `INSERT INTO ${table}(${keys.join(",")}) VALUES(${keys.map((_, i) => `$${i + 1}`).join(",")})`,
    keys.map((key) => row[key]),
  );
}

/** Monday-calendar subscription history row: refused by the migration 0068 seal outside the fixture seam. */
async function insertLegacySubscription(row: Row): Promise<void> {
  const keys = Object.keys(row);
  await withLegacyHistoryFixture(db, async (tx) => {
    await tx.query(
      `INSERT INTO weekly_subscriptions(${keys.join(",")}) VALUES(${keys.map((_, i) => `$${i + 1}`).join(",")})`,
      keys.map((key) => row[key]),
    );
  });
}

interface World {
  userId: string;
  challengeId: string;
  fundedId: string;
  evalAccount: string;
}
interface Open {
  id: string;
  account: string;
  w: World;
}

async function newWorld(): Promise<World> {
  const userId = randomUUID();
  await plantUsers(db.client, [{ id: userId }], T0);
  const fundedId = await plantFundedAccount(db.client, { userId, size: "10000.00000000" }, T0);
  const challengeId = String(
    (await q("SELECT source_challenge_id::text AS id FROM funded_accounts WHERE id=$1", [fundedId]))
      .rows[0]?.["id"],
  );
  const phaseId = randomUUID();
  await q(
    `INSERT INTO challenge_phases(id,challenge_id,phase_number,rule_snapshot,profit_target_pct,status,created_at)
     VALUES($1,$2,1,'{"version":1}'::jsonb,'8.00000000','ACTIVE',$3)`,
    [phaseId, challengeId, T0],
  );
  const evalAccount = randomUUID();
  await plantTradingAccounts(db.client, [{ id: evalAccount, userId, purpose: "CHALLENGE" }], T0);
  await q(
    `INSERT INTO challenge_phase_attempts(id,challenge_phase_id,attempt_number,trading_account_id,
       public_account_id,base_public_number,status,created_at,version)
     VALUES ($1,$2,1,$3,$4,$5,'ACTIVE',$6,0)`,
    [
      randomUUID(),
      phaseId,
      evalAccount,
      `PA-${randomUUID().slice(0, 12)}`,
      Math.floor(Math.random() * 1_000_000_000) + 1,
      T0,
    ],
  );
  return { userId, challengeId, fundedId, evalAccount };
}

/** An OPEN EVALUATION lifecycle with its first account mapped (deadline 2026-11-02T12:00Z). */
async function openLifecycle(w: World): Promise<Open> {
  const id = randomUUID();
  await insert("account_lifecycles", {
    id,
    scope: "EVALUATION",
    challenge_id: w.challengeId,
    funded_account_id: null,
    state: "PENDING_ACTIVATION",
    version: 0,
  });
  await insert("account_lifecycle_accounts", {
    trading_account_id: w.evalAccount,
    lifecycle_id: id,
    ordinal: 1,
  });
  await q(
    `UPDATE account_lifecycles SET state='OPEN', activated_at=$2::timestamptz,
       inactivity_deadline_at=$2::timestamptz + interval '240 hours', version = version + 1
      WHERE id = $1`,
    [id, ACT_PAST],
  );
  return { id, account: w.evalAccount, w };
}

let weeklyProductId: string | undefined;
async function weeklyProduct(): Promise<string> {
  if (weeklyProductId) return weeklyProductId;
  const found = (
    await q(
      "SELECT id FROM challenge_products WHERE billing_kind='WEEKLY' AND account_size=100000 AND status='ACTIVE' LIMIT 1",
    )
  ).rows[0]?.["id"];
  if (typeof found === "string") return (weeklyProductId = found);
  const id = randomUUID();
  await q(
    `INSERT INTO challenge_products(id,product_version,challenge_type,account_size,base_price,currency,
       status,billing_kind,created_at,updated_at)
     VALUES($1,1,'ONE_STEP',100000,49,'USD','ACTIVE','WEEKLY',$2,$2)`,
    [id, T0],
  );
  return (weeklyProductId = id);
}

/** Monday-aligned evaluation subscription (interim calendar CHECK). */
async function addSubscription(w: World, paidThrough: Date): Promise<string> {
  const id = randomUUID();
  const checkout = await insertChallengeCheckoutFixture(db, {
    userId: w.userId,
    challengeProductId: await weeklyProduct(),
    productSnapshot: { fixture: "liquidation-gate" },
    unitBaseAmount: "49.00000000",
    unitFinalAmount: "49.00000000",
    createdAt: T0,
  });
  await insertLegacySubscription({
    id,
    user_id: w.userId,
    initial_checkout_id: checkout,
    evaluation_challenge_id: w.challengeId,
    funded_account_id: null,
    account_size: "100000.00000000",
    weekly_fee: "49.00000000",
    unlock_fee: "147.00000000",
    renewal_anchor: new Date("2026-10-19T00:00:00.000Z"),
    paid_through: paidThrough,
    billing_state: "PAID",
    created_at: T0,
    updated_at: T0,
  });
  return id;
}
const ACTIVE_COVERAGE = new Date("2026-11-09T00:00:00.000Z");

async function addIntent(lc: Open, cause = "SUBSCRIPTION_EXPIRY"): Promise<string> {
  const id = randomUUID();
  await insert("account_liquidation_intents", {
    id,
    lifecycle_id: lc.id,
    trading_account_id: lc.account,
    cause,
    source_generation_key: `gen-${randomUUID()}`,
    required_at: new Date(T0.getTime() - MIN),
    available_at: T0,
  });
  return id;
}

type IntentState =
  "CANCELLING" | "CLOSING" | "WAITING_EXECUTABLE_MARKET" | "RETRY_REQUIRED" | "RECONCILED";
/** One guarded transition (K5.8 lease columns, G5.8 flat-account proof for RECONCILED). */
async function moveIntent(id: string, to: IntentState): Promise<void> {
  if (to === "RECONCILED") {
    await q(
      `UPDATE account_liquidation_intents i SET state='RECONCILED', version=i.version+1, lease_owner=NULL,
         lease_token=NULL, lease_until=NULL, completion_proof=p.p,
         completion_proof_sha256=encode(sha256(convert_to(p.p::text,'UTF8')),'hex')
         FROM (SELECT '{"flat":true}'::jsonb AS p) p WHERE i.id=$1::uuid`,
      [id],
    );
    return;
  }
  const leased = to === "CANCELLING" || to === "CLOSING";
  const current = String(
    (await q("SELECT state FROM account_liquidation_intents WHERE id=$1", [id])).rows[0]?.["state"],
  );
  const alreadyLeased = current === "CANCELLING" || current === "CLOSING";
  if (leased && !alreadyLeased) {
    await q(
      `UPDATE account_liquidation_intents SET state=$2, version=version+1, lease_owner='worker-1',
         lease_token=$3::uuid, lease_until=$4::timestamptz WHERE id=$1`,
      [id, to, randomUUID(), new Date(T0.getTime() + 5 * MIN)],
    );
  } else if (leased) {
    await q("UPDATE account_liquidation_intents SET state=$2, version=version+1 WHERE id=$1", [
      id,
      to,
    ]);
  } else {
    await q(
      `UPDATE account_liquidation_intents SET state=$2, version=version+1, lease_owner=NULL,
         lease_token=NULL, lease_until=NULL WHERE id=$1`,
      [id, to],
    );
  }
}

const PATH: Record<string, IntentState[]> = {
  REQUIRED: [],
  CANCELLING: ["CANCELLING"],
  CLOSING: ["CANCELLING", "CLOSING"],
  WAITING_EXECUTABLE_MARKET: ["CANCELLING", "WAITING_EXECUTABLE_MARKET"],
  RETRY_REQUIRED: ["CANCELLING", "RETRY_REQUIRED"],
};

const gate = (account: string, command: LifecycleCommand) =>
  inTx((tx) => gateLifecycleForCommand(tx, account, command));

beforeAll(async () => {
  db = await createIsolatedTestDatabase({
    authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
    migrationsFolder,
  });
}, 60_000);
afterAll(async () => {
  await db?.close();
});
beforeEach(async () => {
  await setDatabaseRiskClock(db, T0);
});

describe("account lifecycle liquidation entry gate (Phase 4)", () => {
  it.each(Object.keys(PATH))(
    "LG-1 ENTRY is BLOCKED/LIQUIDATION_REQUIRED with an unreconciled intent in %s, even with active coverage",
    async (state) => {
      const w = await newWorld();
      const lc = await openLifecycle(w);
      await addSubscription(w, ACTIVE_COVERAGE);
      expect(await gate(lc.account, "ENTRY")).toMatchObject({ kind: "CLEAR" });
      const intent = await addIntent(lc);
      for (const step of PATH[state] ?? []) await moveIntent(intent, step);
      expect(await gate(lc.account, "ENTRY")).toMatchObject({
        kind: "BLOCKED",
        code: "ACCOUNT_NOT_ACTIVE",
        reason: "LIQUIDATION_REQUIRED",
        committed: false,
      });
    },
  );

  it("LG-1 an intent of another account does not block this account", async () => {
    const w = await newWorld();
    const lc = await openLifecycle(w);
    const other = await openLifecycle(await newWorld());
    await addIntent(other);
    expect(await gate(lc.account, "ENTRY")).toMatchObject({ kind: "CLEAR" });
    expect(await gate(other.account, "ENTRY")).toMatchObject({
      kind: "BLOCKED",
      reason: "LIQUIDATION_REQUIRED",
    });
  });

  it("LG-2 after RECONCILED, with active coverage, ENTRY is CLEAR again", async () => {
    const w = await newWorld();
    const lc = await openLifecycle(w);
    await addSubscription(w, ACTIVE_COVERAGE);
    const intent = await addIntent(lc);
    for (const step of PATH["CLOSING"] ?? []) await moveIntent(intent, step);
    expect(await gate(lc.account, "ENTRY")).toMatchObject({ reason: "LIQUIDATION_REQUIRED" });
    await moveIntent(intent, "RECONCILED");
    expect(
      (await q("SELECT state FROM account_liquidation_intents WHERE id=$1", [intent])).rows[0],
    ).toEqual({ state: "RECONCILED" });
    expect(await gate(lc.account, "ENTRY")).toMatchObject({ kind: "CLEAR" });
  });

  it("LG-3 RENEWAL, CLOSE, ACTIVATION and ADMIN_LOCK are unaffected; ADMIN_UNLOCK and PROCEED still honour only holds", async () => {
    const w = await newWorld();
    const lc = await openLifecycle(w);
    await addSubscription(w, ACTIVE_COVERAGE);
    const intent = await addIntent(lc);
    for (const step of PATH["CLOSING"] ?? []) await moveIntent(intent, step);
    for (const command of ["RENEWAL", "CLOSE", "ACTIVATION", "ADMIN_LOCK"] as const)
      expect(await gate(lc.account, command), command).toMatchObject({ kind: "CLEAR" });
    // No hold: unlock and proceed are not blocked by the duty.
    for (const command of ["ADMIN_UNLOCK", "PROCEED"] as const)
      expect(await gate(lc.account, command), command).toMatchObject({ kind: "CLEAR" });
    await insert("account_lifecycle_holds", {
      id: randomUUID(),
      lifecycle_id: lc.id,
      reason: "SUBSCRIPTION_EXPIRY",
      source_operation_key: `key-${randomUUID()}`,
    });
    for (const command of ["ADMIN_UNLOCK", "PROCEED"] as const)
      expect(await gate(lc.account, command), command).toMatchObject({
        kind: "BLOCKED",
        reason: "ACTIVE_HOLD",
      });
  });

  it("LG-4 renewal during liquidation leaves the intent untouched and ENTRY blocked", async () => {
    const w = await newWorld();
    const lc = await openLifecycle(w);
    const subscription = await addSubscription(w, new Date("2026-10-26T00:00:00.000Z"));
    // Expired coverage materializes the SUBSCRIPTION_EXPIRY hold and intent at the first gate call.
    expect(await gate(lc.account, "ENTRY")).toMatchObject({ reason: "EXPIRED", committed: true });
    const intentId = String(
      must(
        (await q("SELECT id FROM account_liquidation_intents WHERE lifecycle_id=$1", [lc.id]))
          .rows[0],
      )["id"],
    );
    for (const step of PATH["CLOSING"] ?? []) await moveIntent(intentId, step);
    const snapshot = async () =>
      (
        await q("SELECT row_to_json(i)::text AS j FROM account_liquidation_intents i WHERE id=$1", [
          intentId,
        ])
      ).rows[0]?.["j"];
    const before = await snapshot();

    await inTx(async (tx) => {
      const locked = must(
        await lockLifecycleAuthority(
          tx,
          { by: "lifecycle", lifecycleId: lc.id },
          { subscription: true },
        ),
      );
      expect(locked.lifecycle.id).toBe(lc.id);
      await tx.query("UPDATE weekly_subscriptions SET paid_through = $2 WHERE id = $1", [
        subscription,
        ACTIVE_COVERAGE,
      ]);
    });

    expect(await snapshot()).toBe(before);
    expect(await gate(lc.account, "ENTRY")).toMatchObject({
      kind: "BLOCKED",
      code: "ACCOUNT_NOT_ACTIVE",
      reason: "LIQUIDATION_REQUIRED",
    });
    expect(await snapshot()).toBe(before);
  });

  it("LG-5 commit-before-refusal is unchanged: a due deadline still terminalizes and commits", async () => {
    const w = await newWorld();
    const lc = await openLifecycle(w);
    await addIntent(lc);
    await setDatabaseRiskClock(db, new Date("2026-11-02T12:00:00.000Z"));
    expect(await gate(lc.account, "ENTRY")).toMatchObject({
      kind: "BLOCKED",
      code: "ACCOUNT_NOT_ACTIVE",
      reason: "TERMINAL_COMMITTED",
      committed: true,
    });
    expect((await q("SELECT state FROM account_lifecycles WHERE id=$1", [lc.id])).rows[0]).toEqual({
      state: "PERMANENTLY_CLOSED",
    });
    expect(await gate(lc.account, "ENTRY")).toMatchObject({ reason: "ALREADY_TERMINAL" });
  });

  it("LG-6 the gate read is served by the partial open-account index", async () => {
    const w = await newWorld();
    const lc = await openLifecycle(w);
    await addIntent(lc);
    const plan = await inTx(async (tx) => {
      await tx.query("SET LOCAL enable_seqscan = off", []);
      const result = await tx.query<{ "QUERY PLAN": unknown }>(
        "EXPLAIN (FORMAT JSON) SELECT 1 FROM account_liquidation_intents WHERE trading_account_id=$1 AND state<>'RECONCILED' LIMIT 1",
        [lc.account],
      );
      return JSON.stringify(result.rows[0]?.["QUERY PLAN"]);
    });
    expect(plan).toContain("account_liquidation_intents_open_account_idx");
  });
});
