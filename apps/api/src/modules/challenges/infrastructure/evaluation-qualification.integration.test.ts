import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { loadDatabaseToolingConfig } from "@propfirm/config/database-tooling";
import {
  gateLifecycleForCommand,
  lockLifecycleAuthority,
  withTransaction,
} from "@propfirm/database";
import {
  authorizeDestructiveTestDatabase,
  createIsolatedTestDatabase,
  queryBalanceFixture,
  setDatabaseRiskClock,
  type IsolatedTestDatabase,
} from "@propfirm/database/test-utils";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RequestChallengeCompletionReviewUseCase } from "../application/index.js";
import { DrizzleChallengeLifecyclePersistence } from "./drizzle-challenge-lifecycle.persistence.js";
import { requestMappedCompletionReview } from "./evaluation-qualification-persistence.js";
import {
  createMappedEvaluation,
  reconcileQualificationDuty,
  recordRealizedProfit,
  type MappedEvaluation,
} from "./evaluation-lifecycle-fixtures.js";

const AT = new Date("2026-11-02T10:00:00.000Z");
const migrationsFolder = fileURLToPath(
  new URL("../../../../../../packages/database/src/migrations", import.meta.url),
);

describe("Phase 6 T08/T09 qualification against PostgreSQL (EQ, EQ-LQ, EQ-D15)", () => {
  let database: IsolatedTestDatabase;
  let completion: RequestChallengeCompletionReviewUseCase;
  let counter = 0;

  beforeAll(async () => {
    database = await createIsolatedTestDatabase({
      authorization: authorizeDestructiveTestDatabase(loadDatabaseToolingConfig()),
      migrationsFolder,
    });
    completion = new RequestChallengeCompletionReviewUseCase(
      new DrizzleChallengeLifecyclePersistence(database.client),
      { now: () => AT },
    );
  }, 60_000);
  afterAll(async () => {
    if (database !== undefined) {
      await database.close();
      await database.destroy();
    }
  }, 30_000);

  const evaluate = (world: MappedEvaluation) => completion.execute(world.attemptId);
  const q = async (text: string, parameters: unknown[] = []) =>
    (await database.client.query(text, parameters)).rows as Record<string, unknown>[];

  async function profitable(
    options: {
      type?: "ONE_STEP" | "TWO_STEP";
      balance?: string;
      total?: string;
      highest?: string;
      mode?: string;
      mapped?: boolean;
      paidThrough?: Date;
    } = {},
  ) {
    counter += 1;
    const world = await createMappedEvaluation(database, {
      label: `eq-${counter.toString()}`,
      type: options.type ?? "ONE_STEP",
      at: AT,
      ...(options.mode === undefined ? {} : { mode: options.mode }),
      ...(options.mapped === undefined ? {} : { mapped: options.mapped }),
      ...(options.paidThrough === undefined ? {} : { paidThrough: options.paidThrough }),
    });
    await recordRealizedProfit(database, world, {
      balance: options.balance ?? "112000",
      totalNetProfit: options.total ?? "12000",
      highestProfitableDay: options.highest ?? "4200",
      consistencyPct: "35",
      at: AT,
    });
    return world;
  }

  async function exposure(world: MappedEvaluation) {
    await database.client.query(
      `INSERT INTO orders(id,trading_account_id,client_command_id,order_type,side,symbol,requested_volume,
         requested_price,status,created_at,version)
       VALUES($1::uuid,$2,$1::text,'LIMIT','BUY','EURUSD',1,1.2,'ACCEPTED',public.prop_venturas_risk_now(),0)`,
      [randomUUID(), world.tradingAccountId],
    );
  }
  async function witness(world: MappedEvaluation, equity: string, validForSeconds = 60) {
    const versions = (
      await q(
        "SELECT balance_version::text AS b, version::text AS v FROM trading_accounts WHERE id=$1",
        [world.tradingAccountId],
      )
    )[0]!;
    await database.client.query(
      `INSERT INTO evaluation_equity_witnesses
         (challenge_phase_attempt_id,trading_account_id,balance_version,account_version,equity,quotes,schedules,
          observed_at,valid_until,sequence,position_versions)
       VALUES ($1,$2,$3,$4,$5,'[{"symbol":"EURUSD","bid":"1.1","ask":"1.1001"}]'::jsonb,'[]'::jsonb,
               public.prop_venturas_risk_now(),public.prop_venturas_risk_now()+make_interval(secs=>$6),1,
               COALESCE((SELECT jsonb_agg(jsonb_build_object('id',id,'version',version::text) ORDER BY id)
                           FROM positions WHERE trading_account_id=$2 AND status IN ('OPEN','CLOSING')), '[]'::jsonb))`,
      [
        world.attemptId,
        world.tradingAccountId,
        versions["b"],
        versions["v"],
        equity,
        validForSeconds,
      ],
    );
  }

  it("EQ-1 qualifies immediately and writes the snapshot, status row 1, ACTIVE hold, intent and outbox", async () => {
    const world = await profitable();
    const result = await evaluate(world);
    expect(result.type).toBe("QUALIFIED");
    const row = (
      await q("SELECT * FROM evaluation_qualifications WHERE challenge_phase_attempt_id=$1", [
        world.attemptId,
      ])
    )[0]!;
    expect(row).toMatchObject({
      baseline_balance: "100000.00000000",
      target_balance: "112000.00000000",
      realized_balance: "112000.00000000",
      equity: "112000.00000000",
      daily_floor: "98000.00000000",
      maximum_floor: "108000.00000000",
      lifecycle_id: world.lifecycleId,
    });
    const id = row["id"] as string;
    expect(
      await q(
        "SELECT sequence,status FROM evaluation_qualification_reconciliations WHERE qualification_id=$1",
        [id],
      ),
    ).toEqual([{ sequence: 1, status: "QUALIFIED_PENDING_LIQUIDATION" }]);
    expect(
      await q(
        "SELECT status FROM account_lifecycle_holds WHERE lifecycle_id=$1 AND reason='EVALUATION_QUALIFICATION' AND source_operation_key=$2",
        [world.lifecycleId, id],
      ),
    ).toEqual([{ status: "ACTIVE" }]);
    expect(
      await q(
        "SELECT state FROM account_liquidation_intents WHERE lifecycle_id=$1 AND cause='EVALUATION_QUALIFICATION' AND source_generation_key=$2",
        [world.lifecycleId, id],
      ),
    ).toEqual([{ state: "REQUIRED" }]);
    const events = await q(
      "SELECT event_type FROM outbox_messages WHERE payload->>'qualificationId'=$1 ORDER BY event_type",
      [id],
    );
    expect(events.map((e) => e["event_type"])).toEqual([
      "AccountLiquidationRequired",
      "EvaluationQualified",
    ]);
  });

  it("EQ-2 a replay changes nothing and reports the pending liquidation", async () => {
    const world = await profitable();
    await evaluate(world);
    const before = await q(
      "SELECT * FROM evaluation_qualifications WHERE challenge_phase_attempt_id=$1",
      [world.attemptId],
    );
    expect((await evaluate(world)).type).toBe("LIQUIDATION_PENDING");
    expect(
      await q("SELECT * FROM evaluation_qualifications WHERE challenge_phase_attempt_id=$1", [
        world.attemptId,
      ]),
    ).toEqual(before);
    expect(
      await q("SELECT 1 FROM account_lifecycle_holds WHERE lifecycle_id=$1", [world.lifecycleId]),
    ).toHaveLength(1);
  });

  it("EQ-3 consistency is inclusive at 35 percent and refuses above it", async () => {
    expect((await evaluate(await profitable({ highest: "4200" }))).type).toBe("QUALIFIED");
    const over = await profitable({ highest: "4320" });
    await database.client.query(
      "UPDATE challenge_profit_aggregates SET consistency_pct='36' WHERE challenge_phase_attempt_id=$1",
      [over.attemptId],
    );
    const result = await evaluate(over);
    expect(result).toMatchObject({ type: "NOT_ELIGIBLE" });
    expect(
      await q("SELECT 1 FROM evaluation_qualifications WHERE challenge_phase_attempt_id=$1", [
        over.attemptId,
      ]),
    ).toHaveLength(0);
  });

  it("EQ-4 realized balance below the target never qualifies", async () => {
    const world = await profitable({
      balance: "111999.99999999",
      total: "11999.99999999",
      highest: "4000",
    });
    const result = await evaluate(world);
    expect(result.type).toBe("NOT_ELIGIBLE");
    if (result.type !== "NOT_ELIGIBLE") throw new Error("Expected qualification refusal");
    expect(result.reasons).toContain("REALIZED_TARGET_NOT_REACHED");
  });

  it("EQ-5 an exposed account qualifies on a fresh equity witness (no flatness prerequisite)", async () => {
    const world = await profitable();
    await exposure(world);
    await database.client.query(
      `INSERT INTO positions
         (id,trading_account_id,symbol,side,initial_volume,open_volume,entry_price,opened_at,status,version)
       VALUES ($1,$2,'EURUSD','BUY',1,1,1.1,$3,'OPEN',7)`,
      [randomUUID(), world.tradingAccountId, AT],
    );
    await witness(world, "113000");
    expect((await evaluate(world)).type).toBe("QUALIFIED");
    const row = (
      await q(
        "SELECT equity::text AS equity, provenance FROM evaluation_qualifications WHERE challenge_phase_attempt_id=$1",
        [world.attemptId],
      )
    )[0]!;
    expect(row["equity"]).toBe("113000.00000000");
    expect(row["provenance"]).toMatchObject({
      equityEvidence: "WITNESS",
      safetyGates: { flat: false },
    });
  });

  it("EQ-6 an exposed account without a witness defers (throws) and writes nothing", async () => {
    const world = await profitable();
    await exposure(world);
    await expect(evaluate(world)).rejects.toMatchObject({
      code: "CHALLENGE_COMPLETION_EVIDENCE_INCOMPLETE",
    });
    expect(
      await q("SELECT 1 FROM evaluation_qualifications WHERE challenge_phase_attempt_id=$1", [
        world.attemptId,
      ]),
    ).toHaveLength(0);
  });

  it("EQ-7 a witness stale after a settlement version bump defers (R3)", async () => {
    const world = await profitable();
    await exposure(world);
    await witness(world, "113000");
    await queryBalanceFixture(
      database,
      world.tradingAccountId,
      "UPDATE trading_accounts SET balance=balance+1 WHERE id=$1",
      [world.tradingAccountId],
    );
    await expect(evaluate(world)).rejects.toMatchObject({
      code: "CHALLENGE_COMPLETION_EVIDENCE_INCOMPLETE",
    });
    expect(
      await q("SELECT 1 FROM evaluation_qualifications WHERE challenge_phase_attempt_id=$1", [
        world.attemptId,
      ]),
    ).toHaveLength(0);
  });

  it("EQ-WIT-1 new exposure invalidates the witness even without an account version change", async () => {
    const world = await profitable();
    await exposure(world);
    await witness(world, "112000");
    const before = await q("SELECT version::text AS v FROM trading_accounts WHERE id=$1", [
      world.tradingAccountId,
    ]);
    await database.client.query(
      `INSERT INTO positions
         (id,trading_account_id,symbol,side,initial_volume,open_volume,entry_price,opened_at,status,version)
       VALUES ($1,$2,'EURUSD','BUY',1,1,1.1,$3,'OPEN',0)`,
      [randomUUID(), world.tradingAccountId, AT],
    );
    expect(
      await q("SELECT version::text AS v FROM trading_accounts WHERE id=$1", [
        world.tradingAccountId,
      ]),
    ).toEqual(before);
    await expect(evaluate(world)).rejects.toMatchObject({
      code: "CHALLENGE_COMPLETION_EVIDENCE_INCOMPLETE",
    });
    expect(
      await q("SELECT 1 FROM evaluation_qualifications WHERE challenge_phase_attempt_id=$1", [
        world.attemptId,
      ]),
    ).toHaveLength(0);
  });

  it("EQ-TIME-1 qualification and reconciliation preserve an execution watermark's microseconds", async () => {
    const world = await profitable();
    const executionId = randomUUID();
    const exactAt = "2026-11-02T10:00:00.000123Z";
    await database.client.query(
      `INSERT INTO trade_executions
         (id,trading_account_id,execution_type,symbol,side,volume,execution_price,net_realized_pnl,executed_at,created_at)
       VALUES ($1,$2,'CLOSE','EURUSD','SELL',1,1.1,0,$3::timestamptz,$3::timestamptz)`,
      [executionId, world.tradingAccountId, exactAt],
    );
    await setDatabaseRiskClock(database, new Date(AT.getTime() + 1000));
    expect((await evaluate(world)).type).toBe("QUALIFIED");
    expect(
      (
        await q(
          `SELECT execution_watermark_execution_id AS id,
      to_char(execution_watermark_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at
      FROM evaluation_qualifications WHERE challenge_phase_attempt_id=$1`,
          [world.attemptId],
        )
      )[0],
    ).toEqual({ id: executionId, at: exactAt });
    await reconcileQualificationDuty(database, world, { at: new Date(AT.getTime() + 1000) });
    expect((await evaluate(world)).type).toBe("REQUESTED");
    await setDatabaseRiskClock(database, AT);
  });

  it("EQ-8 the legacy flat gate stays for an unmapped account", async () => {
    const world = await profitable({ mapped: false, mode: "EOD_CLOSED_BALANCE" });
    await exposure(world);
    const result = await evaluate(world);
    expect(result.type).toBe("NOT_ELIGIBLE");
    if (result.type !== "NOT_ELIGIBLE") throw new Error("Expected legacy flatness refusal");
    expect(result.reasons).toContain("PENDING_ORDERS_REMAIN");
  });

  it("EQ-9 a closed-balance mode snapshot is RULE_MODE_UNSUPPORTED for a mapped account", async () => {
    const world = await profitable({ mode: "EOD_CLOSED_BALANCE" });
    const result = await evaluate(world);
    expect(result.type).toBe("NOT_ELIGIBLE");
    if (result.type !== "NOT_ELIGIBLE") throw new Error("Expected unsupported-rule refusal");
    expect(result.reasons).toContain("RULE_MODE_UNSUPPORTED");
  });

  it("EQ-10 lapsed coverage refuses qualification", async () => {
    const world = await profitable({ paidThrough: new Date("2026-11-02T00:00:00.000Z") });
    const result = await evaluate(world);
    expect(result).toMatchObject({ type: "NOT_ELIGIBLE" });
    expect(
      await q("SELECT 1 FROM evaluation_qualifications WHERE challenge_phase_attempt_id=$1", [
        world.attemptId,
      ]),
    ).toHaveLength(0);
  });

  it("EQ-LQ-1/2/3 the pass waits for the duty, then requests review once with the qualification block", async () => {
    const world = await profitable();
    await evaluate(world);
    expect((await evaluate(world)).type).toBe("LIQUIDATION_PENDING");
    await reconcileQualificationDuty(database, world, { at: AT });
    const reviewed = await evaluate(world);
    expect(reviewed.type).toBe("REQUESTED");
    if (reviewed.type !== "REQUESTED") return;
    expect(reviewed.eligibilitySnapshot["qualification"]).toMatchObject({ status: "RECONCILED" });
    expect(
      (await q("SELECT status FROM challenge_phase_attempts WHERE id=$1", [world.attemptId]))[0],
    ).toEqual({ status: "PENDING_ADMIN_REVIEW" });
    expect((await evaluate(world)).type).toBe("REPLAYED");
    expect(
      await q(
        "SELECT 1 FROM evaluation_qualification_reconciliations WHERE qualification_id IN (SELECT id FROM evaluation_qualifications WHERE challenge_phase_attempt_id=$1)",
        [world.attemptId],
      ),
    ).toHaveLength(2);
  });

  it("EQ-D15-1 a genuine loss on the qualification close preserves the target and records attribution", async () => {
    const world = await profitable();
    await evaluate(world);
    await reconcileQualificationDuty(database, world, { at: AT, loss: "-3000" });
    expect((await evaluate(world)).type).toBe("REQUESTED");
    const status = (
      await q(
        `SELECT r.status, r.pre_liquidation_balance::text AS pre, r.post_liquidation_balance::text AS post, r.attribution_evidence
         FROM evaluation_qualification_reconciliations r JOIN evaluation_qualifications x ON x.id=r.qualification_id
        WHERE x.challenge_phase_attempt_id=$1 ORDER BY r.sequence DESC LIMIT 1`,
        [world.attemptId],
      )
    )[0]!;
    expect(status).toMatchObject({
      status: "RECONCILED",
      pre: "112000.00000000",
      post: "109000.00000000",
    });
    expect(status["attribution_evidence"]).toMatchObject({
      lossAttributedToQualificationClose: "3000",
      targetRecomputed: false,
    });
  });

  it("EQ-D15-2 an independent breach after the close blocks the pass (RISK_BLOCKED)", async () => {
    const world = await profitable();
    await evaluate(world);
    await reconcileQualificationDuty(database, world, { at: AT, loss: "-5000" });
    expect(await evaluate(world)).toMatchObject({ type: "RISK_BLOCKED", reasons: ["BREACH_WINS"] });
    expect((await evaluate(world)).type).toBe("RISK_BLOCKED");
    expect(
      await q("SELECT 1 FROM challenge_review_requests WHERE challenge_phase_attempt_id=$1", [
        world.attemptId,
      ]),
    ).toHaveLength(0);
  });

  it("EQ-D15-3 incoherent attribution requires review and changes nothing else", async () => {
    const world = await profitable();
    await evaluate(world);
    await reconcileQualificationDuty(database, world, { at: AT });
    await queryBalanceFixture(
      database,
      world.tradingAccountId,
      "UPDATE trading_accounts SET balance=balance-100,equity_snapshot=equity_snapshot-100 WHERE id=$1",
      [world.tradingAccountId],
    );
    expect(await evaluate(world)).toMatchObject({
      type: "REVIEW_REQUIRED",
      reason: "ATTRIBUTION_INCOHERENT",
    });
    expect((await evaluate(world)).type).toBe("REVIEW_REQUIRED");
    expect(
      (await q("SELECT status FROM challenge_phase_attempts WHERE id=$1", [world.attemptId]))[0],
    ).toEqual({ status: "ACTIVE" });
  });

  it("EQ-D15-4 a realized execution absent from the reconciled duty proof remains under review", async () => {
    const world = await profitable();
    await evaluate(world);
    await reconcileQualificationDuty(database, world, { at: AT });
    const closeAt = new Date(AT.getTime() + 1);
    await setDatabaseRiskClock(database, closeAt);
    await queryBalanceFixture(
      database,
      world.tradingAccountId,
      "UPDATE trading_accounts SET balance=balance-100,equity_snapshot=equity_snapshot-100 WHERE id=$1",
      [world.tradingAccountId],
    );
    await database.client.query(
      `INSERT INTO trade_executions
         (id,trading_account_id,execution_type,close_reason,symbol,side,volume,execution_price,net_realized_pnl,executed_at,created_at)
       VALUES ($1,$2,'LIQUIDATION','EVALUATION_QUALIFICATION','EURUSD','SELL',1,1.1,-100,$3,$3)`,
      [randomUUID(), world.tradingAccountId, closeAt],
    );
    expect(await evaluate(world)).toMatchObject({
      type: "REVIEW_REQUIRED",
      reason: "EXECUTION_ATTRIBUTION_MISSING",
    });
    await setDatabaseRiskClock(database, AT);
  });

  it("EQ-D15-5 terminal deadlines continue during liquidation and commit closure before refusing the pass", async () => {
    const world = await profitable();
    await evaluate(world);
    await reconcileQualificationDuty(database, world, { at: AT });
    const deadline = (
      await q("SELECT inactivity_deadline_at AS deadline FROM account_lifecycles WHERE id=$1", [
        world.lifecycleId,
      ])
    )[0]!["deadline"] as Date;
    await setDatabaseRiskClock(database, deadline);
    expect(await evaluate(world)).toMatchObject({
      type: "RISK_BLOCKED",
      reasons: ["LIFECYCLE_TERMINAL"],
    });
    expect(
      (await q("SELECT state FROM account_lifecycles WHERE id=$1", [world.lifecycleId]))[0],
    ).toEqual({ state: "PERMANENTLY_CLOSED" });
    expect(
      await q("SELECT 1 FROM challenge_review_requests WHERE challenge_phase_attempt_id=$1", [
        world.attemptId,
      ]),
    ).toHaveLength(0);
    expect(
      (
        await q(
          `SELECT r.status FROM evaluation_qualification_reconciliations r
         JOIN evaluation_qualifications x ON x.id=r.qualification_id
        WHERE x.challenge_phase_attempt_id=$1 ORDER BY r.sequence DESC LIMIT 1`,
          [world.attemptId],
        )
      )[0],
    ).toEqual({ status: "RISK_BLOCKED" });
    await setDatabaseRiskClock(database, AT);
  });

  it("R1 entry waits for the qualification transaction and then sees the committed hold", async () => {
    const world = await profitable();
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let qualified!: () => void;
    const qualificationWritten = new Promise<void>((resolve) => (qualified = resolve));
    const holder = withTransaction(database.client.pool, async (tx) => {
      expect(
        (
          await requestMappedCompletionReview(tx, {
            attemptId: world.attemptId,
            evaluatedAt: AT,
          })
        )?.type,
      ).toBe("QUALIFIED");
      qualified();
      await held;
    });
    await qualificationWritten;
    const entry = withTransaction(database.client.pool, (tx) =>
      gateLifecycleForCommand(tx, world.tradingAccountId, "ENTRY"),
    );
    try {
      let observedWait = false;
      for (let i = 0; i < 400; i += 1) {
        const waiting = await q(
          "SELECT 1 FROM pg_stat_activity WHERE wait_event_type='Lock' AND datname=current_database()",
        );
        if (waiting.length > 0) {
          observedWait = true;
          break;
        }
        await new Promise((resolve) => setImmediate(resolve));
      }
      expect(observedWait).toBe(true);
    } finally {
      release();
    }
    await holder;
    expect(await entry).toMatchObject({ kind: "BLOCKED", reason: "LIQUIDATION_REQUIRED" });
    expect(
      await q("SELECT 1 FROM account_lifecycle_holds WHERE lifecycle_id=$1 AND status='ACTIVE'", [
        world.lifecycleId,
      ]),
    ).toHaveLength(1);
    expect(
      await q("SELECT 1 FROM orders WHERE trading_account_id=$1", [world.tradingAccountId]),
    ).toHaveLength(0);
  });

  it("R2 the evaluation waits on the lifecycle lock and duplicate triggers yield one snapshot", async () => {
    const world = await profitable();
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const lockTaken = new Promise<void>((resolve) => (locked = resolve));
    const holder = withTransaction(database.client.pool, async (tx) => {
      await lockLifecycleAuthority(
        tx,
        { by: "account", tradingAccountId: world.tradingAccountId },
        { subscription: true },
      );
      locked();
      await held;
    });
    await lockTaken;
    const first = evaluate(world);
    const second = evaluate(world);
    for (let i = 0; i < 200; i += 1) {
      const waiting = await q(
        "SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type='Lock' AND datname=current_database()",
      );
      if ((waiting[0]!["n"] as number) >= 2) break;
      await new Promise((resolve) => setImmediate(resolve));
    }
    expect(
      (
        await q(
          "SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type='Lock' AND datname=current_database()",
        )
      )[0]!["n"],
    ).toBeGreaterThanOrEqual(2);
    expect(
      await q("SELECT 1 FROM evaluation_qualifications WHERE challenge_phase_attempt_id=$1", [
        world.attemptId,
      ]),
    ).toHaveLength(0);
    release();
    await holder;
    const types = (await Promise.all([first, second])).map((r) => r.type).sort();
    expect(types).toEqual(["LIQUIDATION_PENDING", "QUALIFIED"]);
    expect(
      await q("SELECT 1 FROM evaluation_qualifications WHERE challenge_phase_attempt_id=$1", [
        world.attemptId,
      ]),
    ).toHaveLength(1);
  });

  it("PF-06B two parallel evaluations of one reconciled attempt give one REQUESTED and one REPLAYED", async () => {
    // Five independent attempts, so a missing account lock fails with near certainty.
    for (let round = 0; round < 5; round += 1) {
      const world = await profitable();
      await evaluate(world);
      await reconcileQualificationDuty(database, world, { at: AT });
      const types = (await Promise.all([evaluate(world), evaluate(world)]))
        .map((r) => r.type)
        .sort();
      expect(types).toEqual(["REPLAYED", "REQUESTED"]);
      expect(
        await q("SELECT 1 FROM challenge_review_requests WHERE challenge_phase_attempt_id=$1", [
          world.attemptId,
        ]),
      ).toHaveLength(1);
    }
  });
});
