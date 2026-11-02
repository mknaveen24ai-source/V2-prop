import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  plantFundedAccount,
  plantTradingAccounts,
  plantUsers,
  queryBalanceFixture,
  setDatabaseRiskClock,
  type IsolatedTestDatabase,
} from "./test-utils/index.js";
import { withTransaction } from "./transactions/index.js";

/**
 * PV-ROLLING-MODEL-002 Phase 2, design 8.2 file 3: tables 1 to 4 of migration 0061 (lifecycles,
 * lifecycle/account mapping, lifecycle holds, activity events), written from design sections 3
 * (K-rules) and 4 (G-rules) only. Every K-ID and G-ID of those tables starts the title of at least
 * one case, except G5.6 and G5.7 (payout evidence, owned by the payout guards file).
 *
 * Conventions (design 8.1): the database clock is fixed with setDatabaseRiskClock and only moves
 * explicitly; K-rules assert { code, constraint }; G-rules assert code 23514 and the leading
 * `TAG:` only. Every case builds its own rows with random ids, so no case depends on another and
 * no table reset is needed. Because BEFORE triggers run before CHECK constraints, a CHECK that a
 * guard pre-empts is exercised with `unguarded(table, ...)`, which disables the user triggers of
 * one table on this disposable database for the duration of one statement block.
 *
 * Limitation: the booking of qualification holds needs an evaluation_qualifications row (G4.6).
 * That positive path runs inside a transaction that is rolled back, because a qualification must
 * commit together with its first status row (file 5 covers that rule).
 */

const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));
const T0 = new Date("2026-11-02T00:00:00.000Z");
const HOUR = 3_600_000;
const at = (hours: number): Date => new Date(T0.getTime() + hours * HOUR);
const LONG_AGO = new Date("2020-01-01T00:00:00.000Z");

let db: IsolatedTestDatabase;
type Row = Record<string, unknown>;
const q = (text: string, params: readonly unknown[] = []) => db.client.query<Row>(text, params);
const ms = (value: unknown): number => (value as Date).getTime();

const expectTag = (promise: Promise<unknown>, tag: string) =>
  expect(promise).rejects.toMatchObject({
    code: "23514",
    message: expect.stringMatching(new RegExp(`^${tag}:`)) as string,
  });
const expectCode = (promise: Promise<unknown>, code: string, constraint?: string) =>
  expect(promise).rejects.toMatchObject(constraint === undefined ? { code } : { code, constraint });

async function insert(table: string, row: Row): Promise<void> {
  const keys = Object.keys(row);
  await q(
    `INSERT INTO ${table}(${keys.join(",")}) VALUES(${keys.map((_, i) => `$${i + 1}`).join(",")})`,
    keys.map((key) => row[key]),
  );
}

/** Disposable-database fixture: user triggers of one table are off while `run` executes. */
async function unguarded<T>(table: string, run: () => Promise<T>): Promise<T> {
  await q(`ALTER TABLE ${table} DISABLE TRIGGER USER`);
  try {
    return await run();
  } finally {
    await q(`ALTER TABLE ${table} ENABLE TRIGGER USER`);
  }
}

interface World {
  userId: string;
  challengeId: string;
  fundedId: string;
  phaseId: string;
  evalAccount: string;
  fundedAccount: string;
}

async function addAccount(userId: string, purpose: "CHALLENGE" | "FUNDED" | "COMPETITION") {
  const id = randomUUID();
  await plantTradingAccounts(db.client, [{ id, userId, purpose }], T0);
  return id;
}

async function addAttempt(phaseId: string, accountId: string, attemptNumber: number) {
  await q(
    `INSERT INTO challenge_phase_attempts(id,challenge_phase_id,attempt_number,trading_account_id,
       public_account_id,base_public_number,status,created_at,version)
     VALUES($1,$2,$3,$4,$5,$6,'ACTIVE',$7,0)`,
    [
      randomUUID(),
      phaseId,
      attemptNumber,
      accountId,
      `PA-${randomUUID().slice(0, 12)}`,
      Math.floor(Math.random() * 1_000_000_000) + 1,
      T0,
    ],
  );
}

async function addInstance(fundedId: string, accountId: string, instanceNumber: number) {
  await q(
    `INSERT INTO funded_account_instances(id,funded_account_id,trading_account_id,instance_number,
       status,started_at) VALUES($1,$2,$3,$4,'ACTIVE',$5)`,
    [randomUUID(), fundedId, accountId, instanceNumber, T0],
  );
}

/** A user with a challenge journey (phase 1, attempt 1) and a funded account (instance 1). */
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
  const evalAccount = await addAccount(userId, "CHALLENGE");
  const fundedAccount = await addAccount(userId, "FUNDED");
  await addAttempt(phaseId, evalAccount, 1);
  await addInstance(fundedId, fundedAccount, 1);
  return { userId, challengeId, fundedId, phaseId, evalAccount, fundedAccount };
}

type Scope = "EVALUATION" | "FUNDED";

async function newLifecycle(scope: Scope, w: World): Promise<string> {
  const id = randomUUID();
  await insert("account_lifecycles", {
    id,
    scope,
    challenge_id: scope === "EVALUATION" ? w.challengeId : null,
    funded_account_id: scope === "FUNDED" ? w.fundedId : null,
    state: "PENDING_ACTIVATION",
    version: 0,
  });
  return id;
}

const mapAccount = (lifecycleId: string, accountId: string, ordinal: number) =>
  insert("account_lifecycle_accounts", {
    trading_account_id: accountId,
    lifecycle_id: lifecycleId,
    ordinal,
  });

/** Updates one lifecycle and advances its version by one. */
const updateLifecycle = (id: string, set: string, params: readonly unknown[] = []) =>
  q(`UPDATE account_lifecycles SET ${set}, version = version + 1 WHERE id = $1`, [id, ...params]);

const activate = (id: string, activatedAt: Date | string) =>
  updateLifecycle(
    id,
    `state='OPEN', activated_at=$2::timestamptz,
     inactivity_deadline_at=$2::timestamptz + interval '240 hours'`,
    [activatedAt],
  );

interface Open {
  id: string;
  account: string;
  w: World;
}

async function openLifecycle(
  scope: Scope,
  w: World,
  activatedAt: Date | string = T0,
): Promise<Open> {
  const id = await newLifecycle(scope, w);
  const account = scope === "EVALUATION" ? w.evalAccount : w.fundedAccount;
  await mapAccount(id, account, 1);
  await activate(id, activatedAt);
  return { id, account, w };
}

const lifecycleRow = async (id: string): Promise<Row> =>
  (await q("SELECT * FROM account_lifecycles WHERE id=$1", [id])).rows[0] as Row;

const complete = (id: string) => updateLifecycle(id, "state='COMPLETED', completed_at=$2", [T0]);
const closeLifecycle = (id: string, reasons: string[], effective: Date) =>
  updateLifecycle(
    id,
    "state='PERMANENTLY_CLOSED', terminal_effective_at=$2, terminal_reasons=$3, terminal_recorded_at=$4",
    [effective, reasons, LONG_AGO],
  );

async function execution(accountId: string, type = "OPEN", closeReason: string | null = null) {
  const id = randomUUID();
  await q(
    `INSERT INTO trade_executions(id,trading_account_id,execution_type,close_reason,symbol,side,volume,
       execution_price,executed_at,created_at) VALUES($1,$2,$3,$4,'EURUSD','BUY',1,1.1,$5,$5)`,
    [id, accountId, type, closeReason, T0],
  );
  return id;
}

async function order(accountId: string, orderType = "MARKET", status = "ACCEPTED") {
  const id = randomUUID();
  await q(
    `INSERT INTO orders(id,trading_account_id,client_command_id,order_type,side,symbol,requested_volume,
       requested_price,status,created_at,version)
     VALUES($1::uuid,$2,$1::text,$3,'BUY','EURUSD',1,$4,$5,$6,0)`,
    [id, accountId, orderType, orderType === "MARKET" ? null : 1.2, status, T0],
  );
  return id;
}

/** Inserts an activity event on the guarded path; `over` replaces any column. */
async function addEvent(lc: Open, over: Row = {}): Promise<string> {
  const id = randomUUID();
  const sourceId = "source_id" in over ? over["source_id"] : await execution(lc.account);
  await insert("account_activity_events", {
    id,
    lifecycle_id: lc.id,
    trading_account_id: lc.account,
    source_type: "TRADE_EXECUTION",
    source_id: sourceId,
    event_kind: "TRADE_OPENED",
    actor_class: "TRADER",
    reason_code: "OPEN",
    source_version: 0,
    ...over,
  });
  return id;
}

/** Moves the clock, records one activity event and returns its id. */
async function activityAt(lc: Open, when: Date): Promise<string> {
  // Account writes are fenced to the account day, so the source row is written before the move.
  const source = await execution(lc.account);
  await setDatabaseRiskClock(db, when);
  return addEvent(lc, { source_id: source });
}

const applyActivity = (lifecycleId: string, eventId: string) =>
  q(
    `UPDATE account_lifecycles l SET last_qualifying_activity_event_id = e.id,
       last_qualifying_activity_at = e.effective_at,
       inactivity_deadline_at = e.effective_at + interval '240 hours', version = l.version + 1
     FROM account_activity_events e WHERE e.id = $2 AND l.id = $1`,
    [lifecycleId, eventId],
  );

const holdRow = (lifecycleId: string, over: Row = {}): Row => ({
  id: randomUUID(),
  lifecycle_id: lifecycleId,
  reason: "SUBSCRIPTION_EXPIRY",
  source_operation_key: `key-${randomUUID()}`,
  ...over,
});
const addHold = (lifecycleId: string, over: Row = {}) => {
  const row = holdRow(lifecycleId, over);
  return insert("account_lifecycle_holds", row).then(() => row);
};

/** REQUIRED to CANCELLING to RECONCILED without exposure (the duty a SYSTEM release waits for). */
async function reconcileIntent(lc: Open, cause: string, key: string): Promise<string> {
  const id = randomUUID();
  await insert("account_liquidation_intents", {
    id,
    lifecycle_id: lc.id,
    trading_account_id: lc.account,
    cause,
    source_generation_key: key,
    required_at: T0,
    available_at: T0,
  });
  await q(
    `UPDATE account_liquidation_intents SET state='CANCELLING', lease_owner='u3a',
       lease_token=gen_random_uuid(), lease_until=$2::timestamptz + interval '1 hour',
       version = version + 1 WHERE id=$1`,
    [id, T0],
  );
  await q(
    `UPDATE account_liquidation_intents SET state='RECONCILED', lease_owner=NULL, lease_token=NULL,
       lease_until=NULL, completion_proof=s.p,
       completion_proof_sha256=encode(sha256(convert_to(s.p::text,'UTF8')),'hex'),
       version = version + 1
     FROM (SELECT '{"flat":true}'::jsonb AS p) s WHERE account_liquidation_intents.id=$1`,
    [id],
  );
  return id;
}

const releaseSystem = (holdId: string, extraSet = "") =>
  q(
    `UPDATE account_lifecycle_holds SET status='RELEASED', released_at=$2, release_actor_type='SYSTEM',
       release_operation_id=gen_random_uuid(), version = version + 1 ${extraSet} WHERE id=$1`,
    [holdId, LONG_AGO],
  );

beforeAll(async () => {
  db = await createIsolatedTestDatabase({
    authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
    migrationsFolder,
  });
}, 60_000);
afterAll(async () => {
  if (db) {
    await db.close();
    await db.destroy();
  }
});
beforeEach(async () => {
  await setDatabaseRiskClock(db, T0);
});

describe("table 1 account_lifecycles: K-rules", () => {
  const baseRow = (w: World, over: Row = {}): Row => ({
    id: randomUUID(),
    scope: "EVALUATION",
    challenge_id: w.challengeId,
    state: "PENDING_ACTIVATION",
    version: 0,
    ...over,
  });
  const openRow = (w: World, over: Row = {}): Row =>
    baseRow(w, {
      state: "OPEN",
      activated_at: T0,
      inactivity_deadline_at: at(240),
      created_at: T0,
      updated_at: T0,
      ...over,
    });
  const lifecycles = (row: Row) =>
    unguarded("account_lifecycles", () => insert("account_lifecycles", row));

  it("K1.1 one lifecycle per challenge", async () => {
    const w = await newWorld();
    await insert("account_lifecycles", baseRow(w));
    await expectCode(
      insert("account_lifecycles", baseRow(w)),
      "23505",
      "account_lifecycles_challenge_unique",
    );
  });

  it("K1.2 one lifecycle per funded account", async () => {
    const w = await newWorld();
    const row = baseRow(w, { scope: "FUNDED", challenge_id: null, funded_account_id: w.fundedId });
    await insert("account_lifecycles", row);
    await expectCode(
      insert("account_lifecycles", { ...row, id: randomUUID() }),
      "23505",
      "account_lifecycles_funded_account_unique",
    );
  });

  it("K1.3 scope is EVALUATION or FUNDED", async () => {
    const w = await newWorld();
    await expectCode(
      lifecycles(baseRow(w, { scope: "TRIAL" })),
      "23514",
      "account_lifecycles_scope_check",
    );
  });

  it("K1.4 the target must match the scope exclusively", async () => {
    const w = await newWorld();
    const cases: Row[] = [
      { challenge_id: w.challengeId, funded_account_id: w.fundedId },
      { challenge_id: null, funded_account_id: null },
      { scope: "FUNDED", challenge_id: w.challengeId, funded_account_id: null },
      { scope: "EVALUATION", challenge_id: null, funded_account_id: w.fundedId },
    ];
    for (const over of cases) {
      await expectCode(lifecycles(baseRow(w, over)), "23514", "account_lifecycles_target_check");
    }
  });

  it("K1.5 state is one of the four lifecycle states", async () => {
    const w = await newWorld();
    await expectCode(
      lifecycles(openRow(w, { state: "SUSPENDED" })),
      "23514",
      "account_lifecycles_state_check",
    );
  });

  it("K1.6 deadline is exactly activation (or latest activity) plus 240 hours", async () => {
    const w = await newWorld();
    const w2 = await newWorld();
    const lc = async (w1: World) => {
      const id = await newLifecycle("EVALUATION", w1);
      await mapAccount(id, w1.evalAccount, 1);
      return id;
    };
    const accepted = await lc(w);
    await activate(accepted, T0);
    expect(ms((await lifecycleRow(accepted))["inactivity_deadline_at"])).toBe(ms(at(240)));
    for (const offset of ["239 hours 59 minutes 59.999999 seconds", "240 hours 0.000001 seconds"]) {
      const refused = await lc(await newWorld());
      await expectCode(
        updateLifecycle(
          refused,
          `state='OPEN', activated_at=$2::timestamptz,
           inactivity_deadline_at=$2::timestamptz + interval '${offset}'`,
          [T0],
        ),
        "23514",
        "account_lifecycles_deadline_check",
      );
    }
    for (const over of [
      { inactivity_deadline_at: at(239) },
      { inactivity_deadline_at: at(241) },
      { inactivity_deadline_at: null },
      { activated_at: null },
    ]) {
      await expectCode(
        lifecycles(openRow(await newWorld(), over)),
        "23514",
        "account_lifecycles_deadline_check",
      );
    }
    await expectCode(
      lifecycles(baseRow(w2, { activated_at: T0 })),
      "23514",
      "account_lifecycles_deadline_check",
    );
    // With a recorded activity the deadline follows the activity instant, not the activation.
    await expectCode(
      lifecycles(
        openRow(await newWorld(), {
          last_qualifying_activity_at: at(10),
          last_qualifying_activity_event_id: randomUUID(),
          inactivity_deadline_at: at(240),
        }),
      ),
      "23514",
      "account_lifecycles_deadline_check",
    );
  });

  it("K1.7 activity instant and event id are both set or both null, and after activation", async () => {
    const bad: Row[] = [
      { last_qualifying_activity_at: at(10), last_qualifying_activity_event_id: null },
      { last_qualifying_activity_at: null, last_qualifying_activity_event_id: randomUUID() },
      { last_qualifying_activity_at: T0, last_qualifying_activity_event_id: randomUUID() },
    ];
    for (const over of bad) {
      await expectCode(
        lifecycles(openRow(await newWorld(), over)),
        "23514",
        "account_lifecycles_activity_check",
      );
    }
  });

  it("K1.8 completed_at is set only on a COMPLETED evaluation lifecycle", async () => {
    const bad: Row[] = [
      { state: "COMPLETED", completed_at: null },
      { state: "COMPLETED", completed_at: at(-1) },
      { state: "OPEN", completed_at: at(1) },
      { state: "COMPLETED", scope: "FUNDED", completed_at: at(1) },
    ];
    for (const over of bad) {
      const w = await newWorld();
      const scoped =
        over["scope"] === "FUNDED" ? { challenge_id: null, funded_account_id: w.fundedId } : {};
      await expectCode(
        lifecycles(openRow(w, { ...scoped, ...over })),
        "23514",
        "account_lifecycles_completed_check",
      );
    }
    const ok = await newWorld();
    await lifecycles(openRow(ok, { state: "COMPLETED", completed_at: at(1) }));
  });

  it("K1.9 terminal markers are set exactly when PERMANENTLY_CLOSED and ordered", async () => {
    const closed: Row = {
      state: "PERMANENTLY_CLOSED",
      terminal_effective_at: at(1),
      terminal_recorded_at: at(2),
      terminal_reasons: ["RISK_BREACH"],
    };
    const bad: Row[] = [
      { ...closed, terminal_effective_at: null },
      { ...closed, terminal_recorded_at: null },
      { ...closed, terminal_reasons: null },
      { ...closed, terminal_effective_at: at(-1) },
      { ...closed, terminal_effective_at: at(3) },
      { state: "OPEN", terminal_reasons: ["RISK_BREACH"] },
      { state: "OPEN", terminal_effective_at: at(1) },
    ];
    for (const over of bad) {
      await expectCode(
        lifecycles(openRow(await newWorld(), over)),
        "23514",
        "account_lifecycles_terminal_check",
      );
    }
    await lifecycles(openRow(await newWorld(), closed));
  });

  it("K1.10 terminal reasons hold one to three known values", async () => {
    const closed: Row = {
      state: "PERMANENTLY_CLOSED",
      terminal_effective_at: at(1),
      terminal_recorded_at: at(2),
    };
    for (const reasons of [
      [],
      ["BOGUS"],
      ["INACTIVITY", "UNPAID_EXPIRY", "RISK_BREACH", "INACTIVITY"],
      [null],
    ]) {
      await expectCode(
        lifecycles(openRow(await newWorld(), { ...closed, terminal_reasons: reasons })),
        "23514",
        "account_lifecycles_terminal_reasons_check",
      );
    }
    await lifecycles(
      openRow(await newWorld(), {
        ...closed,
        terminal_reasons: ["INACTIVITY", "RISK_BREACH", "UNPAID_EXPIRY"],
      }),
    );
  });

  it("K1.11 version is not negative", async () => {
    const w = await newWorld();
    await expectCode(
      lifecycles(baseRow(w, { version: -1 })),
      "23514",
      "account_lifecycles_version_check",
    );
  });

  it("K1.12 challenge_id references challenges", async () => {
    const w = await newWorld();
    await expectCode(
      insert("account_lifecycles", baseRow(w, { challenge_id: randomUUID() })),
      "23503",
      "account_lifecycles_challenge_id_fk",
    );
  });

  it("K1.13 funded_account_id references funded_accounts", async () => {
    const w = await newWorld();
    await expectCode(
      insert(
        "account_lifecycles",
        baseRow(w, { scope: "FUNDED", challenge_id: null, funded_account_id: randomUUID() }),
      ),
      "23503",
      "account_lifecycles_funded_account_id_fk",
    );
  });

  it("K1.14 the last activity event id references account_activity_events", async () => {
    const w = await newWorld();
    await expectCode(
      lifecycles(
        openRow(w, {
          last_qualifying_activity_at: at(10),
          last_qualifying_activity_event_id: randomUUID(),
          inactivity_deadline_at: at(250),
        }),
      ),
      "23503",
      "account_lifecycles_last_activity_event_id_fk",
    );
  });
});

describe("table 1 account_lifecycles: G1 and G2 guards", () => {
  it("G1.1 inserts PENDING_ACTIVATION at version 0 with database-owned timestamps", async () => {
    const w = await newWorld();
    const id = randomUUID();
    await insert("account_lifecycles", {
      id,
      scope: "EVALUATION",
      challenge_id: w.challengeId,
      state: "PENDING_ACTIVATION",
      version: 0,
      created_at: LONG_AGO,
      updated_at: LONG_AGO,
    });
    const row = await lifecycleRow(id);
    expect(ms(row["created_at"])).toBe(T0.getTime());
    expect(ms(row["updated_at"])).toBe(T0.getTime());
  });

  it("G1.2 refuses any other state or a non-zero version", async () => {
    const w = await newWorld();
    for (const over of [
      { state: "OPEN" },
      { state: "COMPLETED" },
      { state: "PENDING_ACTIVATION", version: 1 },
    ]) {
      await expectTag(
        insert("account_lifecycles", {
          id: randomUUID(),
          scope: "EVALUATION",
          challenge_id: w.challengeId,
          state: "PENDING_ACTIVATION",
          version: 0,
          ...(over as Row),
        }),
        "ACCOUNT_LIFECYCLE_INSERT",
      );
    }
  });

  it("G2.1 refuses DELETE", async () => {
    const id = await newLifecycle("EVALUATION", await newWorld());
    await expectTag(
      q("DELETE FROM account_lifecycles WHERE id=$1", [id]),
      "ACCOUNT_LIFECYCLE_IMMUTABLE",
    );
  });

  it("G2.2 refuses changes to identity columns", async () => {
    const w = await newWorld();
    const id = await newLifecycle("EVALUATION", w);
    for (const set of [
      "id = gen_random_uuid()",
      "scope = 'FUNDED'",
      "challenge_id = NULL",
      `funded_account_id = '${w.fundedId}'`,
      `created_at = '${LONG_AGO.toISOString()}'`,
    ]) {
      await expectTag(updateLifecycle(id, set), "ACCOUNT_LIFECYCLE_IMMUTABLE");
    }
  });

  it("G2.3 a COMPLETED lifecycle is frozen, including a move back to OPEN", async () => {
    const lc = await openLifecycle("EVALUATION", await newWorld());
    await complete(lc.id);
    await expectTag(
      updateLifecycle(lc.id, "completed_at = completed_at"),
      "ACCOUNT_LIFECYCLE_FINAL",
    );
    await expectTag(
      updateLifecycle(lc.id, "state = 'OPEN', completed_at = NULL"),
      "ACCOUNT_LIFECYCLE_FINAL",
    );
  });

  it("G2.4 a PERMANENTLY_CLOSED lifecycle is frozen, including reasons and a move to OPEN", async () => {
    const lc = await openLifecycle("FUNDED", await newWorld());
    await closeLifecycle(lc.id, ["RISK_BREACH"], T0);
    for (const set of [
      "terminal_reasons = ARRAY['INACTIVITY']::text[]",
      "terminal_effective_at = terminal_effective_at",
      "state = 'OPEN', terminal_effective_at = NULL, terminal_recorded_at = NULL, terminal_reasons = NULL",
      "state = 'PENDING_ACTIVATION', activated_at = NULL, inactivity_deadline_at = NULL",
    ]) {
      await expectTag(updateLifecycle(lc.id, set), "ACCOUNT_LIFECYCLE_FINAL");
    }
    await expectTag(
      q("DELETE FROM account_lifecycles WHERE id=$1", [lc.id]),
      "ACCOUNT_LIFECYCLE_IMMUTABLE",
    );
  });

  it("G2.5 the version must advance by exactly one", async () => {
    const id = await newLifecycle("EVALUATION", await newWorld());
    for (const bump of ["version + 2", "version", "version - 1"]) {
      await expectTag(
        q(`UPDATE account_lifecycles SET version = ${bump} WHERE id=$1`, [id]),
        "ACCOUNT_LIFECYCLE_VERSION",
      );
    }
  });

  it("G2.6 only PENDING to OPEN and OPEN to OPEN, COMPLETED or PERMANENTLY_CLOSED are legal moves", async () => {
    const pending = await newLifecycle("EVALUATION", await newWorld());
    await expectTag(
      updateLifecycle(pending, "state = 'COMPLETED'"),
      "ACCOUNT_LIFECYCLE_TRANSITION",
    );
    await expectTag(
      updateLifecycle(pending, "state = 'PERMANENTLY_CLOSED'"),
      "ACCOUNT_LIFECYCLE_TRANSITION",
    );
    const open = await openLifecycle("EVALUATION", await newWorld());
    await expectTag(
      updateLifecycle(open.id, "state = 'PENDING_ACTIVATION'"),
      "ACCOUNT_LIFECYCLE_TRANSITION",
    );
  });

  it("G2.7 the activation instant is write-once", async () => {
    const lc = await openLifecycle("EVALUATION", await newWorld());
    await expectTag(
      updateLifecycle(
        lc.id,
        "activated_at = $2, inactivity_deadline_at = $2::timestamptz + interval '240 hours'",
        [at(1)],
      ),
      "ACCOUNT_LIFECYCLE_IMMUTABLE",
    );
  });

  it("G2.8 activity facts move only in an OPEN to OPEN update", async () => {
    const w = await newWorld();
    const pending = await newLifecycle("EVALUATION", w);
    await expectTag(
      updateLifecycle(pending, "last_qualifying_activity_at = $2", [at(1)]),
      "ACCOUNT_LIFECYCLE_ACTIVITY",
    );
    const lc = await openLifecycle("FUNDED", w);
    await expectTag(
      updateLifecycle(
        lc.id,
        "state='COMPLETED', completed_at=$2, last_qualifying_activity_event_id=gen_random_uuid()",
        [T0],
      ),
      "ACCOUNT_LIFECYCLE_ACTIVITY",
    );
  });

  it("G2.9 activation needs an activation instant that is not in the future", async () => {
    const w = await newWorld();
    const id = await newLifecycle("EVALUATION", w);
    await mapAccount(id, w.evalAccount, 1);
    await expectTag(updateLifecycle(id, "state='OPEN'"), "ACCOUNT_LIFECYCLE_ACTIVATION");
    await expectTag(activate(id, at(1)), "ACCOUNT_LIFECYCLE_ACTIVATION");
  });

  it("G2.10 activation needs a mapped trading account", async () => {
    const id = await newLifecycle("EVALUATION", await newWorld());
    await expectTag(activate(id, T0), "ACCOUNT_LIFECYCLE_ACTIVATION");
  });

  it("G2.11 activation with a mapping and a past instant sets the 240 hour deadline", async () => {
    const w = await newWorld();
    const id = await newLifecycle("EVALUATION", w);
    await mapAccount(id, w.evalAccount, 1);
    await activate(id, at(-5));
    const row = await lifecycleRow(id);
    expect(row["state"]).toBe("OPEN");
    expect(ms(row["inactivity_deadline_at"])).toBe(ms(at(235)));
  });

  it("G2.12 activity must name an existing event of this lifecycle at its exact instant", async () => {
    const w = await newWorld();
    const lc = await openLifecycle("EVALUATION", w);
    const other = await openLifecycle("FUNDED", w);
    await setDatabaseRiskClock(db, at(10));
    const foreign = await addEvent(other);
    const own = await addEvent(lc);
    const set = `last_qualifying_activity_event_id=$2, last_qualifying_activity_at=$3,
       inactivity_deadline_at=$3::timestamptz + interval '240 hours'`;
    await expectTag(
      updateLifecycle(lc.id, set, [randomUUID(), at(10)]),
      "ACCOUNT_LIFECYCLE_ACTIVITY",
    );
    await expectTag(updateLifecycle(lc.id, set, [foreign, at(10)]), "ACCOUNT_LIFECYCLE_ACTIVITY");
    await expectTag(updateLifecycle(lc.id, set, [own, at(11)]), "ACCOUNT_LIFECYCLE_ACTIVITY");
  });

  it("G2.13 an event not later than the recorded activity is a regression", async () => {
    const lc = await openLifecycle("EVALUATION", await newWorld());
    const fresh = await openLifecycle("FUNDED", await newWorld());
    const atActivation = await addEvent(fresh);
    await expectTag(applyActivity(fresh.id, atActivation), "ACCOUNT_LIFECYCLE_ACTIVITY_REGRESSION");
    const e1 = await activityAt(lc, at(10));
    await applyActivity(lc.id, e1);
    const e2 = await activityAt(lc, at(20));
    await applyActivity(lc.id, e2);
    await expectTag(applyActivity(lc.id, e1), "ACCOUNT_LIFECYCLE_ACTIVITY_REGRESSION");
    const older = await activityAt(lc, at(5));
    await expectTag(applyActivity(lc.id, older), "ACCOUNT_LIFECYCLE_ACTIVITY_REGRESSION");
  });

  it("G2.14 an event at or after the old deadline cannot move it (defence in depth)", async () => {
    const lc = await openLifecycle("EVALUATION", await newWorld());
    // The insert guard (G6.6) cannot admit such an event, so it is planted with the guard off.
    for (const when of [at(240), at(241)]) {
      await q(
        "ALTER TABLE account_activity_events DISABLE TRIGGER account_activity_events_insert_guard",
      );
      let id: string;
      try {
        id = await addEvent(lc, { effective_at: when });
      } finally {
        await q(
          "ALTER TABLE account_activity_events ENABLE TRIGGER account_activity_events_insert_guard",
        );
      }
      await expectTag(applyActivity(lc.id, id), "ACCOUNT_LIFECYCLE_ACTIVITY_LATE");
    }
  });

  it("G2.15 naming an event while a later one exists is stale", async () => {
    const lc = await openLifecycle("EVALUATION", await newWorld());
    const e1 = await activityAt(lc, at(10));
    await activityAt(lc, at(20));
    await expectTag(applyActivity(lc.id, e1), "ACCOUNT_LIFECYCLE_ACTIVITY_STALE");
  });

  it("G2.16 valid activity moves the deadline forward to event + 240 hours", async () => {
    const lc = await openLifecycle("EVALUATION", await newWorld());
    const edge = await openLifecycle("FUNDED", await newWorld(), "2026-10-23T00:00:00.000001Z");
    const edgeSource = await execution(edge.account);
    const e1 = await activityAt(lc, at(10));
    await applyActivity(lc.id, e1);
    expect(ms((await lifecycleRow(lc.id))["inactivity_deadline_at"])).toBe(ms(at(250)));
    const e2 = await activityAt(lc, at(20));
    await applyActivity(lc.id, e2);
    const row = await lifecycleRow(lc.id);
    expect(ms(row["inactivity_deadline_at"])).toBe(ms(at(260)));
    expect(row["last_qualifying_activity_event_id"]).toBe(e2);
    // An event one microsecond before the deadline is still accepted and still moves it.
    await setDatabaseRiskClock(db, T0);
    const edgeEvent = await addEvent(edge, { source_id: edgeSource });
    await applyActivity(edge.id, edgeEvent);
    expect(ms((await lifecycleRow(edge.id))["inactivity_deadline_at"])).toBe(ms(at(240)));
  });

  it("G2.17 the activity instant cannot change without its event", async () => {
    const lc = await openLifecycle("EVALUATION", await newWorld());
    const e1 = await activityAt(lc, at(10));
    await applyActivity(lc.id, e1);
    await expectTag(
      updateLifecycle(
        lc.id,
        "last_qualifying_activity_at = $2, inactivity_deadline_at = $2::timestamptz + interval '240 hours'",
        [at(11)],
      ),
      "ACCOUNT_LIFECYCLE_ACTIVITY",
    );
  });

  it("G2.18 a version-only update on an OPEN lifecycle is allowed and keeps the deadline", async () => {
    const lc = await openLifecycle("EVALUATION", await newWorld());
    const before = await lifecycleRow(lc.id);
    await q("UPDATE account_lifecycles SET version = version + 1 WHERE id=$1", [lc.id]);
    const after = await lifecycleRow(lc.id);
    expect(ms(after["inactivity_deadline_at"])).toBe(ms(before["inactivity_deadline_at"]));
    expect(after["version"]).toBe(String(Number(before["version"]) + 1));
  });

  it("G2.19 completion needs a completion instant that is not in the future", async () => {
    const lc = await openLifecycle("EVALUATION", await newWorld());
    await expectTag(updateLifecycle(lc.id, "state='COMPLETED'"), "ACCOUNT_LIFECYCLE_COMPLETION");
    await expectTag(
      updateLifecycle(lc.id, "state='COMPLETED', completed_at=$2", [at(1)]),
      "ACCOUNT_LIFECYCLE_COMPLETION",
    );
  });

  it("G2.20 completion is refused while a liquidation intent is not RECONCILED", async () => {
    const lc = await openLifecycle("EVALUATION", await newWorld());
    await insert("account_liquidation_intents", {
      id: randomUUID(),
      lifecycle_id: lc.id,
      trading_account_id: lc.account,
      cause: "EVALUATION_QUALIFICATION",
      source_generation_key: "pending-duty",
      required_at: T0,
      available_at: T0,
    });
    await expectTag(
      updateLifecycle(lc.id, "state='COMPLETED', completed_at=$2", [T0]),
      "ACCOUNT_LIFECYCLE_COMPLETION",
    );
  });

  it("G2.21 an evaluation lifecycle completes; a funded one is refused by the CHECK without a tag", async () => {
    const w = await newWorld();
    const evaluation = await openLifecycle("EVALUATION", w);
    await reconcileIntent(evaluation, "EVALUATION_QUALIFICATION", "done-duty");
    await complete(evaluation.id);
    const row = await lifecycleRow(evaluation.id);
    expect(row["state"]).toBe("COMPLETED");
    expect(ms(row["completed_at"])).toBe(T0.getTime());
    const funded = await openLifecycle("FUNDED", w);
    await expectCode(complete(funded.id), "23514", "account_lifecycles_completed_check");
  });

  it("G2.22 closure needs a terminal instant and reasons", async () => {
    const lc = await openLifecycle("EVALUATION", await newWorld());
    await expectTag(
      updateLifecycle(
        lc.id,
        "state='PERMANENTLY_CLOSED', terminal_reasons=ARRAY['RISK_BREACH']::text[]",
      ),
      "ACCOUNT_LIFECYCLE_TERMINAL",
    );
    await expectTag(
      updateLifecycle(lc.id, "state='PERMANENTLY_CLOSED', terminal_effective_at=$2", [T0]),
      "ACCOUNT_LIFECYCLE_TERMINAL",
    );
  });

  it("G2.23 the terminal instant cannot be in the future", async () => {
    const lc = await openLifecycle("EVALUATION", await newWorld());
    await expectTag(closeLifecycle(lc.id, ["RISK_BREACH"], at(1)), "ACCOUNT_LIFECYCLE_TERMINAL");
  });

  it("G2.24 reasons must be distinct and sorted in byte order", async () => {
    const lc = await openLifecycle("EVALUATION", await newWorld());
    await expectTag(
      closeLifecycle(lc.id, ["UNPAID_EXPIRY", "INACTIVITY"], T0),
      "ACCOUNT_LIFECYCLE_TERMINAL_REASONS",
    );
    await expectTag(
      closeLifecycle(lc.id, ["RISK_BREACH", "RISK_BREACH"], T0),
      "ACCOUNT_LIFECYCLE_TERMINAL_REASONS",
    );
  });

  it("G2.25 an inactivity closure is refused before the deadline, also after activity extended it", async () => {
    const lc = await openLifecycle("EVALUATION", await newWorld());
    await expectTag(
      closeLifecycle(lc.id, ["INACTIVITY"], T0),
      "ACCOUNT_LIFECYCLE_INACTIVITY_NOT_DUE",
    );
    const e1 = await activityAt(lc, at(10));
    await applyActivity(lc.id, e1);
    await setDatabaseRiskClock(db, at(240));
    await expectTag(
      closeLifecycle(lc.id, ["INACTIVITY"], at(240)),
      "ACCOUNT_LIFECYCLE_INACTIVITY_NOT_DUE",
    );
  });

  it("G2.26 an inactivity closure cannot be effective after its deadline", async () => {
    const lc = await openLifecycle("EVALUATION", await newWorld());
    await setDatabaseRiskClock(db, at(250));
    await expectTag(
      closeLifecycle(lc.id, ["INACTIVITY", "UNPAID_EXPIRY"], at(245)),
      "ACCOUNT_LIFECYCLE_TERMINAL",
    );
  });

  it("G2.27 an inactivity-only closure is effective exactly at the deadline", async () => {
    const lc = await openLifecycle("EVALUATION", await newWorld());
    await setDatabaseRiskClock(db, at(250));
    await expectTag(closeLifecycle(lc.id, ["INACTIVITY"], at(239)), "ACCOUNT_LIFECYCLE_TERMINAL");
  });

  it("G2.28 valid closures are accepted and record the database instant", async () => {
    const exact = await openLifecycle("EVALUATION", await newWorld());
    await setDatabaseRiskClock(db, at(240));
    await closeLifecycle(exact.id, ["INACTIVITY"], at(240));
    const row = await lifecycleRow(exact.id);
    expect(row["state"]).toBe("PERMANENTLY_CLOSED");
    expect(ms(row["terminal_recorded_at"])).toBe(ms(at(240)));
    await expectTag(
      updateLifecycle(exact.id, "updated_at = updated_at"),
      "ACCOUNT_LIFECYCLE_FINAL",
    );
    const both = await openLifecycle("EVALUATION", await newWorld());
    await closeLifecycle(both.id, ["INACTIVITY", "UNPAID_EXPIRY"], at(239));
    const other = await openLifecycle("FUNDED", await newWorld(), at(-100));
    await closeLifecycle(other.id, ["UNPAID_EXPIRY"], at(-100));
    const breach = await openLifecycle("FUNDED", await newWorld());
    await closeLifecycle(breach.id, ["RISK_BREACH"], T0);
  });

  it("G2.29 every allowed update sets updated_at to the database clock", async () => {
    const lc = await openLifecycle("EVALUATION", await newWorld());
    await setDatabaseRiskClock(db, at(3));
    await updateLifecycle(lc.id, "updated_at = $2", [LONG_AGO]);
    expect(ms((await lifecycleRow(lc.id))["updated_at"])).toBe(ms(at(3)));
  });
});

describe("table 2 account_lifecycle_accounts: K2 and G3", () => {
  it("K2.1 an account maps to at most one lifecycle", async () => {
    const w = await newWorld();
    const a = await openLifecycle("EVALUATION", w);
    const b = await newLifecycle("FUNDED", w);
    await expectCode(mapAccount(b, a.account, 1), "23505", "account_lifecycle_accounts_pkey");
  });

  it("K2.2 one account per ordinal of a lifecycle", async () => {
    const w = await newWorld();
    const lc = await openLifecycle("EVALUATION", w);
    const second = await addAccount(w.userId, "CHALLENGE");
    await expectCode(
      unguarded("account_lifecycle_accounts", () => mapAccount(lc.id, second, 1)),
      "23505",
      "account_lifecycle_accounts_lifecycle_ordinal_unique",
    );
  });

  it("K2.3 the (account, lifecycle) pair is unique", async () => {
    const w = await newWorld();
    const lc = await openLifecycle("EVALUATION", w);
    await expectCode(
      unguarded("account_lifecycle_accounts", () => mapAccount(lc.id, lc.account, 2)),
      "23505",
    );
    const catalog = await q(
      `SELECT array_agg(a.attname::text ORDER BY a.attnum) AS cols FROM pg_constraint c
         JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum = ANY(c.conkey)
        WHERE c.conname='account_lifecycle_accounts_account_lifecycle_unique' AND c.contype='u'`,
    );
    expect(catalog.rows[0]?.["cols"]).toEqual(["trading_account_id", "lifecycle_id"]);
  });

  it("K2.4 the ordinal is at least 1", async () => {
    const w = await newWorld();
    const id = await newLifecycle("EVALUATION", w);
    await expectCode(
      unguarded("account_lifecycle_accounts", () => mapAccount(id, w.evalAccount, 0)),
      "23514",
      "account_lifecycle_accounts_ordinal_check",
    );
  });

  it("K2.5 the trading account must exist", async () => {
    const id = await newLifecycle("EVALUATION", await newWorld());
    await expectCode(
      mapAccount(id, randomUUID(), 1),
      "23503",
      "account_lifecycle_accounts_trading_account_id_fk",
    );
  });

  it("K2.6 the lifecycle must exist", async () => {
    const w = await newWorld();
    await expectCode(
      mapAccount(randomUUID(), w.evalAccount, 1),
      "23503",
      "account_lifecycle_accounts_lifecycle_id_fk",
    );
  });

  it("G3.1 a repeated mapping passes through to the primary key (or an ON CONFLICT no-op)", async () => {
    const w = await newWorld();
    const lc = await openLifecycle("EVALUATION", w);
    await expectCode(mapAccount(lc.id, lc.account, 1), "23505", "account_lifecycle_accounts_pkey");
    const result = await q(
      `INSERT INTO account_lifecycle_accounts(trading_account_id,lifecycle_id,ordinal)
       VALUES($1,$2,1) ON CONFLICT DO NOTHING`,
      [lc.account, lc.id],
    );
    expect(result.rowCount).toBe(0);
  });

  it("G3.2 a missing account passes through to the account foreign key", async () => {
    const id = await newLifecycle("EVALUATION", await newWorld());
    await expectCode(
      mapAccount(id, randomUUID(), 1),
      "23503",
      "account_lifecycle_accounts_trading_account_id_fk",
    );
  });

  it("G3.3 COMPETITION accounts are refused for both scopes, before the lifecycle is read", async () => {
    const w = await newWorld();
    const competition = await addAccount(w.userId, "COMPETITION");
    for (const scope of ["EVALUATION", "FUNDED"] as const) {
      const id = await newLifecycle(scope, await newWorld());
      await expectTag(mapAccount(id, competition, 1), "ACCOUNT_LIFECYCLE_COMPETITION_EXCLUDED");
    }
    await expectTag(
      mapAccount(randomUUID(), competition, 1),
      "ACCOUNT_LIFECYCLE_COMPETITION_EXCLUDED",
    );
  });

  it("G3.4 a missing lifecycle passes through to the lifecycle foreign key", async () => {
    const w = await newWorld();
    await expectCode(
      mapAccount(randomUUID(), w.evalAccount, 1),
      "23503",
      "account_lifecycle_accounts_lifecycle_id_fk",
    );
  });

  it("G3.5 no account is mapped to a COMPLETED or PERMANENTLY_CLOSED lifecycle", async () => {
    const w = await newWorld();
    const done = await openLifecycle("EVALUATION", w);
    await complete(done.id);
    const second = await addAccount(w.userId, "CHALLENGE");
    await addAttempt(w.phaseId, second, 2);
    await expectTag(mapAccount(done.id, second, 2), "ACCOUNT_LIFECYCLE_MAPPING_TERMINAL");
    const w2 = await newWorld();
    const closed = await openLifecycle("FUNDED", w2);
    await closeLifecycle(closed.id, ["RISK_BREACH"], T0);
    const next = await addAccount(w2.userId, "FUNDED");
    await addInstance(w2.fundedId, next, 2);
    await expectTag(mapAccount(closed.id, next, 2), "ACCOUNT_LIFECYCLE_MAPPING_TERMINAL");
  });

  it("G3.6 purpose and scope must pair (CHALLENGE with EVALUATION, FUNDED with FUNDED)", async () => {
    const w = await newWorld();
    const evaluation = await newLifecycle("EVALUATION", w);
    const funded = await newLifecycle("FUNDED", w);
    await expectTag(mapAccount(evaluation, w.fundedAccount, 1), "ACCOUNT_LIFECYCLE_MAPPING_SCOPE");
    await expectTag(mapAccount(funded, w.evalAccount, 1), "ACCOUNT_LIFECYCLE_MAPPING_SCOPE");
  });

  it("G3.7 an evaluation account must be an attempt of this journey for the same user", async () => {
    const w = await newWorld();
    const id = await newLifecycle("EVALUATION", w);
    const noAttempt = await addAccount(w.userId, "CHALLENGE");
    await expectTag(mapAccount(id, noAttempt, 1), "ACCOUNT_LIFECYCLE_MAPPING_LINEAGE");
    const other = await newWorld();
    await expectTag(mapAccount(id, other.evalAccount, 1), "ACCOUNT_LIFECYCLE_MAPPING_LINEAGE");
    const stranger = randomUUID();
    await plantUsers(db.client, [{ id: stranger }], T0);
    const foreign = await addAccount(stranger, "CHALLENGE");
    await addAttempt(w.phaseId, foreign, 2);
    await expectTag(mapAccount(id, foreign, 1), "ACCOUNT_LIFECYCLE_MAPPING_LINEAGE");
  });

  it("G3.8 a funded account must be an instance of this funded account for the same user", async () => {
    const w = await newWorld();
    const id = await newLifecycle("FUNDED", w);
    const noInstance = await addAccount(w.userId, "FUNDED");
    await expectTag(mapAccount(id, noInstance, 1), "ACCOUNT_LIFECYCLE_MAPPING_LINEAGE");
    const other = await newWorld();
    await expectTag(mapAccount(id, other.fundedAccount, 1), "ACCOUNT_LIFECYCLE_MAPPING_LINEAGE");
    const stranger = randomUUID();
    await plantUsers(db.client, [{ id: stranger }], T0);
    const foreign = await addAccount(stranger, "FUNDED");
    await addInstance(w.fundedId, foreign, 2);
    await expectTag(mapAccount(id, foreign, 1), "ACCOUNT_LIFECYCLE_MAPPING_LINEAGE");
  });

  it("G3.9 ordinals are consecutive from 1 and the highest is the current account", async () => {
    const w = await newWorld();
    const id = await newLifecycle("EVALUATION", w);
    const accounts = [w.evalAccount];
    for (const n of [2, 3, 4]) {
      const account = await addAccount(w.userId, "CHALLENGE");
      await addAttempt(w.phaseId, account, n);
      accounts.push(account);
    }
    await expectTag(mapAccount(id, accounts[0] as string, 2), "ACCOUNT_LIFECYCLE_MAPPING_ORDINAL");
    await mapAccount(id, accounts[0] as string, 1);
    await expectTag(mapAccount(id, accounts[1] as string, 3), "ACCOUNT_LIFECYCLE_MAPPING_ORDINAL");
    await mapAccount(id, accounts[1] as string, 2);
    await expectTag(mapAccount(id, accounts[2] as string, 2), "ACCOUNT_LIFECYCLE_MAPPING_ORDINAL");
    await mapAccount(id, accounts[2] as string, 3);
    const current = await q(
      "SELECT trading_account_id::text AS id FROM account_lifecycle_accounts WHERE lifecycle_id=$1 ORDER BY ordinal DESC LIMIT 1",
      [id],
    );
    expect(current.rows[0]?.["id"]).toBe(accounts[2]);
  });

  it("G3.10 a valid mapping is stored with the database mapping instant", async () => {
    const w = await newWorld();
    const id = await newLifecycle("EVALUATION", w);
    await insert("account_lifecycle_accounts", {
      trading_account_id: w.evalAccount,
      lifecycle_id: id,
      ordinal: 1,
      mapped_at: LONG_AGO,
    });
    const row = (
      await q("SELECT mapped_at FROM account_lifecycle_accounts WHERE trading_account_id=$1", [
        w.evalAccount,
      ])
    ).rows[0] as Row;
    expect(ms(row["mapped_at"])).toBe(T0.getTime());
  });

  it("G3.11 mappings are never updated", async () => {
    const lc = await openLifecycle("EVALUATION", await newWorld());
    await expectTag(
      q("UPDATE account_lifecycle_accounts SET ordinal = 5 WHERE trading_account_id=$1", [
        lc.account,
      ]),
      "AUDIT_EVIDENCE_IMMUTABLE",
    );
  });

  it("G3.12 mappings are never deleted", async () => {
    const lc = await openLifecycle("EVALUATION", await newWorld());
    await expectTag(
      q("DELETE FROM account_lifecycle_accounts WHERE trading_account_id=$1", [lc.account]),
      "AUDIT_EVIDENCE_IMMUTABLE",
    );
  });
});

describe("table 3 account_lifecycle_holds: K3, G4 and G5", () => {
  const holds = (row: Row) =>
    unguarded("account_lifecycle_holds", () => insert("account_lifecycle_holds", row));
  const released = (over: Row = {}): Row => ({
    status: "RELEASED",
    created_at: T0,
    released_at: at(1),
    release_actor_type: "SYSTEM",
    release_operation_id: randomUUID(),
    ...over,
  });

  it("K3.1 reason is one of the three hold reasons", async () => {
    const lc = await openLifecycle("EVALUATION", await newWorld());
    await expectCode(
      holds(holdRow(lc.id, { reason: "MANUAL" })),
      "23514",
      "account_lifecycle_holds_reason_check",
    );
  });

  it("K3.2 status is ACTIVE or RELEASED", async () => {
    const lc = await openLifecycle("EVALUATION", await newWorld());
    // No row with another status can satisfy the release CHECK, which sorts before the status CHECK.
    await expect(holds(holdRow(lc.id, { status: "PAUSED" }))).rejects.toMatchObject({
      code: "23514",
      constraint: expect.stringMatching(
        /^account_lifecycle_holds_(status|release)_check$/,
      ) as string,
    });
  });

  it("K3.3 source_operation_key has 1 to 300 characters", async () => {
    const lc = await openLifecycle("EVALUATION", await newWorld());
    for (const key of ["", "x".repeat(301)]) {
      await expectCode(
        holds(holdRow(lc.id, { source_operation_key: key })),
        "23514",
        "account_lifecycle_holds_source_key_check",
      );
    }
    await holds(holdRow(lc.id, { source_operation_key: "x".repeat(300) }));
  });

  it("K3.4 release_actor_type is NULL, ADMIN or SYSTEM", async () => {
    const lc = await openLifecycle("EVALUATION", await newWorld());
    await expectCode(
      holds(holdRow(lc.id, released({ release_actor_type: "BOT" }))),
      "23514",
      "account_lifecycle_holds_release_actor_check",
    );
  });

  it("K3.5 release proof must match the hold reason and actor", async () => {
    const lc = await openLifecycle("EVALUATION", await newWorld());
    const bad: Row[] = [
      { reason: "PAYOUT_PROCEED_REQUIRED", ...released() },
      { reason: "SUBSCRIPTION_EXPIRY", ...released({ release_actor_type: "ADMIN" }) },
      { ...released({ released_at: at(-1) }) },
      { ...released({ release_operation_id: null }) },
      { status: "ACTIVE", released_at: at(1) },
      { status: "ACTIVE", release_actor_type: "SYSTEM" },
    ];
    for (const over of bad) {
      await expectCode(
        holds(holdRow(lc.id, { created_at: T0, ...over })),
        "23514",
        "account_lifecycle_holds_release_check",
      );
    }
    await holds(holdRow(lc.id, released()));
  });

  it("K3.6 version is not negative", async () => {
    const lc = await openLifecycle("EVALUATION", await newWorld());
    await expectCode(
      holds(holdRow(lc.id, { version: -1 })),
      "23514",
      "account_lifecycle_holds_version_check",
    );
  });

  it("K3.7 at most one ACTIVE hold per lifecycle, reason and key", async () => {
    const lc = await openLifecycle("EVALUATION", await newWorld());
    const row = await addHold(lc.id);
    await expectCode(
      insert("account_lifecycle_holds", { ...row, id: randomUUID() }),
      "23505",
      "account_lifecycle_holds_active_unique",
    );
    const sibling = await addHold(lc.id, { source_operation_key: `other-${randomUUID()}` });
    expect(sibling["id"]).toBeTruthy();
  });

  it("K3.8 lifecycle_id references account_lifecycles", async () => {
    await expectCode(
      insert("account_lifecycle_holds", holdRow(randomUUID())),
      "23503",
      "account_lifecycle_holds_lifecycle_id_fk",
    );
  });

  it("K3.9 released_by_admin_id references admin_identities", async () => {
    const lc = await openLifecycle("FUNDED", await newWorld());
    await expectCode(
      holds(
        holdRow(
          lc.id,
          released({
            reason: "PAYOUT_PROCEED_REQUIRED",
            release_actor_type: "ADMIN",
            released_by_admin_id: randomUUID(),
            release_audit_event_id: randomUUID(),
          }),
        ),
      ),
      "23503",
      "account_lifecycle_holds_released_by_admin_id_fk",
    );
  });

  it("G4.1 a duplicate ACTIVE hold passes through to the partial unique index", async () => {
    const lc = await openLifecycle("EVALUATION", await newWorld());
    const row = await addHold(lc.id);
    await expectCode(
      insert("account_lifecycle_holds", { ...row, id: randomUUID() }),
      "23505",
      "account_lifecycle_holds_active_unique",
    );
    const noop = await q(
      `INSERT INTO account_lifecycle_holds(id,lifecycle_id,reason,source_operation_key)
       VALUES(gen_random_uuid(),$1,$2,$3) ON CONFLICT DO NOTHING`,
      [lc.id, row["reason"], row["source_operation_key"]],
    );
    expect(noop.rowCount).toBe(0);
  });

  it("G4.2 holds are created ACTIVE at version 0", async () => {
    const lc = await openLifecycle("EVALUATION", await newWorld());
    await expectTag(
      insert("account_lifecycle_holds", holdRow(lc.id, { status: "RELEASED" })),
      "ACCOUNT_LIFECYCLE_HOLD_INSERT",
    );
    await expectTag(
      insert("account_lifecycle_holds", holdRow(lc.id, { version: 1 })),
      "ACCOUNT_LIFECYCLE_HOLD_INSERT",
    );
  });

  it("G4.3 a missing lifecycle passes through to the foreign key", async () => {
    await expectCode(
      insert("account_lifecycle_holds", holdRow(randomUUID())),
      "23503",
      "account_lifecycle_holds_lifecycle_id_fk",
    );
  });

  it("G4.4 holds are created only on an OPEN lifecycle", async () => {
    const w = await newWorld();
    const pending = await newLifecycle("EVALUATION", w);
    await expectTag(addHold(pending), "ACCOUNT_LIFECYCLE_HOLD_LIFECYCLE_STATE");
    const done = await openLifecycle("EVALUATION", await newWorld());
    await complete(done.id);
    await expectTag(addHold(done.id), "ACCOUNT_LIFECYCLE_HOLD_LIFECYCLE_STATE");
    const closed = await openLifecycle("FUNDED", await newWorld());
    await closeLifecycle(closed.id, ["RISK_BREACH"], T0);
    await expectTag(addHold(closed.id), "ACCOUNT_LIFECYCLE_HOLD_LIFECYCLE_STATE");
  });

  const payout = async (w: World, over: Row = {}): Promise<string> => {
    const id = randomUUID();
    const row: Row = {
      id,
      public_payout_id: `PAYOUT-${id.slice(0, 8)}`,
      idempotency_key: `payout-${id}`,
      user_id: w.userId,
      payout_type: "FUNDED_UNIVERSAL",
      funded_account_id: w.fundedId,
      requested_gross_amount: "100.00000000",
      eligible_gross_amount_snapshot: "200.00000000",
      eligibility_snapshot: { version: 1 },
      reserved_gross_amount: "0.00000000",
      forfeited_amount: "0.00000000",
      amount_currency: "USD",
      asset: "BTC",
      network: "mainnet",
      wallet_address_encrypted: "enc:wallet",
      wallet_normalized_hash: `wallet-${id}`,
      status: "REQUESTED",
      requested_at: T0,
      version: 0,
      ...over,
    };
    await insert("payout_requests", row);
    return id;
  };

  it("G4.5 a payout hold names a payout request of its own funded lifecycle", async () => {
    const w = await newWorld();
    const funded = await openLifecycle("FUNDED", w);
    const evaluation = await openLifecycle("EVALUATION", w);
    const key = await payout(w);
    const fail = (lifecycleId: string, sourceKey: string) =>
      expectTag(
        addHold(lifecycleId, {
          reason: "PAYOUT_PROCEED_REQUIRED",
          source_operation_key: sourceKey,
        }),
        "ACCOUNT_LIFECYCLE_HOLD_SOURCE",
      );
    await fail(evaluation.id, key);
    await fail(funded.id, "not-a-uuid");
    await fail(funded.id, key.toUpperCase());
    await fail(funded.id, randomUUID());
    const otherWorld = await newWorld();
    await fail(funded.id, await payout(otherWorld));
    await fail(
      funded.id,
      await payout(w, { payout_type: "FUNDED_NON_SCALING", status: "REJECTED" }),
    );
    await addHold(funded.id, { reason: "PAYOUT_PROCEED_REQUIRED", source_operation_key: key });
  });

  it("G4.6 a qualification hold names a qualification of its own evaluation lifecycle", async () => {
    const w = await newWorld();
    const evaluation = await openLifecycle("EVALUATION", w);
    const funded = await openLifecycle("FUNDED", w);
    const fail = (lifecycleId: string, key: string) =>
      expectTag(
        addHold(lifecycleId, { reason: "EVALUATION_QUALIFICATION", source_operation_key: key }),
        "ACCOUNT_LIFECYCLE_HOLD_SOURCE",
      );
    await fail(funded.id, randomUUID());
    await fail(evaluation.id, "not-a-uuid");
    await fail(evaluation.id, randomUUID());
    // Positive path: the qualification only has to exist while the hold is inserted, so the whole
    // scenario runs in one transaction that is rolled back (it could not commit without its
    // first status row, which is covered by the qualification guards file).
    const model = (
      await q(
        "SELECT r.id::text AS rule, r.model_id::text AS model FROM challenge_model_rule_versions r ORDER BY r.rule_version DESC LIMIT 1",
      )
    ).rows[0] as Row;
    await q("UPDATE challenges SET challenge_model_id=$2, model_rule_version_id=$3 WHERE id=$1", [
      w.challengeId,
      model["model"],
      model["rule"],
    ]);
    await queryBalanceFixture(
      db,
      w.evalAccount,
      "UPDATE trading_accounts SET balance=$2 WHERE id=$1",
      [w.evalAccount, "11250.00000000"],
    );
    const executionId = await execution(w.evalAccount);
    const dailyId = randomUUID();
    await q(
      `INSERT INTO daily_risk_states(id,trading_account_id,broker_trading_day,reference_balance,
         reference_equity,daily_reference,daily_floor,reference_source,captured_at,rule_snapshot_version)
       VALUES($1,$2,'2026-11-02',11200,11200,11200,11000,'EOD_MAX',$3,1)`,
      [dailyId, w.evalAccount, T0],
    );
    const attemptId = String(
      (
        await q("SELECT id::text AS id FROM challenge_phase_attempts WHERE trading_account_id=$1", [
          w.evalAccount,
        ])
      ).rows[0]?.["id"],
    );
    const qualificationId = randomUUID();
    const rollback = new Error("rollback");
    await expect(
      withTransaction(db.client.pool, async (tx) => {
        await tx.query(
          `INSERT INTO evaluation_qualifications(id,challenge_phase_attempt_id,lifecycle_id,
             trading_account_id,model_rule_version_id,rule_snapshot_version,account_version,balance_version,
             baseline_balance,profit_target_pct,target_balance,realized_balance,equity,net_realized_profit,
             highest_profitable_day_profit,consistency_limit_pct,daily_risk_state_id,daily_reference,
             daily_loss_pct,daily_floor,highest_closed_balance,max_loss_pct,maximum_floor,
             execution_watermark_execution_id,execution_watermark_at,provenance,provenance_sha256)
           SELECT $1,$2,$3,a.id,c.model_rule_version_id,a.rule_snapshot_version,a.version,a.balance_version,
             10000,12,11200,11250,11260,1250,400,35,$4,11200,2,11000,11250,4,10850,$5,$6,s.p,
             encode(sha256(convert_to(s.p::text,'UTF8')),'hex')
           FROM trading_accounts a, challenges c,
             (SELECT '{"quotes":[],"schedules":[],"safetyGates":{}}'::jsonb AS p) s
           WHERE a.id=$7 AND c.id=$8`,
          [
            qualificationId,
            attemptId,
            evaluation.id,
            dailyId,
            executionId,
            T0,
            w.evalAccount,
            w.challengeId,
          ],
        );
        await tx.query(
          `INSERT INTO account_lifecycle_holds(id,lifecycle_id,reason,source_operation_key)
           VALUES(gen_random_uuid(),$1,'EVALUATION_QUALIFICATION',$2)`,
          [evaluation.id, qualificationId],
        );
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });

  it("G4.7 an expiry hold accepts any opaque key of 1 to 300 characters", async () => {
    const lc = await openLifecycle("EVALUATION", await newWorld());
    await addHold(lc.id, { source_operation_key: "g" });
    await addHold(lc.id, { source_operation_key: "g".repeat(300) });
    await addHold(lc.id, { source_operation_key: "coverage generation 7 / äö" });
  });

  it("G4.8 a RELEASED hold with the same key is not a conflict", async () => {
    const lc = await openLifecycle("EVALUATION", await newWorld());
    const key = `reuse-${randomUUID()}`;
    await holds(holdRow(lc.id, released({ source_operation_key: key })));
    await addHold(lc.id, { source_operation_key: key });
  });

  it("G4.9 a valid hold is stored with the database creation instant", async () => {
    const lc = await openLifecycle("EVALUATION", await newWorld());
    const row = await addHold(lc.id, { created_at: LONG_AGO });
    const stored = (
      await q("SELECT created_at, status, version FROM account_lifecycle_holds WHERE id=$1", [
        row["id"],
      ])
    ).rows[0] as Row;
    expect(ms(stored["created_at"])).toBe(T0.getTime());
    expect(stored["status"]).toBe("ACTIVE");
  });

  it("G5.1 holds are never deleted", async () => {
    const lc = await openLifecycle("EVALUATION", await newWorld());
    const hold = await addHold(lc.id);
    await expectTag(
      q("DELETE FROM account_lifecycle_holds WHERE id=$1", [hold["id"]]),
      "ACCOUNT_LIFECYCLE_HOLD_IMMUTABLE",
    );
  });

  it("G5.2 hold identity columns never change", async () => {
    const lc = await openLifecycle("EVALUATION", await newWorld());
    const other = await openLifecycle("FUNDED", lc.w);
    const hold = await addHold(lc.id);
    for (const [set, params] of [
      ["id = gen_random_uuid()", []],
      ["lifecycle_id = $2", [other.id]],
      ["reason = 'EVALUATION_QUALIFICATION'", []],
      ["source_operation_key = 'changed'", []],
      ["created_at = $2", [LONG_AGO]],
    ] as [string, unknown[]][]) {
      await expectTag(
        q(`UPDATE account_lifecycle_holds SET ${set}, version = version + 1 WHERE id=$1`, [
          hold["id"],
          ...params,
        ]),
        "ACCOUNT_LIFECYCLE_HOLD_IMMUTABLE",
      );
    }
  });

  it("G5.3 release proof is write-once", async () => {
    const lc = await openLifecycle("EVALUATION", await newWorld());
    const hold = holdRow(lc.id, released());
    await holds(hold);
    await expectTag(
      q("UPDATE account_lifecycle_holds SET version = version + 1 WHERE id=$1", [hold["id"]]),
      "ACCOUNT_LIFECYCLE_HOLD_FINAL",
    );
    await expectTag(
      q("UPDATE account_lifecycle_holds SET release_operation_id = gen_random_uuid() WHERE id=$1", [
        hold["id"],
      ]),
      "ACCOUNT_LIFECYCLE_HOLD_FINAL",
    );
  });

  it("G5.4 an ACTIVE hold can only move to RELEASED", async () => {
    const lc = await openLifecycle("EVALUATION", await newWorld());
    const hold = await addHold(lc.id);
    await expectTag(
      q("UPDATE account_lifecycle_holds SET version = version + 1 WHERE id=$1", [hold["id"]]),
      "ACCOUNT_LIFECYCLE_HOLD_TRANSITION",
    );
  });

  it("G5.5 the hold version must advance by exactly one", async () => {
    const lc = await openLifecycle("EVALUATION", await newWorld());
    const hold = await addHold(lc.id);
    await reconcileIntent(lc, "SUBSCRIPTION_EXPIRY", String(hold["source_operation_key"]));
    await expectTag(
      q(
        `UPDATE account_lifecycle_holds SET status='RELEASED', release_actor_type='SYSTEM',
           release_operation_id=gen_random_uuid(), version = version + 2 WHERE id=$1`,
        [hold["id"]],
      ),
      "ACCOUNT_LIFECYCLE_HOLD_VERSION",
    );
  });

  it("G5.8 a SYSTEM release waits for the matching RECONCILED liquidation duty", async () => {
    const lc = await openLifecycle("EVALUATION", await newWorld());
    const hold = await addHold(lc.id);
    await expectTag(releaseSystem(String(hold["id"])), "ACCOUNT_LIFECYCLE_HOLD_DUTY_UNRECONCILED");
    // A duty with another key, and one of another cause, does not count.
    await reconcileIntent(lc, "SUBSCRIPTION_EXPIRY", "another-generation");
    await reconcileIntent(lc, "EVALUATION_QUALIFICATION", String(hold["source_operation_key"]));
    await expectTag(releaseSystem(String(hold["id"])), "ACCOUNT_LIFECYCLE_HOLD_DUTY_UNRECONCILED");
    await insert("account_liquidation_intents", {
      id: randomUUID(),
      lifecycle_id: lc.id,
      trading_account_id: lc.account,
      cause: "SUBSCRIPTION_EXPIRY",
      source_generation_key: hold["source_operation_key"],
      required_at: T0,
      available_at: T0,
    });
    await expectTag(releaseSystem(String(hold["id"])), "ACCOUNT_LIFECYCLE_HOLD_DUTY_UNRECONCILED");
  });

  it("G5.9 an ADMIN release of an expiry hold is refused by the CHECK without a tag", async () => {
    const lc = await openLifecycle("EVALUATION", await newWorld());
    const hold = await addHold(lc.id);
    await reconcileIntent(lc, "SUBSCRIPTION_EXPIRY", String(hold["source_operation_key"]));
    await expectCode(
      q(
        `UPDATE account_lifecycle_holds SET status='RELEASED', release_actor_type='ADMIN',
           released_by_admin_id=gen_random_uuid(), release_audit_event_id=gen_random_uuid(),
           release_operation_id=gen_random_uuid(), version = version + 1 WHERE id=$1`,
        [hold["id"]],
      ),
      "23514",
      "account_lifecycle_holds_release_check",
    );
  });

  it("G5.10 a reconciled duty releases only its own hold and stamps the database instant", async () => {
    const lc = await openLifecycle("EVALUATION", await newWorld());
    const mine = await addHold(lc.id);
    const sibling = await addHold(lc.id);
    await reconcileIntent(lc, "SUBSCRIPTION_EXPIRY", String(mine["source_operation_key"]));
    await setDatabaseRiskClock(db, at(2));
    await releaseSystem(String(mine["id"]));
    const rows = (
      await q(
        "SELECT id::text AS id, status, released_at FROM account_lifecycle_holds WHERE lifecycle_id=$1",
        [lc.id],
      )
    ).rows;
    const byId = new Map(rows.map((row) => [row["id"], row]));
    expect(byId.get(mine["id"])?.["status"]).toBe("RELEASED");
    expect(ms(byId.get(mine["id"])?.["released_at"])).toBe(ms(at(2)));
    expect(byId.get(sibling["id"])?.["status"]).toBe("ACTIVE");
  });
});

describe("table 4 account_activity_events: K4 and G6", () => {
  const events = (lc: Open, over: Row) =>
    unguarded("account_activity_events", () => addEvent(lc, over));
  const exec = (lc: Open, type = "OPEN", reason: string | null = null) =>
    execution(lc.account, type, reason);

  it("K4.1 one event per account, source and kind", async () => {
    const lc = await openLifecycle("EVALUATION", await newWorld());
    const source = await exec(lc);
    await addEvent(lc, { source_id: source });
    await expectCode(
      insert("account_activity_events", {
        id: randomUUID(),
        lifecycle_id: lc.id,
        trading_account_id: lc.account,
        source_type: "TRADE_EXECUTION",
        source_id: source,
        event_kind: "TRADE_OPENED",
        actor_class: "TRADER",
        reason_code: "OPEN",
        source_version: 0,
      }),
      "23505",
      "account_activity_events_source_unique",
    );
  });

  it("K4.2 source_type is ORDER or TRADE_EXECUTION", async () => {
    const lc = await openLifecycle("EVALUATION", await newWorld());
    await expectCode(
      events(lc, { source_type: "POSITION" }),
      "23514",
      "account_activity_events_source_type_check",
    );
  });

  it("K4.3 event_kind is one of the three kinds", async () => {
    const lc = await openLifecycle("EVALUATION", await newWorld());
    await expectCode(
      events(lc, { event_kind: "LOGIN" }),
      "23514",
      "account_activity_events_event_kind_check",
    );
  });

  it("K4.4 platform actor classes cannot be stored", async () => {
    const lc = await openLifecycle("EVALUATION", await newWorld());
    await expectCode(
      events(lc, { actor_class: "PLATFORM" }),
      "23514",
      "account_activity_events_actor_class_check",
    );
  });

  it("K4.5 ORDER_ACCEPTED belongs to ORDER sources and only to them", async () => {
    const lc = await openLifecycle("EVALUATION", await newWorld());
    await expectCode(
      events(lc, { event_kind: "ORDER_ACCEPTED" }),
      "23514",
      "account_activity_events_kind_source_check",
    );
    await expectCode(
      events(lc, { source_type: "ORDER" }),
      "23514",
      "account_activity_events_kind_source_check",
    );
  });

  it("K4.6 reason_code matches the safe code pattern", async () => {
    const lc = await openLifecycle("EVALUATION", await newWorld());
    for (const reason of ["open", "1OPEN", "", "A".repeat(65), "OPEN-X"]) {
      await expectCode(
        events(lc, { reason_code: reason }),
        "23514",
        "account_activity_events_reason_code_check",
      );
    }
  });

  it("K4.7 source_version is not negative", async () => {
    const lc = await openLifecycle("EVALUATION", await newWorld());
    await expectCode(
      events(lc, { source_version: -1 }),
      "23514",
      "account_activity_events_source_version_check",
    );
  });

  it("K4.8 the (account, lifecycle) pair must be a recorded mapping", async () => {
    const w = await newWorld();
    const lc = await openLifecycle("EVALUATION", w);
    const unmapped = await addAccount(w.userId, "CHALLENGE");
    await expectCode(
      addEvent({ ...lc, account: unmapped }, { source_id: await execution(unmapped) }),
      "23503",
      "account_activity_events_account_lifecycle_fk",
    );
  });

  it("G6.1 effective_at is the database clock; a supplied value is never stored", async () => {
    const lc = await openLifecycle("EVALUATION", await newWorld());
    await setDatabaseRiskClock(db, at(7));
    const id = await addEvent(lc, { effective_at: LONG_AGO });
    const row = (await q("SELECT effective_at FROM account_activity_events WHERE id=$1", [id]))
      .rows[0] as Row;
    expect(ms(row["effective_at"])).toBe(ms(at(7)));
  });

  it("G6.2 a replay passes through, never reaches the lifecycle checks and never moves the deadline", async () => {
    const lc = await openLifecycle("EVALUATION", await newWorld());
    const source = await exec(lc);
    await addEvent(lc, { source_id: source });
    await closeLifecycle(lc.id, ["RISK_BREACH"], T0);
    const replay = {
      lifecycle_id: lc.id,
      trading_account_id: lc.account,
      source_type: "TRADE_EXECUTION",
      source_id: source,
      event_kind: "TRADE_OPENED",
      actor_class: "TRADER",
      reason_code: "OPEN",
      source_version: 0,
    };
    await expectCode(
      insert("account_activity_events", { id: randomUUID(), ...replay }),
      "23505",
      "account_activity_events_source_unique",
    );
    const skipped = await q(
      `INSERT INTO account_activity_events(id,lifecycle_id,trading_account_id,source_type,source_id,
         event_kind,actor_class,reason_code,source_version)
       VALUES(gen_random_uuid(),$1,$2,'TRADE_EXECUTION',$3,'TRADE_OPENED','TRADER','OPEN',0)
       ON CONFLICT DO NOTHING`,
      [lc.id, lc.account, source],
    );
    expect(skipped.rowCount).toBe(0);
  });

  it("G6.3 a missing lifecycle passes through to the composite foreign key", async () => {
    const w = await newWorld();
    await expectCode(
      insert("account_activity_events", {
        id: randomUUID(),
        lifecycle_id: randomUUID(),
        trading_account_id: w.evalAccount,
        source_type: "TRADE_EXECUTION",
        source_id: await execution(w.evalAccount),
        event_kind: "TRADE_OPENED",
        actor_class: "TRADER",
        reason_code: "OPEN",
        source_version: 0,
      }),
      "23503",
      "account_activity_events_account_lifecycle_fk",
    );
  });

  it("G6.4 activity is recorded only on an OPEN lifecycle", async () => {
    const w = await newWorld();
    const id = await newLifecycle("EVALUATION", w);
    await mapAccount(id, w.evalAccount, 1);
    await expectTag(
      addEvent({ id, account: w.evalAccount, w }),
      "ACCOUNT_ACTIVITY_LIFECYCLE_NOT_OPEN",
    );
    const done = await openLifecycle("FUNDED", await newWorld());
    await closeLifecycle(done.id, ["RISK_BREACH"], T0);
    await expectTag(addEvent(done), "ACCOUNT_ACTIVITY_LIFECYCLE_NOT_OPEN");
  });

  it("G6.5 activity cannot precede activation", async () => {
    const lc = await openLifecycle("EVALUATION", await newWorld(), at(-1));
    const source = await execution(lc.account);
    await setDatabaseRiskClock(db, at(-2));
    await expectTag(addEvent(lc, { source_id: source }), "ACCOUNT_ACTIVITY_BEFORE_ACTIVATION");
  });

  it("G6.6 an event at or after the deadline is refused; one microsecond before is accepted", async () => {
    const lc = await openLifecycle("EVALUATION", await newWorld(), at(-240));
    const edge = await openLifecycle("FUNDED", await newWorld(), "2026-10-23T00:00:00.000001Z");
    const [source, edgeSource] = [await execution(lc.account), await execution(edge.account)];
    await expectTag(addEvent(lc, { source_id: source }), "ACCOUNT_ACTIVITY_AFTER_DEADLINE");
    await setDatabaseRiskClock(db, at(1));
    await expectTag(addEvent(lc, { source_id: source }), "ACCOUNT_ACTIVITY_AFTER_DEADLINE");
    await setDatabaseRiskClock(db, T0);
    await addEvent(edge, { source_id: edgeSource });
  });

  it("G6.7 an order event needs an own, non-rejected order labelled with its type", async () => {
    const w = await newWorld();
    const lc = await openLifecycle("EVALUATION", w);
    const base = { source_type: "ORDER", event_kind: "ORDER_ACCEPTED" };
    await expectTag(
      addEvent(lc, { ...base, source_id: randomUUID(), reason_code: "MARKET" }),
      "ACCOUNT_ACTIVITY_SOURCE",
    );
    const foreign = await order((await newWorld()).evalAccount);
    await expectTag(
      addEvent(lc, { ...base, source_id: foreign, reason_code: "MARKET" }),
      "ACCOUNT_ACTIVITY_SOURCE",
    );
    const rejected = await order(lc.account, "MARKET", "REJECTED");
    await expectTag(
      addEvent(lc, { ...base, source_id: rejected, reason_code: "MARKET" }),
      "ACCOUNT_ACTIVITY_SOURCE",
    );
    const limit = await order(lc.account, "LIMIT");
    await expectTag(
      addEvent(lc, { ...base, source_id: limit, reason_code: "MARKET" }),
      "ACCOUNT_ACTIVITY_SOURCE",
    );
    await addEvent(lc, { ...base, source_id: limit, reason_code: "LIMIT" });
  });

  it("G6.8 an execution event needs an existing execution of the same account", async () => {
    const lc = await openLifecycle("EVALUATION", await newWorld());
    await expectTag(addEvent(lc, { source_id: randomUUID() }), "ACCOUNT_ACTIVITY_SOURCE");
    const foreign = await execution((await newWorld()).evalAccount);
    await expectTag(addEvent(lc, { source_id: foreign }), "ACCOUNT_ACTIVITY_SOURCE");
  });

  it("G6.9 TRADE_OPENED needs an OPEN execution without close reason and reason code OPEN", async () => {
    const lc = await openLifecycle("EVALUATION", await newWorld());
    await expectTag(
      addEvent(lc, { source_id: await exec(lc, "CLOSE") }),
      "ACCOUNT_ACTIVITY_SOURCE",
    );
    await expectTag(
      addEvent(lc, { source_id: await exec(lc, "OPEN", "MANUAL") }),
      "ACCOUNT_ACTIVITY_SOURCE",
    );
    await expectTag(
      addEvent(lc, { source_id: await exec(lc), reason_code: "FILL" }),
      "ACCOUNT_ACTIVITY_SOURCE",
    );
  });

  it("G6.10 TRADE_CLOSED qualifies only for trader-authored closes; platform closes never do", async () => {
    const lc = await openLifecycle("EVALUATION", await newWorld());
    const close = (type: string, reason: string | null, code: string) =>
      exec(lc, type, reason).then((source_id) =>
        addEvent(lc, { source_id, event_kind: "TRADE_CLOSED", reason_code: code }),
      );
    for (const platform of [
      "BREACH_LIQUIDATION",
      "NEWS_WINDOW",
      "COMPETITION_END",
      "FRIDAY_SESSION_CLOSE",
    ]) {
      await expectTag(close("CLOSE", platform, platform), "ACCOUNT_ACTIVITY_SOURCE");
    }
    await expectTag(close("CLOSE", null, "MANUAL"), "ACCOUNT_ACTIVITY_SOURCE");
    await expectTag(close("OPEN", "MANUAL", "MANUAL"), "ACCOUNT_ACTIVITY_SOURCE");
    await expectTag(close("LIQUIDATION", "MANUAL", "MANUAL"), "ACCOUNT_ACTIVITY_SOURCE");
    await expectTag(close("CLOSE", "MANUAL", "STOP_LOSS"), "ACCOUNT_ACTIVITY_SOURCE");
    await close("CLOSE", "MANUAL", "MANUAL");
    await close("PARTIAL_CLOSE", "MANUAL", "MANUAL");
    await close("SL", "STOP_LOSS", "STOP_LOSS");
    await close("TP", "TAKE_PROFIT", "TAKE_PROFIT");
  });

  it("G6.11 an unmapped (account, lifecycle) pair is refused by the foreign key after the guard", async () => {
    const w = await newWorld();
    const lc = await openLifecycle("EVALUATION", w);
    const unmapped = await addAccount(w.userId, "CHALLENGE");
    await expectCode(
      addEvent({ ...lc, account: unmapped }, { source_id: await execution(unmapped) }),
      "23503",
      "account_activity_events_account_lifecycle_fk",
    );
  });

  it("G6.12 a fully valid event is accepted", async () => {
    const lc = await openLifecycle("FUNDED", await newWorld());
    const id = await addEvent(lc);
    const stored = (
      await q("SELECT actor_class, reason_code FROM account_activity_events WHERE id=$1", [id])
    ).rows[0] as Row;
    expect(stored).toEqual({ actor_class: "TRADER", reason_code: "OPEN" });
  });

  it("G6.13 events are never updated or deleted", async () => {
    const lc = await openLifecycle("EVALUATION", await newWorld());
    const id = await addEvent(lc);
    await expectTag(
      q("UPDATE account_activity_events SET source_version = 1 WHERE id=$1", [id]),
      "AUDIT_EVIDENCE_IMMUTABLE",
    );
    await expectTag(
      q("DELETE FROM account_activity_events WHERE id=$1", [id]),
      "AUDIT_EVIDENCE_IMMUTABLE",
    );
  });
});
