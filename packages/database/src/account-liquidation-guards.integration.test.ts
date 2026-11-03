/**
 * PV-ROLLING-MODEL-002 Phase 2, design section 8.2 File 4: tables 5 and 6
 * (`account_liquidation_intents`, `account_liquidation_attempts`): every K5.x, K6.x and G7.x to G10.x.
 * Written from design sections 3, 4 and 8 only. Every case title starts with its rule ID.
 *
 * Conventions (design 8.1): fixed `setDatabaseRiskClock` instant; K-rules assert `{ code, constraint }`;
 * G-rules assert SQLSTATE 23514 and the `^TAG:` prefix of the message, never the wording.
 *
 * Fixtures that need a guard out of the way run inside a transaction that is always rolled back
 * (`sandbox`) on this disposable database: a trigger disabled there is restored by the rollback
 * and never leaks to another case. Migration 0062 widened `trade_executions_close_reason_check`, so
 * the positive SETTLED / PARTIALLY_SETTLED path (G10.5 to G10.8) runs on the real, committed schema.
 */
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  plantTradingAccounts,
  plantUsers,
  setDatabaseRiskClock,
  type IsolatedTestDatabase,
} from "./test-utils/index.js";

const migrationsFolder = fileURLToPath(new URL("./migrations", import.meta.url));

// ---------------------------------------------------------------------------------------------
// Local fixture kit
// ---------------------------------------------------------------------------------------------
type Stmt = readonly [string, readonly unknown[]];
interface PgError {
  readonly code?: string;
  readonly constraint?: string;
  readonly message: string;
}
type Run = (
  text: string,
  params?: readonly unknown[],
) => Promise<{ readonly error?: PgError; readonly rows: Record<string, unknown>[] }>;
class Raw {
  constructor(readonly sql: string) {}
}

const T0 = new Date("2026-10-01T12:00:00.000Z");
const MIN = 60_000;
const HOUR = 3_600_000;
const at = (ms: number): Date => new Date(T0.getTime() + ms);
const TYPE: Record<string, string> = {
  id: "uuid",
  lifecycle_id: "uuid",
  trading_account_id: "uuid",
  cause: "text",
  source_generation_key: "text",
  required_at: "timestamptz",
  state: "text",
  available_at: "timestamptz",
  lease_owner: "text",
  lease_token: "uuid",
  lease_until: "timestamptz",
  attempts: "integer",
  last_error_code: "text",
  completion_proof: "jsonb",
  completion_proof_sha256: "text",
  reconciled_at: "timestamptz",
  created_at: "timestamptz",
  updated_at: "timestamptz",
  version: "bigint",
  intent_id: "uuid",
  position_id: "uuid",
  position_version: "bigint",
  requested_volume: "numeric",
  close_command_id: "text",
  outcome: "text",
  trade_execution_id: "uuid",
  executed_volume: "numeric",
  error_code: "text",
  evidence: "jsonb",
  resolved_at: "timestamptz",
  status: "text",
  open_volume: "numeric",
  closed_at: "timestamptz",
};

let db: IsolatedTestDatabase;
const q = (text: string, params: readonly unknown[] = []) => db.client.query(text, params);
const run = (stmt: Stmt) => q(stmt[0], stmt[1]);

function ins(table: string, values: Record<string, unknown>, tail = ""): Stmt {
  const cols = Object.keys(values);
  const params: unknown[] = [];
  const marks = cols.map((c) => {
    const v = values[c];
    if (v instanceof Raw) return v.sql;
    params.push(TYPE[c] === "jsonb" && v !== null ? JSON.stringify(v) : v);
    return `$${params.length}::${TYPE[c]}`;
  });
  return [`INSERT INTO ${table}(${cols.join(",")}) VALUES (${marks.join(",")})${tail}`, params];
}

function upd(table: string, id: string, values: Record<string, unknown>): Stmt {
  const params: unknown[] = [];
  const sets = Object.keys(values).map((c) => {
    const v = values[c];
    if (v instanceof Raw) return `${c}=${v.sql}`;
    params.push(TYPE[c] === "jsonb" && v !== null ? JSON.stringify(v) : v);
    return `${c}=$${params.length}::${TYPE[c]}`;
  });
  params.push(id);
  return [`UPDATE ${table} SET ${sets.join(",")} WHERE id=$${params.length}::uuid`, params];
}

async function raised(promise: Promise<unknown>): Promise<PgError> {
  try {
    await promise;
  } catch (error) {
    return error as PgError;
  }
  throw new Error("expected the statement to be refused");
}

/** G-rule: SQLSTATE 23514 and a `TAG:` message prefix. */
function expectG(error: PgError | undefined, tag: string): void {
  expect(error, `expected refusal ${tag}`).toBeDefined();
  expect(error?.code).toBe("23514");
  expect(error?.message).toMatch(new RegExp(`^${tag}:`));
}
/** K-rule: SQLSTATE plus the constraint (or unique index) name. */
function expectK(error: PgError | undefined, code: string, constraint: string): void {
  expect(error, `expected ${constraint}`).toBeDefined();
  expect({ code: error?.code, constraint: error?.constraint }).toEqual({ code, constraint });
}
/** A CHECK refusal with no tag (a CHECK message never starts with a rule tag). */
function expectUntaggedCheck(error: PgError | undefined, constraint: string): void {
  expectK(error, "23514", constraint);
  expect(error?.message).not.toMatch(/^[A-Z][A-Z_]+:/);
}

/** Runs statements in a transaction that is always rolled back; each statement is isolated by a savepoint. */
async function sandbox(prep: readonly string[], body: (r: Run) => Promise<void>): Promise<void> {
  const client = await db.client.pool.connect();
  try {
    await client.query("BEGIN");
    for (const statement of prep) await client.query(statement);
    const r: Run = async (text, params = []) => {
      await client.query("SAVEPOINT sandbox_statement");
      try {
        const result = await client.query(text, [...params]);
        await client.query("RELEASE SAVEPOINT sandbox_statement");
        return { rows: result.rows as Record<string, unknown>[] };
      } catch (error) {
        await client.query("ROLLBACK TO SAVEPOINT sandbox_statement");
        return { error: error as PgError, rows: [] };
      }
    };
    await body(r);
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    client.release();
  }
}
const DISABLE = (table: string, trigger: string) =>
  `ALTER TABLE ${table} DISABLE TRIGGER ${trigger}`;

interface Journey {
  readonly userId: string;
  readonly accountId: string;
  readonly challengeId: string;
  readonly lifecycleId: string;
}
type JourneyState = "PENDING_ACTIVATION" | "OPEN" | "PERMANENTLY_CLOSED" | "COMPLETED";
let baseNumber = 1000;

/** User, CHALLENGE account, challenge chain, attempt, EVALUATION lifecycle, mapping ordinal 1. */
async function journey(state: JourneyState = "OPEN"): Promise<Journey> {
  const userId = randomUUID();
  const accountId = randomUUID();
  const challengeId = randomUUID();
  const lifecycleId = randomUUID();
  await plantUsers(db.client, [{ id: userId }], T0);
  await plantTradingAccounts(db.client, [{ id: accountId, userId, purpose: "CHALLENGE" }], T0);
  const [checkout, order, phase] = [randomUUID(), randomUUID(), randomUUID()];
  const product = (
    await q(
      "SELECT id::text, base_price::text FROM challenge_products WHERE account_size=10000 AND billing_kind='WEEKLY' ORDER BY id LIMIT 1",
    )
  ).rows[0] as { id: string };
  const model = (
    await q(
      "SELECT m.id::text AS model, v.id::text AS version FROM challenge_models m JOIN challenge_model_rule_versions v ON v.model_id=m.id ORDER BY v.rule_version DESC LIMIT 1",
    )
  ).rows[0] as { model: string; version: string };
  await q(
    `INSERT INTO challenge_checkouts(id,public_checkout_id,user_id,challenge_product_id,product_snapshot,quantity,
       unit_base_amount,unit_discount_amount,unit_final_amount,total_base_amount,total_discount_amount,total_final_amount,
       currency,code_application_type,status,idempotency_key,request_fingerprint,created_at,updated_at,completed_at,version)
     VALUES ($1,$2,$3,$4,'{}',1,10,0,10,10,0,10,'USD','NONE','COMPLETED',$5,$6,$7,$7,$7,0)`,
    [checkout, randomUUID(), userId, product.id, randomUUID(), randomUUID(), T0],
  );
  await q(
    `INSERT INTO challenge_orders(id,public_order_id,checkout_id,user_id,challenge_product_id,product_snapshot,
       base_amount,discount_amount,final_amount,currency,code_application_type,status,created_at,updated_at,completed_at,version)
     VALUES ($1,$2,$3,$4,$5,'{}',10,0,10,'USD','NONE','COMPLETED',$6,$6,$6,0)`,
    [order, randomUUID(), checkout, userId, product.id, T0],
  );
  await q(
    `INSERT INTO challenges(id,user_id,challenge_order_id,challenge_type,challenge_model_id,model_rule_version_id,
       original_account_size,product_version,current_phase_number,status,created_at,version)
     VALUES ($1,$2,$3,'ONE_STEP',$4,$5,10000,1,1,'ACTIVE',$6,0)`,
    [challengeId, userId, order, model.model, model.version, T0],
  );
  await q(
    `INSERT INTO challenge_phases(id,challenge_id,phase_number,rule_snapshot,profit_target_pct,status,created_at)
     VALUES ($1,$2,1,'{"version":1}'::jsonb,12,'PENDING',$3)`,
    [phase, challengeId, T0],
  );
  await q(
    `INSERT INTO challenge_phase_attempts(id,challenge_phase_id,attempt_number,trading_account_id,public_account_id,base_public_number,status,created_at)
     VALUES ($1,$2,1,$3::uuid,'FX-'||replace($3::text,'-',''),$4,'ACTIVE',$5)`,
    [randomUUID(), phase, accountId, baseNumber++, T0],
  );
  await q(
    "INSERT INTO account_lifecycles(id,scope,challenge_id,state,version) VALUES ($1,'EVALUATION',$2,'PENDING_ACTIVATION',0)",
    [lifecycleId, challengeId],
  );
  await q(
    "INSERT INTO account_lifecycle_accounts(trading_account_id,lifecycle_id,ordinal) VALUES ($1,$2,1)",
    [accountId, lifecycleId],
  );
  if (state !== "PENDING_ACTIVATION") {
    const activated = at(-24 * HOUR);
    await q(
      `UPDATE account_lifecycles SET state='OPEN', activated_at=$2, inactivity_deadline_at=$2::timestamptz + interval '240 hours', version=version+1 WHERE id=$1`,
      [lifecycleId, activated],
    );
  }
  if (state === "PERMANENTLY_CLOSED") {
    await q(
      `UPDATE account_lifecycles SET state='PERMANENTLY_CLOSED', terminal_effective_at=$2, terminal_recorded_at=$3,
         terminal_reasons=ARRAY['RISK_BREACH']::text[], version=version+1 WHERE id=$1`,
      [lifecycleId, at(-HOUR), T0],
    );
  }
  if (state === "COMPLETED") {
    await q(
      "UPDATE account_lifecycles SET state='COMPLETED', completed_at=$2, version=version+1 WHERE id=$1",
      [lifecycleId, T0],
    );
  }
  return { userId, accountId, challengeId, lifecycleId };
}

function intentStmt(
  j: Pick<Journey, "accountId" | "lifecycleId">,
  extra: Record<string, unknown> = {},
): Stmt {
  return ins("account_liquidation_intents", {
    id: randomUUID(),
    lifecycle_id: j.lifecycleId,
    trading_account_id: j.accountId,
    cause: "SUBSCRIPTION_EXPIRY",
    source_generation_key: `gen-${randomUUID()}`,
    required_at: at(-MIN),
    available_at: T0,
    ...extra,
  });
}
async function newIntent(j: Journey, extra: Record<string, unknown> = {}): Promise<string> {
  const id = randomUUID();
  await run(intentStmt(j, { id, ...extra }));
  return id;
}

const LEASED_STATES = new Set(["CANCELLING", "CLOSING"]);
/** The UPDATE that moves an intent to `to` with the lease columns that K5.8 requires. */
async function moveStmt(
  id: string,
  to: string,
  extra: Record<string, unknown> = {},
): Promise<Stmt> {
  const current = (
    await q("SELECT state, lease_token FROM account_liquidation_intents WHERE id=$1", [id])
  ).rows[0] as { state: string; lease_token: string | null };
  const set: Record<string, unknown> = { state: to, version: new Raw("version+1") };
  if (LEASED_STATES.has(to)) {
    if (!LEASED_STATES.has(current.state)) {
      set["lease_owner"] = "worker-1";
      set["lease_token"] = randomUUID();
      set["lease_until"] = at(5 * MIN);
    }
  } else {
    set["lease_owner"] = null;
    set["lease_token"] = null;
    set["lease_until"] = null;
  }
  if (to === "RECONCILED") {
    return [
      `UPDATE account_liquidation_intents i SET state='RECONCILED', version=i.version+1, lease_owner=NULL, lease_token=NULL,
         lease_until=NULL, completion_proof=p.p, completion_proof_sha256=encode(sha256(convert_to(p.p::text,'UTF8')),'hex')
       FROM (SELECT '{"flat":true}'::jsonb AS p) p WHERE i.id=$1::uuid`,
      [id],
    ];
  }
  return upd("account_liquidation_intents", id, { ...set, ...extra });
}
async function moveTo(id: string, ...states: string[]): Promise<void> {
  for (const state of states) await run(await moveStmt(id, state));
}
const PATH: Record<string, string[]> = {
  REQUIRED: [],
  CANCELLING: ["CANCELLING"],
  CLOSING: ["CANCELLING", "CLOSING"],
  WAITING_EXECUTABLE_MARKET: ["CANCELLING", "WAITING_EXECUTABLE_MARKET"],
  RETRY_REQUIRED: ["CANCELLING", "RETRY_REQUIRED"],
};
async function intentAt(j: Journey, state: string): Promise<string> {
  const id = await newIntent(j);
  await moveTo(id, ...(PATH[state] ?? []));
  return id;
}
const stateOf = async (id: string): Promise<string> =>
  (
    (await q("SELECT state FROM account_liquidation_intents WHERE id=$1", [id])).rows[0] as {
      state: string;
    }
  ).state;

async function newPosition(
  accountId: string,
  o: { status?: string; open?: string; version?: number } = {},
): Promise<string> {
  const id = randomUUID();
  const status = o.status ?? "OPEN";
  await q(
    `INSERT INTO positions(id,trading_account_id,symbol,side,initial_volume,open_volume,entry_price,opened_at,closed_at,status,version)
     VALUES ($1,$2,'EURUSD','BUY',10,$3,1.1,$4,$5,$6,$7)`,
    [
      id,
      accountId,
      status === "CLOSED" ? "0" : (o.open ?? "2.00000000"),
      T0,
      status === "CLOSED" ? T0 : null,
      status,
      o.version ?? 0,
    ],
  );
  return id;
}
async function newOrder(accountId: string, status: string): Promise<void> {
  await q(
    `INSERT INTO orders(id,trading_account_id,client_command_id,order_type,side,symbol,requested_volume,status,created_at)
     VALUES ($1,$2,$3,'MARKET','BUY','EURUSD',1,$4,$5)`,
    [randomUUID(), accountId, randomUUID(), status, T0],
  );
}

/** Intent in CLOSING with one OPEN position (2.0 lots at version 0). */
async function closing(j: Journey, open = "2.00000000") {
  const intentId = await intentAt(j, "CLOSING");
  const positionId = await newPosition(j.accountId, { open });
  return { intentId, positionId };
}
function attemptStmt(
  intentId: string,
  positionId: string,
  extra: Record<string, unknown> = {},
): Stmt {
  return ins("account_liquidation_attempts", {
    id: randomUUID(),
    intent_id: intentId,
    position_id: positionId,
    position_version: 0,
    requested_volume: "1.00000000",
    close_command_id: `close-${randomUUID()}`,
    ...extra,
  });
}
async function newAttempt(
  intentId: string,
  positionId: string,
  extra: Record<string, unknown> = {},
): Promise<string> {
  const id = randomUUID();
  await run(attemptStmt(intentId, positionId, { id, ...extra }));
  return id;
}
function execStmt(
  accountId: string,
  positionId: string | null,
  o: { volume?: string; reference?: string | null; reason?: string | null } = {},
): [Stmt, string] {
  const id = randomUUID();
  return [
    [
      `INSERT INTO trade_executions(id,trading_account_id,position_id,execution_type,close_reason,symbol,side,volume,execution_price,provider_reference,executed_at,created_at)
       VALUES ($1,$2,$3,'CLOSE',$4,'EURUSD','SELL',$5,1.1,$6,$7,$7)`,
      [
        id,
        accountId,
        positionId,
        o.reason ?? null,
        o.volume ?? "1.00000000",
        o.reference ?? null,
        T0,
      ],
    ],
    id,
  ];
}
const RESOLVE_SETTLED = (id: string, exec: string, executed = "1.00000000") =>
  upd("account_liquidation_attempts", id, {
    outcome: "SETTLED",
    trade_execution_id: exec,
    executed_volume: executed,
    resolved_at: T0,
  });
const RESOLVE_FAILED = (id: string, code = "CLOSE_REJECTED") =>
  upd("account_liquidation_attempts", id, { outcome: "FAILED", error_code: code });
const isoOf = (v: unknown) => (v as Date).toISOString();

// ---------------------------------------------------------------------------------------------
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

// ---------------------------------------------------------------------------------------------
describe("table 5 account_liquidation_intents: constraints (K5)", () => {
  it("K5.1 (lifecycle, cause, source key) is unique", async () => {
    const j = await journey();
    await run(intentStmt(j, { source_generation_key: "dup" }));
    expectK(
      await raised(run(intentStmt(j, { source_generation_key: "dup" }))),
      "23505",
      "account_liquidation_intents_source_unique",
    );
    // The same key under another cause is a different duty.
    await run(intentStmt(j, { source_generation_key: "dup", cause: "EVALUATION_QUALIFICATION" }));
  });

  it("K5.2 cause is one of the three vocabulary values", async () => {
    const j = await journey();
    expectK(
      await raised(run(intentStmt(j, { cause: "BREACH_LIQUIDATION" }))),
      "23514",
      "account_liquidation_intents_cause_check",
    );
    for (const cause of ["SUBSCRIPTION_EXPIRY", "EVALUATION_QUALIFICATION"])
      await run(intentStmt(j, { cause }));
  });

  it("K5.3 state is one of the six liquidation states", async () => {
    const j = await journey();
    await sandbox(
      [DISABLE("account_liquidation_intents", "account_liquidation_intents_insert_guard")],
      async (r) => {
        const [text, params] = intentStmt(j, { state: "DONE" });
        expectK((await r(text, params)).error, "23514", "account_liquidation_intents_state_check");
      },
    );
  });

  it("K5.4 source_generation_key has 1 to 300 characters", async () => {
    const j = await journey();
    for (const key of ["", "k".repeat(301)])
      expectK(
        await raised(run(intentStmt(j, { source_generation_key: key }))),
        "23514",
        "account_liquidation_intents_source_key_check",
      );
    for (const key of ["k", "k".repeat(300)])
      await run(intentStmt(j, { source_generation_key: key }));
  });

  it("K5.5 required_at cannot be later than created_at (the DB clock)", async () => {
    const j = await journey();
    expectK(
      await raised(run(intentStmt(j, { required_at: at(1) }))),
      "23514",
      "account_liquidation_intents_required_check",
    );
    await run(intentStmt(j, { required_at: T0 }));
  });

  it("K5.6 lease_owner, lease_token and lease_until are all NULL or all set", async () => {
    const j = await journey();
    for (const partial of [{ lease_owner: "w" }, { lease_until: at(MIN) }])
      expectK(
        await raised(run(intentStmt(j, partial))),
        "23514",
        "account_liquidation_intents_lease_check",
      );
    const id = await newIntent(j);
    const [text, params] = upd("account_liquidation_intents", id, {
      lease_until: at(MIN),
      version: new Raw("version+1"),
    });
    expectK(await raised(q(text, params)), "23514", "account_liquidation_intents_lease_check");
  });

  it("K5.7 lease_owner is NULL or 1 to 200 characters", async () => {
    const j = await journey();
    await sandbox(
      [DISABLE("account_liquidation_intents", "account_liquidation_intents_insert_guard")],
      async (r) => {
        for (const owner of ["", "o".repeat(201)]) {
          const [text, params] = intentStmt(j, {
            state: "CANCELLING",
            lease_owner: owner,
            lease_token: randomUUID(),
            lease_until: at(MIN),
          });
          expectK(
            (await r(text, params)).error,
            "23514",
            "account_liquidation_intents_lease_owner_check",
          );
        }
        const [text, params] = intentStmt(j, {
          state: "CANCELLING",
          lease_owner: "o".repeat(200),
          lease_token: randomUUID(),
          lease_until: at(MIN),
        });
        expect((await r(text, params)).error).toBeUndefined();
      },
    );
  });

  it("K5.8 CANCELLING and CLOSING carry a lease; the other four states carry none", async () => {
    const j = await journey();
    // REQUIRED to CANCELLING without claiming a lease.
    const required = await newIntent(j);
    const noLease = upd("account_liquidation_intents", required, {
      state: "CANCELLING",
      version: new Raw("version+1"),
    });
    expectK(await raised(q(...noLease)), "23514", "account_liquidation_intents_lease_state_check");
    // CANCELLING to WAITING_EXECUTABLE_MARKET keeping the lease.
    const cancelling = await intentAt(j, "CANCELLING");
    const kept = upd("account_liquidation_intents", cancelling, {
      state: "WAITING_EXECUTABLE_MARKET",
      version: new Raw("version+1"),
    });
    expectK(await raised(q(...kept)), "23514", "account_liquidation_intents_lease_state_check");
    // CLOSING with the lease cleared.
    const closingId = await intentAt(j, "CLOSING");
    const cleared = upd("account_liquidation_intents", closingId, {
      lease_owner: null,
      lease_token: null,
      lease_until: null,
      version: new Raw("version+1"),
    });
    expectK(await raised(q(...cleared)), "23514", "account_liquidation_intents_lease_state_check");
  });

  it("K5.9 attempts cannot be negative", async () => {
    const j = await journey();
    await sandbox(
      [DISABLE("account_liquidation_intents", "account_liquidation_intents_insert_guard")],
      async (r) => {
        const [text, params] = intentStmt(j, { attempts: -1 });
        expectK(
          (await r(text, params)).error,
          "23514",
          "account_liquidation_intents_attempts_check",
        );
      },
    );
  });

  it("K5.10 last_error_code is NULL or a safe code", async () => {
    const j = await journey();
    const id = await newIntent(j);
    for (const code of ["bad code", "9LEADING_DIGIT", "X".repeat(65)])
      expectK(
        await raised(
          q(
            ...upd("account_liquidation_intents", id, {
              last_error_code: code,
              version: new Raw("version+1"),
            }),
          ),
        ),
        "23514",
        "account_liquidation_intents_error_code_check",
      );
    await q(
      ...upd("account_liquidation_intents", id, {
        last_error_code: "PROVIDER_TIMEOUT",
        version: new Raw("version+1"),
      }),
    );
  });

  it("K5.11 RECONCILED needs reconciled_at, a JSON-object proof and its exact SHA-256", async () => {
    const j = await journey();
    const noProof = await intentAt(j, "CANCELLING");
    const clear = {
      lease_owner: null,
      lease_token: null,
      lease_until: null,
      version: new Raw("version+1"),
    };
    expectK(
      await raised(
        q(...upd("account_liquidation_intents", noProof, { state: "RECONCILED", ...clear })),
      ),
      "23514",
      "account_liquidation_intents_completion_check",
    );
    // An array is not an object even with the right hash.
    const array = await intentAt(j, "CANCELLING");
    expectK(
      await raised(
        q(
          `UPDATE account_liquidation_intents i SET state='RECONCILED', version=i.version+1, lease_owner=NULL, lease_token=NULL, lease_until=NULL,
             completion_proof=p.p, completion_proof_sha256=encode(sha256(convert_to(p.p::text,'UTF8')),'hex')
           FROM (SELECT '[1]'::jsonb AS p) p WHERE i.id=$1`,
          [array],
        ),
      ),
      "23514",
      "account_liquidation_intents_completion_check",
    );
    // A proof on a duty that is not RECONCILED.
    const early = await intentAt(j, "CANCELLING");
    expectK(
      await raised(
        q(
          ...upd("account_liquidation_intents", early, {
            completion_proof: { a: 1 },
            version: new Raw("version+1"),
          }),
        ),
      ),
      "23514",
      "account_liquidation_intents_completion_check",
    );
    // reconciled_at (the DB clock) earlier than created_at.
    const backwards = await intentAt(j, "CANCELLING");
    await setDatabaseRiskClock(db, at(-HOUR));
    expectK(
      await raised(q(...(await moveStmt(backwards, "RECONCILED")))),
      "23514",
      "account_liquidation_intents_completion_check",
    );
    await setDatabaseRiskClock(db, T0);
    await q(...(await moveStmt(backwards, "RECONCILED")));
    expect(await stateOf(backwards)).toBe("RECONCILED");
  });

  it("K5.12 version cannot be negative", async () => {
    const j = await journey();
    await sandbox(
      [DISABLE("account_liquidation_intents", "account_liquidation_intents_insert_guard")],
      async (r) => {
        const [text, params] = intentStmt(j, { version: -1 });
        expectK(
          (await r(text, params)).error,
          "23514",
          "account_liquidation_intents_version_check",
        );
      },
    );
  });

  it("K5.13 (trading_account_id, lifecycle_id) must be a recorded mapping", async () => {
    const j = await journey();
    const other = randomUUID();
    await plantTradingAccounts(
      db.client,
      [{ id: other, userId: j.userId, purpose: "CHALLENGE" }],
      T0,
    );
    expectK(
      await raised(run(intentStmt({ accountId: other, lifecycleId: j.lifecycleId }))),
      "23503",
      "account_liquidation_intents_account_lifecycle_fk",
    );
  });
});

// ---------------------------------------------------------------------------------------------
describe("table 5: insert guard (G7)", () => {
  it("G7.1 a row with the same natural key passes through (23505, or ON CONFLICT DO NOTHING is a no-op)", async () => {
    const j = await journey();
    await run(intentStmt(j, { source_generation_key: "same" }));
    expectK(
      await raised(run(intentStmt(j, { source_generation_key: "same" }))),
      "23505",
      "account_liquidation_intents_source_unique",
    );
    const [text, params] = ins(
      "account_liquidation_intents",
      {
        id: randomUUID(),
        lifecycle_id: j.lifecycleId,
        trading_account_id: j.accountId,
        cause: "SUBSCRIPTION_EXPIRY",
        source_generation_key: "same",
        required_at: at(-MIN),
        available_at: T0,
      },
      " ON CONFLICT DO NOTHING",
    );
    expect((await q(text, params)).rowCount).toBe(0);
  });

  it("G7.2 an intent is created REQUIRED at version 0, unleased, with no attempts or error", async () => {
    const j = await journey();
    const variants: Record<string, unknown>[] = [
      { state: "CANCELLING", lease_owner: "w", lease_token: randomUUID(), lease_until: at(MIN) },
      { state: "WAITING_EXECUTABLE_MARKET" },
      { version: 1 },
      { attempts: 1 },
      { lease_owner: "w", lease_token: randomUUID(), lease_until: at(MIN) },
      { last_error_code: "SOME_ERROR" },
    ];
    for (const variant of variants)
      expectG(await raised(run(intentStmt(j, variant))), "ACCOUNT_LIQUIDATION_INTENT_INSERT");
  });

  it("G7.3 a missing lifecycle passes through to the composite foreign key", async () => {
    const j = await journey();
    expectK(
      await raised(run(intentStmt({ accountId: j.accountId, lifecycleId: randomUUID() }))),
      "23503",
      "account_liquidation_intents_account_lifecycle_fk",
    );
  });

  it("G7.4 a duty is refused on a PENDING_ACTIVATION or a COMPLETED lifecycle", async () => {
    for (const state of ["PENDING_ACTIVATION", "COMPLETED"] as const) {
      const j = await journey(state);
      expectG(await raised(run(intentStmt(j))), "ACCOUNT_LIQUIDATION_LIFECYCLE_STATE");
    }
  });

  it("G7.5 ACCOUNT_TERMINATION needs a PERMANENTLY_CLOSED lifecycle", async () => {
    const open = await journey("OPEN");
    expectG(
      await raised(run(intentStmt(open, { cause: "ACCOUNT_TERMINATION" }))),
      "ACCOUNT_LIQUIDATION_CAUSE",
    );
    const closed = await journey("PERMANENTLY_CLOSED");
    await run(intentStmt(closed, { cause: "ACCOUNT_TERMINATION" }));
  });

  it("G7.6 required_at later than the DB clock is refused by CHECK K5.5 (untagged)", async () => {
    const j = await journey();
    expectUntaggedCheck(
      await raised(run(intentStmt(j, { required_at: at(MIN) }))),
      "account_liquidation_intents_required_check",
    );
  });

  it("G7.7 an account that is not mapped to the lifecycle is refused by the composite foreign key", async () => {
    const a = await journey();
    const b = await journey();
    expectK(
      await raised(run(intentStmt({ accountId: b.accountId, lifecycleId: a.lifecycleId }))),
      "23503",
      "account_liquidation_intents_account_lifecycle_fk",
    );
  });

  it("G7.8 SUBSCRIPTION_EXPIRY and EVALUATION_QUALIFICATION are allowed on OPEN and PERMANENTLY_CLOSED; created_at and updated_at take the DB clock", async () => {
    for (const state of ["OPEN", "PERMANENTLY_CLOSED"] as const) {
      const j = await journey(state);
      for (const cause of ["SUBSCRIPTION_EXPIRY", "EVALUATION_QUALIFICATION"]) {
        const id = await newIntent(j, {
          cause,
          created_at: new Date("2020-01-01T00:00:00Z"),
          updated_at: new Date("2020-01-01T00:00:00Z"),
        });
        const row = (
          await q(
            "SELECT created_at, updated_at, state, version FROM account_liquidation_intents WHERE id=$1",
            [id],
          )
        ).rows[0]!;
        expect([
          isoOf(row["created_at"]),
          isoOf(row["updated_at"]),
          row["state"],
          String(row["version"]),
        ]).toEqual([T0.toISOString(), T0.toISOString(), "REQUIRED", "0"]);
      }
    }
    const closed = await journey("PERMANENTLY_CLOSED");
    expect(await newIntent(closed, { cause: "ACCOUNT_TERMINATION" })).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------------------------
describe("table 5: update guard (G8)", () => {
  it("G8.1 DELETE is refused", async () => {
    const id = await newIntent(await journey());
    expectG(
      await raised(q("DELETE FROM account_liquidation_intents WHERE id=$1", [id])),
      "ACCOUNT_LIQUIDATION_INTENT_IMMUTABLE",
    );
  });

  it("G8.2 identity columns cannot change", async () => {
    const j = await journey();
    const other = await journey();
    const id = await newIntent(j);
    const changes: Record<string, unknown>[] = [
      { id: randomUUID() },
      { lifecycle_id: other.lifecycleId },
      { trading_account_id: other.accountId },
      { cause: "EVALUATION_QUALIFICATION" },
      { source_generation_key: "renamed" },
      { required_at: at(-2 * MIN) },
      { created_at: at(-2 * MIN) },
    ];
    for (const change of changes)
      expectG(
        await raised(
          q(
            ...upd("account_liquidation_intents", id, { ...change, version: new Raw("version+1") }),
          ),
        ),
        "ACCOUNT_LIQUIDATION_INTENT_IMMUTABLE",
      );
  });

  it("G8.3 a RECONCILED intent is final (any column)", async () => {
    const id = await intentAt(await journey(), "CANCELLING");
    await moveTo(id, "RECONCILED");
    for (const change of [{ last_error_code: "LATE" }, { attempts: 1 }, { available_at: at(HOUR) }])
      expectG(
        await raised(
          q(
            ...upd("account_liquidation_intents", id, { ...change, version: new Raw("version+1") }),
          ),
        ),
        "ACCOUNT_LIQUIDATION_INTENT_FINAL",
      );
  });

  it("G8.4 version must advance by one and attempts never decrease", async () => {
    const id = await newIntent(await journey());
    for (const version of [0, 2, 5])
      expectG(
        await raised(q(...upd("account_liquidation_intents", id, { version }))),
        "ACCOUNT_LIQUIDATION_INTENT_VERSION",
      );
    await q(
      ...upd("account_liquidation_intents", id, { attempts: 3, version: new Raw("version+1") }),
    );
    expectG(
      await raised(
        q(
          ...upd("account_liquidation_intents", id, { attempts: 2, version: new Raw("version+1") }),
        ),
      ),
      "ACCOUNT_LIQUIDATION_INTENT_VERSION",
    );
  });

  it("G8.5 every allowed edge of the state graph is accepted", async () => {
    const j = await journey();
    const allowed: [string, string][] = [
      ["REQUIRED", "CANCELLING"],
      ["CANCELLING", "CLOSING"],
      ["CANCELLING", "WAITING_EXECUTABLE_MARKET"],
      ["CANCELLING", "RETRY_REQUIRED"],
      ["CANCELLING", "RECONCILED"],
      ["CLOSING", "WAITING_EXECUTABLE_MARKET"],
      ["CLOSING", "RETRY_REQUIRED"],
      ["CLOSING", "RECONCILED"],
      ["WAITING_EXECUTABLE_MARKET", "CLOSING"],
      ["WAITING_EXECUTABLE_MARKET", "RETRY_REQUIRED"],
      ["WAITING_EXECUTABLE_MARKET", "RECONCILED"],
      ["RETRY_REQUIRED", "CANCELLING"],
      ["RETRY_REQUIRED", "CLOSING"],
      ["RETRY_REQUIRED", "WAITING_EXECUTABLE_MARKET"],
      ["RETRY_REQUIRED", "RECONCILED"],
    ];
    for (const [from, to] of allowed) {
      const id = await intentAt(j, from);
      await run(await moveStmt(id, to));
      expect(await stateOf(id), `${from} -> ${to}`).toBe(to);
    }
    // Bookkeeping updates without a state move are allowed in every non-final state.
    for (const state of Object.keys(PATH)) {
      const id = await intentAt(j, state);
      await q(
        ...upd("account_liquidation_intents", id, { attempts: 1, version: new Raw("version+1") }),
      );
    }
  });

  it("G8.5 every forbidden edge is refused (REQUIRED to CLOSING or RECONCILED, CLOSING to CANCELLING, anything to REQUIRED)", async () => {
    const j = await journey();
    const forbidden: [string, string][] = [
      ["REQUIRED", "CLOSING"],
      ["REQUIRED", "RECONCILED"],
      ["REQUIRED", "WAITING_EXECUTABLE_MARKET"],
      ["REQUIRED", "RETRY_REQUIRED"],
      ["CANCELLING", "REQUIRED"],
      ["CLOSING", "CANCELLING"],
      ["CLOSING", "REQUIRED"],
      ["WAITING_EXECUTABLE_MARKET", "CANCELLING"],
      ["WAITING_EXECUTABLE_MARKET", "REQUIRED"],
      ["RETRY_REQUIRED", "REQUIRED"],
    ];
    for (const [from, to] of forbidden) {
      const id = await intentAt(j, from);
      expectG(await raised(run(await moveStmt(id, to))), "ACCOUNT_LIQUIDATION_TRANSITION");
      expect(await stateOf(id), `${from} stays`).toBe(from);
    }
  });

  it("G8.6 a claim over an unexpired lease is refused", async () => {
    const id = await intentAt(await journey(), "CANCELLING");
    const claim = upd("account_liquidation_intents", id, {
      lease_owner: "worker-2",
      lease_token: randomUUID(),
      lease_until: at(10 * MIN),
      version: new Raw("version+1"),
    });
    expectG(await raised(q(...claim)), "ACCOUNT_LIQUIDATION_LEASE_HELD");
  });

  it("G8.7 a claim whose lease_until is at or before the DB clock is refused (also over an expired lease)", async () => {
    const j = await journey();
    const required = await newIntent(j);
    for (const until of [T0, at(-MIN)])
      expectG(
        await raised(
          q(
            ...upd("account_liquidation_intents", required, {
              state: "CANCELLING",
              lease_owner: "w",
              lease_token: randomUUID(),
              lease_until: until,
              version: new Raw("version+1"),
            }),
          ),
        ),
        "ACCOUNT_LIQUIDATION_LEASE_INVALID",
      );
    const held = await intentAt(j, "CANCELLING");
    await setDatabaseRiskClock(db, at(10 * MIN));
    expectG(
      await raised(
        q(
          ...upd("account_liquidation_intents", held, {
            lease_owner: "w2",
            lease_token: randomUUID(),
            lease_until: at(9 * MIN),
            version: new Raw("version+1"),
          }),
        ),
      ),
      "ACCOUNT_LIQUIDATION_LEASE_INVALID",
    );
  });

  it("G8.8 a claim over an empty or an expired lease with a future lease_until is accepted", async () => {
    const j = await journey();
    const empty = await newIntent(j);
    await q(...(await moveStmt(empty, "CANCELLING")));
    const expired = await intentAt(j, "CANCELLING");
    await setDatabaseRiskClock(db, at(10 * MIN));
    const token = randomUUID();
    await q(
      ...upd("account_liquidation_intents", expired, {
        lease_owner: "worker-2",
        lease_token: token,
        lease_until: at(20 * MIN),
        version: new Raw("version+1"),
      }),
    );
    const row = (
      await q(
        "SELECT lease_owner, lease_token::text AS token FROM account_liquidation_intents WHERE id=$1",
        [expired],
      )
    ).rows[0];
    expect(row).toEqual({ lease_owner: "worker-2", token });
  });

  it("G8.9 the same token after lease_until passed (a stale holder) is refused", async () => {
    const id = await intentAt(await journey(), "CLOSING");
    await setDatabaseRiskClock(db, at(5 * MIN)); // equal to lease_until counts as passed
    expectG(
      await raised(
        q(
          ...upd("account_liquidation_intents", id, { attempts: 1, version: new Raw("version+1") }),
        ),
      ),
      "ACCOUNT_LIQUIDATION_LEASE_EXPIRED",
    );
    await setDatabaseRiskClock(db, at(HOUR));
    expectG(
      await raised(
        q(
          ...upd("account_liquidation_intents", id, {
            last_error_code: "LATE",
            version: new Raw("version+1"),
          }),
        ),
      ),
      "ACCOUNT_LIQUIDATION_LEASE_EXPIRED",
    );
  });

  it("G8.10 a holder cannot change its owner or shorten lease_until", async () => {
    const id = await intentAt(await journey(), "CANCELLING");
    expectG(
      await raised(
        q(
          ...upd("account_liquidation_intents", id, {
            lease_owner: "someone-else",
            version: new Raw("version+1"),
          }),
        ),
      ),
      "ACCOUNT_LIQUIDATION_LEASE_INVALID",
    );
    expectG(
      await raised(
        q(
          ...upd("account_liquidation_intents", id, {
            lease_until: at(4 * MIN),
            version: new Raw("version+1"),
          }),
        ),
      ),
      "ACCOUNT_LIQUIDATION_LEASE_INVALID",
    );
  });

  it("G8.11 the same token with an unexpired lease may move state, count attempts, set errors and renew forward", async () => {
    const id = await intentAt(await journey(), "CANCELLING");
    await q(
      ...upd("account_liquidation_intents", id, {
        attempts: 1,
        last_error_code: "PROVIDER_TIMEOUT",
        available_at: at(MIN),
        version: new Raw("version+1"),
      }),
    );
    await q(
      ...upd("account_liquidation_intents", id, {
        lease_until: at(8 * MIN),
        version: new Raw("version+1"),
      }),
    );
    await q(
      ...upd("account_liquidation_intents", id, {
        lease_until: at(8 * MIN),
        version: new Raw("version+1"),
      }),
    ); // equal is not shortened
    await q(...(await moveStmt(id, "CLOSING")));
    const row = (
      await q("SELECT state, attempts, lease_until FROM account_liquidation_intents WHERE id=$1", [
        id,
      ])
    ).rows[0]!;
    expect([row["state"], row["attempts"], isoOf(row["lease_until"])]).toEqual([
      "CLOSING",
      1,
      at(8 * MIN).toISOString(),
    ]);
  });

  it("G8.12 clearing the lease is allowed only where K5.8 allows an unleased state", async () => {
    const j = await journey();
    for (const to of ["WAITING_EXECUTABLE_MARKET", "RETRY_REQUIRED"]) {
      const id = await intentAt(j, "CLOSING");
      await run(await moveStmt(id, to));
      expect(
        (await q("SELECT lease_token FROM account_liquidation_intents WHERE id=$1", [id])).rows[0],
      ).toEqual({ lease_token: null });
    }
    const id = await intentAt(j, "CLOSING");
    expectUntaggedCheck(
      await raised(
        q(
          ...upd("account_liquidation_intents", id, {
            lease_owner: null,
            lease_token: null,
            lease_until: null,
            version: new Raw("version+1"),
          }),
        ),
      ),
      "account_liquidation_intents_lease_state_check",
    );
  });

  it("G8.13 RECONCILED is refused while an attempt of the intent is PENDING", async () => {
    const j = await journey();
    const { intentId, positionId } = await closing(j);
    const attempt = await newAttempt(intentId, positionId);
    expectG(
      await raised(run(await moveStmt(intentId, "RECONCILED"))),
      "ACCOUNT_LIQUIDATION_PENDING_ATTEMPT",
    );
    await run(RESOLVE_FAILED(attempt));
    expectG(
      await raised(run(await moveStmt(intentId, "RECONCILED"))),
      "ACCOUNT_LIQUIDATION_EXPOSURE_REMAINS",
    ); // position still OPEN
  });

  it("G8.14 RECONCILED is refused while a position is OPEN or CLOSING or an order is PENDING, ACCEPTED or TRIGGERED", async () => {
    const cases: [string, (accountId: string) => Promise<void>][] = [
      ["OPEN position", async (a) => void (await newPosition(a, { status: "OPEN" }))],
      ["CLOSING position", async (a) => void (await newPosition(a, { status: "CLOSING" }))],
      ["PENDING order", (a) => newOrder(a, "PENDING")],
      ["ACCEPTED order", (a) => newOrder(a, "ACCEPTED")],
      ["TRIGGERED order", (a) => newOrder(a, "TRIGGERED")],
    ];
    for (const [label, plant] of cases) {
      const j = await journey();
      const id = await intentAt(j, "CANCELLING");
      await plant(j.accountId);
      expectG(
        await raised(run(await moveStmt(id, "RECONCILED"))),
        "ACCOUNT_LIQUIDATION_EXPOSURE_REMAINS",
      );
      expect(await stateOf(id), label).toBe("CANCELLING");
    }
  });

  it("G8.15 RECONCILED with a missing or non-matching proof is refused by CHECK K5.11 (untagged)", async () => {
    const id = await intentAt(await journey(), "CANCELLING");
    const clear = {
      state: "RECONCILED",
      lease_owner: null,
      lease_token: null,
      lease_until: null,
      version: new Raw("version+1"),
    };
    expectUntaggedCheck(
      await raised(q(...upd("account_liquidation_intents", id, clear))),
      "account_liquidation_intents_completion_check",
    );
    expectUntaggedCheck(
      await raised(
        q(
          ...upd("account_liquidation_intents", id, {
            ...clear,
            completion_proof: { flat: true },
            completion_proof_sha256: "0".repeat(64),
          }),
        ),
      ),
      "account_liquidation_intents_completion_check",
    );
    expectUntaggedCheck(
      await raised(
        q(
          ...upd("account_liquidation_intents", id, {
            ...clear,
            completion_proof_sha256: "0".repeat(64),
          }),
        ),
      ),
      "account_liquidation_intents_completion_check",
    );
  });

  it("G8.16 a flat account with no pending attempt and a valid hashed proof reconciles; reconciled_at takes the DB clock", async () => {
    const j = await journey();
    const id = await intentAt(j, "CANCELLING");
    await newPosition(j.accountId, { status: "CLOSED" }); // history never blocks
    await newOrder(j.accountId, "FILLED");
    await newOrder(j.accountId, "CANCELLED");
    await setDatabaseRiskClock(db, at(MIN));
    await q(
      `UPDATE account_liquidation_intents i SET state='RECONCILED', version=i.version+1, lease_owner=NULL, lease_token=NULL, lease_until=NULL,
         reconciled_at='2020-01-01T00:00:00Z', completion_proof=p.p, completion_proof_sha256=encode(sha256(convert_to(p.p::text,'UTF8')),'hex')
       FROM (SELECT '{"orders":0,"positions":0}'::jsonb AS p) p WHERE i.id=$1`,
      [id],
    );
    const row = (
      await q("SELECT state, reconciled_at FROM account_liquidation_intents WHERE id=$1", [id])
    ).rows[0]!;
    expect([row["state"], isoOf(row["reconciled_at"])]).toEqual([
      "RECONCILED",
      at(MIN).toISOString(),
    ]);
  });

  it("G8.17 every allowed update sets updated_at to the DB clock", async () => {
    const id = await newIntent(await journey());
    await setDatabaseRiskClock(db, at(2 * MIN));
    await q(
      ...upd("account_liquidation_intents", id, {
        updated_at: new Date("2020-01-01T00:00:00Z"),
        attempts: 1,
        version: new Raw("version+1"),
      }),
    );
    const row = (
      await q("SELECT updated_at, created_at FROM account_liquidation_intents WHERE id=$1", [id])
    ).rows[0]!;
    expect([isoOf(row["updated_at"]), isoOf(row["created_at"])]).toEqual([
      at(2 * MIN).toISOString(),
      T0.toISOString(),
    ]);
  });
});

// ---------------------------------------------------------------------------------------------
describe("table 6 account_liquidation_attempts: constraints (K6)", () => {
  it("K6.1 (intent, position, position_version) is unique", async () => {
    const { intentId, positionId } = await closing(await journey());
    await newAttempt(intentId, positionId);
    expectK(
      await raised(run(attemptStmt(intentId, positionId))),
      "23505",
      "account_liquidation_attempts_position_unique",
    );
    // Another position of the same intent is a different key.
    const account = (
      await q("SELECT trading_account_id::text AS a FROM account_liquidation_intents WHERE id=$1", [
        intentId,
      ])
    ).rows[0]!["a"] as string;
    await newAttempt(intentId, await newPosition(account));
  });

  it("K6.2 close_command_id is unique across all attempts (another intent included)", async () => {
    const a = await closing(await journey());
    const b = await closing(await journey());
    await newAttempt(a.intentId, a.positionId, { close_command_id: "cmd-global" });
    expectK(
      await raised(run(attemptStmt(b.intentId, b.positionId, { close_command_id: "cmd-global" }))),
      "23505",
      "account_liquidation_attempts_command_unique",
    );
  });

  it("K6.3 position_version cannot be negative", async () => {
    const { intentId, positionId } = await closing(await journey());
    await sandbox(
      [DISABLE("account_liquidation_attempts", "account_liquidation_attempts_insert_guard")],
      async (r) => {
        const [text, params] = attemptStmt(intentId, positionId, { position_version: -1 });
        expectK(
          (await r(text, params)).error,
          "23514",
          "account_liquidation_attempts_position_version_check",
        );
      },
    );
  });

  it("K6.4 requested_volume must be positive and finite; executed_volume cannot be NaN", async () => {
    const { intentId, positionId } = await closing(await journey());
    expectK(
      await raised(run(attemptStmt(intentId, positionId, { requested_volume: "0" }))),
      "23514",
      "account_liquidation_attempts_volume_check",
    );
    expectK(
      await raised(run(attemptStmt(intentId, positionId, { requested_volume: "-1" }))),
      "23514",
      "account_liquidation_attempts_volume_check",
    );
    await sandbox(
      [DISABLE("account_liquidation_attempts", "account_liquidation_attempts_insert_guard")],
      async (r) => {
        const [text, params] = attemptStmt(intentId, positionId, { requested_volume: "NaN" });
        expectK(
          (await r(text, params)).error,
          "23514",
          "account_liquidation_attempts_volume_check",
        );
        const nan = attemptStmt(intentId, positionId, { executed_volume: "NaN" });
        const result = await r(nan[0], nan[1]);
        expect(result.error?.code).toBe("23514");
        expect(result.error?.constraint).toMatch(
          /^account_liquidation_attempts_(resolution|volume)_check$/,
        );
      },
    );
  });

  it("K6.5 close_command_id has 1 to 200 characters", async () => {
    const { intentId, positionId } = await closing(await journey());
    for (const command of ["", "c".repeat(201)])
      expectK(
        await raised(run(attemptStmt(intentId, positionId, { close_command_id: command }))),
        "23514",
        "account_liquidation_attempts_command_check",
      );
    await run(attemptStmt(intentId, positionId, { close_command_id: "c".repeat(200) }));
  });

  it("K6.6 outcome is PENDING, SETTLED, PARTIALLY_SETTLED or FAILED", async () => {
    const { intentId, positionId } = await closing(await journey());
    await sandbox(
      [DISABLE("account_liquidation_attempts", "account_liquidation_attempts_insert_guard")],
      async (r) => {
        const [text, params] = attemptStmt(intentId, positionId, { outcome: "DONE" });
        expectK(
          (await r(text, params)).error,
          "23514",
          "account_liquidation_attempts_outcome_check",
        );
      },
    );
  });

  it("K6.7 error_code is NULL or a safe code", async () => {
    const { intentId, positionId } = await closing(await journey());
    const id = await newAttempt(intentId, positionId);
    for (const code of ["bad code", "1ABC"])
      expectK(
        await raised(q(...RESOLVE_FAILED(id, code))),
        "23514",
        "account_liquidation_attempts_error_code_check",
      );
  });

  it("K6.8 evidence is NULL or a JSON object", async () => {
    const { intentId, positionId } = await closing(await journey());
    expectK(
      await raised(run(attemptStmt(intentId, positionId, { evidence: [1, 2] }))),
      "23514",
      "account_liquidation_attempts_evidence_check",
    );
    await newAttempt(intentId, positionId, { evidence: { quote: "executable" } });
  });

  it("K6.9 PENDING, FAILED, SETTLED and PARTIALLY_SETTLED shapes are enforced", async () => {
    const j = await journey();
    const { intentId, positionId } = await closing(j);
    // PENDING carries nothing resolved.
    expectK(
      await raised(run(attemptStmt(intentId, positionId, { error_code: "EARLY" }))),
      "23514",
      "account_liquidation_attempts_resolution_check",
    );
    expectK(
      await raised(run(attemptStmt(intentId, positionId, { executed_volume: "1" }))),
      "23514",
      "account_liquidation_attempts_resolution_check",
    );
    // FAILED needs an error code and no execution or volume.
    const id = await newAttempt(intentId, positionId);
    expectK(
      await raised(q(...upd("account_liquidation_attempts", id, { outcome: "FAILED" }))),
      "23514",
      "account_liquidation_attempts_resolution_check",
    );
    expectK(
      await raised(
        q(
          ...upd("account_liquidation_attempts", id, {
            outcome: "FAILED",
            error_code: "X",
            executed_volume: "1",
          }),
        ),
      ),
      "23514",
      "account_liquidation_attempts_resolution_check",
    );
    // resolved_at (DB clock) earlier than created_at.
    await setDatabaseRiskClock(db, at(-HOUR));
    expectK(
      await raised(q(...RESOLVE_FAILED(id))),
      "23514",
      "account_liquidation_attempts_resolution_check",
    );
    await setDatabaseRiskClock(db, T0);
    // SETTLED and PARTIALLY_SETTLED shapes, with the execution rules out of the way.
    const [execStatement, exec] = execStmt(j.accountId, positionId);
    await sandbox(
      [DISABLE("account_liquidation_attempts", "account_liquidation_attempts_guard")],
      async (r) => {
        await r(...execStatement);
        const shape = async (values: Record<string, unknown>) => {
          const [text, params] = upd("account_liquidation_attempts", id, {
            resolved_at: T0,
            ...values,
          });
          return (await r(text, params)).error;
        };
        expectK(
          await shape({ outcome: "SETTLED", trade_execution_id: exec, executed_volume: "0.5" }),
          "23514",
          "account_liquidation_attempts_resolution_check",
        );
        expectK(
          await shape({ outcome: "SETTLED", executed_volume: "1" }),
          "23514",
          "account_liquidation_attempts_resolution_check",
        );
        expectK(
          await shape({ outcome: "SETTLED", trade_execution_id: exec }),
          "23514",
          "account_liquidation_attempts_resolution_check",
        );
        expectK(
          await shape({
            outcome: "PARTIALLY_SETTLED",
            trade_execution_id: exec,
            executed_volume: "1",
          }),
          "23514",
          "account_liquidation_attempts_resolution_check",
        );
        expectK(
          await shape({
            outcome: "PARTIALLY_SETTLED",
            trade_execution_id: exec,
            executed_volume: "0",
          }),
          "23514",
          "account_liquidation_attempts_resolution_check",
        );
        expectK(
          await shape({
            outcome: "PARTIALLY_SETTLED",
            trade_execution_id: exec,
            executed_volume: "1.5",
          }),
          "23514",
          "account_liquidation_attempts_resolution_check",
        );
        expectK(
          await shape({
            outcome: "SETTLED",
            trade_execution_id: exec,
            executed_volume: "1",
            error_code: "BOTH",
          }),
          "23514",
          "account_liquidation_attempts_resolution_check",
        );
        expect(
          await shape({ outcome: "SETTLED", trade_execution_id: exec, executed_volume: "1" }),
        ).toBeUndefined();
      },
    );
  });

  it("K6.10 the intent must exist", async () => {
    const { positionId } = await closing(await journey());
    expectK(
      await raised(run(attemptStmt(randomUUID(), positionId))),
      "23503",
      "account_liquidation_attempts_intent_id_fk",
    );
  });

  it("K6.11 the position must exist", async () => {
    const { intentId } = await closing(await journey());
    expectK(
      await raised(run(attemptStmt(intentId, randomUUID()))),
      "23503",
      "account_liquidation_attempts_position_id_fk",
    );
  });

  it("K6.12 trade_execution_id must reference an execution", async () => {
    const { intentId, positionId } = await closing(await journey());
    const id = await newAttempt(intentId, positionId);
    await sandbox(
      [DISABLE("account_liquidation_attempts", "account_liquidation_attempts_guard")],
      async (r) => {
        const [text, params] = RESOLVE_SETTLED(id, randomUUID());
        expectK(
          (await r(text, params)).error,
          "23503",
          "account_liquidation_attempts_trade_execution_id_fk",
        );
      },
    );
  });

  it("K6.13 one execution settles at most one attempt (partial unique index)", async () => {
    const j = await journey();
    const { intentId, positionId } = await closing(j);
    const first = await newAttempt(intentId, positionId);
    const second = await newAttempt(intentId, await newPosition(j.accountId));
    const [execStatement, exec] = execStmt(j.accountId, positionId);
    await sandbox(
      [DISABLE("account_liquidation_attempts", "account_liquidation_attempts_guard")],
      async (r) => {
        await r(...execStatement);
        expect((await r(...RESOLVE_SETTLED(first, exec))).error).toBeUndefined();
        expectK(
          (await r(...RESOLVE_SETTLED(second, exec))).error,
          "23505",
          "account_liquidation_attempts_execution_unique",
        );
      },
    );
  });
});

// ---------------------------------------------------------------------------------------------
describe("table 6: insert guard (G9)", () => {
  it("G9.1 a duplicate position key or close_command_id passes through (23505, or ON CONFLICT DO NOTHING is a no-op)", async () => {
    const { intentId, positionId } = await closing(await journey());
    await newAttempt(intentId, positionId, { close_command_id: "cmd-1" });
    expectK(
      await raised(run(attemptStmt(intentId, positionId))),
      "23505",
      "account_liquidation_attempts_position_unique",
    );
    expectK(
      await raised(
        run(attemptStmt(intentId, positionId, { position_version: 7, close_command_id: "cmd-1" })),
      ),
      "23505",
      "account_liquidation_attempts_command_unique",
    );
    const [text, params] = ins(
      "account_liquidation_attempts",
      {
        id: randomUUID(),
        intent_id: intentId,
        position_id: positionId,
        position_version: 0,
        requested_volume: "1",
        close_command_id: "cmd-2",
      },
      " ON CONFLICT DO NOTHING",
    );
    expect((await q(text, params)).rowCount).toBe(0);
  });

  it("G9.2 an attempt is created PENDING", async () => {
    const { intentId, positionId } = await closing(await journey());
    for (const outcome of ["SETTLED", "PARTIALLY_SETTLED", "FAILED"])
      expectG(
        await raised(run(attemptStmt(intentId, positionId, { outcome }))),
        "ACCOUNT_LIQUIDATION_ATTEMPT_INSERT",
      );
  });

  it("G9.3 a missing intent or position passes through to the foreign key", async () => {
    const { intentId, positionId } = await closing(await journey());
    expectK(
      await raised(run(attemptStmt(randomUUID(), positionId))),
      "23503",
      "account_liquidation_attempts_intent_id_fk",
    );
    expectK(
      await raised(run(attemptStmt(intentId, randomUUID()))),
      "23503",
      "account_liquidation_attempts_position_id_fk",
    );
  });

  it("G9.4 attempts are recorded only while the intent is CLOSING", async () => {
    const j = await journey();
    const positionId = await newPosition(j.accountId);
    for (const state of ["REQUIRED", "CANCELLING", "WAITING_EXECUTABLE_MARKET", "RETRY_REQUIRED"]) {
      const id = await intentAt(j, state);
      expectG(await raised(run(attemptStmt(id, positionId))), "ACCOUNT_LIQUIDATION_ATTEMPT_STATE");
    }
    const reconciled = await intentAt(await journey(), "CANCELLING");
    await moveTo(reconciled, "RECONCILED");
    expectG(
      await raised(run(attemptStmt(reconciled, positionId))),
      "ACCOUNT_LIQUIDATION_ATTEMPT_STATE",
    );
  });

  it("G9.5 a foreign, closed, re-versioned or too-small position is refused", async () => {
    const j = await journey();
    const other = await journey();
    const intentId = await intentAt(j, "CLOSING");
    const foreign = await newPosition(other.accountId);
    const closed = await newPosition(j.accountId, { status: "CLOSED" });
    const open = await newPosition(j.accountId, { open: "2.00000000", version: 3 });
    for (const [position, extra] of [
      [foreign, {}],
      [closed, {}],
      [open, { position_version: 2 }],
      [open, { position_version: 3, requested_volume: "2.00000001" }],
    ] as [string, Record<string, unknown>][])
      expectG(
        await raised(run(attemptStmt(intentId, position, extra))),
        "ACCOUNT_LIQUIDATION_ATTEMPT_POSITION",
      );
  });

  it("G9.6 a valid attempt (OPEN or CLOSING position, volume up to open_volume) is accepted; created_at takes the DB clock", async () => {
    const j = await journey();
    const intentId = await intentAt(j, "CLOSING");
    const open = await newPosition(j.accountId, { open: "2.00000000", version: 3 });
    const closingPosition = await newPosition(j.accountId, {
      status: "CLOSING",
      open: "1.50000000",
    });
    const a = await newAttempt(intentId, open, {
      position_version: 3,
      requested_volume: "2.00000000",
      created_at: new Date("2020-01-01T00:00:00Z"),
    });
    await newAttempt(intentId, closingPosition, { requested_volume: "1.50000000" });
    const row = (
      await q("SELECT created_at, outcome FROM account_liquidation_attempts WHERE id=$1", [a])
    ).rows[0]!;
    expect([isoOf(row["created_at"]), row["outcome"]]).toEqual([T0.toISOString(), "PENDING"]);
  });
});

// ---------------------------------------------------------------------------------------------
describe("table 6: update guard (G10)", () => {
  it("G10.1 DELETE is refused", async () => {
    const { intentId, positionId } = await closing(await journey());
    const id = await newAttempt(intentId, positionId);
    expectG(
      await raised(q("DELETE FROM account_liquidation_attempts WHERE id=$1", [id])),
      "ACCOUNT_LIQUIDATION_ATTEMPT_IMMUTABLE",
    );
  });

  it("G10.2 the close request identity cannot change", async () => {
    const j = await journey();
    const { intentId, positionId } = await closing(j);
    const otherIntent = await intentAt(j, "CLOSING");
    const otherPosition = await newPosition(j.accountId);
    const id = await newAttempt(intentId, positionId);
    const changes: Record<string, unknown>[] = [
      { id: randomUUID() },
      { intent_id: otherIntent },
      { position_id: otherPosition },
      { position_version: 9 },
      { requested_volume: "0.5" },
      { close_command_id: "renamed" },
      { created_at: at(-MIN) },
    ];
    for (const change of changes)
      expectG(
        await raised(
          q(
            ...upd("account_liquidation_attempts", id, {
              ...change,
              outcome: "FAILED",
              error_code: "X",
            }),
          ),
        ),
        "ACCOUNT_LIQUIDATION_ATTEMPT_IMMUTABLE",
      );
  });

  it("G10.3 a resolved attempt is final", async () => {
    const { intentId, positionId } = await closing(await journey());
    const id = await newAttempt(intentId, positionId);
    await q(...RESOLVE_FAILED(id));
    expectG(
      await raised(q(...RESOLVE_FAILED(id, "OTHER_CODE"))),
      "ACCOUNT_LIQUIDATION_ATTEMPT_FINAL",
    );
    expectG(
      await raised(q(...upd("account_liquidation_attempts", id, { evidence: { late: true } }))),
      "ACCOUNT_LIQUIDATION_ATTEMPT_FINAL",
    );
  });

  it("G10.4 a pending attempt can only be resolved, never set to PENDING again", async () => {
    const { intentId, positionId } = await closing(await journey());
    const id = await newAttempt(intentId, positionId);
    expectG(
      await raised(
        q(
          ...upd("account_liquidation_attempts", id, {
            outcome: "PENDING",
            evidence: { note: "touch" },
          }),
        ),
      ),
      "ACCOUNT_LIQUIDATION_ATTEMPT_TRANSITION",
    );
  });

  it("G10.5 SETTLED or PARTIALLY_SETTLED is refused unless the execution matches the command (refusal branches)", async () => {
    const j = await journey();
    const other = await journey();
    const { intentId, positionId } = await closing(j);
    const otherPosition = await newPosition(j.accountId);
    const id = await newAttempt(intentId, positionId, {
      close_command_id: "cmd-exec",
      requested_volume: "1.00000000",
    });
    const variants: [string, string | null, Parameters<typeof execStmt>[2]][] = [
      ["another account", other.accountId, { reference: "cmd-exec", reason: "MANUAL" }],
      ["another position", j.accountId, { reference: "cmd-exec", reason: "MANUAL" }],
      ["another provider_reference", j.accountId, { reference: "other-cmd", reason: "MANUAL" }],
      ["no provider_reference", j.accountId, { reference: null, reason: "MANUAL" }],
      ["another volume", j.accountId, { reference: "cmd-exec", volume: "0.5", reason: "MANUAL" }],
      ["another close_reason", j.accountId, { reference: "cmd-exec", reason: "MANUAL" }],
      ["no close_reason", j.accountId, { reference: "cmd-exec", reason: null }],
    ];
    for (const [label, account, options] of variants) {
      const [statement, exec] = execStmt(
        account!,
        label === "another position" ? otherPosition : positionId,
        options,
      );
      await run(statement);
      expectG(
        await raised(q(...RESOLVE_SETTLED(id, exec))),
        "ACCOUNT_LIQUIDATION_ATTEMPT_EXECUTION",
      );
    }
    // A missing execution.
    expectG(
      await raised(q(...RESOLVE_SETTLED(id, randomUUID()))),
      "ACCOUNT_LIQUIDATION_ATTEMPT_EXECUTION",
    );
    // A partial settlement is judged by the same rule.
    const [partial, partialExec] = execStmt(j.accountId, positionId, {
      reference: "cmd-exec",
      volume: "0.4",
      reason: "MANUAL",
    });
    await run(partial);
    expectG(
      await raised(
        q(
          ...upd("account_liquidation_attempts", id, {
            outcome: "PARTIALLY_SETTLED",
            trade_execution_id: partialExec,
            executed_volume: "0.4",
          }),
        ),
      ),
      "ACCOUNT_LIQUIDATION_ATTEMPT_EXECUTION",
    );
    expect(
      (await q("SELECT outcome FROM account_liquidation_attempts WHERE id=$1", [id])).rows[0],
    ).toEqual({ outcome: "PENDING" });
  });

  it("G10.5 positive path: a matching execution settles the attempt on the real widened CHECK", async () => {
    const j = await journey();
    const { intentId, positionId } = await closing(j);
    const second = await newPosition(j.accountId);
    const settled = await newAttempt(intentId, positionId, { close_command_id: "cmd-ok" });
    const partial = await newAttempt(intentId, second, { close_command_id: "cmd-part" });
    const full = execStmt(j.accountId, positionId, {
      reference: "cmd-ok",
      reason: "SUBSCRIPTION_EXPIRY",
    });
    await run(full[0]);
    await q(...RESOLVE_SETTLED(settled, full[1]));
    const half = execStmt(j.accountId, second, {
      reference: "cmd-part",
      volume: "0.4",
      reason: "SUBSCRIPTION_EXPIRY",
    });
    await run(half[0]);
    await q(
      ...upd("account_liquidation_attempts", partial, {
        outcome: "PARTIALLY_SETTLED",
        trade_execution_id: half[1],
        executed_volume: "0.4",
      }),
    );
    const rows = (
      await q(
        "SELECT outcome FROM account_liquidation_attempts WHERE id = ANY($1::uuid[]) ORDER BY outcome",
        [[settled, partial]],
      )
    ).rows;
    expect(rows).toEqual([{ outcome: "PARTIALLY_SETTLED" }, { outcome: "SETTLED" }]);
  });

  it("G10.6 SETTLED, PARTIALLY_SETTLED and FAILED shape violations are refused by CHECK K6.9 (untagged)", async () => {
    const j = await journey();
    const { intentId, positionId } = await closing(j);
    const id = await newAttempt(intentId, positionId, { close_command_id: "cmd-shape" });
    expectUntaggedCheck(
      await raised(q(...upd("account_liquidation_attempts", id, { outcome: "FAILED" }))),
      "account_liquidation_attempts_resolution_check",
    );
    const half = execStmt(j.accountId, positionId, {
      reference: "cmd-shape",
      volume: "0.5",
      reason: "SUBSCRIPTION_EXPIRY",
    });
    const full = execStmt(j.accountId, positionId, {
      reference: "cmd-shape",
      volume: "1.00000000",
      reason: "SUBSCRIPTION_EXPIRY",
    });
    await run(half[0]);
    await run(full[0]);
    const attempt = (values: Record<string, unknown>) =>
      raised(q(...upd("account_liquidation_attempts", id, values)));
    expectUntaggedCheck(
      await attempt({ outcome: "SETTLED", trade_execution_id: half[1], executed_volume: "0.5" }),
      "account_liquidation_attempts_resolution_check",
    );
    expectUntaggedCheck(
      await attempt({
        outcome: "PARTIALLY_SETTLED",
        trade_execution_id: full[1],
        executed_volume: "1.00000000",
      }),
      "account_liquidation_attempts_resolution_check",
    );
    expectUntaggedCheck(
      await attempt({ outcome: "FAILED", trade_execution_id: full[1], error_code: "X" }),
      "account_liquidation_attempts_resolution_check",
    );
  });

  it("G10.7 the same execution on two attempts is refused by the partial unique index", async () => {
    const j = await journey();
    const { intentId, positionId } = await closing(j);
    const first = await newAttempt(intentId, positionId, { close_command_id: "cmd-a" });
    const second = await newAttempt(intentId, await newPosition(j.accountId), {
      close_command_id: "cmd-b",
    });
    await sandbox([], async (r) => {
      const exec = execStmt(j.accountId, positionId, {
        reference: "cmd-a",
        reason: "SUBSCRIPTION_EXPIRY",
      });
      await r(...exec[0]);
      expect((await r(...RESOLVE_SETTLED(first, exec[1]))).error).toBeUndefined();
      // With the guard enabled the second attempt fails earlier (its command does not match this execution);
      // the unique index is the backstop, so it is shown with the execution guard out of the way.
      expectG(
        (await r(...RESOLVE_SETTLED(second, exec[1]))).error,
        "ACCOUNT_LIQUIDATION_ATTEMPT_EXECUTION",
      );
      await r(DISABLE("account_liquidation_attempts", "account_liquidation_attempts_guard"));
      expectK(
        (await r(...RESOLVE_SETTLED(second, exec[1]))).error,
        "23505",
        "account_liquidation_attempts_execution_unique",
      );
    });
  });

  it("G10-widened-check: the three lifecycle reasons insert; any other text is refused by trade_executions_close_reason_check; the constraint lists ten values", async () => {
    const j = await journey();
    const positionId = await newPosition(j.accountId);
    for (const reason of ["SUBSCRIPTION_EXPIRY", "EVALUATION_QUALIFICATION", "ACCOUNT_TERMINATION"])
      await run(execStmt(j.accountId, positionId, { reason })[0]);
    for (const reason of ["ACCOUNT_LIQUIDATION", "RISK_BREACH", "subscription_expiry", ""])
      expectUntaggedCheck(
        await raised(run(execStmt(j.accountId, positionId, { reason })[0])),
        "trade_executions_close_reason_check",
      );
    const def = (
      await q(
        "SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname='trade_executions_close_reason_check'",
      )
    ).rows;
    expect(def).toHaveLength(1);
    const listed = [...String((def[0] as { def: string }).def).matchAll(/'([A-Z_]+)'::text/g)]
      .map((match) => match[1])
      .sort();
    expect(listed).toEqual(
      [
        "MANUAL",
        "STOP_LOSS",
        "TAKE_PROFIT",
        "BREACH_LIQUIDATION",
        "NEWS_WINDOW",
        "COMPETITION_END",
        "FRIDAY_SESSION_CLOSE",
        "SUBSCRIPTION_EXPIRY",
        "EVALUATION_QUALIFICATION",
        "ACCOUNT_TERMINATION",
      ].sort(),
    );
    expect(listed).toHaveLength(10);
  });

  it("G10-reason-mismatch: an execution with another lifecycle reason cannot settle the attempt of an ACCOUNT_TERMINATION intent", async () => {
    const j = await journey("PERMANENTLY_CLOSED");
    const intentId = randomUUID();
    await run(intentStmt(j, { id: intentId, cause: "ACCOUNT_TERMINATION" }));
    await moveTo(intentId, ...(PATH["CLOSING"] ?? []));
    const positionId = await newPosition(j.accountId);
    const id = await newAttempt(intentId, positionId, { close_command_id: "cmd-mismatch" });
    const [wrong, wrongExec] = execStmt(j.accountId, positionId, {
      reference: "cmd-mismatch",
      reason: "SUBSCRIPTION_EXPIRY",
    });
    await run(wrong);
    expectG(
      await raised(q(...RESOLVE_SETTLED(id, wrongExec))),
      "ACCOUNT_LIQUIDATION_ATTEMPT_EXECUTION",
    );
    expect(
      (await q("SELECT outcome FROM account_liquidation_attempts WHERE id=$1", [id])).rows[0],
    ).toEqual({ outcome: "PENDING" });
    const [right, rightExec] = execStmt(j.accountId, positionId, {
      reference: "cmd-mismatch",
      reason: "ACCOUNT_TERMINATION",
    });
    await run(right);
    await q(...RESOLVE_SETTLED(id, rightExec));
    expect(
      (await q("SELECT outcome FROM account_liquidation_attempts WHERE id=$1", [id])).rows[0],
    ).toEqual({ outcome: "SETTLED" });
  });

  it("G10.8 FAILED resolves with a safe error code; resolved_at takes the DB clock", async () => {
    const { intentId, positionId } = await closing(await journey());
    const id = await newAttempt(intentId, positionId);
    await setDatabaseRiskClock(db, at(3 * MIN));
    await q(
      ...upd("account_liquidation_attempts", id, {
        outcome: "FAILED",
        error_code: "NO_EXECUTABLE_PRICE",
        resolved_at: new Date("2020-01-01T00:00:00Z"),
        evidence: { reason: "market closed" },
      }),
    );
    const row = (
      await q(
        "SELECT outcome, error_code, resolved_at FROM account_liquidation_attempts WHERE id=$1",
        [id],
      )
    ).rows[0]!;
    expect([row["outcome"], row["error_code"], isoOf(row["resolved_at"])]).toEqual([
      "FAILED",
      "NO_EXECUTABLE_PRICE",
      at(3 * MIN).toISOString(),
    ]);
  });

  it("G7.5 scenario: ACCOUNT_TERMINATION is refused on an OPEN lifecycle and accepted on a PERMANENTLY_CLOSED one; SUBSCRIPTION_EXPIRY is accepted on both", async () => {
    const open = await journey("OPEN");
    const closed = await journey("PERMANENTLY_CLOSED");
    expectG(
      await raised(run(intentStmt(open, { cause: "ACCOUNT_TERMINATION" }))),
      "ACCOUNT_LIQUIDATION_CAUSE",
    );
    await run(intentStmt(closed, { cause: "ACCOUNT_TERMINATION" }));
    await run(intentStmt(open, { cause: "SUBSCRIPTION_EXPIRY" }));
    await run(intentStmt(closed, { cause: "SUBSCRIPTION_EXPIRY" }));
  });
});
