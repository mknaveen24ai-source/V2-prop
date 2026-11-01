/**
 * PV-ROLLING-MODEL-002 Phase 2, design section 8.2 File 5: tables 7 to 11 (`evaluation_qualifications`,
 * `evaluation_qualification_reconciliations`, `payout_settlement_evidence`, `payout_proceed_authorizations`,
 * `account_lifecycle_adoptions`): every K7.x to K11.x and G11.x to G16.x, plus G5.6 and G5.7.
 * Written from design sections 3, 4 and 8 only. Every case title starts with its rule ID.
 *
 * Conventions (design 8.1): fixed `setDatabaseRiskClock` instant; K-rules assert `{ code, constraint }`;
 * G-rules assert SQLSTATE 23514 and the `^TAG:` prefix of the message, never the wording; deferred rule
 * G12 is asserted at COMMIT and at `SET CONSTRAINTS ALL IMMEDIATE`; payout fixtures carry the SoD event
 * chain (three distinct ADMIN identities) in the same transaction.
 *
 * Fixtures that need a guard out of the way, or a state the committed guards cannot produce, run in a
 * transaction that is always rolled back (`sandbox`) on this disposable database. Where a CHECK is
 * evaluated after the BEFORE guards, cases are built so that every guard passes and the CHECK is the only
 * failing rule. Constraint order within one row is alphabetical by name in PostgreSQL, which the numeric
 * variants below take into account.
 *
 * Limitation (design 8.1, Q3): the positive SETTLED path of G10.5 is not part of this file (File 4 owns it).
 */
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
async function sandbox<T = void>(
  prep: readonly string[],
  body: (r: Run) => Promise<T>,
): Promise<T> {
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
    return await body(r);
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
  readonly attemptId: string;
  readonly ruleVersionId: string;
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
  const attemptId = randomUUID();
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
    [attemptId, phase, accountId, baseNumber++, T0],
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
  return { userId, accountId, challengeId, attemptId, ruleVersionId: model.version, lifecycleId };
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

const isoOf = (v: unknown) => (v as Date).toISOString();

// ---- table 7 to 11 fixtures ------------------------------------------------------------------
Object.assign(TYPE, {
  challenge_phase_attempt_id: "uuid",
  model_rule_version_id: "uuid",
  rule_snapshot_version: "integer",
  account_version: "bigint",
  balance_version: "bigint",
  baseline_balance: "numeric",
  profit_target_pct: "numeric",
  target_balance: "numeric",
  realized_balance: "numeric",
  equity: "numeric",
  net_realized_profit: "numeric",
  highest_profitable_day_profit: "numeric",
  consistency_limit_pct: "numeric",
  daily_risk_state_id: "uuid",
  daily_reference: "numeric",
  daily_loss_pct: "numeric",
  daily_floor: "numeric",
  highest_closed_balance: "numeric",
  max_loss_pct: "numeric",
  maximum_floor: "numeric",
  execution_watermark_execution_id: "uuid",
  execution_watermark_at: "timestamptz",
  provenance_sha256: "text",
  qualified_at: "timestamptz",
  qualification_id: "uuid",
  sequence: "integer",
  liquidation_intent_id: "uuid",
  reason_code: "text",
  pre_liquidation_balance: "numeric",
  post_liquidation_balance: "numeric",
  attribution_evidence: "jsonb",
  recorded_at: "timestamptz",
  payout_request_id: "uuid",
  funded_account_id: "uuid",
  settlement_mode: "text",
  original_principal: "numeric",
  balance_at_approval: "numeric",
  eligible_gross_amount: "numeric",
  gross_amount: "numeric",
  trader_net_amount: "numeric",
  firm_share_amount: "numeric",
  trader_split_pct: "numeric",
  paid_count_before: "integer",
  request_policy_version: "text",
  approval_policy_version: "text",
  reserved_gross_amount: "numeric",
  hold_id: "uuid",
  admin_identity_id: "uuid",
  idempotency_key: "text",
  request_fingerprint: "text",
  expected_payout_version: "bigint",
  expected_lifecycle_version: "bigint",
  payout_status_at_authorization: "text",
  audit_event_id: "uuid",
  resulting_permissions: "jsonb",
  authorized_at: "timestamptz",
  reason: "text",
  source_operation_key: "text",
  release_actor_type: "text",
  released_by_admin_id: "uuid",
  release_operation_id: "uuid",
  release_audit_event_id: "uuid",
  released_at: "timestamptz",
  subscription_id: "uuid",
  policy_version: "text",
  previous_account_status: "text",
  derived_activated_at: "timestamptz",
  derived_last_qualifying_activity_at: "timestamptz",
  disposition: "text",
  adopted_at: "timestamptz",
});
const sha = (expression: string) =>
  `encode(sha256(convert_to((${expression})::text,'UTF8')),'hex')`;
const IMMUTABLE = "AUDIT_EVIDENCE_IMMUTABLE";
const ADMIN = {
  reviewer: randomUUID(),
  approver: randomUUID(),
  payer: randomUUID(),
  proceed: randomUUID(),
  other: randomUUID(),
  suspended: randomUUID(),
};
const DUTY_CHAIN: Record<string, readonly (readonly [string, string])[]> = {
  APPROVED: [
    ["UNDER_REVIEW", ADMIN.reviewer],
    ["APPROVED", ADMIN.approver],
  ],
  PROCESSING: [
    ["UNDER_REVIEW", ADMIN.reviewer],
    ["APPROVED", ADMIN.approver],
    ["PROCESSING", ADMIN.payer],
  ],
  PAID: [
    ["UNDER_REVIEW", ADMIN.reviewer],
    ["APPROVED", ADMIN.approver],
    ["PROCESSING", ADMIN.payer],
    ["PAID", ADMIN.payer],
  ],
};

/** Several statements in one committed transaction; rolled back and rethrown on the first error. */
async function inTx(statements: readonly Stmt[]): Promise<void> {
  const client = await db.client.pool.connect();
  try {
    await client.query("BEGIN");
    for (const [text, params] of statements) await client.query(text, [...params]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** The two updates that take a fresh intent through CANCELLING to RECONCILED (flat account, no attempts). */
function reconcileStmts(intentId: string): Stmt[] {
  return [
    [
      `UPDATE account_liquidation_intents SET state='CANCELLING', version=version+1, lease_owner='worker-1',
         lease_token=gen_random_uuid(), lease_until=$2 WHERE id=$1`,
      [intentId, at(5 * MIN)],
    ],
    [
      `UPDATE account_liquidation_intents i SET state='RECONCILED', version=i.version+1, lease_owner=NULL, lease_token=NULL,
         lease_until=NULL, completion_proof=p.p, completion_proof_sha256=${sha("p.p")}
       FROM (SELECT '{"flat":true}'::jsonb AS p) p WHERE i.id=$1`,
      [intentId],
    ],
  ];
}

// ---- evaluation journey with qualification evidence -------------------------------------------
interface EJ extends Journey {
  readonly dailyId: string;
  readonly execId: string;
  readonly execAt: Date;
  readonly balance: string;
  readonly accountVersion: string;
  readonly balanceVersion: string;
  readonly ruleSnapshotVersion: number;
}
async function evalJourney(state: JourneyState = "OPEN", balance = "11250.00000000"): Promise<EJ> {
  const j = await journey(state);
  await queryBalanceFixture(db, j.accountId, "UPDATE trading_accounts SET balance=$2 WHERE id=$1", [
    j.accountId,
    balance,
  ]);
  const dailyId = randomUUID();
  await q(
    `INSERT INTO daily_risk_states(id,trading_account_id,broker_trading_day,reference_balance,reference_equity,daily_reference,
       daily_floor,reference_source,captured_at,rule_snapshot_version)
     VALUES ($1,$2,'2026-09-30',11200,11200,11200,11000,'EOD_MAX',$3,1)`,
    [dailyId, j.accountId, at(-2 * HOUR)],
  );
  const execAt = at(-HOUR);
  const [[execText, execParams], execId] = execStmt(j.accountId, null);
  await q(execText, [...execParams.slice(0, 6), execAt]);
  const account = (
    await q(
      "SELECT balance::text AS balance, version::text AS version, balance_version::text AS bv, rule_snapshot_version AS rsv FROM trading_accounts WHERE id=$1",
      [j.accountId],
    )
  ).rows[0] as { balance: string; version: string; bv: string; rsv: number };
  return {
    ...j,
    dailyId,
    execId,
    execAt,
    balance: account.balance,
    accountVersion: account.version,
    balanceVersion: account.bv,
    ruleSnapshotVersion: account.rsv,
  };
}

const PROVENANCE = { quotes: [], schedules: [], safetyGates: {} };
/** INSERT of one qualification; the provenance hash is computed in SQL (design 8.1) unless overridden. */
function qualStmt(e: EJ, over: Record<string, unknown> = {}): Stmt {
  const values: Record<string, unknown> = {
    id: randomUUID(),
    challenge_phase_attempt_id: e.attemptId,
    lifecycle_id: e.lifecycleId,
    trading_account_id: e.accountId,
    model_rule_version_id: e.ruleVersionId,
    rule_snapshot_version: e.ruleSnapshotVersion,
    account_version: e.accountVersion,
    balance_version: e.balanceVersion,
    baseline_balance: "10000.00000000",
    profit_target_pct: "12.00000000",
    target_balance: "11200.00000000",
    realized_balance: e.balance,
    equity: "11260.00000000",
    net_realized_profit: "1250.00000000",
    highest_profitable_day_profit: "400.00000000",
    consistency_limit_pct: "35.00000000",
    daily_risk_state_id: e.dailyId,
    daily_reference: "11200.00000000",
    daily_loss_pct: "2.00000000",
    daily_floor: "11000.00000000",
    highest_closed_balance: "11250.00000000",
    max_loss_pct: "4.00000000",
    maximum_floor: "10850.00000000",
    execution_watermark_execution_id: e.execId,
    execution_watermark_at: e.execAt,
    ...over,
  };
  const provenance = "provenance" in values ? values["provenance"] : PROVENANCE;
  const hash = values["provenance_sha256"];
  delete values["provenance"];
  delete values["provenance_sha256"];
  const columns = Object.keys(values);
  const params: unknown[] = columns.map((c) => values[c]);
  params.push(JSON.stringify(provenance));
  const marks = columns.map((c, i) => `$${i + 1}::${TYPE[c]}`);
  const hashSql = hash === undefined ? sha("s.p") : `'${hash as string}'`;
  return [
    `INSERT INTO evaluation_qualifications(${columns.join(",")},provenance,provenance_sha256)
     SELECT ${marks.join(",")}, s.p, ${hashSql} FROM (SELECT $${params.length}::jsonb AS p) s`,
    params,
  ];
}
const reconStmt = (
  qid: string,
  intentId: string,
  sequence: number,
  status: string,
  extra: Record<string, unknown> = {},
): Stmt =>
  ins("evaluation_qualification_reconciliations", {
    id: randomUUID(),
    qualification_id: qid,
    sequence,
    status,
    liquidation_intent_id: intentId,
    ...extra,
  });
const RECONCILED_EXTRA = {
  pre_liquidation_balance: "11250.00000000",
  post_liquidation_balance: "11250.00000000",
  attribution_evidence: { flat: true },
};
const qualIntentStmt = (
  e: EJ,
  qid: string,
  intentId: string,
  extra: Record<string, unknown> = {},
): Stmt =>
  intentStmt(e, {
    id: intentId,
    cause: "EVALUATION_QUALIFICATION",
    source_generation_key: qid,
    ...extra,
  });

/** A committed qualification with its intent (REQUIRED) and the sequence-1 status row. */
async function qualify(e: EJ, over: Record<string, unknown> = {}) {
  const qid = randomUUID();
  const intentId = randomUUID();
  await inTx([
    qualStmt(e, { id: qid, ...over }),
    qualIntentStmt(e, qid, intentId),
    reconStmt(qid, intentId, 1, "QUALIFIED_PENDING_LIQUIDATION"),
  ]);
  return { qid, intentId };
}
/** Inserts qualification + intent (not the status row) through a sandbox runner. */
async function sandboxQual(r: Run, e: EJ) {
  const qid = randomUUID();
  const intentId = randomUUID();
  expect((await r(...qualStmt(e, { id: qid }))).error).toBeUndefined();
  expect((await r(...qualIntentStmt(e, qid, intentId))).error).toBeUndefined();
  return { qid, intentId };
}

// ---- funded journey and payouts ---------------------------------------------------------------
interface FJ {
  readonly userId: string;
  readonly accountId: string;
  readonly fundedId: string;
  readonly lifecycleId: string;
}
async function funded(state: "OPEN" | "PENDING_ACTIVATION" = "OPEN"): Promise<FJ> {
  const userId = randomUUID();
  const accountId = randomUUID();
  const lifecycleId = randomUUID();
  await plantUsers(db.client, [{ id: userId }], T0);
  const fundedId = await plantFundedAccount(db.client, { userId, size: "10000.00000000" }, T0);
  await plantTradingAccounts(db.client, [{ id: accountId, userId, purpose: "FUNDED" }], T0);
  await q(
    "INSERT INTO funded_account_instances(id,funded_account_id,trading_account_id,instance_number,status,started_at) VALUES ($1,$2,$3,1,'ACTIVE',$4)",
    [randomUUID(), fundedId, accountId, T0],
  );
  await q(
    "INSERT INTO account_lifecycles(id,scope,funded_account_id,state,version) VALUES ($1,'FUNDED',$2,'PENDING_ACTIVATION',0)",
    [lifecycleId, fundedId],
  );
  await q(
    "INSERT INTO account_lifecycle_accounts(trading_account_id,lifecycle_id,ordinal) VALUES ($1,$2,1)",
    [accountId, lifecycleId],
  );
  if (state === "OPEN")
    await q(
      `UPDATE account_lifecycles SET state='OPEN', activated_at=$2, inactivity_deadline_at=$2::timestamptz + interval '240 hours', version=version+1 WHERE id=$1`,
      [lifecycleId, at(-24 * HOUR)],
    );
  return { userId, accountId, fundedId, lifecycleId };
}
async function admins(): Promise<void> {
  const rows: [string, string, string][] = [
    [ADMIN.reviewer, "reviewer", "ACTIVE"],
    [ADMIN.approver, "approver", "ACTIVE"],
    [ADMIN.payer, "payer", "ACTIVE"],
    [ADMIN.proceed, "proceed", "ACTIVE"],
    [ADMIN.other, "other", "ACTIVE"],
    [ADMIN.suspended, "suspended", "SUSPENDED"],
  ];
  for (const [id, name, status] of rows)
    await q(
      `INSERT INTO admin_identities(id,email_normalized,email_original,display_name,role,status,created_at,updated_at)
       VALUES ($1,$2,$2,$3,'SUPER_ADMIN',$4,$5,$5)`,
      [id, `${name}-${id}@example.test`, `Admin ${name}`, status, T0],
    );
}
async function auditEvent(actor: string): Promise<string> {
  const id = randomUUID();
  await q(
    `INSERT INTO admin_audit_events(id,surface,actor_id,actor_role,action,target_type,request_id,recorded_in_transaction)
     VALUES ($1,'ADMIN',$2,'SUPER_ADMIN','PAYOUT_PROCEED','PAYOUT',$3,true)`,
    [id, actor, `req-${id}`],
  );
  return id;
}
interface PayoutOptions {
  status?: string;
  gross?: string;
  net?: string;
  firm?: string;
}
async function payout(f: FJ, o: PayoutOptions = {}): Promise<string> {
  const id = randomUUID();
  const status = o.status ?? "APPROVED";
  const approved = ["APPROVED", "PROCESSING", "PAID"].includes(status);
  const statements: Stmt[] = [
    [
      `INSERT INTO payout_requests(id,public_payout_id,idempotency_key,user_id,payout_type,funded_account_id,scaling_cycle_id,
         requested_gross_amount,eligible_gross_amount_snapshot,eligibility_snapshot,reserved_gross_amount,approved_gross_amount,
         trader_net_amount,firm_share,forfeited_amount,amount_currency,split_trader_pct,split_firm_pct,asset,network,
         wallet_address_encrypted,wallet_normalized_hash,status,requested_at,version)
       VALUES ($1,$2,$3,$4,'FUNDED_UNIVERSAL',$5,NULL,600,600,'{"version":1}'::jsonb,0,$6,$7,$8,0,'USD',$9,$10,'BTC','mainnet',
         'enc:wallet',$11,$12,$13,0)`,
      [
        id,
        `PAYOUT-${id}`,
        `payout-key-${id}`,
        f.userId,
        f.fundedId,
        approved ? (o.gross ?? "600") : null,
        approved ? (o.net ?? "480") : null,
        approved ? (o.firm ?? "120") : null,
        approved ? "80" : null,
        approved ? "20" : null,
        `wallet-${id}`,
        status,
        T0,
      ],
    ],
  ];
  let from = "REQUESTED";
  for (const [to, admin] of DUTY_CHAIN[status] ?? []) {
    statements.push([
      `INSERT INTO payout_status_events(id,payout_id,from_status,to_status,actor_type,actor_id,reason,created_at)
       VALUES (gen_random_uuid(),$1,$2,$3,'ADMIN',$4,'fixture',$5)`,
      [id, from, to, admin, T0],
    ]);
    from = to;
  }
  await inTx(statements);
  return id;
}
async function paidPayouts(f: FJ, count: number): Promise<void> {
  for (let i = 0; i < count; i++) await payout(f, { status: "PAID" });
}
function evidenceStmt(f: FJ, payoutId: string, over: Record<string, unknown> = {}): Stmt {
  return ins("payout_settlement_evidence", {
    id: randomUUID(),
    payout_request_id: payoutId,
    funded_account_id: f.fundedId,
    lifecycle_id: f.lifecycleId,
    settlement_mode: "FULL",
    original_principal: "10000.00000000",
    balance_at_approval: "10600.00000000",
    eligible_gross_amount: "600.00000000",
    gross_amount: "600.00000000",
    trader_net_amount: "480.00000000",
    firm_share_amount: "120.00000000",
    trader_split_pct: "80.00000000",
    paid_count_before: 0,
    request_policy_version: "request-policy-1",
    approval_policy_version: "approval-policy-1",
    reserved_gross_amount: "600.00000000",
    ...over,
  });
}
const holdStmt = (lifecycleId: string, reason: string, key: string, id = randomUUID()): Stmt =>
  ins("account_lifecycle_holds", {
    id,
    lifecycle_id: lifecycleId,
    reason,
    source_operation_key: key,
  });

interface PC {
  readonly f: FJ;
  readonly payoutId: string;
  readonly holdId: string;
  readonly auditId: string;
  readonly lifecycleVersion: string;
}
/** A funded OPEN lifecycle, a PAID payout, its PAYOUT_PROCEED_REQUIRED hold and an audit event of the Proceed admin. */
async function proceedCtx(payoutStatus = "PAID"): Promise<PC> {
  const f = await funded();
  const payoutId = await payout(f, { status: payoutStatus });
  const holdId = randomUUID();
  await run(holdStmt(f.lifecycleId, "PAYOUT_PROCEED_REQUIRED", payoutId, holdId));
  const auditId = await auditEvent(ADMIN.proceed);
  const lifecycleVersion = (
    await q("SELECT version::text AS v FROM account_lifecycles WHERE id=$1", [f.lifecycleId])
  ).rows[0]!["v"] as string;
  return { f, payoutId, holdId, auditId, lifecycleVersion };
}
function authStmt(c: PC, over: Record<string, unknown> = {}): Stmt {
  return ins("payout_proceed_authorizations", {
    id: randomUUID(),
    payout_request_id: c.payoutId,
    hold_id: c.holdId,
    lifecycle_id: c.f.lifecycleId,
    admin_identity_id: ADMIN.proceed,
    idempotency_key: `idem-${randomUUID()}`,
    request_fingerprint: "a".repeat(64),
    expected_payout_version: 0,
    expected_lifecycle_version: c.lifecycleVersion,
    payout_status_at_authorization: "PAID",
    audit_event_id: c.auditId,
    resulting_permissions: { payouts: "ENABLED" },
    ...over,
  });
}
const releaseStmt = (holdId: string, over: Record<string, unknown>): Stmt =>
  upd("account_lifecycle_holds", holdId, {
    status: "RELEASED",
    released_at: T0,
    release_actor_type: "ADMIN",
    version: new Raw("version+1"),
    ...over,
  });

// ---- adoption fixtures ------------------------------------------------------------------------
async function plainAccount(): Promise<string> {
  const userId = randomUUID();
  const accountId = randomUUID();
  await plantUsers(db.client, [{ id: userId }], T0);
  await plantTradingAccounts(db.client, [{ id: accountId, userId, purpose: "CHALLENGE" }], T0);
  return accountId;
}
const EVIDENCE = { previousState: { status: "ACTIVE" }, valueSources: { balance: "ledger" } };
function adoptStmt(accountId: string, over: Record<string, unknown> = {}): Stmt {
  const values: Record<string, unknown> = {
    trading_account_id: accountId,
    lifecycle_id: null,
    subscription_id: null,
    policy_version: "adoption-policy-1",
    previous_account_status: "ACTIVE",
    disposition: "QUARANTINED",
    reason: "q".repeat(20),
    ...over,
  };
  const evidence = "evidence" in values ? values["evidence"] : EVIDENCE;
  const hash = values["evidence_sha256"];
  delete values["evidence"];
  delete values["evidence_sha256"];
  const columns = Object.keys(values);
  const params: unknown[] = columns.map((c) => values[c]);
  params.push(JSON.stringify(evidence));
  const marks = columns.map((c, i) => `$${i + 1}::${TYPE[c]}`);
  const hashSql = hash === undefined ? sha("s.p") : `'${hash as string}'`;
  return [
    `INSERT INTO account_lifecycle_adoptions(${columns.join(",")},evidence,evidence_sha256)
     SELECT ${marks.join(",")}, s.p, ${hashSql} FROM (SELECT $${params.length}::jsonb AS p) s`,
    params,
  ];
}

// ---------------------------------------------------------------------------------------------
beforeAll(async () => {
  db = await createIsolatedTestDatabase({
    authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
    migrationsFolder,
  });
  await admins();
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
describe("table 7 evaluation_qualifications: constraints (K7) and guard (G11)", () => {
  let e: EJ;
  beforeAll(async () => {
    await setDatabaseRiskClock(db, T0);
    e = await evalJourney();
  }, 60_000);
  /** The statement is refused by the named CHECK only (every guard passes). */
  const refusedBy = async (constraint: string, over: Record<string, unknown>, journeyOf: EJ = e) =>
    expectK(await raised(run(qualStmt(journeyOf, over))), "23514", constraint);
  const acceptedInSandbox = async (over: Record<string, unknown>) =>
    sandbox([], async (r) => expect((await r(...qualStmt(e, over))).error).toBeUndefined());
  const bare = async (over: Record<string, unknown>) =>
    sandbox(
      [DISABLE("evaluation_qualifications", "evaluation_qualifications_insert_guard")],
      async (r) => (await r(...qualStmt(e, over))).error,
    );

  it("K7.1 one qualification per phase attempt", async () => {
    const own = await evalJourney();
    await qualify(own);
    expectK(await raised(run(qualStmt(own))), "23505", "evaluation_qualifications_attempt_unique");
  });

  it("K7.2 rule_snapshot_version >= 1, account_version >= 0, balance_version >= 0", async () => {
    await refusedBy("evaluation_qualifications_versions_check", { account_version: "-1" });
    await sandbox(
      [DISABLE("evaluation_qualifications", "evaluation_qualifications_insert_guard")],
      async (r) => {
        for (const over of [{ rule_snapshot_version: 0 }, { balance_version: "-1" }])
          expectK(
            (await r(...qualStmt(e, over))).error,
            "23514",
            "evaluation_qualifications_versions_check",
          );
      },
    );
  });

  it("K7.3 none of the 14 numeric columns may be NaN", async () => {
    for (const column of [
      "equity",
      "profit_target_pct",
      "net_realized_profit",
      "daily_reference",
      "max_loss_pct",
    ])
      await refusedBy("evaluation_qualifications_finite_check", { [column]: "NaN" });
  });

  it("K7.4 target_balance = round(baseline * (100 + pct) * 0.01, 8) with 0 < pct <= 100 and baseline > 0", async () => {
    await refusedBy("evaluation_qualifications_target_check", { target_balance: "11201.00000000" }); // off by one unit
    await refusedBy("evaluation_qualifications_target_check", { profit_target_pct: "0" });
    await refusedBy("evaluation_qualifications_target_check", {
      profit_target_pct: "100.00000001",
    });
    await sandbox(
      [DISABLE("evaluation_qualifications", "evaluation_qualifications_insert_guard")],
      async (r) => {
        expectK(
          (
            await r(
              ...qualStmt(e, {
                baseline_balance: "0",
                target_balance: "0",
                daily_floor: "11200.00000000",
                maximum_floor: "11250.00000000",
              }),
            )
          ).error,
          "23514",
          "evaluation_qualifications_target_check",
        );
      },
    );
  });

  it("K7.5 realized balance and equity must both reach the target", async () => {
    await refusedBy("evaluation_qualifications_attained_check", { equity: "11199.99999999" });
    const below = await evalJourney("OPEN", "11199.00000000");
    await refusedBy("evaluation_qualifications_attained_check", {}, below);
    await acceptedInSandbox({ equity: "11200.00000000" }); // exactly the target
  });

  it("K7.6 consistency: positive profits, 0 < limit <= 100, and the limit is inclusive", async () => {
    await refusedBy("evaluation_qualifications_consistency_check", {
      highest_profitable_day_profit: "437.50000001",
    });
    await acceptedInSandbox({ highest_profitable_day_profit: "437.50000000" }); // 43 750 <= 35 x 1 250
    for (const over of [
      { net_realized_profit: "0" },
      { highest_profitable_day_profit: "0" },
      { consistency_limit_pct: "0" },
      { consistency_limit_pct: "100.00000001" },
    ])
      await refusedBy("evaluation_qualifications_consistency_check", over);
  });

  it("K7.7 floors are exact and equity must be strictly above both", async () => {
    const risk = "evaluation_qualifications_risk_check";
    await refusedBy(risk, { daily_floor: "11000.01000000" }); // wrong by one cent
    await refusedBy(risk, { maximum_floor: "10850.01000000" });
    await refusedBy(risk, {
      daily_reference: "11500.00000000",
      daily_floor: "11300.00000000",
      equity: "11300.00000000",
    }); // equity = daily floor
    await acceptedInSandbox({
      daily_reference: "11500.00000000",
      daily_floor: "11300.00000000",
      equity: "11300.00000001",
    });
    await refusedBy(risk, {
      highest_closed_balance: "11600.00000000",
      maximum_floor: "11200.00000000",
      equity: "11200.00000000",
    }); // equity = maximum floor
    await acceptedInSandbox({
      highest_closed_balance: "11600.00000000",
      maximum_floor: "11200.00000000",
      equity: "11200.00000001",
    });
    await refusedBy(risk, {
      highest_closed_balance: "11200.00000000",
      maximum_floor: "10800.00000000",
    }); // highest closed below realized
    for (const over of [
      { daily_loss_pct: "0" },
      { daily_loss_pct: "100.00000001" },
      { max_loss_pct: "0" },
      { daily_reference: "0" },
    ])
      await refusedBy(risk, over);
  });

  it("K7.8 execution_watermark_at cannot be later than qualified_at", async () => {
    const future = randomUUID();
    const [[text, params]] = execStmt(e.accountId, null);
    await q(text, [future, ...params.slice(1, 6), at(HOUR)]);
    await refusedBy("evaluation_qualifications_watermark_check", {
      execution_watermark_execution_id: future,
      execution_watermark_at: at(HOUR),
    });
  });

  it("K7.9 provenance is an object with array quotes, array schedules, object safetyGates and its exact SHA-256", async () => {
    const check = "evaluation_qualifications_provenance_check";
    for (const provenance of [
      [],
      { quotes: [], schedules: [] },
      { quotes: {}, schedules: [], safetyGates: {} },
      { quotes: [], schedules: [], safetyGates: [] },
      "text",
    ])
      await refusedBy(check, { provenance });
    await refusedBy(check, { provenance_sha256: "f".repeat(64) });
    await acceptedInSandbox({
      provenance: {
        quotes: [{ symbol: "EURUSD" }],
        schedules: [],
        safetyGates: { newsWindow: "CLEAR" },
      },
    });
  });

  it("K7.10 challenge_phase_attempt_id must reference an attempt", async () => {
    expectK(
      await raised(run(qualStmt(e, { challenge_phase_attempt_id: randomUUID() }))),
      "23503",
      "evaluation_qualifications_attempt_id_fk",
    );
  });

  it("K7.11 (trading_account_id, lifecycle_id) must be a recorded mapping", async () => {
    expectK(
      await raised(run(qualStmt(e, { trading_account_id: randomUUID() }))),
      "23503",
      "evaluation_qualifications_account_lifecycle_fk",
    );
  });

  it("K7.12 model_rule_version_id must reference a rule version", async () => {
    const error = await bare({ model_rule_version_id: randomUUID() });
    expectK(error, "23503", "evaluation_qualifications_rule_version_id_fk");
  });

  it("K7.13 daily_risk_state_id must reference a daily risk state", async () => {
    const error = await bare({ daily_risk_state_id: randomUUID() });
    expectK(error, "23503", "evaluation_qualifications_daily_risk_state_id_fk");
  });

  it("K7.14 execution_watermark_execution_id must reference an execution", async () => {
    const error = await bare({ execution_watermark_execution_id: randomUUID() });
    expectK(error, "23503", "evaluation_qualifications_watermark_execution_id_fk");
  });

  it("G11.1 a qualification for the same attempt passes through (23505, or ON CONFLICT DO NOTHING is a no-op)", async () => {
    const own = await evalJourney();
    const { qid } = await qualify(own);
    expectK(await raised(run(qualStmt(own))), "23505", "evaluation_qualifications_attempt_unique");
    const [text, params] = qualStmt(own);
    const result = await q(`${text} ON CONFLICT DO NOTHING RETURNING id`, params);
    expect(result.rows).toEqual([]);
    expect(
      (
        await q(
          "SELECT id::text FROM evaluation_qualifications WHERE challenge_phase_attempt_id=$1",
          [own.attemptId],
        )
      ).rows,
    ).toEqual([{ id: qid }]);
  });

  it("G11.2 a missing attempt, account or lifecycle passes through to the foreign key", async () => {
    expectK(
      await raised(run(qualStmt(e, { challenge_phase_attempt_id: randomUUID() }))),
      "23503",
      "evaluation_qualifications_attempt_id_fk",
    );
    expectK(
      await raised(run(qualStmt(e, { trading_account_id: randomUUID() }))),
      "23503",
      "evaluation_qualifications_account_lifecycle_fk",
    );
    expectK(
      await raised(run(qualStmt(e, { lifecycle_id: randomUUID() }))),
      "23503",
      "evaluation_qualifications_account_lifecycle_fk",
    );
  });

  it("G11.3 attempt, account and lifecycle must describe one evaluation journey", async () => {
    const other = await evalJourney();
    const fundedJourney = await funded();
    for (const over of [
      { trading_account_id: other.accountId }, // the attempt belongs to another account
      { lifecycle_id: other.lifecycleId }, // the lifecycle belongs to another challenge
      { lifecycle_id: fundedJourney.lifecycleId }, // a FUNDED lifecycle
    ])
      expectG(await raised(run(qualStmt(e, over))), "EVALUATION_QUALIFICATION_LINEAGE");
  });

  it("G11.4 only an OPEN lifecycle can qualify", async () => {
    for (const state of ["PENDING_ACTIVATION", "COMPLETED", "PERMANENTLY_CLOSED"] as const) {
      const own = await evalJourney(state);
      expectG(await raised(run(qualStmt(own))), "EVALUATION_QUALIFICATION_LIFECYCLE");
    }
  });

  it("G11.5 the snapshot must agree with the account balance, baseline, balance version and rule versions", async () => {
    const version = (
      (
        await q("SELECT id::text AS id FROM challenge_model_rule_versions WHERE id<>$1 LIMIT 1", [
          e.ruleVersionId,
        ])
      ).rows[0] as { id: string }
    ).id;
    for (const over of [
      { model_rule_version_id: version },
      { rule_snapshot_version: e.ruleSnapshotVersion + 1 },
      { baseline_balance: "10001.00000000", target_balance: "11201.12000000" },
      { realized_balance: "11251.00000000" },
      { balance_version: String(Number(e.balanceVersion) + 1) },
    ])
      expectG(await raised(run(qualStmt(e, over))), "EVALUATION_QUALIFICATION_BINDING");
  });

  it("G11.6 daily risk evidence of another account is refused", async () => {
    const other = await evalJourney();
    expectG(
      await raised(run(qualStmt(e, { daily_risk_state_id: other.dailyId }))),
      "EVALUATION_QUALIFICATION_BINDING",
    );
  });

  it("G11.7 the watermark must be an execution of the account at the stated instant", async () => {
    const other = await evalJourney();
    for (const over of [
      { execution_watermark_execution_id: other.execId, execution_watermark_at: other.execAt }, // another account
      { execution_watermark_at: at(-HOUR + 1) }, // another instant
      { execution_watermark_execution_id: randomUUID() }, // not found (the guard runs before the FK)
    ])
      expectG(await raised(run(qualStmt(e, over))), "EVALUATION_QUALIFICATION_WATERMARK");
  });

  it("G11.8 a failing CHECK K7.2 to K7.9 is reported by the CHECK, untagged", async () => {
    for (const [constraint, over] of [
      ["evaluation_qualifications_attained_check", { equity: "11100.00000000" }],
      ["evaluation_qualifications_risk_check", { daily_floor: "11000.01000000" }],
      [
        "evaluation_qualifications_consistency_check",
        { highest_profitable_day_profit: "500.00000000" },
      ],
    ] as [string, Record<string, unknown>][]) {
      const error = await raised(run(qualStmt(e, over)));
      expectUntaggedCheck(error, constraint);
    }
  });

  it("G11.9 a valid snapshot is accepted; qualified_at takes the DB clock", async () => {
    await sandbox([], async (r) => {
      const id = randomUUID();
      expect(
        (await r(...qualStmt(e, { id, qualified_at: new Date("2020-01-01T00:00:00Z") }))).error,
      ).toBeUndefined();
      const row = (await r("SELECT qualified_at FROM evaluation_qualifications WHERE id=$1", [id]))
        .rows[0]!;
      expect(isoOf(row["qualified_at"])).toBe(T0.toISOString());
    });
  });

  it("G11.10 UPDATE and DELETE of a qualification are refused", async () => {
    const own = await evalJourney();
    const { qid } = await qualify(own);
    expectG(
      await raised(q("UPDATE evaluation_qualifications SET equity=equity WHERE id=$1", [qid])),
      IMMUTABLE,
    );
    expectG(await raised(q("DELETE FROM evaluation_qualifications WHERE id=$1", [qid])), IMMUTABLE);
  });
});

// ---------------------------------------------------------------------------------------------
describe("G12 deferred initial status", () => {
  it("G12.1 a qualification without a sequence-1 status row is refused at COMMIT and at SET CONSTRAINTS ALL IMMEDIATE", async () => {
    const e = await evalJourney();
    const client = await db.client.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(...(qualStmt(e) as [string, unknown[]]));
      expectG(await raised(client.query("COMMIT")), "EVALUATION_QUALIFICATION_STATUS_MISSING");
      await client.query("BEGIN");
      await client.query(...(qualStmt(e) as [string, unknown[]]));
      expectG(
        await raised(client.query("SET CONSTRAINTS ALL IMMEDIATE")),
        "EVALUATION_QUALIFICATION_STATUS_MISSING",
      );
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
    expect(
      (
        await q(
          "SELECT count(*)::int AS n FROM evaluation_qualifications WHERE challenge_phase_attempt_id=$1",
          [e.attemptId],
        )
      ).rows,
    ).toEqual([{ n: 0 }]);
  });

  it("G12.2 a qualification and its first status row in one transaction commit", async () => {
    const e = await evalJourney();
    const { qid } = await qualify(e);
    expect(
      (
        await q(
          "SELECT sequence, status FROM evaluation_qualification_reconciliations WHERE qualification_id=$1",
          [qid],
        )
      ).rows,
    ).toEqual([{ sequence: 1, status: "QUALIFIED_PENDING_LIQUIDATION" }]);
  });
});

// ---------------------------------------------------------------------------------------------
describe("table 8 evaluation_qualification_reconciliations: constraints (K8) and guard (G13)", () => {
  let e: EJ;
  beforeAll(async () => {
    await setDatabaseRiskClock(db, T0);
    e = await evalJourney();
  }, 60_000);
  const PENDING = "QUALIFIED_PENDING_LIQUIDATION";
  const GUARD = DISABLE(
    "evaluation_qualification_reconciliations",
    "evaluation_qualification_reconciliations_insert_guard",
  );
  /** Qualification + intent + sequence-1 row inside a sandbox. */
  async function started(r: Run) {
    const { qid, intentId } = await sandboxQual(r, e);
    expect((await r(...reconStmt(qid, intentId, 1, PENDING))).error).toBeUndefined();
    return { qid, intentId };
  }

  it("K8.1 (qualification, sequence) is unique", async () => {
    await sandbox([], async (r) => {
      const { qid, intentId } = await started(r);
      expectK(
        (await r(...reconStmt(qid, intentId, 1, PENDING))).error,
        "23505",
        "evaluation_qualification_reconciliations_sequence_unique",
      );
    });
  });

  it("K8.2 sequence >= 1, and sequence = 1 only for QUALIFIED_PENDING_LIQUIDATION", async () => {
    await sandbox([GUARD], async (r) => {
      const { qid, intentId } = await sandboxQual(r, e);
      for (const [sequence, status, extra] of [
        [0, PENDING, {}],
        [2, PENDING, {}],
        [1, "REVIEW_REQUIRED", { reason_code: "NEEDS_REVIEW" }],
      ] as [number, string, Record<string, unknown>][])
        expectK(
          (await r(...reconStmt(qid, intentId, sequence, status, extra))).error,
          "23514",
          "evaluation_qualification_reconciliations_sequence_check",
        );
    });
  });

  it("K8.3 status is one of the four qualification statuses", async () => {
    await sandbox([GUARD], async (r) => {
      const { qid, intentId } = await sandboxQual(r, e);
      const error = (await r(...reconStmt(qid, intentId, 2, "DONE", { reason_code: "X" }))).error;
      expect(error?.code).toBe("23514");
      expect(error?.constraint).toMatch(
        /^evaluation_qualification_reconciliations_(shape|status)_check$/,
      ); // both fail; PostgreSQL reports the first by name
    });
  });

  it("K8.4 reason_code is NULL or a safe code", async () => {
    await sandbox([], async (r) => {
      const { qid, intentId } = await started(r);
      for (const reason of ["lower case", "1ABC"])
        expectK(
          (await r(...reconStmt(qid, intentId, 2, "REVIEW_REQUIRED", { reason_code: reason })))
            .error,
          "23514",
          "evaluation_qualification_reconciliations_reason_check",
        );
    });
  });

  it("K8.5 balances cannot be NaN", async () => {
    await sandbox([GUARD], async (r) => {
      const { qid, intentId } = await sandboxQual(r, e);
      for (const extra of [{ pre_liquidation_balance: "NaN" }, { post_liquidation_balance: "NaN" }])
        expectK(
          (await r(...reconStmt(qid, intentId, 2, "RECONCILED", { ...RECONCILED_EXTRA, ...extra })))
            .error,
          "23514",
          "evaluation_qualification_reconciliations_finite_check",
        );
    });
  });

  it("K8.6 each status carries exactly its own columns", async () => {
    const shape = "evaluation_qualification_reconciliations_shape_check";
    await sandbox([GUARD], async (r) => {
      const { qid, intentId } = await sandboxQual(r, e);
      const refused = async (sequence: number, status: string, extra: Record<string, unknown>) =>
        expectK(
          (await r(...reconStmt(qid, intentId, sequence, status, extra))).error,
          "23514",
          shape,
        );
      await refused(1, PENDING, { reason_code: "X" });
      await refused(1, PENDING, { pre_liquidation_balance: "1" });
      await refused(2, "RECONCILED", { ...RECONCILED_EXTRA, attribution_evidence: null });
      await refused(2, "RECONCILED", { ...RECONCILED_EXTRA, pre_liquidation_balance: null });
      await refused(2, "RECONCILED", { ...RECONCILED_EXTRA, attribution_evidence: [1] });
      await refused(2, "RECONCILED", { ...RECONCILED_EXTRA, reason_code: "X" });
      await refused(2, "REVIEW_REQUIRED", {});
      await refused(2, "RISK_BLOCKED", { reason_code: "X", pre_liquidation_balance: "1" });
      await refused(2, "REVIEW_REQUIRED", { reason_code: "X", attribution_evidence: { a: 1 } });
    });
  });

  it("K8.7 qualification_id must reference a qualification", async () => {
    await sandbox([], async (r) => {
      const { intentId } = await sandboxQual(r, e);
      expectK(
        (await r(...reconStmt(randomUUID(), intentId, 1, PENDING))).error,
        "23503",
        "evaluation_qualification_reconciliations_qualification_id_fk",
      );
    });
  });

  it("K8.8 liquidation_intent_id must reference an intent", async () => {
    await sandbox([], async (r) => {
      const { qid } = await sandboxQual(r, e);
      expectK(
        (await r(...reconStmt(qid, randomUUID(), 1, PENDING))).error,
        "23503",
        "evaluation_qualification_reconciliations_intent_id_fk",
      );
    });
  });

  it("G13.1 an existing (qualification, sequence) passes through (23505, or ON CONFLICT DO NOTHING is a no-op)", async () => {
    await sandbox([], async (r) => {
      const { qid, intentId } = await started(r);
      expectK(
        (await r(...reconStmt(qid, intentId, 1, PENDING))).error,
        "23505",
        "evaluation_qualification_reconciliations_sequence_unique",
      );
      const [text, params] = reconStmt(qid, intentId, 1, PENDING);
      expect((await r(`${text} ON CONFLICT DO NOTHING RETURNING id`, params)).rows).toEqual([]);
    });
  });

  it("G13.2 a missing qualification passes through to the foreign key", async () => {
    await sandbox([], async (r) => {
      const { intentId } = await sandboxQual(r, e);
      expectK(
        (await r(...reconStmt(randomUUID(), intentId, 1, PENDING))).error,
        "23503",
        "evaluation_qualification_reconciliations_qualification_id_fk",
      );
    });
  });

  it("G13.3 the progression starts at sequence 1", async () => {
    await sandbox([], async (r) => {
      const { qid, intentId } = await sandboxQual(r, e);
      for (const sequence of [2, 3])
        expectG(
          (
            await r(
              ...reconStmt(qid, intentId, sequence, "REVIEW_REQUIRED", {
                reason_code: "NEEDS_REVIEW",
              }),
            )
          ).error,
          "EVALUATION_QUALIFICATION_SEQUENCE",
        );
    });
  });

  it("G13.4 the next sequence must be previous + 1 (no gaps)", async () => {
    await sandbox([], async (r) => {
      const { qid, intentId } = await started(r);
      expectG(
        (
          await r(
            ...reconStmt(qid, intentId, 3, "REVIEW_REQUIRED", { reason_code: "NEEDS_REVIEW" }),
          )
        ).error,
        "EVALUATION_QUALIFICATION_SEQUENCE",
      );
    });
  });

  it("G13.5 only PENDING to RECONCILED, REVIEW_REQUIRED or RISK_BLOCKED, and REVIEW_REQUIRED to RECONCILED or RISK_BLOCKED are allowed", async () => {
    const review = { reason_code: "NEEDS_REVIEW" };
    await sandbox([], async (r) => {
      const { qid, intentId } = await started(r);
      expectG(
        (await r(...reconStmt(qid, intentId, 2, PENDING))).error,
        "EVALUATION_QUALIFICATION_TRANSITION",
      );
      expect(
        (await r(...reconStmt(qid, intentId, 2, "REVIEW_REQUIRED", review))).error,
      ).toBeUndefined();
      expectG(
        (await r(...reconStmt(qid, intentId, 3, "REVIEW_REQUIRED", review))).error,
        "EVALUATION_QUALIFICATION_TRANSITION",
      );
      expectG(
        (await r(...reconStmt(qid, intentId, 3, PENDING))).error,
        "EVALUATION_QUALIFICATION_TRANSITION",
      );
      for (const stmt of reconcileStmts(intentId)) expect((await r(...stmt)).error).toBeUndefined();
      expect(
        (await r(...reconStmt(qid, intentId, 3, "RECONCILED", RECONCILED_EXTRA))).error,
      ).toBeUndefined(); // review then reconcile
      for (const status of [PENDING, "REVIEW_REQUIRED", "RISK_BLOCKED", "RECONCILED"])
        expectG(
          (
            await r(
              ...reconStmt(
                qid,
                intentId,
                4,
                status,
                status === "RECONCILED" ? RECONCILED_EXTRA : review,
              ),
            )
          ).error,
          "EVALUATION_QUALIFICATION_TRANSITION",
        );
    });
    await sandbox([], async (r) => {
      const { qid, intentId } = await started(r);
      expect(
        (await r(...reconStmt(qid, intentId, 2, "RISK_BLOCKED", review))).error,
      ).toBeUndefined(); // direct block
      for (const status of ["REVIEW_REQUIRED", "RISK_BLOCKED"])
        expectG(
          (await r(...reconStmt(qid, intentId, 3, status, review))).error,
          "EVALUATION_QUALIFICATION_TRANSITION",
        ); // RISK_BLOCKED is final
    });
    await sandbox([], async (r) => {
      const { qid, intentId } = await started(r);
      expect(
        (await r(...reconStmt(qid, intentId, 2, "REVIEW_REQUIRED", review))).error,
      ).toBeUndefined();
      expect(
        (await r(...reconStmt(qid, intentId, 3, "RISK_BLOCKED", review))).error,
      ).toBeUndefined(); // review then block
    });
  });

  it("G13.6 one liquidation duty serves the whole progression", async () => {
    await sandbox([], async (r) => {
      const { qid } = await started(r);
      const otherIntent = randomUUID();
      expect(
        (await r(...qualIntentStmt(e, qid, otherIntent, { source_generation_key: `${qid}-again` })))
          .error,
      ).toBeUndefined();
      for (const intent of [otherIntent, randomUUID()])
        expectG(
          (
            await r(
              ...reconStmt(qid, intent, 2, "REVIEW_REQUIRED", { reason_code: "NEEDS_REVIEW" }),
            )
          ).error,
          "EVALUATION_QUALIFICATION_INTENT",
        );
    });
  });

  it("G13.7 a missing intent passes through to the foreign key", async () => {
    await sandbox([], async (r) => {
      const { qid } = await sandboxQual(r, e);
      expectK(
        (await r(...reconStmt(qid, randomUUID(), 1, PENDING))).error,
        "23503",
        "evaluation_qualification_reconciliations_intent_id_fk",
      );
    });
  });

  it("G13.8 the intent must be this qualification's EVALUATION_QUALIFICATION duty of the same lifecycle and account", async () => {
    const other = await evalJourney();
    await sandbox([], async (r) => {
      const { qid } = await sandboxQual(r, e);
      const wrong: Record<string, unknown>[] = [
        { cause: "SUBSCRIPTION_EXPIRY" },
        { source_generation_key: "not-the-qualification-id" },
      ];
      for (const extra of wrong) {
        const intentId = randomUUID();
        expect(
          (
            await r(
              ...qualIntentStmt(e, qid, intentId, {
                source_generation_key: `x-${intentId}`,
                ...extra,
              }),
            )
          ).error,
        ).toBeUndefined();
        expectG(
          (await r(...reconStmt(qid, intentId, 1, PENDING))).error,
          "EVALUATION_QUALIFICATION_INTENT",
        );
      }
      const foreign = randomUUID();
      expect((await r(...qualIntentStmt(other, qid, foreign))).error).toBeUndefined(); // other lifecycle and account
      expectG(
        (await r(...reconStmt(qid, foreign, 1, PENDING))).error,
        "EVALUATION_QUALIFICATION_INTENT",
      );
    });
  });

  it("G13.9 RECONCILED needs the liquidation duty RECONCILED", async () => {
    await sandbox([], async (r) => {
      const { qid, intentId } = await started(r);
      expectG(
        (await r(...reconStmt(qid, intentId, 2, "RECONCILED", RECONCILED_EXTRA))).error,
        "EVALUATION_QUALIFICATION_INTENT_UNRECONCILED",
      );
      const [cancel] = reconcileStmts(intentId);
      expect((await r(...cancel!)).error).toBeUndefined();
      expectG(
        (await r(...reconStmt(qid, intentId, 2, "RECONCILED", RECONCILED_EXTRA))).error,
        "EVALUATION_QUALIFICATION_INTENT_UNRECONCILED",
      ); // CANCELLING is not enough
    });
  });

  it("G13.10 the progression is accepted when every rule passes; recorded_at takes the DB clock", async () => {
    await sandbox([], async (r) => {
      const { qid, intentId } = await started(r);
      for (const stmt of reconcileStmts(intentId)) expect((await r(...stmt)).error).toBeUndefined();
      const id = randomUUID();
      expect(
        (
          await r(
            ...reconStmt(qid, intentId, 2, "RECONCILED", {
              ...RECONCILED_EXTRA,
              id,
              recorded_at: new Date("2020-01-01T00:00:00Z"),
            }),
          )
        ).error,
      ).toBeUndefined();
      expect(
        isoOf(
          (
            await r(
              "SELECT recorded_at FROM evaluation_qualification_reconciliations WHERE id=$1",
              [id],
            )
          ).rows[0]!["recorded_at"],
        ),
      ).toBe(T0.toISOString());
    });
  });

  it("G13.11 UPDATE and DELETE of a status row are refused", async () => {
    const own = await evalJourney();
    const { qid } = await qualify(own);
    expectG(
      await raised(
        q(
          "UPDATE evaluation_qualification_reconciliations SET reason_code='X' WHERE qualification_id=$1",
          [qid],
        ),
      ),
      IMMUTABLE,
    );
    expectG(
      await raised(
        q("DELETE FROM evaluation_qualification_reconciliations WHERE qualification_id=$1", [qid]),
      ),
      IMMUTABLE,
    );
  });
});

// ---------------------------------------------------------------------------------------------
describe("table 9 payout_settlement_evidence: constraints (K9) and guard (G14)", () => {
  const ev = (constraint: string) => `payout_settlement_evidence_${constraint}`;
  /** A funded OPEN lifecycle with one APPROVED payout (gross 600, net 480, firm 120, split 80). */
  async function approved(o: PayoutOptions = {}) {
    const f = await funded();
    return { f, payoutId: await payout(f, o) };
  }

  it("K9.1 one evidence row per payout request", async () => {
    const { f, payoutId } = await approved();
    await run(evidenceStmt(f, payoutId));
    expectK(await raised(run(evidenceStmt(f, payoutId))), "23505", ev("payout_unique"));
  });

  it("K9.2 settlement_mode is FULL or PARTIAL", async () => {
    const { f, payoutId } = await approved();
    await paidPayouts(f, 5); // so that the first-five rule (named earlier) does not mask the mode rules
    const error = await raised(
      run(evidenceStmt(f, payoutId, { settlement_mode: "HALF", paid_count_before: 5 })),
    );
    expect(error.code).toBe("23514");
    expect(error.constraint).toMatch(/^payout_settlement_evidence_mode(_amount)?_check$/); // both fail; PostgreSQL reports the first by name
  });

  it("K9.3 none of the 8 numeric columns may be NaN", async () => {
    const { f, payoutId } = await approved();
    // eligible = balance - principal stays consistent with NaN on both sides, so only the finite rule is first by name
    expectK(
      await raised(
        run(
          evidenceStmt(f, payoutId, { balance_at_approval: "NaN", eligible_gross_amount: "NaN" }),
        ),
      ),
      "23514",
      ev("finite_check"),
    );
  });

  it("K9.4 amounts: eligible = balance - principal, 0 < gross <= eligible, net + firm = gross, reserved = gross", async () => {
    const { f, payoutId } = await approved();
    for (const over of [
      { balance_at_approval: "10700.00000000" }, // eligible no longer balance - principal
      { reserved_gross_amount: "599.00000000" },
      { balance_at_approval: "10000.00000000", eligible_gross_amount: "0" }, // nothing eligible
    ])
      expectK(await raised(run(evidenceStmt(f, payoutId, over))), "23514", ev("amounts_check"));
    const split = await approved({ firm: "100" }); // payout row net 480 + firm 100 <> gross 600
    expectK(
      await raised(
        run(evidenceStmt(split.f, split.payoutId, { firm_share_amount: "100.00000000" })),
      ),
      "23514",
      ev("amounts_check"),
    );
  });

  it("K9.5 FULL if and only if gross equals the eligible amount", async () => {
    const part = await approved({ gross: "300", net: "240", firm: "60" });
    const body = {
      gross_amount: "300.00000000",
      trader_net_amount: "240.00000000",
      firm_share_amount: "60.00000000",
      reserved_gross_amount: "300.00000000",
    };
    expectK(
      await raised(run(evidenceStmt(part.f, part.payoutId, { ...body, settlement_mode: "FULL" }))),
      "23514",
      ev("mode_amount_check"),
    );
    const full = await approved();
    await paidPayouts(full.f, 5);
    expectK(
      await raised(
        run(
          evidenceStmt(full.f, full.payoutId, { settlement_mode: "PARTIAL", paid_count_before: 5 }),
        ),
      ),
      "23514",
      ev("mode_amount_check"),
    );
  });

  it("K9.6 PARTIAL needs at least five PAID payouts before it", async () => {
    const part = await approved({ gross: "300", net: "240", firm: "60" });
    await paidPayouts(part.f, 4);
    const body = {
      settlement_mode: "PARTIAL",
      gross_amount: "300.00000000",
      trader_net_amount: "240.00000000",
      firm_share_amount: "60.00000000",
      reserved_gross_amount: "300.00000000",
      paid_count_before: 4,
    };
    expectK(
      await raised(run(evidenceStmt(part.f, part.payoutId, body))),
      "23514",
      ev("first_five_check"),
    );
  });

  it("K9.7 paid_count_before cannot be negative", async () => {
    const { f, payoutId } = await approved();
    await sandbox(
      [DISABLE("payout_settlement_evidence", "payout_settlement_evidence_insert_guard")],
      async (r) => {
        expectK(
          (await r(...evidenceStmt(f, payoutId, { paid_count_before: -1 }))).error,
          "23514",
          ev("count_check"),
        );
      },
    );
  });

  it("K9.8 both policy versions have 1 to 120 characters", async () => {
    const { f, payoutId } = await approved();
    for (const over of [
      { request_policy_version: "" },
      { approval_policy_version: "" },
      { request_policy_version: "p".repeat(121) },
      { approval_policy_version: "p".repeat(121) },
    ])
      expectK(await raised(run(evidenceStmt(f, payoutId, over))), "23514", ev("policy_check"));
    await sandbox([], async (r) =>
      expect(
        (await r(...evidenceStmt(f, payoutId, { request_policy_version: "p".repeat(120) }))).error,
      ).toBeUndefined(),
    );
  });

  it("K9.9 payout_request_id must reference a payout", async () => {
    const { f } = await approved();
    expectK(await raised(run(evidenceStmt(f, randomUUID()))), "23503", ev("payout_request_id_fk"));
  });

  it("K9.10 funded_account_id must reference a funded account", async () => {
    const { f, payoutId } = await approved();
    expectK(
      await raised(run(evidenceStmt({ ...f, fundedId: randomUUID() }, payoutId))),
      "23503",
      ev("funded_account_id_fk"),
    );
  });

  it("K9.11 lifecycle_id must reference a lifecycle", async () => {
    const { f, payoutId } = await approved();
    expectK(
      await raised(run(evidenceStmt({ ...f, lifecycleId: randomUUID() }, payoutId))),
      "23503",
      ev("lifecycle_id_fk"),
    );
  });

  it("G14.1 evidence for the same payout passes through (23505, or ON CONFLICT DO NOTHING is a no-op)", async () => {
    const { f, payoutId } = await approved();
    await run(evidenceStmt(f, payoutId));
    expectK(await raised(run(evidenceStmt(f, payoutId))), "23505", ev("payout_unique"));
    const [text, params] = evidenceStmt(f, payoutId);
    expect((await q(`${text} ON CONFLICT DO NOTHING RETURNING id`, params)).rows).toEqual([]);
  });

  it("G14.2 a missing payout, funded account or lifecycle passes through to the foreign key", async () => {
    const { f, payoutId } = await approved();
    expectK(await raised(run(evidenceStmt(f, randomUUID()))), "23503", ev("payout_request_id_fk"));
    expectK(
      await raised(run(evidenceStmt({ ...f, fundedId: randomUUID() }, payoutId))),
      "23503",
      ev("funded_account_id_fk"),
    );
    expectK(
      await raised(run(evidenceStmt({ ...f, lifecycleId: randomUUID() }, payoutId))),
      "23503",
      ev("lifecycle_id_fk"),
    );
  });

  it("G14.3 payout type, funded account and lifecycle scope must agree", async () => {
    const { f, payoutId } = await approved();
    const other = await funded();
    // another funded account for the evidence than for the payout
    expectG(
      await raised(run(evidenceStmt({ ...f, fundedId: other.fundedId }, payoutId))),
      "PAYOUT_SETTLEMENT_EVIDENCE_LINEAGE",
    );
    // a lifecycle of another funded account
    expectG(
      await raised(run(evidenceStmt({ ...f, lifecycleId: other.lifecycleId }, payoutId))),
      "PAYOUT_SETTLEMENT_EVIDENCE_LINEAGE",
    );
    // an EVALUATION lifecycle
    const evaluation = await journey();
    expectG(
      await raised(run(evidenceStmt({ ...f, lifecycleId: evaluation.lifecycleId }, payoutId))),
      "PAYOUT_SETTLEMENT_EVIDENCE_LINEAGE",
    );
    // a payout type other than FUNDED_UNIVERSAL
    await sandbox(["ALTER TABLE payout_requests DISABLE TRIGGER USER"], async (r) => {
      await r("UPDATE payout_requests SET payout_type='FUNDED_NON_SCALING' WHERE id=$1", [
        payoutId,
      ]);
      expectG((await r(...evidenceStmt(f, payoutId))).error, "PAYOUT_SETTLEMENT_EVIDENCE_LINEAGE");
    });
  });

  it("G14.4 a payout that is not APPROVED or PROCESSING is refused", async () => {
    for (const status of ["REQUESTED", "UNDER_REVIEW", "PAID", "REJECTED", "CANCELLED"]) {
      const f = await funded();
      const payoutId = await payout(f, { status });
      expectG(await raised(run(evidenceStmt(f, payoutId))), "PAYOUT_SETTLEMENT_EVIDENCE_STATUS");
    }
    const processing = await approved({ status: "PROCESSING" });
    await run(evidenceStmt(processing.f, processing.payoutId)); // PROCESSING is accepted
  });

  it("G14.5 amounts, split and principal must equal the approved request and the funded account", async () => {
    const { f, payoutId } = await approved();
    for (const over of [
      {
        gross_amount: "599.00000000",
        eligible_gross_amount: "599.00000000",
        balance_at_approval: "10599.00000000",
        trader_net_amount: "479.00000000",
        reserved_gross_amount: "599.00000000",
      },
      { trader_net_amount: "479.00000000" },
      { firm_share_amount: "119.00000000" },
      { trader_split_pct: "79.00000000" },
      {
        original_principal: "9999.00000000",
        balance_at_approval: "10599.00000000",
        eligible_gross_amount: "600.00000000",
      },
    ])
      expectG(
        await raised(run(evidenceStmt(f, payoutId, over))),
        "PAYOUT_SETTLEMENT_EVIDENCE_MISMATCH",
      );
  });

  it("G14.6 paid_count_before is derived from the PAID payouts, never supplied", async () => {
    const { f, payoutId } = await approved();
    for (const count of [1, 5])
      expectG(
        await raised(run(evidenceStmt(f, payoutId, { paid_count_before: count }))),
        "PAYOUT_SETTLEMENT_EVIDENCE_PAID_COUNT",
      );
    await paidPayouts(f, 2);
    expectG(
      await raised(run(evidenceStmt(f, payoutId, { paid_count_before: 0 }))),
      "PAYOUT_SETTLEMENT_EVIDENCE_PAID_COUNT",
    );
    await run(evidenceStmt(f, payoutId, { paid_count_before: 2 }));
  });

  it("G14.7 a failing CHECK K9.3 to K9.8 is reported by the CHECK, untagged", async () => {
    const part = await approved({ gross: "300", net: "240", firm: "60" });
    await paidPayouts(part.f, 4);
    const body = {
      settlement_mode: "PARTIAL",
      gross_amount: "300.00000000",
      trader_net_amount: "240.00000000",
      firm_share_amount: "60.00000000",
      reserved_gross_amount: "300.00000000",
      paid_count_before: 4,
    };
    expectUntaggedCheck(
      await raised(run(evidenceStmt(part.f, part.payoutId, body))),
      ev("first_five_check"),
    );
    const full = await approved({ gross: "300", net: "240", firm: "60" });
    expectUntaggedCheck(
      await raised(
        run(
          evidenceStmt(full.f, full.payoutId, {
            ...body,
            settlement_mode: "FULL",
            paid_count_before: 0,
          }),
        ),
      ),
      ev("mode_amount_check"),
    );
  });

  it("G14.8 a FULL first payout and a PARTIAL payout after exactly five PAID payouts are accepted; recorded_at takes the DB clock", async () => {
    const first = await approved();
    const id = randomUUID();
    await run(
      evidenceStmt(first.f, first.payoutId, { id, recorded_at: new Date("2020-01-01T00:00:00Z") }),
    );
    expect(
      isoOf(
        (await q("SELECT recorded_at FROM payout_settlement_evidence WHERE id=$1", [id])).rows[0]![
          "recorded_at"
        ],
      ),
    ).toBe(T0.toISOString());
    const part = await approved({ gross: "300", net: "240", firm: "60" });
    await paidPayouts(part.f, 5);
    await run(
      evidenceStmt(part.f, part.payoutId, {
        settlement_mode: "PARTIAL",
        gross_amount: "300.00000000",
        trader_net_amount: "240.00000000",
        firm_share_amount: "60.00000000",
        reserved_gross_amount: "300.00000000",
        paid_count_before: 5,
      }),
    );
  });

  it("G14.9 UPDATE and DELETE of evidence are refused", async () => {
    const { f, payoutId } = await approved();
    const id = randomUUID();
    await run(evidenceStmt(f, payoutId, { id }));
    expectG(
      await raised(
        q("UPDATE payout_settlement_evidence SET request_policy_version='x' WHERE id=$1", [id]),
      ),
      IMMUTABLE,
    );
    expectG(await raised(q("DELETE FROM payout_settlement_evidence WHERE id=$1", [id])), IMMUTABLE);
  });
});

// ---------------------------------------------------------------------------------------------
describe("table 10 payout_proceed_authorizations: constraints (K10) and guard (G15), hold release (G5.6, G5.7)", () => {
  const pa = (constraint: string) => `payout_proceed_authorizations_${constraint}`;
  const bareAuth = async (c: PC, over: Record<string, unknown>) =>
    sandbox(
      [DISABLE("payout_proceed_authorizations", "payout_proceed_authorizations_insert_guard")],
      async (r) => (await r(...authStmt(c, over))).error,
    );

  it("K10.1 one authorization per hold", async () => {
    const c = await proceedCtx();
    await run(authStmt(c));
    expectK(await raised(run(authStmt(c))), "23505", pa("hold_unique"));
  });

  it("K10.2 idempotency_key is globally unique", async () => {
    const a = await proceedCtx();
    const b = await proceedCtx();
    await run(authStmt(a, { idempotency_key: "idem-shared" }));
    expectK(
      await raised(run(authStmt(b, { idempotency_key: "idem-shared" }))),
      "23505",
      pa("idempotency_unique"),
    );
  });

  it("K10.3 idempotency_key has 1 to 200 characters", async () => {
    const c = await proceedCtx();
    for (const key of ["", "k".repeat(201)])
      expectK(await raised(run(authStmt(c, { idempotency_key: key }))), "23514", pa("key_check"));
    await sandbox([], async (r) =>
      expect((await r(...authStmt(c, { idempotency_key: "k".repeat(200) }))).error).toBeUndefined(),
    );
  });

  it("K10.4 request_fingerprint is 64 lowercase hex characters", async () => {
    const c = await proceedCtx();
    for (const fingerprint of ["a".repeat(63), "a".repeat(65), "A".repeat(64), "g".repeat(64)])
      expectK(
        await raised(run(authStmt(c, { request_fingerprint: fingerprint }))),
        "23514",
        pa("fingerprint_check"),
      );
  });

  it("K10.5 both expected versions are >= 0", async () => {
    const c = await proceedCtx();
    await sandbox(
      [DISABLE("payout_proceed_authorizations", "payout_proceed_authorizations_insert_guard")],
      async (r) => {
        for (const over of [{ expected_payout_version: -1 }, { expected_lifecycle_version: -1 }])
          expectK((await r(...authStmt(c, over))).error, "23514", pa("versions_check"));
      },
    );
  });

  it("K10.6 payout_status_at_authorization is PAID, REJECTED or CANCELLED", async () => {
    const c = await proceedCtx();
    expectK(
      await bareAuth(c, { payout_status_at_authorization: "APPROVED" }),
      "23514",
      pa("status_check"),
    );
  });

  it("K10.7 resulting_permissions is a JSON object", async () => {
    const c = await proceedCtx();
    expectK(
      await raised(run(authStmt(c, { resulting_permissions: ["payouts"] }))),
      "23514",
      pa("permissions_check"),
    );
  });

  it("K10.8 payout_request_id must reference a payout", async () => {
    const c = await proceedCtx();
    expectK(
      await raised(run(authStmt(c, { payout_request_id: randomUUID() }))),
      "23503",
      pa("payout_request_id_fk"),
    );
  });

  it("K10.9 hold_id must reference a hold", async () => {
    const c = await proceedCtx();
    expectK(await raised(run(authStmt(c, { hold_id: randomUUID() }))), "23503", pa("hold_id_fk"));
  });

  it("K10.10 lifecycle_id must reference a lifecycle", async () => {
    const c = await proceedCtx();
    expectK(
      await raised(run(authStmt(c, { lifecycle_id: randomUUID() }))),
      "23503",
      pa("lifecycle_id_fk"),
    );
  });

  it("K10.11 admin_identity_id must reference an admin identity", async () => {
    const c = await proceedCtx();
    expectK(
      await bareAuth(c, { admin_identity_id: randomUUID() }),
      "23503",
      pa("admin_identity_id_fk"),
    );
  });

  it("G15.1 an existing hold or idempotency key passes through (23505, or ON CONFLICT DO NOTHING resolves to the original row)", async () => {
    const c = await proceedCtx();
    const id = randomUUID();
    await run(authStmt(c, { id, idempotency_key: "idem-replay" }));
    expectK(await raised(run(authStmt(c))), "23505", pa("hold_unique"));
    const other = await proceedCtx();
    expectK(
      await raised(run(authStmt(other, { idempotency_key: "idem-replay" }))),
      "23505",
      pa("idempotency_unique"),
    );
    const [text, params] = authStmt(c, {
      idempotency_key: "idem-replay",
      request_fingerprint: "b".repeat(64),
    });
    expect((await q(`${text} ON CONFLICT DO NOTHING RETURNING id`, params)).rows).toEqual([]);
    const original = (
      await q(
        "SELECT id::text, request_fingerprint FROM payout_proceed_authorizations WHERE idempotency_key='idem-replay'",
      )
    ).rows;
    expect(original).toEqual([{ id, request_fingerprint: "a".repeat(64) }]); // the caller compares fingerprints
  });

  it("G15.2 a missing hold, payout or lifecycle passes through to the foreign key", async () => {
    const c = await proceedCtx();
    expectK(await raised(run(authStmt(c, { hold_id: randomUUID() }))), "23503", pa("hold_id_fk"));
    expectK(
      await raised(run(authStmt(c, { payout_request_id: randomUUID() }))),
      "23503",
      pa("payout_request_id_fk"),
    );
    expectK(
      await raised(run(authStmt(c, { lifecycle_id: randomUUID() }))),
      "23503",
      pa("lifecycle_id_fk"),
    );
  });

  it("G15.3 the hold must be this payout's PAYOUT_PROCEED_REQUIRED hold of this lifecycle", async () => {
    const c = await proceedCtx();
    const sibling = await payout(c.f, { status: "REJECTED" }); // same funded account, other payout id
    expectG(await raised(run(authStmt(c, { payout_request_id: sibling }))), "PAYOUT_PROCEED_HOLD");
    const expiry = randomUUID();
    await run(holdStmt(c.f.lifecycleId, "SUBSCRIPTION_EXPIRY", "gen-1", expiry));
    expectG(await raised(run(authStmt(c, { hold_id: expiry }))), "PAYOUT_PROCEED_HOLD");
    const other = await proceedCtx();
    expectG(await raised(run(authStmt(c, { hold_id: other.holdId }))), "PAYOUT_PROCEED_HOLD"); // a hold of another lifecycle
  });

  it("G15.4 a RELEASED hold is refused", async () => {
    const c = await proceedCtx();
    await sandbox(
      [DISABLE("account_lifecycle_holds", "account_lifecycle_holds_guard")],
      async (r) => {
        const release = releaseStmt(c.holdId, {
          released_by_admin_id: ADMIN.proceed,
          release_operation_id: randomUUID(),
          release_audit_event_id: c.auditId,
        });
        expect((await r(...release)).error).toBeUndefined();
        await r("ALTER TABLE account_lifecycle_holds ENABLE TRIGGER account_lifecycle_holds_guard");
        expectG((await r(...authStmt(c))).error, "PAYOUT_PROCEED_HOLD_NOT_ACTIVE");
      },
    );
  });

  it("G15.5 the lifecycle must be the FUNDED lifecycle of the payout's funded account", async () => {
    const c = await proceedCtx();
    const other = await proceedCtx();
    const evaluation = await journey();
    await sandbox(
      [DISABLE("account_lifecycle_holds", "account_lifecycle_holds_insert_guard")],
      async (r) => {
        const foreignHold = randomUUID(); // names this payout but sits on another funded lifecycle
        expect(
          (
            await r(
              ...holdStmt(other.f.lifecycleId, "PAYOUT_PROCEED_REQUIRED", c.payoutId, foreignHold),
            )
          ).error,
        ).toBeUndefined();
        expectG(
          (await r(...authStmt(c, { hold_id: foreignHold, lifecycle_id: other.f.lifecycleId })))
            .error,
          "PAYOUT_PROCEED_LINEAGE",
        );
        const evaluationHold = randomUUID(); // a hold on an EVALUATION lifecycle
        expect(
          (
            await r(
              ...holdStmt(
                evaluation.lifecycleId,
                "PAYOUT_PROCEED_REQUIRED",
                c.payoutId,
                evaluationHold,
              ),
            )
          ).error,
        ).toBeUndefined();
        expectG(
          (
            await r(
              ...authStmt(c, { hold_id: evaluationHold, lifecycle_id: evaluation.lifecycleId }),
            )
          ).error,
          "PAYOUT_PROCEED_LINEAGE",
        );
      },
    );
  });

  it("G15.6 Proceed never acts on a lifecycle that is not OPEN (PERMANENTLY_CLOSED included)", async () => {
    const c = await proceedCtx();
    await q(
      `UPDATE account_lifecycles SET state='PERMANENTLY_CLOSED', terminal_effective_at=$2, terminal_recorded_at=$3,
         terminal_reasons=ARRAY['RISK_BREACH']::text[], version=version+1 WHERE id=$1`,
      [c.f.lifecycleId, at(-HOUR), T0],
    );
    expectG(
      await raised(
        run(authStmt(c, { expected_lifecycle_version: Number(c.lifecycleVersion) + 1 })),
      ),
      "PAYOUT_PROCEED_LIFECYCLE_NOT_OPEN",
    );
    const pending = await proceedCtx();
    await sandbox([DISABLE("account_lifecycles", "account_lifecycles_guard")], async (r) => {
      await r(
        "UPDATE account_lifecycles SET state='PENDING_ACTIVATION', activated_at=NULL, inactivity_deadline_at=NULL WHERE id=$1",
        [pending.f.lifecycleId],
      );
      expectG((await r(...authStmt(pending))).error, "PAYOUT_PROCEED_LIFECYCLE_NOT_OPEN");
    });
  });

  it("G15.7 the payout must be PAID, REJECTED or CANCELLED, exactly as recorded", async () => {
    const approvedCtx = await proceedCtx("APPROVED");
    expectG(
      await raised(run(authStmt(approvedCtx, { payout_status_at_authorization: "PAID" }))),
      "PAYOUT_PROCEED_PAYOUT_STATE",
    );
    const paid = await proceedCtx("PAID");
    expectG(
      await raised(run(authStmt(paid, { payout_status_at_authorization: "REJECTED" }))),
      "PAYOUT_PROCEED_PAYOUT_STATE",
    );
    for (const status of ["REJECTED", "CANCELLED"]) {
      const c = await proceedCtx(status);
      await run(authStmt(c, { payout_status_at_authorization: status }));
    }
  });

  it("G15.8 stale expected payout or lifecycle versions are refused", async () => {
    const c = await proceedCtx();
    expectG(
      await raised(run(authStmt(c, { expected_payout_version: 1 }))),
      "PAYOUT_PROCEED_VERSION",
    );
    expectG(
      await raised(
        run(authStmt(c, { expected_lifecycle_version: Number(c.lifecycleVersion) + 1 })),
      ),
      "PAYOUT_PROCEED_VERSION",
    );
  });

  it("G15.9 an unreconciled liquidation of the lifecycle blocks Proceed", async () => {
    const c = await proceedCtx();
    const intentId = randomUUID();
    await run(
      intentStmt({ accountId: c.f.accountId, lifecycleId: c.f.lifecycleId }, { id: intentId }),
    );
    expectG(await raised(run(authStmt(c))), "PAYOUT_PROCEED_LIQUIDATION_PENDING");
    for (const stmt of reconcileStmts(intentId)) await run(stmt);
    await run(authStmt(c)); // reconciled history does not block
  });

  it("G15.10 an open position or a working order on a mapped account blocks Proceed", async () => {
    const withPosition = await proceedCtx();
    await newPosition(withPosition.f.accountId);
    expectG(await raised(run(authStmt(withPosition))), "PAYOUT_PROCEED_EXPOSURE");
    for (const status of ["PENDING", "ACCEPTED", "TRIGGERED"]) {
      const c = await proceedCtx();
      await newOrder(c.f.accountId, status);
      expectG(await raised(run(authStmt(c))), "PAYOUT_PROCEED_EXPOSURE");
    }
    const flat = await proceedCtx();
    await newPosition(flat.f.accountId, { status: "CLOSED" });
    await newOrder(flat.f.accountId, "FILLED");
    await run(authStmt(flat));
  });

  it("G15.11 the authorizing admin must be an ACTIVE identity", async () => {
    const c = await proceedCtx();
    for (const admin of [ADMIN.suspended, randomUUID()])
      expectG(await raised(run(authStmt(c, { admin_identity_id: admin }))), "PAYOUT_PROCEED_ADMIN");
  });

  it("G15.12 the audit event must exist and belong to the authorizing admin", async () => {
    const c = await proceedCtx();
    const foreign = await auditEvent(ADMIN.other);
    for (const audit of [randomUUID(), foreign])
      expectG(await raised(run(authStmt(c, { audit_event_id: audit }))), "PAYOUT_PROCEED_AUDIT");
  });

  it("G15.13 a valid authorization is accepted; authorized_at takes the DB clock", async () => {
    const c = await proceedCtx();
    const id = randomUUID();
    await run(authStmt(c, { id, authorized_at: new Date("2020-01-01T00:00:00Z") }));
    expect(
      isoOf(
        (await q("SELECT authorized_at FROM payout_proceed_authorizations WHERE id=$1", [id]))
          .rows[0]!["authorized_at"],
      ),
    ).toBe(T0.toISOString());
  });

  it("G15.14 UPDATE and DELETE of an authorization are refused", async () => {
    const c = await proceedCtx();
    const id = randomUUID();
    await run(authStmt(c, { id }));
    expectG(
      await raised(
        q("UPDATE payout_proceed_authorizations SET request_fingerprint=$2 WHERE id=$1", [
          id,
          "c".repeat(64),
        ]),
      ),
      IMMUTABLE,
    );
    expectG(
      await raised(q("DELETE FROM payout_proceed_authorizations WHERE id=$1", [id])),
      IMMUTABLE,
    );
  });

  it("G5.6 a payout hold is released only with its recorded Proceed authorization (operation, admin and audit event)", async () => {
    const c = await proceedCtx();
    const proof = { released_by_admin_id: ADMIN.proceed, release_audit_event_id: c.auditId };
    // before the authorization exists
    expectG(
      await raised(q(...releaseStmt(c.holdId, { ...proof, release_operation_id: randomUUID() }))),
      "ACCOUNT_LIFECYCLE_HOLD_RELEASE_PROOF",
    );
    const authorization = randomUUID();
    await run(authStmt(c, { id: authorization }));
    const wrongAudit = await auditEvent(ADMIN.proceed);
    for (const wrong of [
      { ...proof, release_operation_id: randomUUID() }, // not the authorization
      { ...proof, release_operation_id: authorization, released_by_admin_id: ADMIN.other }, // another admin
      { ...proof, release_operation_id: authorization, release_audit_event_id: wrongAudit }, // another audit event
    ])
      expectG(
        await raised(q(...releaseStmt(c.holdId, wrong))),
        "ACCOUNT_LIFECYCLE_HOLD_RELEASE_PROOF",
      );
    await q(...releaseStmt(c.holdId, { ...proof, release_operation_id: authorization }));
    expect(
      (
        await q("SELECT status, release_actor_type FROM account_lifecycle_holds WHERE id=$1", [
          c.holdId,
        ])
      ).rows,
    ).toEqual([{ status: "RELEASED", release_actor_type: "ADMIN" }]);
  });

  it("G5.7 a SYSTEM release of a payout hold is refused by CHECK K3.5 (untagged), even with a valid authorization", async () => {
    const c = await proceedCtx();
    const authorization = randomUUID();
    await run(authStmt(c, { id: authorization }));
    const system = releaseStmt(c.holdId, {
      release_actor_type: "SYSTEM",
      released_by_admin_id: ADMIN.proceed,
      release_operation_id: authorization,
      release_audit_event_id: c.auditId,
    });
    expectUntaggedCheck(await raised(q(...system)), "account_lifecycle_holds_release_check");
    // SYSTEM without the admin proof, and ADMIN without an admin identity, never release it either (refused by the proof rule first).
    for (const over of [
      { release_actor_type: "SYSTEM", release_operation_id: authorization },
      { released_by_admin_id: null, release_operation_id: authorization },
    ]) {
      const error = await raised(q(...releaseStmt(c.holdId, over)));
      expect(error.code).toBe("23514");
    }
    expect(
      (await q("SELECT status FROM account_lifecycle_holds WHERE id=$1", [c.holdId])).rows,
    ).toEqual([{ status: "ACTIVE" }]);
  });
});

// ---------------------------------------------------------------------------------------------
describe("table 11 account_lifecycle_adoptions: constraints (K11) and guard (G16)", () => {
  const ad = (constraint: string) => `account_lifecycle_adoptions_${constraint}`;
  const adopted = async () => {
    const j = await journey();
    return {
      j,
      over: { disposition: "ADOPTED", lifecycle_id: j.lifecycleId, reason: null } as Record<
        string,
        unknown
      >,
    };
  };

  it("K11.1 one adoption record per trading account", async () => {
    const account = await plainAccount();
    await run(adoptStmt(account));
    expectK(await raised(run(adoptStmt(account))), "23505", ad("pkey"));
  });

  it("K11.2 policy_version has 1 to 120 characters", async () => {
    const account = await plainAccount();
    for (const policy of ["", "p".repeat(121)])
      expectK(
        await raised(run(adoptStmt(account, { policy_version: policy }))),
        "23514",
        ad("policy_check"),
      );
    await run(adoptStmt(account, { policy_version: "p".repeat(120) }));
  });

  it("K11.3 previous_account_status is one of the seven trading account statuses", async () => {
    expectK(
      await raised(run(adoptStmt(await plainAccount(), { previous_account_status: "OPEN" }))),
      "23514",
      ad("status_check"),
    );
    for (const status of [
      "PENDING",
      "ACTIVE",
      "LOCKED",
      "BREACH_PROCESSING",
      "FAILED",
      "CLOSED",
      "ARCHIVED",
    ])
      await run(adoptStmt(await plainAccount(), { previous_account_status: status }));
  });

  it("K11.4 disposition is ADOPTED or QUARANTINED", async () => {
    const account = await plainAccount();
    expectK(
      await raised(run(adoptStmt(account, { disposition: "IGNORED" }))),
      "23514",
      ad("disposition_check"),
    );
  });

  it("K11.5 evidence is an object with object previousState and valueSources and its exact SHA-256", async () => {
    const account = await plainAccount();
    for (const evidence of [
      [],
      { previousState: {} },
      { valueSources: {} },
      { previousState: [], valueSources: {} },
      { previousState: {}, valueSources: "x" },
    ])
      expectK(await raised(run(adoptStmt(account, { evidence }))), "23514", ad("evidence_check"));
    expectK(
      await raised(run(adoptStmt(account, { evidence_sha256: "0".repeat(64) }))),
      "23514",
      ad("evidence_check"),
    );
  });

  it("K11.6 ADOPTED has a lifecycle and no reason; QUARANTINED has no lifecycle and a 20 to 4000 character reason", async () => {
    const { j, over } = await adopted();
    expectK(
      await raised(
        run(
          adoptStmt(j.accountId, { ...over, reason: "unexpected reason for an adopted account" }),
        ),
      ),
      "23514",
      ad("outcome_check"),
    );
    const account = await plainAccount();
    for (const reason of [null, "r".repeat(19), "r".repeat(4001)])
      expectK(await raised(run(adoptStmt(account, { reason }))), "23514", ad("outcome_check"));
    expectK(
      await raised(run(adoptStmt(account, { lifecycle_id: j.lifecycleId }))),
      "23514",
      ad("outcome_check"),
    ); // QUARANTINED with a lifecycle
    await run(adoptStmt(account, { reason: "r".repeat(4000) }));
  });

  it("K11.7 a derived last-activity instant needs a derived activation instant and is strictly after it", async () => {
    const account = await plainAccount();
    for (const over of [
      { derived_last_qualifying_activity_at: at(-HOUR) },
      { derived_activated_at: at(-HOUR), derived_last_qualifying_activity_at: at(-HOUR) },
      { derived_activated_at: at(-HOUR), derived_last_qualifying_activity_at: at(-2 * HOUR) },
    ])
      expectK(await raised(run(adoptStmt(account, over))), "23514", ad("activity_check"));
    await run(
      adoptStmt(account, {
        derived_activated_at: at(-2 * HOUR),
        derived_last_qualifying_activity_at: at(-HOUR),
      }),
    );
  });

  it("K11.8 trading_account_id must reference a trading account", async () => {
    expectK(await raised(run(adoptStmt(randomUUID()))), "23503", ad("trading_account_id_fk"));
  });

  it("K11.9 lifecycle_id must reference a lifecycle", async () => {
    const { j, over } = await adopted();
    await sandbox(
      [DISABLE("account_lifecycle_adoptions", "account_lifecycle_adoptions_insert_guard")],
      async (r) => {
        expectK(
          (await r(...adoptStmt(j.accountId, { ...over, lifecycle_id: randomUUID() }))).error,
          "23503",
          ad("lifecycle_id_fk"),
        );
      },
    );
  });

  it("K11.10 subscription_id must reference a weekly subscription", async () => {
    const account = await plainAccount();
    expectK(
      await raised(run(adoptStmt(account, { subscription_id: randomUUID() }))),
      "23503",
      ad("subscription_id_fk"),
    );
  });

  it("G16.1 an existing adoption of the account passes through (23505, or ON CONFLICT DO NOTHING is a no-op)", async () => {
    const account = await plainAccount();
    await run(adoptStmt(account));
    expectK(await raised(run(adoptStmt(account))), "23505", ad("pkey"));
    const [text, params] = adoptStmt(account);
    expect(
      (await q(`${text} ON CONFLICT DO NOTHING RETURNING trading_account_id`, params)).rows,
    ).toEqual([]);
  });

  it("G16.2 ADOPTED needs a recorded mapping of the account to the named lifecycle", async () => {
    const { j, over } = await adopted();
    const other = await journey();
    const unmapped = await plainAccount();
    expectG(await raised(run(adoptStmt(unmapped, over))), "ACCOUNT_LIFECYCLE_ADOPTION_MAPPING"); // account not mapped at all
    expectG(
      await raised(run(adoptStmt(j.accountId, { ...over, lifecycle_id: other.lifecycleId }))),
      "ACCOUNT_LIFECYCLE_ADOPTION_MAPPING",
    ); // mapped elsewhere
    expectG(
      await raised(run(adoptStmt(j.accountId, { ...over, lifecycle_id: null }))),
      "ACCOUNT_LIFECYCLE_ADOPTION_MAPPING",
    );
  });

  it("G16.3 QUARANTINED with a 20-character reason and ADOPTED with a mapping are accepted; adopted_at takes the DB clock", async () => {
    const account = await plainAccount();
    expectK(
      await raised(run(adoptStmt(account, { reason: "r".repeat(19) }))),
      "23514",
      ad("outcome_check"),
    ); // 19 characters
    await run(
      adoptStmt(account, { reason: "r".repeat(20), adopted_at: new Date("2020-01-01T00:00:00Z") }),
    );
    expect(
      isoOf(
        (
          await q(
            "SELECT adopted_at FROM account_lifecycle_adoptions WHERE trading_account_id=$1",
            [account],
          )
        ).rows[0]!["adopted_at"],
      ),
    ).toBe(T0.toISOString());
    const { j, over } = await adopted();
    await run(adoptStmt(j.accountId, over));
  });

  it("G16.4 UPDATE and DELETE of an adoption are refused", async () => {
    const account = await plainAccount();
    await run(adoptStmt(account));
    expectG(
      await raised(
        q("UPDATE account_lifecycle_adoptions SET policy_version='x' WHERE trading_account_id=$1", [
          account,
        ]),
      ),
      IMMUTABLE,
    );
    expectG(
      await raised(
        q("DELETE FROM account_lifecycle_adoptions WHERE trading_account_id=$1", [account]),
      ),
      IMMUTABLE,
    );
  });
});
